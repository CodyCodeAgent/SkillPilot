from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

from .domain import ConnectionInput, Problem
from .store import Store, audit, dump, new_id, now_ms


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def password_hash(value: str, salt: str | None = None) -> str:
    salt = salt or secrets.token_hex(16)
    result = hashlib.scrypt(
        value.encode(), salt=bytes.fromhex(salt), n=32768, r=8, p=1, maxmem=64 * 1024 * 1024
    )
    return salt + ":" + result.hex()


def verify_password(value: str, encoded: str) -> bool:
    salt, _ = encoded.split(":", 1)
    return hmac.compare_digest(password_hash(value, salt), encoded)


def private_write(path: Path, content: bytes):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())


class Auth:
    def __init__(self, store: Store, data_dir: Path, session_seconds: int):
        self.store, self.data_dir, self.session_seconds = store, data_dir, session_seconds

    async def initialize(self, password: str | None = None) -> Path | None:
        if await self.store.read(lambda db: db.execute("SELECT 1 FROM admins").fetchone()):
            return None
        password = password or secrets.token_urlsafe(18)
        encoded = password_hash(password)
        path = self.data_dir / "initial-password"
        try:
            private_write(path, (password + "\n").encode())
        except FileExistsError:
            raise RuntimeError("初始化密码文件已存在，请核实数据目录后重新初始化") from None
        try:
            await self.store.write(
                lambda db: db.execute("INSERT INTO admins VALUES('admin',?,1)", (encoded,))
            )
        except BaseException:
            path.unlink(missing_ok=True)
            raise
        return path

    async def login(self, login: str, password: str) -> tuple[str, str, bool]:
        row = await self.store.read(
            lambda db: db.execute("SELECT * FROM admins WHERE login=?", (login,)).fetchone()
        )
        encoded = row["password_hash"] if row else password_hash("not-a-user", "00" * 16)
        if not verify_password(password, encoded) or not row:
            raise Problem("INVALID_LOGIN", "用户名或密码错误", 401)
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(24)

        def save(db):
            db.execute("DELETE FROM auth_sessions WHERE expires_at<?", (now_ms(),))
            db.execute(
                "INSERT INTO auth_sessions VALUES(?,?,?)",
                (digest(token), csrf, now_ms() + self.session_seconds * 1000),
            )
            audit(db, "auth.login", login)

        await self.store.write(save)
        return token, csrf, bool(row["must_change"])

    async def session(self, token: str | None) -> dict | None:
        if not token:
            return None
        row = await self.store.read(
            lambda db: db.execute(
                "SELECT s.*,a.login,a.must_change FROM auth_sessions s CROSS JOIN admins a "
                "WHERE s.token_hash=? AND s.expires_at>?",
                (digest(token), now_ms()),
            ).fetchone()
        )
        return dict(row) if row else None

    async def change_password(self, password: str, session_hash: str):
        if len(password) < 12 or len(password) > 256:
            raise Problem("WEAK_PASSWORD", "请使用 12 至 256 位的新密码")
        encoded = password_hash(password)

        def change(db):
            db.execute("UPDATE admins SET password_hash=?,must_change=0 WHERE login='admin'", (encoded,))
            db.execute("DELETE FROM auth_sessions WHERE token_hash<>?", (session_hash,))
            audit(db, "auth.password_changed", "admin")

        await self.store.write(change)
        (self.data_dir / "initial-password").unlink(missing_ok=True)


