"""Feishu identity, device login and bot destinations. Credentials stay in lark-cli."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import os
import re
import shutil
import signal
import tempfile
import time
from pathlib import Path
from urllib.parse import quote, urlsplit

import httpx

from .domain import ConnectionInput, Problem
from .store import new_id


def resolve_lark_binary(binary: str) -> str | None:
    """Resolve lark-cli via PATH or common user/system install directories."""
    if not binary:
        return None
    expanded = os.path.expanduser(binary)
    found = shutil.which(expanded)
    if found:
        return found
    if binary == "lark-cli":
        for candidate in (
            Path("~/.local/bin/lark-cli").expanduser(),
            Path("/opt/homebrew/bin/lark-cli"),
            Path("/usr/local/bin/lark-cli"),
            Path("~/.npm-global/bin/lark-cli").expanduser(),
            Path("~/.volta/bin/lark-cli").expanduser(),
        ):
            if candidate.is_file() and os.access(candidate, os.X_OK):
                return str(candidate)
    return None


class Feishu:
    def __init__(self, settings, vault):
        self.settings, self.vault = settings, vault
        self.pending = {}
        self.cache = None
        self.checked_at = 0
        self.login_lock = asyncio.Lock()
        self.network = None

    async def configuration(self):
        row = await self.vault.store.read(
            lambda db: db.execute("SELECT value FROM settings WHERE key='feishu_cli'").fetchone()
        )
        return (
            json.loads(row["value"])
            if row
            else {"binary": self.settings.lark_binary, "profile": self.settings.lark_profile or ""}
        )

    async def configure(self, binary, profile):
        if not binary or len(binary) > 4096 or any(ch in binary for ch in ("\n", "\r", "\x00")):
            raise Problem("INVALID_LARK_BINARY", "请填写飞书 CLI 程序路径，不要填写整条命令")
        if profile and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,119}", profile):
            raise Problem("INVALID_LARK_PROFILE", "飞书配置档名称无效")
        async with self.login_lock:
            value = {"binary": binary, "profile": profile}
            await self.vault.store.write(
                lambda db: db.execute(
                    "INSERT INTO settings(key,value) VALUES('feishu_cli',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                    (json.dumps(value),),
                )
            )
            self.pending.clear()
            self.cache = None
        return await self.status(refresh=True)

    async def logout(self, expected_profile, expected_user):
        async with self.login_lock:
            status = await self.status(refresh=True)
            if status["profile"] != expected_profile or status["user"]["open_id"] != expected_user:
                raise Problem("FEISHU_IDENTITY_CHANGED", "当前身份已变化，请刷新后再退出", 409)
            raw, code = await self.command(["auth", "logout", "--json"], profile=expected_profile)
            if self.data(raw, code).get("loggedOut") is not True:
                raise Problem("FEISHU_LOGOUT_UNCONFIRMED", "飞书未确认退出，请刷新身份后核对")
            self.pending.clear()
            self.cache = None
            return await self.status(refresh=True)

    async def command(self, args, *, profile=None, timeout=20):
        connection = await self.configuration()
        executable = resolve_lark_binary(connection["binary"])
        if not executable:
            raise Problem(
                "LARK_CLI_UNAVAILABLE",
                "尚未安装飞书 CLI；可先接入群 Webhook，或在后端机器安装并配置 lark-cli",
            )
        profile = profile or connection["profile"] or None
        if profile and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,119}", profile):
            raise Problem("INVALID_LARK_PROFILE", "飞书配置档名称无效")
        proc = await asyncio.create_subprocess_exec(
            executable,
            *(["--profile", profile] if profile else []),
            *args,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
            start_new_session=True,
            env={
                **os.environ,
                "LARKSUITE_CLI_NO_UPDATE_NOTIFIER": "1",
                "LARKSUITE_CLI_NO_SKILLS_NOTIFIER": "1",
            },
        )
        try:
            async with asyncio.timeout(timeout):
                output = bytearray()
                while chunk := await proc.stdout.read(65536):
                    output.extend(chunk)
                    if len(output) > 1024 * 1024:
                        raise Problem("LARK_OUTPUT_TOO_LARGE", "飞书响应超过大小上限")
                await proc.wait()
            try:
                result = json.loads(output)
            except (ValueError, TypeError):
                raise Problem("LARK_INVALID_OUTPUT", "飞书 CLI 未返回有效数据，请检查安装与配置") from None
            if not isinstance(result, dict):
                raise Problem("LARK_INVALID_OUTPUT", "飞书 CLI 响应格式无效")
            return result, proc.returncode
        except TimeoutError:
            raise Problem("LARK_TIMEOUT", "飞书请求尚未完成，请稍后核对授权或连接状态") from None
        finally:
            if proc.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(proc.pid, signal.SIGKILL)
                await proc.wait()

    @staticmethod
    def data(value, code=0):
        if code or value.get("ok") is False or value.get("code", 0) != 0:
            raise Problem(
                "FEISHU_PERMISSION_OR_CONNECTION", "飞书请求未通过，请检查当前身份、应用权限与群访问范围"
            )
        return value.get("data", value)

    async def status(self, refresh=False, profile=None):
        if not profile and not refresh and self.cache and time.monotonic() - self.checked_at < 30:
            return self.cache
        connection = await self.configuration()
        executable = resolve_lark_binary(connection["binary"])
        installed = bool(executable)
        value = {
            "installed": installed,
            "binary_path": executable,
            "connection": connection,
            "configured": False,
            "app_id": None,
            "profile": profile,
            "user": {"name": None, "open_id": None, "verified": False, "status": "not_connected"},
            "bot": {"name": None, "open_id": None, "verified": False, "status": "not_connected"},
        }
        if installed:
            try:
                raw, code = await self.command(["auth", "status", "--json", "--verify"], profile=profile)
                raw = self.data(raw, code)
                identities = raw.get("identities", {})
                value.update(
                    app_id=raw.get("appId"),
                    profile=raw.get("profile") or profile or connection["profile"] or raw.get("appId"),
                    configured=bool(raw.get("appId")),
                )
                for kind, name in [("user", "userName"), ("bot", "appName")]:
                    item = identities.get(kind, {})
                    value[kind] = {
                        "name": item.get(name),
                        "open_id": item.get("openId"),
                        "verified": bool(item.get("verified")),
                        "status": item.get("status", "not_connected"),
                    }
                try:
                    who, who_code = await self.command(["whoami", "--as", "bot"], profile=profile)
                    who = self.data(who, who_code)
                    if who.get("profile"):
                        value["profile"] = who["profile"]
                except Problem:
                    pass
            except Problem as error:
                value["message"] = error.message
        else:
            value["message"] = "后端尚未安装 lark-cli。安装并配置应用后，可在这里扫码授权和选择群。"
        if not profile:
            self.cache, self.checked_at = value, time.monotonic()
        return value

    async def groups(self, identity="bot", cursor="", profile=None):
        if identity not in {"bot", "user"} or len(cursor) > 4096:
            raise Problem("INVALID_FEISHU_QUERY", "群列表查询参数无效")
        status = await self.status(profile=profile)
        if not status[identity]["verified"]:
            raise Problem("FEISHU_IDENTITY_UNAVAILABLE", "所选飞书身份尚未授权或校验未通过")
        args = ["im", "+chat-list", "--as", identity, "--page-size", "100", "--json"]
        if cursor:
            args += ["--page-token", cursor]
        result, code = await self.command(args, profile=status["profile"])
        data = self.data(result, code)
        if not isinstance(data, dict):
            raise Problem("LARK_INVALID_OUTPUT", "飞书 CLI 群列表响应格式无效", 502)
        rows = data.get("chats", data.get("items"))
        if rows is not None and not isinstance(rows, list):
            raise Problem("LARK_INVALID_OUTPUT", "飞书 CLI 群列表响应格式无效", 502)
        return {
            "items": [
                {"chat_id": row["chat_id"], "name": row.get("name") or row["chat_id"]}
                for row in rows or []
                if isinstance(row, dict) and row.get("chat_id")
            ],
            "next_cursor": data.get("page_token") if data.get("has_more") else None,
            "identity": identity,
            "app_id": status["app_id"],
            "profile": status["profile"],
        }

    async def target(self, chat_id, cursor=""):
        status = await self.status(refresh=True)
        if not status["bot"]["verified"] or not status["profile"]:
            raise Problem("FEISHU_BOT_UNAVAILABLE", "请先配置并校验发送机器人")
        groups = await self.groups("bot", cursor, status["profile"])
        if groups["app_id"] != status["app_id"]:
            raise Problem("FEISHU_IDENTITY_CHANGED", "飞书应用配置已变化，请刷新身份后重新选择群", 409)
        selected = next((row for row in groups["items"] if row["chat_id"] == chat_id), None)
        if not selected:
            raise Problem("BOT_NOT_IN_CHAT", "该群不在当前机器人的群列表中，请先将机器人加入群再刷新")
        config = {
            "transport": "lark_cli",
            "cli_profile": status["profile"],
            "app_id": status["app_id"],
            "bot_open_id": status["bot"]["open_id"],
            "bot_name": status["bot"]["name"],
            "chat_id": chat_id,
            "chat_name": selected["name"],
        }
        # Reuse the verified destination; do not make duplicate connections on repeated clicks.
        for existing in await self.vault.list():
            if existing["kind"] == "feishu_app" and existing["config"] == config:
                return existing
        return await self.vault.save(ConnectionInput(name=selected["name"], kind="feishu_app", config=config))

    async def verify_app_bot(self, app_id: str, app_secret: str) -> dict:
        if not self.network:
            raise Problem("FEISHU_NETWORK_UNAVAILABLE", "网络客户端尚未就绪", 503)
        try:
            token_resp = await self.network.request(
                "POST",
                "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
                json={"app_id": app_id, "app_secret": app_secret},
            )
            token_data = token_resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise Problem("FEISHU_AUTH_FAILED", "连接飞书认证接口失败，请检查网络或凭据") from exc
        if (
            token_resp.status_code != 200
            or token_data.get("code") != 0
            or not token_data.get("tenant_access_token")
        ):
            raise Problem("FEISHU_AUTH_FAILED", "飞书应用凭据校验失败，请核对 App ID 与 App Secret")
        token = token_data["tenant_access_token"]
        try:
            info_resp = await self.network.request(
                "GET",
                "https://open.feishu.cn/open-apis/bot/v3/info",
                headers={"Authorization": "Bearer " + token},
            )
            info_data = info_resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise Problem(
                "FEISHU_BOT_UNAVAILABLE", "读取飞书机器人信息失败，请检查网络与机器人能力开关"
            ) from exc
        if (
            info_resp.status_code != 200
            or info_data.get("code") != 0
            or not isinstance(info_data.get("bot"), dict)
        ):
            raise Problem(
                "FEISHU_BOT_UNAVAILABLE", "未能获取该应用的机器人信息，请确认已在飞书开放平台开启机器人能力"
            )
        bot = info_data["bot"]
        return {
            "app_id": app_id,
            "bot_name": bot.get("app_name") or app_id,
            "bot_open_id": bot.get("open_id"),
            "token": token,
        }

    async def list_bots(self) -> dict:
        status = await self.status()
        items = []
        if status["installed"] and status["configured"]:
            items.append(
                {
                    "id": "lark_cli",
                    "source": "lark_cli",
                    "name": status["bot"]["name"] or status["app_id"] or "默认机器人",
                    "app_id": status["app_id"],
                    "bot_name": status["bot"]["name"],
                    "bot_open_id": status["bot"]["open_id"],
                    "profile": status["profile"],
                    "verified": bool(status["bot"]["verified"]),
                }
            )
        for conn in await self.vault.list():
            if conn["kind"] == "feishu_bot":
                cfg = conn["config"]
                items.append(
                    {
                        "id": conn["id"],
                        "source": "feishu_bot",
                        "name": conn["name"],
                        "app_id": cfg.get("app_id"),
                        "bot_name": cfg.get("bot_name") or conn["name"],
                        "bot_open_id": cfg.get("bot_open_id"),
                        "verified": True,
                        "revision": conn["revision"],
                    }
                )
        return {"items": items}

    async def save_bot(self, name: str, app_id: str, app_secret: str) -> dict:
        app_id = app_id.strip()
        app_secret = app_secret.strip()
        if not app_id or not app_secret:
            raise Problem("CONNECTION_INCOMPLETE", "请填写飞书应用的 App ID 与 App Secret")
        info = await self.verify_app_bot(app_id, app_secret)
        existing = next(
            (
                c
                for c in await self.vault.list()
                if c["kind"] == "feishu_bot" and c["config"].get("app_id") == app_id
            ),
            None,
        )
        display = name.strip() or info["bot_name"]
        payload = ConnectionInput(
            name=display,
            kind="feishu_bot",
            config={
                "app_id": app_id,
                "app_secret": app_secret,
                "bot_name": info["bot_name"],
                "bot_open_id": info["bot_open_id"],
            },
            expected_revision=existing["revision"] if existing else None,
        )
        saved = await self.vault.save(payload, existing["id"] if existing else None)
        return {
            "id": saved["id"],
            "source": "feishu_bot",
            "name": saved["name"],
            "app_id": saved["config"].get("app_id"),
            "bot_name": saved["config"].get("bot_name") or saved["name"],
            "bot_open_id": saved["config"].get("bot_open_id"),
            "verified": True,
            "revision": saved["revision"],
        }

    async def list_bot_groups(
        self, bot_id: str = "lark_cli", identity: str = "bot", cursor: str = ""
    ) -> dict:
        if not bot_id or bot_id == "lark_cli":
            return await self.groups(identity, cursor)
        if len(cursor) > 4096:
            raise Problem("INVALID_FEISHU_QUERY", "群列表查询参数无效")
        bot = await self.vault.get(bot_id, reveal=True)
        if bot["kind"] != "feishu_bot":
            raise Problem("CONNECTION_KIND", "所选连接不是飞书机器人")
        info = await self.verify_app_bot(bot["config"]["app_id"], bot["config"]["app_secret"])
        params = {"page_size": "100"}
        if cursor:
            params["page_token"] = cursor
        try:
            resp = await self.network.request(
                "GET",
                "https://open.feishu.cn/open-apis/im/v1/chats",
                headers={"Authorization": "Bearer " + info["token"]},
                params=params,
            )
            body = resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise Problem(
                "FEISHU_PERMISSION_OR_CONNECTION", "读取该机器人群列表失败，请检查网络或权限"
            ) from exc
        if resp.status_code != 200 or body.get("code") != 0:
            raise Problem(
                "FEISHU_PERMISSION_OR_CONNECTION",
                "飞书拒绝了群列表请求，请确认该应用已开通 im:chat:readonly 或 im:chat 权限",
            )
        data = body.get("data", {})
        return {
            "items": [
                {"chat_id": row["chat_id"], "name": row.get("name") or row["chat_id"]}
                for row in data.get("items", [])
                if row.get("chat_id")
            ],
            "next_cursor": data.get("page_token") if data.get("has_more") else None,
            "identity": "bot",
            "app_id": info["app_id"],
            "bot_id": bot_id,
            "bot_name": info["bot_name"],
        }

    async def create_bot_target(self, chat_id: str, cursor: str = "", bot_id: str = "lark_cli") -> dict:
        if not bot_id or bot_id == "lark_cli":
            return await self.target(chat_id, cursor)
        bot = await self.vault.get(bot_id, reveal=True)
        if bot["kind"] != "feishu_bot":
            raise Problem("CONNECTION_KIND", "所选连接不是飞书机器人")
        groups = await self.list_bot_groups(bot_id, "bot", cursor)
        selected = next((row for row in groups["items"] if row["chat_id"] == chat_id), None)
        if not selected:
            raise Problem("BOT_NOT_IN_CHAT", "该群不在所选机器人的群列表中，请先将该机器人加入群再刷新")
        cfg = bot["config"]
        for existing in await self.vault.list():
            ec = existing["config"]
            if (
                existing["kind"] == "feishu_app"
                and ec.get("transport") == "open_api"
                and ec.get("app_id") == cfg["app_id"]
                and ec.get("chat_id") == chat_id
                and ec.get("bot_id") == bot_id
            ):
                return existing
        return await self.vault.save(
            ConnectionInput(
                name=selected["name"],
                kind="feishu_app",
                config={
                    "transport": "open_api",
                    "bot_id": bot_id,
                    "app_id": cfg["app_id"],
                    "app_secret": cfg["app_secret"],
                    "bot_open_id": cfg.get("bot_open_id"),
                    "bot_name": cfg.get("bot_name") or bot_id,
                    "chat_id": chat_id,
                    "chat_name": selected["name"],
                },
            )
        )

    async def members(self, target_id: str, revision: int | None = None, cursor: str = ""):
        if len(cursor) > 4096:
            raise Problem("INVALID_FEISHU_QUERY", "群成员分页参数无效")
        target = await self.vault.get(target_id, revision, reveal=True)
        if target["kind"] != "feishu_app":
            raise Problem("MENTION_TARGET_UNSUPPORTED", "请选择飞书应用机器人通知群以读取成员")
        cfg = target["config"]
        params = {"chat_id": cfg["chat_id"], "member_id_type": "open_id", "page_size": 100}
        if cursor:
            params["page_token"] = cursor
        if cfg.get("transport") == "lark_cli":
            status = await self.status(refresh=True, profile=cfg["cli_profile"])
            if (
                status["app_id"] != cfg["app_id"]
                or not status["bot"]["verified"]
                or cfg.get("bot_open_id")
                and status["bot"]["open_id"] != cfg["bot_open_id"]
            ):
                raise Problem("FEISHU_IDENTITY_CHANGED", "机器人身份已改变，请重新选择通知群")
            raw, code = await self.command(
                ["im", "chat.members", "get", "--as", "bot", "--params", json.dumps(params), "--json"],
                profile=cfg["cli_profile"],
            )
            if code != 0 or raw.get("ok") is False:
                raise Problem(
                    "FEISHU_MEMBERS_UNAVAILABLE",
                    "无法读取群成员，请检查机器人 im:chat.members:read 权限及群成员状态",
                )
            data = raw.get("data")
        else:
            info = await self.verify_app_bot(cfg["app_id"], cfg["app_secret"])
            params.pop("chat_id")
            try:
                resp = await self.network.request(
                    "GET",
                    "https://open.feishu.cn/open-apis/im/v1/chats/"
                    + quote(cfg["chat_id"], safe="")
                    + "/members",
                    headers={"Authorization": "Bearer " + info["token"]},
                    params=params,
                )
                raw = resp.json()
            except (httpx.HTTPError, ValueError) as exc:
                raise Problem("FEISHU_MEMBERS_UNAVAILABLE", "读取群成员失败，请稍后刷新") from exc
            if resp.status_code != 200 or not isinstance(raw, dict) or raw.get("code") != 0:
                raise Problem(
                    "FEISHU_MEMBERS_UNAVAILABLE", "飞书拒绝群成员查询，请检查机器人权限及群成员状态"
                )
            data = raw.get("data")
        if not isinstance(data, dict) or not isinstance(data.get("items") or [], list):
            raise Problem("FEISHU_MEMBERS_FORMAT", "飞书返回的群成员格式无效", 502)
        rows = data.get("items") or []
        if any(not isinstance(r, dict) for r in rows):
            raise Problem("FEISHU_MEMBERS_FORMAT", "飞书返回的群成员格式无效", 502)
        people = [
            {"open_id": r["member_id"], "name": str(r.get("name") or r["member_id"])[:200]}
            for r in rows
            if re.fullmatch(r"ou_[A-Za-z0-9_-]{1,100}", str(r.get("member_id", "")))
        ]
        return {
            "items": people,
            "next_cursor": data.get("page_token") if data.get("has_more") else None,
            "limited": bool(data.get("trigger_security_conf_limit")),
            "target_id": target_id,
            "target_revision": target["revision"],
            "app_id": cfg["app_id"],
            "chat_name": cfg.get("chat_name"),
        }

    async def start_login(self, owner):
        async with self.login_lock:
            now = time.monotonic()
            self.pending = {key: v for key, v in self.pending.items() if v["expires_at"] > now}
            if any(v["owner"] == owner for v in self.pending.values()):
                raise Problem("LOGIN_PENDING", "已有待完成授权，请先完成或取消后再重新扫码", 409)
            status = await self.status(refresh=True)
            if not status["configured"] or not status["profile"]:
                raise Problem(
                    "FEISHU_APP_NOT_CONFIGURED", "请先在后端机器运行 lark-cli config init 配置自己的应用"
                )
            if len(self.pending) >= 8:
                raise Problem("LOGIN_CAPACITY", "当前待完成授权较多，请稍后重试", 429)
            raw, code = await self.command(
                ["auth", "login", "--scope", "im:chat:read", "--no-wait", "--json"], profile=status["profile"]
            )
            data = self.data(raw, code)
            url = data.get("verification_url") or data.get("verification_uri_complete")
            device = data.get("device_code")
            if (
                not isinstance(url, str)
                or len(url) > 8192
                or not isinstance(device, str)
                or len(device) > 4096
            ):
                raise Problem("FEISHU_INVALID_LOGIN", "飞书未返回有效的授权信息")
            parts = urlsplit(url or "")
            if (
                not device
                or parts.scheme != "https"
                or not parts.hostname
                or parts.username
                or parts.password
                or not any(
                    parts.hostname == domain or parts.hostname.endswith("." + domain)
                    for domain in ["feishu.cn", "larksuite.com"]
                )
            ):
                raise Problem("FEISHU_INVALID_LOGIN", "飞书未返回可信的授权地址")
            # Generate QR from the exact opaque URL; never return device_code or tokens to the browser.
            executable = shutil.which(os.path.expanduser((await self.configuration())["binary"]))
            with tempfile.TemporaryDirectory(prefix="feishu-qr-", dir=self.settings.data_dir) as folder:
                proc = await asyncio.create_subprocess_exec(
                    executable,
                    "auth",
                    "qrcode",
                    url,
                    "--output",
                    "login.png",
                    cwd=folder,
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.DEVNULL,
                )
                try:
                    async with asyncio.timeout(10):
                        await proc.wait()
                except TimeoutError:
                    raise Problem("FEISHU_QR_FAILED", "二维码生成超时，请重新发起授权") from None
                finally:
                    if proc.returncode is None:
                        proc.kill()
                        await proc.wait()
                file = Path(folder) / "login.png"
                if proc.returncode or not file.is_file() or file.stat().st_size > 200000:
                    raise Problem("FEISHU_QR_FAILED", "二维码生成失败，请检查飞书 CLI")
                png = file.read_bytes()
                if not png.startswith(b"\x89PNG\r\n\x1a\n"):
                    raise Problem("FEISHU_QR_FAILED", "飞书 CLI 未返回二维码图片")
            session_id = new_id("login")
            seconds = max(1, min(int(data.get("expires_in", 300)), 600))
            self.pending[session_id] = {
                "owner": owner,
                "profile": status["profile"],
                "device": device,
                "expires_at": time.monotonic() + seconds,
                "lock": asyncio.Lock(),
            }
            return {
                "id": session_id,
                "verification_url": url,
                "expires_in": seconds,
                "qr_data_url": "data:image/png;base64," + base64.b64encode(png).decode(),
            }

    def login_session(self, session_id, owner):
        session = self.pending.get(session_id)
        if not session or session["owner"] != owner or session["expires_at"] <= time.monotonic():
            raise Problem("LOGIN_EXPIRED", "授权会话已过期或不属于当前登录，请重新扫码", 404)
        return session

    async def complete_login(self, session_id, owner):
        async with self.login_lock:
            return await self._complete_login(session_id, owner)

    async def _complete_login(self, session_id, owner):
        session = self.login_session(session_id, owner)
        if session["lock"].locked():
            raise Problem("LOGIN_CHECKING", "正在校验授权，请稍候", 409)
        async with session["lock"]:
            raw, code = await self.command(
                ["auth", "login", "--device-code", session["device"], "--json"],
                profile=session["profile"],
                timeout=20,
            )
            self.data(raw, code)
            status = await self.status(refresh=True, profile=session["profile"])
            if not status["user"]["verified"]:
                raise Problem("FEISHU_LOGIN_INCOMPLETE", "尚未检测到有效的个人授权，请完成扫码后再校验")
            self.pending.pop(session_id, None)
            self.cache = None
            return status

    async def send(self, config, payload, key):
        # A stored target pins its app/profile. A changed default must never switch the sender.
        status = await self.status(refresh=True, profile=config["cli_profile"])
        if (
            status["app_id"] != config["app_id"]
            or not status["bot"]["verified"]
            or (config.get("bot_open_id") and status["bot"]["open_id"] != config["bot_open_id"])
        ):
            return "failed", None, "飞书发送身份与已保存目标不一致，消息尚未发送，请重新选择机器人和群"
        from .delivery import card

        card_payload = card(payload)
        try:
            raw, code = await self.command(
                [
                    "im",
                    "+messages-send",
                    "--as",
                    "bot",
                    "--chat-id",
                    config["chat_id"],
                    "--msg-type",
                    "interactive",
                    "--content",
                    json.dumps(card_payload, ensure_ascii=False),
                    "--idempotency-key",
                    key[:40],
                    "--json",
                ],
                profile=config["cli_profile"],
                timeout=30,
            )
        except Problem:
            return "unknown", None, "未取得飞书发送回执，请核对群消息后再处理"
        data = raw.get("data", {})
        message_id = data.get("message_id") if isinstance(data, dict) else None
        if code == 0 and raw.get("ok") is not False and message_id:
            return (
                "sent",
                {
                    "message_id": message_id,
                    "bot_name": config.get("bot_name"),
                    "chat_name": config.get("chat_name"),
                },
                None,
            )
        error = raw.get("error", {})
        api_code = error.get("code") if isinstance(error, dict) else None
        if isinstance(api_code, int) and api_code > 0:
            msg = (
                "飞书明确拒绝了 CardKit 模板消息，请核对模板版本及发送应用在 CardKit 中的模板使用权限"
                if card_payload.get("type") == "template"
                else "飞书明确拒绝了消息，请检查机器人权限和群成员状态"
            )
            return "failed", {"code": api_code}, msg
        return "unknown", None, "未取得可信消息回执，请核对目标群是否收到"
