from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import shutil
import tempfile
from pathlib import Path, PurePosixPath

import yaml

from .domain import Problem, SkillManifest, SkillPublish
from .store import Store, audit, dump, now_ms

IGNORED_DIR_NAMES = {
    ".git",
    "__pycache__",
    "node_modules",
    ".venv",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
}
IGNORED_FILE_NAMES = {".DS_Store"}
MAX_PACKAGE_FILES = 50
MAX_PACKAGE_BYTES = 512 * 1024
MAX_INSPECT_READ_BYTES = 768 * 1024
MAX_CUSTOM_ROOTS = 20


def checked_path(name: str) -> PurePosixPath:
    p = PurePosixPath(name)
    if not name or p.is_absolute() or "\\" in name or any(s in {"", ".", ".."} for s in name.split("/")):
        raise Problem("INVALID_PACKAGE", "业务包文件名必须为安全的包内相对路径")
    return p


def package_hash(manifest: dict, files: dict) -> str:
    return hashlib.sha256(dump({"manifest": manifest, "files": files}).encode()).hexdigest()


def normalize_skill_slug(raw: str) -> str:
    """Normalize a folder name or frontmatter name into a valid SkillManifest slug."""
    slug = re.sub(r"[^a-z0-9-]+", "-", raw.strip().lower())
    slug = re.sub(r"-{2,}", "-", slug).strip("-")
    if not slug or not slug[0].isalpha():
        slug = "s-" + slug.lstrip("-")
    slug = slug[:64].rstrip("-")
    if len(slug) < 2:
        slug = (slug + "-skill")[:64].rstrip("-")
    return slug


def find_skill_md(folder: Path) -> Path | None:
    for name in ("SKILL.md", "skill.md"):
        candidate = folder / name
        if candidate.is_file() and not candidate.is_symlink():
            return candidate
    return None


def split_frontmatter(text: str) -> tuple[dict, str]:
    """Extract YAML frontmatter metadata and markdown body from SKILL.md."""
    normalized = text.replace("\r\n", "\n")
    if not normalized.startswith("---\n"):
        return {}, normalized
    end = normalized.find("\n---\n", 4)
    if end == -1:
        if normalized.endswith("\n---"):
            raw_yaml = normalized[4:-4]
            body = ""
        else:
            return {}, normalized
    else:
        raw_yaml = normalized[4:end]
        body = normalized[end + 5 :]
    try:
        meta = yaml.safe_load(raw_yaml)
    except yaml.YAMLError:
        return {}, normalized
    if not isinstance(meta, dict):
        return {}, normalized
    return dict(meta), body.lstrip("\n")


def build_instructions(body: str, metadata: dict, name: str, description: str) -> str:
    """Ensure SKILL.md starts with valid YAML frontmatter matching manifest name and description."""
    updated = dict(metadata)
    updated["name"] = name
    updated["description"] = description.strip() or name
    header = yaml.safe_dump(updated, allow_unicode=True, sort_keys=False).strip()
    clean_body = body.lstrip("\n") or f"## 说明\n请按 {name} 完成任务。"
    return f"---\n{header}\n---\n\n{clean_body}"


def first_summary_line(body: str) -> str:
    for line in body.splitlines():
        stripped = line.strip().lstrip("#").strip()
        if stripped:
            return stripped[:180]
    return ""


def default_local_skill_roots(
    workspaces: list[str] | str | None = None, extra_roots: list[str] | None = None
) -> list[Path]:
    """Return existing conventional and user-saved skill root directories on the backend host."""
    candidates = [
        Path("~/.agents/skills").expanduser(),
        Path("~/.codex/skills").expanduser(),
        Path("~/.claude/skills").expanduser(),
        Path("~/.gemini/antigravity/skills").expanduser(),
        Path("~/.aipaas/skills").expanduser(),
    ]
    for item in extra_roots or []:
        if item:
            candidates.append(Path(item).expanduser())
    ws_list = [workspaces] if isinstance(workspaces, str) else list(workspaces or [])
    for item in ws_list:
        if item:
            ws = Path(item).expanduser()
            candidates.extend([ws / "skills", ws])
    roots: list[Path] = []
    seen: set[str] = set()
    for path in candidates:
        if path.is_dir():
            resolved = str(path.resolve())
            if resolved not in seen:
                seen.add(resolved)
                roots.append(path)
    return roots