class Vault:
    def __init__(self, store: Store, key_path: Path):
        self.store, self.key_path = store, key_path
        self.fernet: Fernet | None = None

    async def initialize(self):
        exists = await self.store.read(
            lambda db: db.execute("SELECT 1 FROM connection_versions LIMIT 1").fetchone()
        )
        if not self.key_path.exists():
            if exists:
                raise RuntimeError("已有连接数据但主密钥缺失，请恢复匹配的主密钥")
            private_write(self.key_path, Fernet.generate_key())
        if self.key_path.stat().st_mode & 0o077:
            raise RuntimeError("主密钥权限过宽，请设置为仅服务账号可读写（0600）")
        self.fernet = Fernet(self.key_path.read_bytes().strip())
        rows = await self.store.read(
            lambda db: db.execute("SELECT config FROM connection_versions").fetchall()
        )
        try:
            for row in rows:
                self.decrypt(row[0])
        except InvalidToken:
            raise RuntimeError("主密钥与连接数据不匹配，请恢复正确密钥") from None

    def encrypt(self, value) -> str:
        return self.fernet.encrypt(dump(value).encode()).decode()

    def decrypt(self, value: str):
        return json.loads(self.fernet.decrypt(value.encode()))

    @staticmethod
    def sensitive(kind: str, key: str) -> bool:
        return key.lower() in {
            "api_key",
            "app_secret",
            "password",
            "authorization",
            "signing_secret",
            "headers",
            "env",
            "mcp_servers",
        } or (kind == "feishu_webhook" and key == "url")

    def public(self, row, config: dict) -> dict:
        values, configured = {}, []
        for key, value in config.items():
            if isinstance(value, dict) and "$secret" in value:
                configured.append(key)
            else:
                values[key] = value
        return {
            "id": row["id"],
            "name": row["name"],
            "kind": row["kind"],
            "revision": row["revision"],
            "config": values,
            "configured_fields": configured,
        }

    async def list(self) -> list[dict]:
        rows = await self.store.read(
            lambda db: db.execute(
                "SELECT c.*,v.config FROM connections c JOIN connection_versions v "
                "ON v.connection_id=c.id AND v.revision=c.revision ORDER BY c.name"
            ).fetchall()
        )
        return [self.public(r, self.decrypt(r["config"])) for r in rows]

    async def get(self, connection_id: str, revision: int | None = None, reveal=False) -> dict:
        def fetch(db):
            row = db.execute("SELECT * FROM connections WHERE id=?", (connection_id,)).fetchone()
            if not row:
                raise Problem("NOT_FOUND", "连接不存在", 404)
            rev = revision or row["revision"]
            version = db.execute(
                "SELECT * FROM connection_versions WHERE connection_id=? AND revision=?", (connection_id, rev)
            ).fetchone()
            if not version:
                raise Problem("NOT_FOUND", "连接修订不存在", 404)
            value = self.decrypt(version["config"])
            if reveal:
                for key, item in value.items():
                    if isinstance(item, dict) and "$secret" in item:
                        secret = db.execute(
                            "SELECT ciphertext FROM secrets WHERE id=?", (item["$secret"],)
                        ).fetchone()
                        if not secret:
                            raise Problem("SECRET_MISSING", "连接凭据缺失", 503)
                        value[key] = self.decrypt(secret[0])
                return {"id": connection_id, "revision": rev, "kind": row["kind"], "config": value}
            return self.public({**dict(row), "revision": rev}, value)

        return await self.store.read(fetch)

    async def save(self, value: ConnectionInput, connection_id: str | None = None) -> dict:
        connection_id = connection_id or new_id("conn")

        def save(db):
            old = db.execute("SELECT * FROM connections WHERE id=?", (connection_id,)).fetchone()
            if old and (value.expected_revision != old["revision"] or value.kind != old["kind"]):
                raise Problem("REVISION_CONFLICT", "连接已更新或类型不一致，请刷新后重试", 409)
            config = {}
            if old:
                config = self.decrypt(
                    db.execute(
                        "SELECT config FROM connection_versions WHERE connection_id=? AND revision=?",
                        (connection_id, old["revision"]),
                    ).fetchone()[0]
                )
            old_config = dump(config)
            for key, item in value.config.items():
                if self.sensitive(value.kind, key):
                    if item in (None, "", {}):
                        continue
                    secret_id = connection_id + ":" + key
                    db.execute(
                        "INSERT INTO secrets VALUES(?,?) ON CONFLICT(id) DO UPDATE SET ciphertext=excluded.ciphertext",
                        (secret_id, self.encrypt(item)),
                    )
                    config[key] = {"$secret": secret_id}
                else:
                    config[key] = item
            revision = (
                old["revision"] if old and dump(config) == old_config else (old["revision"] + 1 if old else 1)
            )
            db.execute(
                "INSERT INTO connections VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,revision=excluded.revision",
                (connection_id, value.name, value.kind, revision),
            )
            db.execute(
                "INSERT OR IGNORE INTO connection_versions VALUES(?,?,?,?)",
                (connection_id, revision, self.encrypt(config), now_ms()),
            )
            audit(db, "connection.saved", connection_id, {"revision": revision})

        await self.store.write(save)
        return await self.get(connection_id)

    async def redact(self, text: str) -> str:
        rows = await self.store.read(lambda db: db.execute("SELECT ciphertext FROM secrets").fetchall())
        for row in rows:
            value = self.decrypt(row[0])
            candidates = list(value.values()) if isinstance(value, dict) else [value]
            for secret in candidates:
                if isinstance(secret, str) and len(secret) >= 4:
                    text = text.replace(secret, "[凭据已隐藏]")
        return text
