from __future__ import annotations

import asyncio
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path, PurePosixPath

import yaml

from .domain import Problem, SkillManifest, SkillPublish
from .store import Store, audit, dump, now_ms


def checked_path(name: str) -> PurePosixPath:
    p = PurePosixPath(name)
    if not name or p.is_absolute() or "\\" in name or any(s in {"", ".", ".."} for s in name.split("/")):
        raise Problem("INVALID_PACKAGE", "业务包文件名必须为安全的包内相对路径")
    return p


def package_hash(manifest: dict, files: dict) -> str:
    return hashlib.sha256(dump({"manifest": manifest, "files": files}).encode()).hexdigest()


class Catalog:
    def __init__(self, store: Store, root: Path):
        self.store, self.root = store, root

    async def publish(self, value: SkillPublish) -> dict:
        manifest = value.manifest.model_dump()
        instructions = value.instructions
        if not instructions.startswith("---\n"):
            metadata = {
                "name": manifest["name"],
                "description": manifest["description"] or manifest["display_name"],
            }
            instructions = (
                "---\n"
                + yaml.safe_dump(metadata, allow_unicode=True, sort_keys=False)
                + "---\n\n"
                + instructions
            )
        try:
            metadata = yaml.safe_load(instructions.split("---", 2)[1])
            if (
                not isinstance(metadata, dict)
                or metadata.get("name") != manifest["name"]
                or not isinstance(metadata.get("description"), str)
                or not metadata["description"].strip()
            ):
                raise ValueError("frontmatter")
        except (yaml.YAMLError, ValueError, IndexError):
            raise Problem(
                "INVALID_SKILL", "SKILL.md 需要有效的 name 和 description，且 name 与技能名称一致"
            ) from None
        files = {"SKILL.md": instructions}
        if len(value.files) > 50:
            raise Problem("INVALID_PACKAGE", "业务包最多包含 50 个文件")
        for name, content in value.files.items():
            checked_path(name)
            if name in {"SKILL.md", "skill.json"}:
                raise Problem("INVALID_PACKAGE", "SKILL.md 与 skill.json 由协议字段生成")
            files[name] = content
        if sum(len(v.encode()) for v in files.values()) > 512 * 1024:
            raise Problem("PACKAGE_TOO_LARGE", "业务包超过 512 KiB", 413)
        # Helpers are resources for the Agent to choose and invoke, never platform entrypoints.
        for filename, content in value.files.items():
            if filename.endswith(".py"):
                try:
                    compile(content, filename, "exec")
                except SyntaxError as e:
                    raise Problem("INVALID_PACKAGE", f"{filename} 第 {e.lineno} 行有语法错误") from None
        version = package_hash(manifest, files)
        versions = self.root / manifest["name"]
        version_root = versions / version
        folder = version_root / manifest["name"]

        def write_files():
            versions.mkdir(parents=True, exist_ok=True)
            if folder.exists():
                return
            temp = Path(tempfile.mkdtemp(prefix=".publish-", dir=versions))
            try:
                for name, content in {**files, "skill.json": dump(manifest)}.items():
                    target = temp / manifest["name"] / name
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text(content, encoding="utf-8")
                    target.chmod(0o444)
                os.rename(temp, version_root)
            finally:
                if temp.exists():
                    shutil.rmtree(temp)

        await asyncio.to_thread(write_files)

        def save(db):
            db.execute(
                "INSERT INTO skills VALUES(?,?) ON CONFLICT(name) DO UPDATE SET latest_version=excluded.latest_version",
                (manifest["name"], version),
            )
            db.execute(
                "INSERT OR IGNORE INTO skill_versions VALUES(?,?,?,?,?,?)",
                (manifest["name"], version, dump(manifest), instructions, str(folder), now_ms()),
            )
            audit(db, "skill.published", manifest["name"], {"version": version})

        await self.store.write(save)
        return await self.get(manifest["name"], version)

    async def list(self):
        rows = await self.store.read(
            lambda db: db.execute(
                "SELECT v.* FROM skills s JOIN skill_versions v ON v.skill_name=s.name "
                "AND v.version_id=s.latest_version ORDER BY s.name"
            ).fetchall()
        )
        return [
            {"name": r["skill_name"], "version": r["version_id"], "manifest": json.loads(r["manifest"])}
            for r in rows
        ]

    async def get(self, name: str, version: str = "latest", include_files=False):
        def fetch(db):
            resolved = version
            if resolved == "latest":
                latest = db.execute("SELECT latest_version FROM skills WHERE name=?", (name,)).fetchone()
                if not latest:
                    raise Problem("NOT_FOUND", "Skill 不存在", 404)
                resolved = latest[0]
            row = db.execute(
                "SELECT * FROM skill_versions WHERE skill_name=? AND version_id=?", (name, resolved)
            ).fetchone()
            if not row:
                raise Problem("NOT_FOUND", "Skill 版本不存在", 404)
            return dict(row)

        value = await self.store.read(fetch)
        value["manifest"] = json.loads(value["manifest"])
        if include_files:
            value["files"] = await asyncio.to_thread(self.files, value)
        return value

    def files(self, value: dict):
        folder = Path(value["package_path"])
        if not folder.is_relative_to(self.root) or folder.is_symlink():
            raise Problem("PACKAGE_CHANGED", "业务包目录无效")
        files = {}
        for item in folder.rglob("*"):
            if item.is_symlink():
                raise Problem("PACKAGE_CHANGED", "业务包不得包含符号链接")
            if item.is_file() and item.relative_to(folder) != Path("skill.json"):
                files[str(item.relative_to(folder))] = item.read_text(encoding="utf-8")
        actual_manifest = json.loads((folder / "skill.json").read_text())
        if (
            actual_manifest != value["manifest"]
            or package_hash(actual_manifest, files) != value["version_id"]
        ):
            raise Problem("PACKAGE_CHANGED", "业务包内容与发布版本不符")
        return {k: v for k, v in files.items() if k != "SKILL.md"}

    async def verify(self, value):
        await asyncio.to_thread(self.files, value)
        return SkillManifest.model_validate(value["manifest"])
