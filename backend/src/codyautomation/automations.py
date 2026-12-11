from __future__ import annotations

import asyncio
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
    from .notification_rules import canonical_action

    value["definition"]["actions"] = [
        canonical_action(a) if a.get("mention_rules") and not a.get("watch_rules") else a
        for a in value["definition"]["actions"]
    ]
    value["enabled"] = bool(row["enabled"])
    value["webhook_configured"] = bool(row.get("webhook_hash"))
    return value


def task_overview(db, row: dict) -> dict:
    value = task_view(row)
    last = db.execute(
        "SELECT id,status,mode,created_at,started_at,finished_at FROM runs "
        "WHERE automation_id=? ORDER BY created_at DESC,id DESC LIMIT 1",
        (row["id"],),
    ).fetchone()
    value["latest_run"] = dict(last) if last else None
    formal = db.execute(
        "SELECT id,status,definition_json FROM runs WHERE automation_id=? AND mode='execute' "
        "ORDER BY created_at DESC,id DESC LIMIT 1",
        (row["id"],),
    ).fetchone()
    value["notification_summary"] = None
    if formal:
        counts = dict(
            db.execute(
                "SELECT status,count(*) FROM outbox WHERE run_id=? GROUP BY status", (formal["id"],)
            ).fetchall()
        )
        value["notification_summary"] = {
            "run_id": formal["id"],
            "run_status": formal["status"],
            "counts": counts,
            "has_targets": any(a.get("target_id") for a in json.loads(formal["definition_json"])["actions"]),
        }
    source = db.execute(
        "SELECT legacy_id,source_path,imported_at,history_count FROM legacy_imports WHERE task_id=?",
        (row["id"],),
    ).fetchone()
    value["source"] = (
        {
            "kind": "cody_legacy",
            "legacy_id": source["legacy_id"],
            "path": source["source_path"],
            "imported_at": source["imported_at"],
            "history_count": source["history_count"],
        }
        if source
        else {"kind": "skillpilot"}
    )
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
        if value["codex_sandbox"] == "danger-full-access" and value["executor"] != "codex":
            raise Problem("INVALID_SANDBOX", "关闭沙箱仅支持 Codex CLI", 422)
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
                if action.get("watch_rules"):
                    app_id = target["config"].get("app_id")
                    for person in [
                        *action["watchers"],
                        *(p for r in action["watch_rules"] for p in r["watchers"]),
                    ]:
                        if person.get("app_id") and person["app_id"] != app_id:
                            raise Problem(
                                "WATCHER_SCOPE_CHANGED", "关注人属于其他发送应用，请从当前群重新校验选择"
                            )
                        person["app_id"] = app_id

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
                if action.get("watch_rules") and not tmpl["spec"].get("mention_var"):
                    raise Problem(
                        "WATCH_TEMPLATE_UNSUPPORTED",
                        "官方模板未声明 mention_var，请改用原生卡片或补充提及变量",
                    )

        return value

    async def save(
        self,
        definition: TaskDefinition,
        task_id: str | None = None,
        expected: int | None = None,
        *,
        _resolved: dict | None = None,
    ):
        value = await self.resolve(definition) if _resolved is None else _resolved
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
        return await self.store.read(lambda db: task_overview(db, task_row(db, task_id)))

    async def set_enabled(self, task_id: str, enabled: bool, expected: int):
        current = await self.get(task_id)
        if current["current_revision"] != expected:
            raise Problem("REVISION_CONFLICT", "任务已更新，请刷新后重试", 409)
        if current["enabled"] == enabled:
            return current
        value = {**current["definition"], "enabled": enabled}
        # Stopping a task must remain possible even when its old dependencies are unavailable.
        return await self.save(
            TaskDefinition.model_validate(value), task_id, expected, _resolved=value if not enabled else None
        )

    async def list(self):
        def fetch(db):
            ids = [
                r[0]
                for r in db.execute(
                    "SELECT id FROM automations WHERE deleted_at IS NULL ORDER BY created_at DESC"
                )
            ]
            return [task_overview(db, task_row(db, task_id)) for task_id in ids]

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

    async def watch_baseline(self, run):
        row = await self.store.read(
            lambda db: db.execute(
                "SELECT id,result_json FROM runs WHERE automation_id=? AND id!=? AND status='completed' AND mode='execute' "
                "AND (created_at<? OR created_at=? AND rowid<(SELECT rowid FROM runs WHERE id=?)) "
                "ORDER BY created_at DESC,rowid DESC LIMIT 1",
                (run["automation_id"], run["id"], run["created_at"], run["created_at"], run["id"]),
            ).fetchone()
        )
        return (
            {"id": row["id"], "result": json.loads(row["result_json"]) if row["result_json"] else None}
            if row
            else None
        )

    async def watch_prepare(self, value, run, result, lifecycle=None, run_semantic=True):
        from .notification_rules import canonical_action, evaluate_watch

        baseline = await self.watch_baseline(run)
        value["actions"] = [canonical_action(a) for a in value["actions"]]

        async def assess(action):
            semantic = {}
            semantic_rules = [r for r in action["watch_rules"] if r["enabled"] and r["kind"] == "semantic"]
            if semantic_rules and run_semantic and getattr(self, "watch_drafts", None):
                answers = await asyncio.gather(
                    *(self.watch_drafts.semantic(r, result, value) for r in semantic_rules)
                )
                semantic = dict(zip((r["id"] for r in semantic_rules), answers))
            return action["id"], evaluate_watch(action, result, baseline, lifecycle, semantic)

        entries = await asyncio.gather(*(assess(a) for a in value["actions"] if a.get("watch_rules")))
        targets = {}
        for action in value["actions"]:
            if action.get("watch_rules") and action.get("target_id"):
                try:
                    target = await self.vault.get(action["target_id"], action.get("target_revision"))
                except Problem:
                    targets[action["id"]] = {
                        "id": action["target_id"],
                        "revision": action.get("target_revision"),
                        "name": "发送目标暂不可用",
                        "config": {},
                    }
                    continue
                targets[action["id"]] = {
                    "id": target["id"],
                    "revision": target["revision"],
                    "name": target["name"],
                    "kind": target["kind"],
                    "config": {
                        k: v
                        for k, v in target["config"].items()
                        if k in {"bot_name", "app_id", "chat_id", "chat_name"}
                    },
                }
        return dict(entries), baseline, targets

    def watch_commit(
        self,
        db,
        run,
        value,
        action,
        raw,
        baseline,
        targets,
        result,
        context,
        payload,
        preview,
        stamp,
        fresh_events,
        card_preview=None,
        lifecycle=None,
    ):
        from .delivery import card
        from .notification_rules import filter_cooldowns

        evaluation, updates = None, []
        active = any(r.get("enabled", True) for r in action.get("watch_rules", []))
        if raw is not None:
            cooldowns = {
                (r["rule_id"], r["dedup_key"]): r["last_notified_at"]
                for r in db.execute(
                    "SELECT rule_id,dedup_key,last_notified_at FROM watch_cooldowns WHERE automation_id=? AND action_id=?",
                    (run["automation_id"], action["id"]),
                )
            }
            evaluation, updates = filter_cooldowns(raw, action, result, cooldowns, stamp, baseline)
        should_send = (
            evaluation["should_send_card"]
            if active
            else (not lifecycle and (action["when"] == "always" or bool(fresh_events)))
        )
        if action.get("mention_rules") and action["when"] == "on_event" and not fresh_events:
            should_send = False
        if (
            lifecycle
            and lifecycle["status"] == "cancelled"
            and not any(
                r["enabled"] and r["kind"] == "run_status" and "cancelled" in r["run_statuses"]
                for r in action.get("watch_rules", [])
            )
        ):
            should_send = False
        if lifecycle and not active:
            should_send = False
        if evaluation is not None:
            evaluation["should_send_card"] = bool(should_send)
            if not should_send and not evaluation.get("suppressed_reason"):
                evaluation["suppressed_reason"] = (
                    "cancelled_not_watched"
                    if lifecycle and lifecycle["status"] == "cancelled"
                    else "legacy_notification_condition"
                )
            context.setdefault("watch_evaluations", {})[action["id"]] = evaluation
            context.setdefault("mention_evaluations", {})[action["id"]] = {
                "mentions": evaluation["mentions"],
                "rules": [
                    {
                        "id": r["id"],
                        "name": r["name"],
                        "enabled": r["enabled"],
                        "matched": r["verdict"] == "triggered",
                        "conditions": r["evidence"],
                        "people": r["resolved_watchers"],
                    }
                    for r in evaluation["rules"]
                ],
            }
            payload.update(
                mentions=evaluation["mentions"],
                watch_evaluation=evaluation,
                mention_evaluation=context["mention_evaluations"][action["id"]],
            )
        if card_preview:
            if card_preview.get("error"):
                payload["card_error"] = card_preview["error"]
            elif card_preview.get("feishu_card"):
                payload["feishu_card"] = card_preview["feishu_card"]
        payload["mention_var"] = (action.get("_card_template_spec") or {}).get("mention_var")
        if action["kind"] in {"feishu_app", "feishu_webhook"} and not payload.get("card_error"):
            try:
                payload["feishu_card"] = card(payload)
            except Problem as exc:
                payload["card_error"] = {"code": exc.code, "message": exc.message}
        if card_preview and payload.get("feishu_card"):
            context.setdefault("card_previews", {})[action["id"]] = {
                **card_preview,
                "feishu_card": payload["feishu_card"],
            }
        snapshot = None
        if evaluation is not None:
            snapshot = {
                "evaluation": evaluation,
                "target": targets.get(action["id"]),
                "feishu_card": payload.get("feishu_card"),
                "card_view": (card_preview or {}).get("view"),
                "preview": preview,
                "created_at": stamp,
                "card_error": payload.get("card_error"),
                "delivery_id": None,
                "queued": False,
            }
            context.setdefault("watch_snapshots", {})[action["id"]] = snapshot
        if preview or not should_send:
            return
        delivery_id = new_id("delivery")
        key = hashlib.sha256((run["id"] + ":" + action["id"]).encode()).hexdigest()
        db.execute(
            "INSERT INTO outbox(id,run_id,action_id,target_id,target_revision,payload,idempotency_key,status,next_due_ms,created_at) VALUES(?,?,?,?,?,?,?,'pending',?,?)",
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
        if snapshot is not None:
            snapshot.update(delivery_id=delivery_id, queued=True)
        if not payload.get("card_error"):
            for rule_id, dedup_key, timestamp in updates:
                db.execute(
                    "INSERT INTO watch_cooldowns VALUES(?,?,?,?,?,?) ON CONFLICT(automation_id,action_id,rule_id,dedup_key) DO UPDATE SET last_notified_at=excluded.last_notified_at,last_run_id=excluded.last_run_id",
                    (run["automation_id"], action["id"], rule_id, dedup_key, timestamp, run["id"]),
                )
        for item in fresh_events:
            db.execute(
                "INSERT INTO event_consumptions VALUES(?,?,?,?,?,?)",
                (
                    run["automation_id"],
                    run["state_epoch"],
                    action["id"],
                    action["target_id"],
                    item["id"],
                    delivery_id,
                ),
            )

    async def fail(self, run, code: str, message: str):
        from .notification_rules import evaluate_watch, system_failure_payload

        value = json.loads(run["definition_json"])
        message = await self.vault.redact(message)
        current = await self.store.read(
            lambda db: db.execute("SELECT status FROM runs WHERE id=?", (run["id"],)).fetchone()
        )
        status = (
            "cancelled"
            if current and current["status"] == "cancelling" or code == "CANCELLED"
            else "timeout"
            if code == "RUN_TIMEOUT"
            else "failed"
        )
        lifecycle = {"status": status, "error_code": code, "error_message": message, "stage": "Agent 执行"}
        context = json.loads(run["context_json"])
        raw, baseline, targets = await self.watch_prepare(value, run, None, lifecycle, run_semantic=False)

        def fail(db):
            current = db.execute(
                "SELECT status,execution_token FROM runs WHERE id=?", (run["id"],)
            ).fetchone()
            if (
                not current
                or current["execution_token"] != run["execution_token"]
                or current["status"] not in {"running", "cancelling"}
            ):
                return
            actual = "cancelled" if current["status"] == "cancelling" or code == "CANCELLED" else "failed"
            life = {**lifecycle, "status": "cancelled" if actual == "cancelled" else lifecycle["status"]}
            stamp = now_ms()
            for action in value["actions"]:
                if action.get("watch_rules"):
                    payload = system_failure_payload(value["name"], run["id"], life)
                    self.watch_commit(
                        db,
                        run,
                        value,
                        action,
                        evaluate_watch(action, None, baseline, life),
                        baseline,
                        targets,
                        None,
                        context,
                        payload,
                        run["mode"] == "preview",
                        stamp,
                        [],
                        lifecycle=life,
                    )
            if context.get("watch_evaluations"):
                event(db, run["id"], "watch.evaluated", {"actions": context["watch_evaluations"]})
            db.execute(
                "UPDATE runs SET status=?,error=?,context_json=?,finished_at=?,pid=NULL,pid_start=NULL WHERE id=?",
                (actual, dump({"code": code, "message": message}), dump(context), stamp, run["id"]),
            )
            db.execute("UPDATE automations SET active_run_id=NULL WHERE active_run_id=?", (run["id"],))
            event(db, run["id"], actual, {"code": code, "message": message})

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
        raw, baseline, targets = await self.watch_prepare(value, run, result.model_dump())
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
                body = action["template"]
                for key, content in {
                    "title": result.title,
                    "body": result.body,
                    "run_id": run["id"],
                    "source_time": str(result.data.get("source_time", "Skill 未提供")),
                }.items():
                    body = body.replace("{{" + key + "}}", content)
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
                self.watch_commit(
                    db,
                    run,
                    value,
                    action,
                    raw.get(action["id"]),
                    baseline,
                    targets,
                    result.model_dump(),
                    context,
                    payload,
                    preview,
                    stamp,
                    fresh_events,
                    previews.get(action["id"]),
                )
            if context.get("watch_evaluations"):
                event(db, run["id"], "watch.evaluated", {"actions": context["watch_evaluations"]})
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
                    "SELECT o.id,o.target_id,o.target_revision,o.status,o.attempts,o.receipt,o.error,"
                    "(SELECT MAX(a.created_at) FROM delivery_attempts a WHERE a.delivery_id=o.id AND a.status='sent') AS sent_at "
                    "FROM outbox o WHERE o.run_id=?",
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
