from __future__ import annotations

import hashlib
import importlib.util
import json

from .catalog import Catalog
from .config import Settings
from .domain import Problem, RunRequest, SkillManifest, SkillResult, TaskDefinition, next_due, validate_inputs
from .security import Vault, digest
from .store import Store, audit, dump, event, new_id, now_ms


def task_row(db, task_id: str) -> dict:
    row = db.execute(
        "SELECT a.*,r.definition_json,r.state_epoch FROM automations a "
        "JOIN automation_revisions r ON r.automation_id=a.id AND r.revision=a.current_revision "
        "WHERE a.id=? AND a.deleted_at IS NULL",
        (task_id,),
    ).fetchone()
    if not row:
        raise Problem("NOT_FOUND", "自动化任务不存在", 404)
    return dict(row)


def task_view(row: dict) -> dict:
    value = {k: v for k, v in row.items() if k not in {"definition_json", "webhook_hash"}}
    value["definition"] = json.loads(row["definition_json"])
    value["enabled"] = bool(row["enabled"])
    value["webhook_configured"] = bool(row.get("webhook_hash"))
    return value


class Automations:
    def __init__(self, store: Store, catalog: Catalog, vault: Vault, settings: Settings):
        self.store, self.catalog, self.vault, self.settings = store, catalog, vault, settings

    async def resolve(self, definition: TaskDefinition) -> dict:
        value = definition.model_dump()
        skill = await self.catalog.get(value["skill_name"], value["skill_version"])
        manifest = SkillManifest.model_validate(skill["manifest"])
        value.update(
            skill_version=skill["version_id"],
            inputs=validate_inputs(manifest, value["inputs"]),
        )
        if value["engine_ref"]:
            ref = value["engine_ref"]
            engine = await self.vault.get(ref["id"], ref["revision"])
            if engine["kind"] != "engine" or engine["config"].get("backend", "codex") not in {
                "codex",
                "gemini",
                "trae",
                "custom",
            }:
                raise Problem("CONNECTION_KIND", "运行引擎引用的配置类型不正确")
            ref["revision"] = engine["revision"]
            value["executor"] = engine["config"].get("backend", "codex")
        if value["executor"] != "cody":
            value["model_ref"] = None
        if value["enabled"] and value["executor"] == "cody":
            if not importlib.util.find_spec("cody"):
                raise Problem("EXECUTOR_UNAVAILABLE", "尚未安装 AI 执行器，请安装项目的 ai 扩展", 503)
            if not value["model_ref"]:
                raise Problem("MODEL_NOT_CONFIGURED", "请先在连接中配置模型并绑定到任务")
        if value["executor"] == "custom" and not value["engine_ref"]:
            raise Problem("ENGINE_NOT_CONFIGURED", "自定义 Agent 需要选择已配置的运行引擎")
        if value["environment_ref"]:
            ref = value["environment_ref"]
            environment = await self.vault.get(ref["id"], ref["revision"])
            if environment["kind"] != "environment":
                raise Problem("CONNECTION_KIND", "运行环境引用的连接类型不正确")
            ref["revision"] = environment["revision"]
        if value["model_ref"]:
            ref = value["model_ref"]
            model = await self.vault.get(ref["id"], ref["revision"])
            if model["kind"] != "model":
                raise Problem("CONNECTION_KIND", "模型引用的连接类型不正确")
            ref["revision"] = model["revision"]
        for action in value["actions"]:
            if action["kind"] != "artifact":
                target = await self.vault.get(action["target_id"], action["target_revision"])
                if target["kind"] != action["kind"]:
                    raise Problem("CONNECTION_KIND", "动作与发送目标类型不一致")
                action["target_revision"] = target["revision"]
            if action.get("card_mode") == "design":
                from .cards import Cards

                ref = action["card_design_ref"]
                design = await Cards(self.store, self.catalog, self.vault).get(ref["id"], ref["revision"])
                if design["skill_name"] != value["skill_name"]:
                    raise Problem("CARD_SKILL_MISMATCH", "卡片样式不属于当前 Skill，请重新选择")
                ref["revision"] = design["revision"]
            if action.get("card_mode") == "template":
                from .cards import Cards

                tref = action["card_template_ref"]
                tmpl = await Cards(self.store, self.catalog, self.vault).get_template(
                    tref["id"], tref["revision"]
                )
                if tmpl["skill_name"] != value["skill_name"]:
                    raise Problem("CARD_SKILL_MISMATCH", "CardKit 模板绑定不属于当前 Skill，请重新选择")
                tref["revision"] = tmpl["revision"]

        return value

    async def save(self, definition: TaskDefinition, task_id: str | None = None, expected: int | None = None):
        value = await self.resolve(definition)
        task_id = task_id or new_id("task")

        def save(db):
            current = db.execute("SELECT 1 FROM automations WHERE id=?", (task_id,)).fetchone()
            old = task_row(db, task_id) if current else None
            if old and old["current_revision"] != expected:
                raise Problem("REVISION_CONFLICT", "任务已更新，请刷新后再保存", 409)
            previous = json.loads(old["definition_json"]) if old else None
            revision = old["current_revision"] + 1 if old else 1
            semantics = (
                "skill_name",
                "skill_version",
                "inputs",
                "task_prompt",
                "environment_ref",
                "engine_ref",
                "executor",
                "codex_sandbox",
            )
            changed_state = old and any(
                previous.get(k, "read-only" if k == "codex_sandbox" else None) != value[k] for k in semantics
            )
            state_epoch = (old["state_epoch"] + bool(changed_state)) if old else 1
            schedule_changed = old and previous["trigger"] != value["trigger"]
            schedule_epoch = old["schedule_epoch"] + bool(schedule_changed) if old else 1
            stamp = now_ms()
            anchor = stamp if not old or schedule_changed else old["anchor_ms"]
            due = next_due(value["trigger"], stamp, anchor) if value["enabled"] else None
            if old and not schedule_changed and old["enabled"] and value["enabled"]:
                due = old["next_due_ms"]
            if not old:
                db.execute(
                    "INSERT INTO automations(id,current_revision,schedule_epoch,enabled,next_due_ms,anchor_ms,created_at) "
                    "VALUES(?,?,?,?,?,?,?)",
                    (task_id, revision, schedule_epoch, value["enabled"], due, anchor, stamp),
                )
            else:
                db.execute(
                    "UPDATE automations SET current_revision=?,schedule_epoch=?,enabled=?,next_due_ms=?,anchor_ms=? WHERE id=?",
                    (revision, schedule_epoch, value["enabled"], due, anchor, task_id),
                )
                if not value["enabled"]:
                    queued = db.execute(
                        "SELECT id FROM runs WHERE automation_id=? AND status='queued'", (task_id,)
                    ).fetchall()
                    for row in queued:
                        db.execute(
                            "UPDATE runs SET status='cancelled',finished_at=? WHERE id=?", (stamp, row[0])
                        )
                        event(db, row[0], "cancelled", {"reason": "task_disabled"})
                        db.execute(
                            "UPDATE automations SET active_run_id=NULL WHERE id=? AND active_run_id=?",
                            (task_id, row[0]),
                        )
            db.execute(
                "INSERT INTO automation_revisions VALUES(?,?,?,?)",
                (task_id, revision, dump(value), state_epoch),
            )
            audit(db, "automation.saved", task_id, {"revision": revision, "state_reset": bool(changed_state)})

        await self.store.write(save)
        return await self.get(task_id)

    async def get(self, task_id):
        return task_view(await self.store.read(lambda db: task_row(db, task_id)))

    async def list(self):
        def fetch(db):
            ids = [
                r[0]
                for r in db.execute(
                    "SELECT id FROM automations WHERE deleted_at IS NULL ORDER BY created_at DESC"
                )
            ]
            return [task_view(task_row(db, task_id)) for task_id in ids]

        return await self.store.read(fetch)

    async def delete(self, task_id):
        def remove(db):
            row = task_row(db, task_id)
            if row["active_run_id"]:
                raise Problem("RUN_ACTIVE", "请先结束当前运行再删除任务", 409)
            db.execute(
                "UPDATE automations SET deleted_at=?,enabled=0,next_due_ms=NULL WHERE id=?",
                (now_ms(), task_id),
            )
            audit(db, "automation.deleted", task_id)

        await self.store.write(remove)

    async def admit(self, task_id: str, request: RunRequest, key: str, origin="manual", due_ms=None):
        if not key or len(key) > 200:
            raise Problem("IDEMPOTENCY_KEY_REQUIRED", "请提供 1 至 200 字符的 Idempotency-Key")
        stamp = now_ms()
        trigger_key = digest(task_id + ":" + origin + ":" + key)
        request_digest = digest(request.model_dump_json())

        def admit(db):
            duplicate = db.execute(
                "SELECT id,status,request_digest FROM runs WHERE trigger_key=?", (trigger_key,)
            ).fetchone()
            if duplicate:
                if duplicate["request_digest"] != request_digest:
                    raise Problem("IDEMPOTENCY_MISMATCH", "同一幂等键对应的请求内容发生了变化", 409)
                return {"run_id": duplicate["id"], "status": duplicate["status"], "duplicate": True}
            paused = db.execute("SELECT value FROM settings WHERE key='maintenance_paused'").fetchone()
            if paused and paused[0] == "true":
                raise Problem("MAINTENANCE_PAUSED", "服务正在恢复核查，暂不接纳新运行", 503)
            row = task_row(db, task_id)
            value = json.loads(row["definition_json"])
            if value["executor"] == "cody" and not value["model_ref"]:
                raise Problem("MODEL_NOT_CONFIGURED", "请先配置模型 API Key 并为任务选择模型", 409)
            if origin != "manual" and not row["enabled"]:
                raise Problem("TASK_DISABLED", "任务未启用", 409)
            if due_ms is not None and row["next_due_ms"] != due_ms:
                return None
            from .cards import freeze_card_specs

            freeze_card_specs(db, value)
            following = next_due(value["trigger"], stamp, row["anchor_ms"])
            if row["active_run_id"]:
                if origin == "schedule":
                    db.execute("UPDATE automations SET next_due_ms=? WHERE id=?", (following, task_id))
                    audit(db, "schedule.skipped_busy", task_id)
                    return None
                raise Problem("RUN_ACTIVE", "该任务已有排队或执行中的运行", 409)
            count = db.execute("SELECT COUNT(*) FROM runs WHERE status='queued'").fetchone()[0]
            if count >= self.settings.queue_limit:
                raise Problem("QUEUE_FULL", "运行队列已满，请稍后重试", 429)
            state = db.execute(
                "SELECT state_json FROM automation_states WHERE automation_id=? AND state_epoch=?",
                (task_id, row["state_epoch"]),
            ).fetchone()
            run_id = new_id("run")
            context = {
                "schema_version": 1,
                "run_id": run_id,
                "mode": request.mode,
                "inputs": value["inputs"],
                "event": request.event,
                "state": json.loads(state[0]) if state else {},
                "task_prompt": value["task_prompt"],
                "trigger": {"kind": origin, "time_ms": due_ms or stamp},
            }
            db.execute(
                "INSERT INTO runs(id,automation_id,revision,skill_version,state_epoch,mode,status,trigger_key,"
                "request_digest,context_json,definition_json,created_at) VALUES(?,?,?,?,?,?,'queued',?,?,?,?,?)",
                (
                    run_id,
                    task_id,
                    row["current_revision"],
                    value["skill_version"],
                    row["state_epoch"],
                    request.mode,
                    trigger_key,
                    request_digest,
                    dump(context),
                    dump(value),
                    stamp,
                ),
            )
            db.execute("UPDATE automations SET active_run_id=? WHERE id=?", (run_id, task_id))
            if origin == "schedule":
                db.execute("UPDATE automations SET next_due_ms=? WHERE id=?", (following, task_id))
            event(db, run_id, "queued", {"mode": request.mode, "trigger": origin})
            return {"run_id": run_id, "status": "queued", "duplicate": False}

        return await self.store.write(admit)

    async def tick(self, stamp: int | None = None):
        stamp = now_ms() if stamp is None else stamp
        rows = await self.store.read(
            lambda db: db.execute(
                "SELECT id,schedule_epoch,next_due_ms FROM automations WHERE enabled=1 AND deleted_at IS NULL "
                "AND next_due_ms<=? ORDER BY next_due_ms LIMIT 50",
                (stamp,),
            ).fetchall()
        )
        for row in rows:
            try:
                await self.admit(
                    row["id"],
                    RunRequest(mode="execute"),
                    f"{row['schedule_epoch']}:{row['next_due_ms']}",
                    "schedule",
                    row["next_due_ms"],
                )
            except Problem as e:
                if e.code in {"QUEUE_FULL", "MAINTENANCE_PAUSED"}:
                    break
                raise

    async def claim(self):
        def claim(db):
            paused = db.execute("SELECT value FROM settings WHERE key='maintenance_paused'").fetchone()
            if paused and paused[0] == "true":
                return None
            row = db.execute(
                "SELECT * FROM runs WHERE status='queued' ORDER BY created_at,id LIMIT 1"
            ).fetchone()
            if not row:
                return None
            token = new_id("exec")
            db.execute(
                "UPDATE runs SET status='running',execution_token=?,started_at=? WHERE id=? AND status='queued'",
                (token, now_ms(), row["id"]),
            )
            event(db, row["id"], "running")
            return {**dict(row), "execution_token": token, "status": "running"}

        return await self.store.write(claim)

    async def cancel(self, run_id):
        def cancel(db):
            row = db.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise Problem("NOT_FOUND", "运行不存在", 404)
            if row[0] not in {"queued", "running", "cancelling"}:
                raise Problem("RUN_FINISHED", "运行已经结束", 409)
            status = "cancelled" if row[0] == "queued" else "cancelling"
            db.execute(
                "UPDATE runs SET status=?,finished_at=? WHERE id=?",
                (status, now_ms() if status == "cancelled" else None, run_id),
            )
            if status == "cancelled":
                db.execute("UPDATE automations SET active_run_id=NULL WHERE active_run_id=?", (run_id,))
            event(db, run_id, status)
            audit(db, "run.cancel_requested", run_id)
            return {"status": status}

        return await self.store.write(cancel)

    async def fail(self, run, code: str, message: str):
        def fail(db):
            current = db.execute(
                "SELECT status,execution_token FROM runs WHERE id=?", (run["id"],)
            ).fetchone()
            if current["execution_token"] != run["execution_token"] or current["status"] not in {
                "running",
                "cancelling",
            }:
                return
            status = "cancelled" if current["status"] == "cancelling" or code == "CANCELLED" else "failed"
            error = dump({"code": code, "message": message})
            db.execute(
                "UPDATE runs SET status=?,error=?,finished_at=?,pid=NULL,pid_start=NULL WHERE id=?",
                (status, error, now_ms(), run["id"]),
            )
            db.execute("UPDATE automations SET active_run_id=NULL WHERE active_run_id=?", (run["id"],))
            event(db, run["id"], status, {"code": code, "message": message})

        await self.store.write(fail)

    async def complete(self, run: dict, context: dict, result: SkillResult):
        cleaned = await self.vault.redact(result.model_dump_json())
        result = SkillResult.model_validate_json(cleaned)
        value = json.loads(run["definition_json"])

        from .cards import auto_spec, render, render_template

        skill = await self.catalog.get(value["skill_name"], value["skill_version"])
        automatic, source, _ = auto_spec(result.model_dump(), skill["manifest"])
        default_spec = value.get("_default_card_spec") or automatic.model_dump()
        previews = {}
        for action in value["actions"]:
            if (
                action["kind"] not in {"artifact", "feishu_app", "feishu_webhook"}
                or action.get("card_mode") == "text"
            ):
                continue
            if action.get("card_mode") == "template":
                tspec = action.get("_card_template_spec")
                try:
                    if not tspec:
                        raise Problem("CARD_TEMPLATE_UNAVAILABLE", "CardKit 模板版本不可用")
                    previews[action["id"]] = {
                        **render_template(
                            tspec,
                            result.model_dump(),
                            run_id=run["id"],
                            task_name=value["name"],
                            status="completed",
                            strict=True,
                        ),
                        "source": "cardkit_template",
                    }
                except Problem as error:
                    previews[action["id"]] = {"error": {"code": error.code, "message": error.message}}
                continue
            spec = action.get("_card_spec") or default_spec
            try:
                previews[action["id"]] = {
                    **render(
                        spec,
                        result.model_dump(),
                        run_id=run["id"],
                        task_name=value["name"],
                        status="completed",
                    ),
                    "source": "saved"
                    if action.get("_card_spec") or value.get("_default_card_spec")
                    else source,
                }
            except Problem as error:
                previews[action["id"]] = {"error": {"code": error.code, "message": error.message}}
        context["card_previews"] = previews

        def complete(db):
            current = db.execute(
                "SELECT status,execution_token FROM runs WHERE id=?", (run["id"],)
            ).fetchone()
            if current["status"] != "running" or current["execution_token"] != run["execution_token"]:
                raise Problem("STALE_EXECUTION", "运行已取消或结束，拒绝迟到结果", 409)
            stamp = now_ms()
            preview = run["mode"] == "preview"
            if not preview and result.state is not None:
                db.execute(
                    "INSERT INTO automation_states VALUES(?,?,?,?) ON CONFLICT(automation_id,state_epoch) "
                    "DO UPDATE SET state_json=excluded.state_json,updated_at=excluded.updated_at",
                    (run["automation_id"], run["state_epoch"], dump(result.state), stamp),
                )
            for action in value["actions"]:
                if action["kind"] == "artifact":
                    artifact_id = new_id("artifact")
                    db.execute(
                        "INSERT INTO artifacts VALUES(?,?,?,?,?,?)",
                        (
                            artifact_id,
                            run["id"],
                            "report.md",
                            "text/markdown; charset=utf-8",
                            "# " + result.title + "\n\n" + result.body,
                            stamp,
                        ),
                    )
                    continue
                if preview:
                    continue
                events = [
                    e.model_dump()
                    for e in result.events
                    if not action["event_types"] or e.type in action["event_types"]
                ]
                fresh_events = [
                    e
                    for e in events
                    if not db.execute(
                        "SELECT 1 FROM event_consumptions WHERE automation_id=? AND state_epoch=? AND action_id=? AND target_id=? AND event_id=?",
                        (
                            run["automation_id"],
                            run["state_epoch"],
                            action["id"],
                            action["target_id"],
                            e["id"],
                        ),
                    ).fetchone()
                ]
                if action["when"] == "on_event" and not fresh_events:
                    continue
                body = action["template"]
                for key, content in {
                    "title": result.title,
                    "body": result.body,
                    "run_id": run["id"],
                    "source_time": str(result.data.get("source_time", "Skill 未提供")),
                }.items():
                    body = body.replace("{{" + key + "}}", content)
                delivery_id = new_id("delivery")
                payload = {
                    "kind": action["kind"],
                    "task_name": value["name"],
                    "status": "completed",
                    "title": result.title,
                    "body": body,
                    "data": result.data,
                    "events": fresh_events,
                    "warnings": result.warnings,
                    "run_id": run["id"],
                }
                if action["id"] in previews:
                    card_preview = previews[action["id"]]
                    if card_preview.get("error"):
                        payload["card_error"] = card_preview["error"]
                    else:
                        payload["feishu_card"] = card_preview["feishu_card"]
                key = hashlib.sha256((run["id"] + ":" + action["id"]).encode()).hexdigest()
                db.execute(
                    "INSERT INTO outbox(id,run_id,action_id,target_id,target_revision,payload,idempotency_key,status,next_due_ms,created_at) "
                    "VALUES(?,?,?,?,?,?,?,'pending',?,?)",
                    (
                        delivery_id,
                        run["id"],
                        action["id"],
                        action["target_id"],
                        action["target_revision"],
                        dump(payload),
                        key,
                        stamp,
                        stamp,
                    ),
                )
                for e in fresh_events:
                    db.execute(
                        "INSERT INTO event_consumptions VALUES(?,?,?,?,?,?)",
                        (
                            run["automation_id"],
                            run["state_epoch"],
                            action["id"],
                            action["target_id"],
                            e["id"],
                            delivery_id,
                        ),
                    )
            db.execute(
                "UPDATE runs SET status='completed',context_json=?,result_json=?,finished_at=?,pid=NULL,pid_start=NULL WHERE id=?",
                (dump(context), result.model_dump_json(), stamp, run["id"]),
            )
            db.execute("UPDATE automations SET active_run_id=NULL WHERE active_run_id=?", (run["id"],))
            event(db, run["id"], "completed", {"preview": preview, "warnings": result.warnings})

        await self.store.write(complete)

    async def get_run(self, run_id):
        def fetch(db):
            row = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if not row:
                raise Problem("NOT_FOUND", "运行不存在", 404)
            value = {
                k: v
                for k, v in dict(row).items()
                if k not in {"execution_token", "request_digest", "pid", "pid_start"}
            }
            for key in ("context_json", "definition_json", "result_json", "error"):
                value[key.removesuffix("_json")] = (
                    json.loads(value.pop(key)) if value[key] else value.pop(key)
                )
            value["artifacts"] = [
                dict(a)
                for a in db.execute("SELECT id,name,mime_type FROM artifacts WHERE run_id=?", (run_id,))
            ]
            value["deliveries"] = [
                dict(d)
                for d in db.execute(
                    "SELECT id,target_id,target_revision,status,attempts,receipt,error FROM outbox WHERE run_id=?",
                    (run_id,),
                )
            ]
            return value

        value = await self.store.read(fetch)
        value["notification_targets"] = []
        for action in value["definition"]["actions"]:
            if not action.get("target_id"):
                continue
            try:
                target = await self.vault.get(action["target_id"], action.get("target_revision"))
                config = target["config"]
                value["notification_targets"].append(
                    {
                        "id": target["id"],
                        "kind": target["kind"],
                        "name": target["name"],
                        "config": {
                            key: config[key]
                            for key in ("bot_name", "app_id", "chat_name", "chat_id")
                            if key in config
                        },
                    }
                )
            except Problem:
                value["notification_targets"].append(
                    {
                        "id": action["target_id"],
                        "kind": action["kind"],
                        "name": "目标配置不可用",
                        "config": {},
                    }
                )
        return value