def validate_local_dir(raw_path: str) -> Path:
    if (
        not isinstance(raw_path, str)
        or not raw_path.strip()
        or len(raw_path) > 4096
        or any(ch in raw_path for ch in ("\x00", "\n", "\r"))
    ):
        raise Problem("INVALID_SKILL_PATH", "本机 Skill 目录路径无效")
    target = Path(raw_path.strip()).expanduser()
    if not target.exists():
        raise Problem("SKILL_PATH_NOT_FOUND", "指定的本机目录不存在")
    resolved = target.resolve()
    if not resolved.is_dir():
        raise Problem("INVALID_SKILL_PATH", "指定路径不是有效的目录")
    return resolved


def normalize_excludes(exclude_paths: list[str] | None) -> list[str]:
    result = []
    seen: set[str] = set()
    for item in exclude_paths or []:
        if not isinstance(item, str):
            continue
        clean = item.strip().lstrip("./")
        if clean and clean not in seen:
            seen.add(clean)
            result.append(clean)
    return sorted(result)


def is_excluded(rel: str, excludes: list[str]) -> bool:
    for ex in excludes:
        if ex.endswith("/"):
            if rel.startswith(ex):
                return True
        elif rel == ex or rel.startswith(ex + "/"):
            return True
    return False


class Catalog:
    def __init__(self, store: Store, root: Path):
        self.store, self.root = store, root

    async def get_custom_roots(self) -> list[str]:
        row = await self.store.read(
            lambda db: db.execute("SELECT value FROM settings WHERE key='local_skill_roots'").fetchone()
        )
        if not row:
            return []
        try:
            values = json.loads(row["value"])
            return [v for v in values if isinstance(v, str)] if isinstance(values, list) else []
        except ValueError:
            return []

    async def set_custom_roots(self, roots: list[str]) -> list[str]:
        if len(roots) > MAX_CUSTOM_ROOTS:
            raise Problem("INVALID_SKILL_PATH", f"常用扫描目录最多保存 {MAX_CUSTOM_ROOTS} 个")
        resolved_list: list[str] = []
        seen: set[str] = set()
        for raw in roots:
            if not isinstance(raw, str) or not raw.strip():
                continue
            resolved = str(validate_local_dir(raw))
            if resolved not in seen:
                seen.add(resolved)
                resolved_list.append(resolved)

        def save(db):
            db.execute(
                "INSERT INTO settings(key,value) VALUES('local_skill_roots',?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (dump(resolved_list),),
            )
            audit(db, "skill.local_roots_updated", "local_skill_roots", {"count": len(resolved_list)})

        await self.store.write(save)
        return resolved_list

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
        if len(value.files) > MAX_PACKAGE_FILES:
            raise Problem("INVALID_PACKAGE", "业务包最多包含 50 个文件")
        for name, content in value.files.items():
            checked_path(name)
            if name in {"SKILL.md", "skill.json"}:
                raise Problem("INVALID_PACKAGE", "SKILL.md 与 skill.json 由协议字段生成")
            files[name] = content
        if sum(len(v.encode()) for v in files.values()) > MAX_PACKAGE_BYTES:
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
                "SELECT v.*, src.source_path, src.exclude_json, src.synced_at "
                "FROM skills s JOIN skill_versions v ON v.skill_name=s.name AND v.version_id=s.latest_version "
                "LEFT JOIN skill_sources src ON src.skill_name=s.name ORDER BY s.name"
            ).fetchall()
        )
        items = []
        for r in rows:
            try:
                excludes = json.loads(r["exclude_json"] or "[]")
            except ValueError:
                excludes = []
            items.append(
                {
                    "name": r["skill_name"],
                    "version": r["version_id"],
                    "manifest": json.loads(r["manifest"]),
                    "source_path": r["source_path"],
                    "exclude_paths": excludes,
                    "synced_at": r["synced_at"],
                }
            )
        return items

    async def get(self, name: str, version: str = "latest", include_files=False):
        def fetch(db):
            resolved = version
            if resolved == "latest":
                latest = db.execute("SELECT latest_version FROM skills WHERE name=?", (name,)).fetchone()
                if not latest:
                    raise Problem("NOT_FOUND", "Skill 不存在", 404)
                resolved = latest[0]
            row = db.execute(
                "SELECT v.*, src.source_path, src.exclude_json, src.synced_at FROM skill_versions v "
                "LEFT JOIN skill_sources src ON src.skill_name=v.skill_name "
                "WHERE v.skill_name=? AND v.version_id=?",
                (name, resolved),
            ).fetchone()
            if not row:
                raise Problem("NOT_FOUND", "Skill 版本不存在", 404)
            return dict(row)

        value = await self.store.read(fetch)
        value["manifest"] = json.loads(value["manifest"])
        try:
            value["exclude_paths"] = json.loads(value.pop("exclude_json") or "[]")
        except ValueError:
            value["exclude_paths"] = []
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

    async def discover_local(
        self,
        custom_path: str | None = None,
        workspace: list[str] | str | None = None,
        include_hidden: bool = False,
        max_depth: int = 3,
    ) -> dict:
        extra_roots = [] if custom_path else await self.get_custom_roots()

        def scan():
            if custom_path:
                roots = [validate_local_dir(custom_path)]
            else:
                roots = default_local_skill_roots(workspace, extra_roots)

            candidates: list[tuple[Path, Path, str]] = []
            visited_dirs: set[str] = set()
            seen_skills: set[str] = set()

            def walk_root(root_dir: Path, current: Path, depth: int):
                try:
                    resolved = current.resolve()
                except OSError:
                    return
                key = str(resolved)
                if key in visited_dirs or not resolved.is_dir():
                    return
                visited_dirs.add(key)

                if find_skill_md(resolved):
                    if key not in seen_skills:
                        seen_skills.add(key)
                        try:
                            rel = current.relative_to(root_dir).as_posix()
                        except ValueError:
                            rel = resolved.name
                        candidates.append((resolved, root_dir, rel or "."))
                    return
                if depth >= max_depth:
                    return
                try:
                    entries = sorted(resolved.iterdir(), key=lambda p: p.name.lower())
                except OSError:
                    return
                for entry in entries:
                    if entry.name in IGNORED_DIR_NAMES:
                        continue
                    if not include_hidden and entry.name.startswith("."):
                        continue
                    try:
                        if entry.is_dir():
                            walk_root(root_dir, entry, depth + 1)
                    except OSError:
                        continue

            for r in roots:
                walk_root(r, r, 0)

            items = []
            for folder, root_dir, rel_dir in candidates:
                skill_md = find_skill_md(folder)
                if not skill_md:
                    continue
                try:
                    raw_text = skill_md.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    continue
                meta, body = split_frontmatter(raw_text)
                raw_name = str(meta.get("name") or folder.name).strip()
                slug = normalize_skill_slug(raw_name or folder.name)
                description = str(meta.get("description") or first_summary_line(body) or slug).strip()
                display_name = str(meta.get("display_name") or raw_name or slug).strip()[:80]
                if (folder / "skill.json").is_file():
                    try:
                        sj = json.loads((folder / "skill.json").read_text(encoding="utf-8"))
                        if isinstance(sj, dict):
                            display_name = str(sj.get("display_name") or display_name)[:80]
                            description = str(sj.get("description") or description)
                    except (OSError, ValueError):
                        pass
                items.append(
                    {
                        "folder_name": folder.name,
                        "root_dir": str(root_dir),
                        "relative_dir": rel_dir,
                        "source_path": str(folder),
                        "raw_name": raw_name,
                        "suggested_name": slug,
                        "display_name": display_name or slug,
                        "description": description[:1000],
                    }
                )
            return [str(r) for r in roots], items

        roots, items = await asyncio.to_thread(scan)
        existing_rows = await self.store.read(
            lambda db: db.execute(
                "SELECT s.name, s.latest_version, src.source_path, src.exclude_json FROM skills s "
                "LEFT JOIN skill_sources src ON src.skill_name=s.name"
            ).fetchall()
        )
        by_name = {r["name"]: dict(r) for r in existing_rows}
        by_source = {r["source_path"]: dict(r) for r in existing_rows if r["source_path"]}
        for item in items:
            matched = by_source.get(item["source_path"]) or by_name.get(item["suggested_name"])
            item["already_installed"] = bool(matched)
            item["installed_name"] = matched["name"] if matched else None
            item["existing_version"] = matched["latest_version"] if matched else None
            item["bound_source_path"] = matched["source_path"] if matched else None
            try:
                item["exclude_paths"] = json.loads((matched or {}).get("exclude_json") or "[]")
            except ValueError:
                item["exclude_paths"] = []
        return {"roots": roots, "custom_roots": extra_roots, "items": items}

    async def inspect_local(
        self, source_path: str, exclude_paths: list[str] | None = None
    ) -> dict:
        excludes = normalize_excludes(exclude_paths)

        def read_folder():
            root = validate_local_dir(source_path)
            skill_md = find_skill_md(root)
            if not skill_md:
                raise Problem("INVALID_SKILL", "目录中缺少有效的 SKILL.md 文件")
            try:
                raw_skill_md = skill_md.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                raise Problem("INVALID_SKILL", "SKILL.md 必须是 UTF-8 编码文本") from None

            meta, body = split_frontmatter(raw_skill_md)
            raw_name = str(meta.get("name") or root.name).strip()
            slug = normalize_skill_slug(raw_name or root.name)
            description = str(meta.get("description") or first_summary_line(body) or slug).strip()[:1000]
            display_name = str(meta.get("display_name") or raw_name or slug).strip()[:80]
            allowed_tools: list[str] = []
            input_schema: dict = {}
            defaults: dict = {}
            presentation = None

            skill_json = root / "skill.json"
            if skill_json.is_file() and not skill_json.is_symlink():
                try:
                    sj = json.loads(skill_json.read_text(encoding="utf-8"))
                    if isinstance(sj, dict):
                        if isinstance(sj.get("name"), str) and sj["name"].strip():
                            slug = normalize_skill_slug(sj["name"])
                        display_name = str(sj.get("display_name") or display_name)[:80]
                        description = str(sj.get("description") or description)[:1000]
                        if isinstance(sj.get("allowed_tools"), list):
                            allowed_tools = [t for t in sj["allowed_tools"] if isinstance(t, str)]
                        if isinstance(sj.get("input_schema"), dict):
                            input_schema = sj["input_schema"]
                        if isinstance(sj.get("defaults"), dict):
                            defaults = sj["defaults"]
                        if isinstance(sj.get("presentation"), dict):
                            presentation = sj["presentation"]
                except (OSError, ValueError):
                    pass

            instructions = build_instructions(body, meta, slug, description)
            files: dict[str, str] = {}
            all_files: list[dict] = []
            top_dir_stats: dict[str, dict] = {}
            skipped_files: list[dict[str, str]] = []
            warnings: list[str] = []
            total_bytes = len(instructions.encode("utf-8"))
            included_count = 0
            over_limit = False

            if len(instructions) > 65536:
                over_limit = True
                warnings.append("SKILL.md 超过 65536 字符上限")

            for current, dirnames, filenames in os.walk(root, followlinks=False):
                current_path = Path(current)
                kept_dirs = []
                for dname in sorted(dirnames):
                    dpath = current_path / dname
                    rel_dir = dpath.relative_to(root).as_posix()
                    if dname in IGNORED_DIR_NAMES:
                        continue
                    if dpath.is_symlink():
                        skipped_files.append({"path": rel_dir + "/", "reason": "目录符号链接已跳过"})
                        continue
                    kept_dirs.append(dname)
                dirnames[:] = kept_dirs

                for fname in sorted(filenames):
                    fpath = current_path / fname
                    rel = fpath.relative_to(root).as_posix()
                    if rel in {"SKILL.md", "skill.md", "skill.json"}:
                        continue
                    if fname in IGNORED_FILE_NAMES or fname.endswith(".pyc"):
                        continue
                    if fpath.is_symlink():
                        skipped_files.append({"path": rel, "reason": "符号链接已跳过"})
                        continue
                    try:
                        checked_path(rel)
                    except Problem:
                        skipped_files.append({"path": rel, "reason": "路径不符合规范已跳过"})
                        continue
                    try:
                        content = fpath.read_bytes().decode("utf-8")
                    except (OSError, UnicodeDecodeError):
                        skipped_files.append({"path": rel, "reason": "非 UTF-8 二进制文件已跳过"})
                        continue

                    size = len(content.encode("utf-8"))
                    excluded = is_excluded(rel, excludes)
                    if len(all_files) < 300:
                        all_files.append({"path": rel, "bytes": size, "excluded": excluded})
                    top_key = rel.split("/")[0] + "/" if "/" in rel else ""
                    if top_key:
                        entry = top_dir_stats.setdefault(
                            top_key,
                            {"dir": top_key, "file_count": 0, "total_bytes": 0, "excluded": False},
                        )
                        entry["file_count"] += 1
                        entry["total_bytes"] += size
                        if is_excluded(top_key + "__probe__", excludes):
                            entry["excluded"] = True

                    if excluded:
                        continue

                    included_count += 1
                    if included_count > MAX_PACKAGE_FILES or total_bytes + size > MAX_PACKAGE_BYTES:
                        over_limit = True
                    if total_bytes + size > MAX_INSPECT_READ_BYTES:
                        skipped_files.append({"path": rel, "reason": "超出预览读取总大小上限已跳过"})
                        continue
                    if fname.endswith(".py"):
                        try:
                            compile(content, rel, "exec")
                        except SyntaxError as e:
                            warnings.append(f"{rel} 第 {e.lineno} 行有 Python 语法错误")
                    files[rel] = content
                    total_bytes += size

            if included_count > MAX_PACKAGE_FILES:
                over_limit = True
                warnings.append(f"已选附加文件共 {included_count} 个，超过 {MAX_PACKAGE_FILES} 个上限，请在下方取消勾选无关目录或文件")
            if total_bytes > MAX_PACKAGE_BYTES:
                over_limit = True
                warnings.append(
                    f"已选 Skill 文本总计 {total_bytes // 1024} KiB，超过 {MAX_PACKAGE_BYTES // 1024} KiB 上限，请在下方取消勾选无关目录或文件"
                )
            if raw_name and slug != raw_name:
                warnings.append(f"原始名称「{raw_name}」已自动归一化为平台 ID「{slug}」")

            return {
                "source_path": str(root),
                "manifest": {
                    "schema_version": 1,
                    "name": slug,
                    "display_name": display_name or slug,
                    "description": description,
                    "executor": "cody",
                    "input_schema": input_schema,
                    "defaults": defaults,
                    "presentation": presentation,
                    "allowed_tools": allowed_tools,
                },
                "instructions": instructions,
                "files": files,
                "all_files": all_files,
                "top_dirs": sorted(top_dir_stats.values(), key=lambda x: x["total_bytes"], reverse=True),
                "exclude_paths": excludes,
                "skipped_files": skipped_files,
                "warnings": warnings,
                "over_limit": over_limit,
                "file_count": included_count,
                "total_bytes": total_bytes,
            }

        return await asyncio.to_thread(read_folder)

    async def import_local(
        self,
        source_path: str,
        *,
        name: str | None = None,
        display_name: str | None = None,
        description: str | None = None,
        allowed_tools: list[str] | None = None,
        exclude_paths: list[str] | None = None,
    ) -> dict:
        info = await self.inspect_local(source_path, exclude_paths=exclude_paths)
        if info["over_limit"]:
            raise Problem(
                "PACKAGE_TOO_LARGE",
                "本机 Skill 目录文本超过平台限制（最多 50 个附加文件且总计不超过 512 KiB），请勾选排除无关目录或文件后重试",
                413,
            )
        manifest = dict(info["manifest"])
        if name is not None and name.strip():
            manifest["name"] = name.strip()
        if display_name is not None and display_name.strip():
            manifest["display_name"] = display_name.strip()
        if description is not None and description.strip():
            manifest["description"] = description.strip()
        if allowed_tools is not None:
            manifest["allowed_tools"] = allowed_tools

        meta, body = split_frontmatter(info["instructions"])
        instructions = build_instructions(body, meta, manifest["name"], manifest["description"])
        payload = SkillPublish.model_validate(
            {
                "manifest": manifest,
                "instructions": instructions,
                "files": info["files"],
            }
        )
        published = await self.publish(payload)
        stamp = now_ms()
        excludes_json = dump(info["exclude_paths"])

        def bind_source(db):
            db.execute(
                "INSERT INTO skill_sources(skill_name, source_path, exclude_json, synced_at) VALUES(?,?,?,?) "
                "ON CONFLICT(skill_name) DO UPDATE SET source_path=excluded.source_path, exclude_json=excluded.exclude_json, synced_at=excluded.synced_at",
                (manifest["name"], info["source_path"], excludes_json, stamp),
            )
            audit(
                db,
                "skill.imported_local",
                manifest["name"],
                {
                    "source_path": info["source_path"],
                    "version": published["version_id"],
                    "excluded": len(info["exclude_paths"]),
                },
            )

        await self.store.write(bind_source)
        result = await self.get(manifest["name"], published["version_id"], include_files=True)
        result["skipped_files"] = info["skipped_files"]
        result["warnings"] = info["warnings"]
        return result

    async def sync_local(self, name: str) -> dict:
        row = await self.store.read(
            lambda db: db.execute(
                "SELECT source_path, exclude_json FROM skill_sources WHERE skill_name=?", (name,)
            ).fetchone()
        )
        if not row:
            raise Problem("SKILL_SOURCE_NOT_FOUND", "该 Skill 未绑定本机目录，无法同步", 404)
        existing = await self.get(name, "latest")
        has_manifest = (Path(row["source_path"]) / "skill.json").is_file()
        try:
            excludes = json.loads(row["exclude_json"] or "[]")
        except ValueError:
            excludes = []
        return await self.import_local(
            row["source_path"],
            name=name,
            allowed_tools=None if has_manifest else existing["manifest"].get("allowed_tools"),
            exclude_paths=excludes,
        )
