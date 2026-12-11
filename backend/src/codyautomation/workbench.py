"""Read-only configuration checks and explicit, disabled legacy-task imports."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import shutil
import socket
import sqlite3
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from .domain import Problem, TaskDefinition, next_due
from .store import audit, dump, now_ms


def instance_info(settings):
    return {
        "id": hashlib.sha256(str(settings.data_dir).encode()).hexdigest()[:10],
        "name": f"{socket.gethostname()}:{settings.port}",
        "data_directory": str(settings.data_dir),
        "build": os.environ.get("CODYAUTOMATION_BUILD_REVISION", "源码安装"),
    }


async def check_configuration(runtime, definition: TaskDefinition):
    value = await runtime.tasks.resolve(definition.model_copy(update={"enabled": False}))
    skill = await runtime.catalog.get(value["skill_name"])
    checks = [{"name": "Skill 版本", "ok": True, "detail": value["skill_version"][:8]}]
    warnings = []
    if skill["version_id"] != value["skill_version"]:
        warnings.append("当前任务固定了旧版 Skill；升级前请核对指令、参数及卡片字段变化。")
    engine = (
        await runtime.vault.get(value["engine_ref"]["id"], value["engine_ref"]["revision"])
        if value["engine_ref"]
        else None
    )
    config = engine["config"] if engine else {}
    if value["executor"] == "cody":
        ok = bool(value["model_ref"]) and importlib.util.find_spec("cody") is not None
        engine_detail = "Cody SDK · 模型 API" if value["model_ref"] else "尚未绑定模型 API"
    else:
        binary = (
            config.get("binary")
            or config.get("codex_binary")
            or {
                "codex": runtime.settings.codex_binary,
                "gemini": "gemini",
                "trae": "traecli",
                "custom": "",
            }[value["executor"]]
        )
        path = str(Path(binary).expanduser()) if binary else ""
        located = shutil.which(path) if path else None
        ok = located is not None
        engine_detail = located or path or "未配置程序路径"
    checks.append({"name": "运行引擎", "ok": ok, "detail": engine_detail})
    environment = (
        await runtime.vault.get(value["environment_ref"]["id"], value["environment_ref"]["revision"])
        if value["environment_ref"]
        else None
    )
    workdir = (
        Path(environment["config"]["workdir"]) if environment else runtime.settings.data_dir / "workspace"
    )
    checks.append(
        {"name": "工作区", "ok": workdir.is_dir() and os.access(workdir, os.R_OK), "detail": str(workdir)}
    )
    targets = []
    for action in value["actions"]:
        if action.get("target_id"):
            target = await runtime.vault.get(action["target_id"], action["target_revision"])
            c = target["config"]
            targets.append(
                {
                    "name": target["name"],
                    "revision": target["revision"],
                    "destination": f"{c.get('bot_name', '机器人')} → {c.get('chat_name', target['name'])}",
                }
            )
    checks.append(
        {
            "name": "结果通知",
            "ok": True,
            "detail": "；".join(t["destination"] for t in targets) or "仅保存报告",
        }
    )
    upcoming, cursor = [], now_ms()
    for _ in range(3):
        cursor = next_due(value["trigger"], cursor)
        if cursor is None:
            break
        upcoming.append(cursor)
    return {
        "checks": checks,
        "ready": all(c["ok"] for c in checks),
        "warnings": warnings,
        "next_occurrences": upcoming,
        "targets": targets,
        "note": "仅核对配置引用与本机路径；不调用模型、不执行任务、不发送通知。CLI 登录、额度及业务权限请通过预览核对。",
    }


@contextmanager
def legacy_database(raw: str):
    try:
        path = Path(raw).expanduser().resolve()
        if not path.is_file() or path.stat().st_size > 256 * 1024 * 1024:
            raise Problem("LEGACY_DATABASE", "请选择可读取的旧 Cody 自动化 SQLite 数据库（不超过 256 MB）")
    except (OSError, RuntimeError, ValueError) as exc:
        raise Problem("LEGACY_DATABASE", "无法读取旧数据库路径，请核对访问权限") from exc
    db = None
    try:
        db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=2)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.execute("PRAGMA trusted_schema=OFF")
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {"automations", "automation_runs", "automation_outbox"} <= tables:
            raise Problem("LEGACY_SCHEMA", "此文件不是兼容的旧 Cody 自动化数据库")
        yield db, path
    except (sqlite3.Error, OSError, ValueError) as exc:
        raise Problem("LEGACY_DATABASE", "无法只读解析旧数据库，请核对路径、格式与访问权限") from exc
    finally:
        if db is not None:
            db.close()


def legacy_key(path, legacy_id):
    return hashlib.sha256((str(path) + "\n" + legacy_id).encode()).hexdigest()


def legacy_definition(spec, skill_name):
    return TaskDefinition.model_validate(
        {
            "name": spec["name"],
            "skill_name": skill_name,
            "executor": "codex",
            "trigger": spec.get("trigger", {}),
            "inputs": spec.get("inputs", {}),
            "task_prompt": spec.get("description") or "请按该 Skill 完成本次任务，并给出有依据的结果。",
            "timeout_seconds": spec.get("timeout_seconds", 120),
            "enabled": False,
        }
    )


async def legacy_preview(runtime, raw: str):
    skills = {s["name"] for s in await runtime.catalog.list()}
    imported = await runtime.store.read(
        lambda db: {
            r["source_key"]: r["task_id"] for r in db.execute("SELECT source_key,task_id FROM legacy_imports")
        }
    )
    items = []
    with legacy_database(raw) as (db, path):
        for row in db.execute("SELECT id,spec FROM automations ORDER BY created_at DESC LIMIT 200"):
            try:
                spec = json.loads(row["spec"])
                if not isinstance(spec, dict):
                    raise ValueError("invalid legacy task")
                name = spec.get("skill", "")
                mapped = name
                definition = legacy_definition(spec, mapped)
                problem = None
                if mapped not in skills:
                    problem = "请先导入同名 Skill"
                else:
                    try:
                        await runtime.tasks.resolve(definition)
                    except Problem as exc:
                        problem = exc.message
                count = db.execute(
                    "SELECT count(*) FROM automation_runs WHERE automation_id=?", (row["id"],)
                ).fetchone()[0]
                items.append(
                    {
                        "legacy_id": row["id"],
                        "name": spec["name"],
                        "skill_name": mapped,
                        "trigger": spec.get("trigger"),
                        "was_enabled": bool(spec.get("enabled")),
                        "history_count": count,
                        "imported_task_id": imported.get(legacy_key(path, row["id"])),
                        "problem": problem,
                        "has_notifications": any(a.get("target_id") for a in spec.get("actions", [])),
                    }
                )
            except (ValueError, TypeError, KeyError):
                items.append({"legacy_id": row["id"], "name": row["id"], "problem": "旧任务定义无法转换"})
    return {
        "source_path": str(path),
        "items": items,
        "note": "导入后任务保持停用，旧库只读；旧脚本执行方式改为由所选 Agent 按 Skill 执行。通知目标需在新平台重新选择。历史最多保留最近 500 次，标注为旧版记录。",
    }


def read_legacy_history(db, path, legacy_id):
    rows = db.execute(
        "SELECT run_id,trigger_kind,created_at FROM automation_runs WHERE automation_id=? ORDER BY created_at DESC,run_id DESC LIMIT 500",
        (legacy_id,),
    ).fetchall()
    runtime_db = None
    candidate = path.parent / "runtime/run.sqlite3"
    try:
        if candidate.is_file():
            runtime_db = sqlite3.connect(candidate.as_uri() + "?mode=ro", uri=True, timeout=2)
            runtime_db.execute("PRAGMA query_only=ON")
        result = []
        for row in rows:
            saved = None
            if runtime_db:
                try:
                    saved = runtime_db.execute(
                        "SELECT status,run_json FROM runtime_runs WHERE run_id=?", (row["run_id"],)
                    ).fetchone()
                except sqlite3.Error:
                    pass
            deliveries = db.execute(
                "SELECT state,payload,receipt FROM automation_outbox WHERE run_id=? ORDER BY created_at",
                (row["run_id"],),
            ).fetchall()
            try:
                payload = json.loads(deliveries[0]["payload"]) if deliveries else {}
                payload = payload if isinstance(payload, dict) else {}
            except (ValueError, TypeError):
                payload = {}
            try:
                detail = json.loads(saved[1]) if saved else {}
                detail = detail if isinstance(detail, dict) else {}
            except (ValueError, TypeError):
                detail = {}
            finished = detail.get("completed_at")
            try:
                completed = datetime.fromisoformat(finished)
                finished_ms = int(completed.timestamp() * 1000) if completed.tzinfo else None
            except (ValueError, TypeError):
                finished_ms = None
            result.append(
                {
                    "id": row["run_id"],
                    "status": saved[0] if saved else "unknown",
                    "mode": "preview" if row["trigger_kind"] == "preview" else "execute",
                    "created_at": int(row["created_at"] * 1000),
                    "finished_at": finished_ms,
                    "origin": "legacy_cody",
                    "title": payload.get("title", "旧版运行记录"),
                    "body": str(payload.get("text", ""))[:200000],
                    "deliveries": [{"status": d["state"], "receipt": d["receipt"]} for d in deliveries],
                }
            )
        return result
    finally:
        if runtime_db:
            runtime_db.close()


async def import_legacy(
    runtime, raw: str, legacy_id: str, *, engine_ref=None, environment_ref=None, target_id=None
):
    preview = await legacy_preview(runtime, raw)
    selected = next((i for i in preview["items"] if i["legacy_id"] == legacy_id), None)
    if not selected or selected.get("problem"):
        raise Problem("LEGACY_TASK", (selected or {}).get("problem") or "未找到要导入的旧任务")
    if selected.get("imported_task_id"):
        return {"task": await runtime.tasks.get(selected["imported_task_id"]), "duplicate": True}
    with legacy_database(raw) as (db, path):
        row = db.execute("SELECT spec FROM automations WHERE id=?", (legacy_id,)).fetchone()
        if row is None:
            raise Problem("LEGACY_CHANGED", "旧任务已变化或被删除，请重新预览", 409)
        definition = legacy_definition(json.loads(row[0]), selected["skill_name"])
        update = {"engine_ref": engine_ref, "environment_ref": environment_ref}
        if target_id:
            target = await runtime.vault.get(target_id)
            if target["kind"] not in {"feishu_app", "feishu_webhook", "http"}:
                raise Problem("CONNECTION_KIND", "请选择结果通知目标")
            update["actions"] = [
                {"id": "report", "kind": "artifact"},
                {"id": "notify", "kind": target["kind"], "target_id": target_id},
            ]
        try:
            definition = TaskDefinition.model_validate({**definition.model_dump(), **update})
        except ValueError as exc:
            raise Problem("LEGACY_CONFIGURATION", "运行引擎或工作区配置无效，请重新选择") from exc
        value = await runtime.tasks.resolve(definition)
        history = json.loads(await runtime.vault.redact(dump(read_legacy_history(db, path, legacy_id))))
    source_key = legacy_key(path, legacy_id)
    task_id, stamp = "task_" + source_key[:32], now_ms()

    def save(db):
        existing = db.execute(
            "SELECT task_id FROM legacy_imports WHERE source_key=?", (source_key,)
        ).fetchone()
        if existing:
            return existing[0], True
        db.execute(
            "INSERT INTO automations(id,current_revision,schedule_epoch,enabled,next_due_ms,anchor_ms,created_at) VALUES(?,1,1,0,NULL,?,?)",
            (task_id, stamp, stamp),
        )
        db.execute("INSERT INTO automation_revisions VALUES(?,1,?,1)", (task_id, dump(value)))
        db.execute(
            "INSERT INTO legacy_imports VALUES(?,?,?,?,?,?,?)",
            (task_id, source_key, str(path), legacy_id, dump(history), len(history), stamp),
        )
        audit(
            db, "automation.legacy_imported", task_id, {"legacy_id": legacy_id, "history_count": len(history)}
        )
        return task_id, False

    saved, duplicate = await runtime.store.write(save)
    return {"task": await runtime.tasks.get(saved), "duplicate": duplicate}
