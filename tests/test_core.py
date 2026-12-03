import asyncio
import json
import sqlite3

import pytest
from codyautomation.config import InstanceLock
from codyautomation.domain import (
    ConnectionInput,
    Problem,
    RunRequest,
    SkillPublish,
    SkillResult,
    TaskDefinition,
    next_due,
)
from codyautomation.security import Vault
from codyautomation.store import dump
from conftest import task


async def test_builtin_publish_ignores_python_cache_and_hidden_runtime_files(runtime, tmp_path):
    from codyautomation.builtins import install

    root = tmp_path / "packages"
    folder = root / "cache-safe"
    (folder / "scripts/__pycache__").mkdir(parents=True)
    (folder / "skill.json").write_text(
        json.dumps({"name": "cache-safe", "display_name": "缓存回归", "description": "缓存回归"})
    )
    (folder / "SKILL.md").write_text("按说明完成工作。")
    (folder / "scripts/read.py").write_text("print('ok')")
    (folder / "scripts/__pycache__/read.cpython-312.pyc").write_bytes(b"\xff\x00")
    (folder / ".runtime-token").write_bytes(b"\xff\x00")
    await install(runtime.catalog, root=root)
    skill = await runtime.catalog.get("cache-safe", include_files=True)
    resources = list(skill["files"])
    assert "scripts/read.py" in resources
    assert not any("__pycache__" in p or p.startswith(".") for p in resources)


async def formal(runtime, task_id, key, result):
    admitted = await runtime.tasks.admit(task_id, RunRequest(mode="execute"), key)
    run = await runtime.tasks.claim()
    assert admitted["run_id"] == run["id"]
    await runtime.tasks.complete(run, json.loads(run["context_json"]), SkillResult.model_validate(result))
    return run


async def with_target(runtime, when="always"):
    target = await runtime.vault.save(
        ConnectionInput(name="测试目标", kind="http", config={"url": "https://example.com/result"})
    )
    return await task(
        runtime,
        actions=[
            {"id": "report", "kind": "artifact"},
            {"id": "notify", "kind": "http", "target_id": target["id"], "when": when},
        ],
    )


async def test_idempotent_trigger_and_payload_mismatch(runtime):
    t = await task(runtime)
    a = await runtime.tasks.admit(t["id"], RunRequest(), "same-user-operation")
    b = await runtime.tasks.admit(t["id"], RunRequest(), "same-user-operation")
    assert a["run_id"] == b["run_id"] and b["duplicate"]
    with pytest.raises(Problem, match="请求内容发生"):
        await runtime.tasks.admit(t["id"], RunRequest(mode="execute"), "same-user-operation")
    assert await runtime.store.read(lambda db: db.execute("SELECT COUNT(*) FROM runs").fetchone()[0]) == 1


async def test_concurrent_admission_has_one_owner(runtime):
    t = await task(runtime)
    outcomes = await asyncio.gather(
        *(runtime.tasks.admit(t["id"], RunRequest(), f"operation-{i}") for i in range(8)),
        return_exceptions=True,
    )
    assert sum(isinstance(o, dict) for o in outcomes) == 1
    assert sum(isinstance(o, Problem) and o.code == "RUN_ACTIVE" for o in outcomes) == 7


async def test_capacity_rejection_does_not_leave_half_run(runtime):
    runtime.settings.queue_limit = 1
    a, b = await task(runtime), await task(runtime)
    await runtime.tasks.admit(a["id"], RunRequest(), "a")
    with pytest.raises(Problem) as e:
        await runtime.tasks.admit(b["id"], RunRequest(), "b")
    assert e.value.code == "QUEUE_FULL"
    assert (await runtime.tasks.get(b["id"]))["active_run_id"] is None


async def test_preview_saves_report_without_state_or_external_action(runtime):
    t = await with_target(runtime)
    await runtime.tasks.admit(t["id"], RunRequest(), "preview")
    run = await runtime.tasks.claim()
    context = json.loads(run["context_json"])
    assert "sources" not in context and "source_refs" not in context
    await runtime.tasks.complete(
        run,
        context,
        SkillResult(
            title="预览报告",
            body="实际执行结果",
            state={"cursor": 10},
            events=[{"id": "e1", "type": "changed"}],
        ),
    )
    counts = await runtime.store.read(
        lambda db: [
            db.execute("SELECT COUNT(*) FROM " + name).fetchone()[0]
            for name in ("artifacts", "outbox", "automation_states", "event_consumptions")
        ]
    )
    assert counts == [1, 0, 0, 0]
    assert (await runtime.tasks.get_run(run["id"]))["status"] == "completed"


async def test_result_transaction_rolls_back_every_output(runtime):
    t = await with_target(runtime)
    await runtime.tasks.admit(t["id"], RunRequest(mode="execute"), "atomic")
    run = await runtime.tasks.claim()
    await runtime.store.write(
        lambda db: db.execute(
            "CREATE TRIGGER fail_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'injected'); END"
        )
    )
    with pytest.raises(sqlite3.IntegrityError):
        await runtime.tasks.complete(
            run, json.loads(run["context_json"]), SkillResult(title="故障注入", state={"cursor": 1})
        )
    values = await runtime.store.read(
        lambda db: [
            db.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]
            for table in ("artifacts", "automation_states", "outbox")
        ]
    )
    assert values == [0, 0, 0]
    assert (await runtime.tasks.get_run(run["id"]))["status"] == "running"
    await runtime.tasks.fail(run, "RESULT_COMMIT_FAILED", "结果提交失败")
    assert (await runtime.tasks.get(t["id"]))["active_run_id"] is None


async def test_overlapping_events_only_consume_new_ids(runtime):
    t = await with_target(runtime, "on_event")
    await formal(
        runtime,
        t["id"],
        "one",
        {"title": "一", "events": [{"id": "a", "type": "changed"}, {"id": "b", "type": "changed"}]},
    )
    await formal(
        runtime,
        t["id"],
        "two",
        {"title": "二", "events": [{"id": "b", "type": "changed"}, {"id": "c", "type": "changed"}]},
    )
    rows = await runtime.store.read(
        lambda db: db.execute("SELECT payload FROM outbox ORDER BY created_at").fetchall()
    )
    assert [[e["id"] for e in json.loads(r[0])["events"]] for r in rows] == [["a", "b"], ["c"]]
    assert (
        await runtime.store.read(
            lambda db: db.execute("SELECT COUNT(*) FROM event_consumptions").fetchone()[0]
        )
        == 3
    )


async def test_cancel_rejects_late_result_and_preserves_state(runtime):
    t = await task(runtime)
    admitted = await runtime.tasks.admit(t["id"], RunRequest(mode="execute"), "cancel")
    run = await runtime.tasks.claim()
    assert (await runtime.tasks.cancel(admitted["run_id"]))["status"] == "cancelling"
    with pytest.raises(Problem) as e:
        await runtime.tasks.complete(
            run, json.loads(run["context_json"]), SkillResult(title="迟到", state={"cursor": 1})
        )
    assert e.value.code == "STALE_EXECUTION"
    await runtime.tasks.fail(run, "CANCELLED", "取消")
    assert (await runtime.tasks.get_run(run["id"]))["status"] == "cancelled"
    assert (
        await runtime.store.read(
            lambda db: db.execute("SELECT COUNT(*) FROM automation_states").fetchone()[0]
        )
        == 0
    )


async def test_edit_rules_keeps_old_state_in_its_epoch(runtime):
    t = await task(runtime)
    await runtime.tasks.admit(t["id"], RunRequest(mode="execute"), "old")
    run = await runtime.tasks.claim()
    updated = await runtime.tasks.save(
        TaskDefinition.model_validate({**t["definition"], "task_prompt": "新的业务要求"}),
        t["id"],
        t["current_revision"],
    )
    assert updated["state_epoch"] == 2
    await runtime.tasks.complete(
        run, json.loads(run["context_json"]), SkillResult(title="旧规则", state={"cursor": "old"})
    )
    await runtime.tasks.admit(t["id"], RunRequest(), "new")
    new = await runtime.tasks.claim()
    assert json.loads(new["context_json"])["state"] == {}


async def test_pinned_target_revision_and_secret_rotation(runtime):
    target = await runtime.vault.save(
        ConnectionInput(
            name="群",
            kind="feishu_app",
            config={"app_id": "app", "app_secret": "private-first-secret", "chat_id": "old-chat"},
        )
    )
    first = target["revision"]
    rotated = await runtime.vault.save(
        ConnectionInput(
            name="群",
            kind="feishu_app",
            config={"app_secret": "private-second-secret"},
            expected_revision=first,
        ),
        target["id"],
    )
    assert rotated["revision"] == first
    changed = await runtime.vault.save(
        ConnectionInput(
            name="新群", kind="feishu_app", config={"chat_id": "new-chat"}, expected_revision=first
        ),
        target["id"],
    )
    assert changed["revision"] == first + 1
    old = await runtime.vault.get(target["id"], first, reveal=True)
    assert old["config"]["chat_id"] == "old-chat" and old["config"]["app_secret"] == "private-second-secret"
    raw = await runtime.store.read(
        lambda db: dump(
            [dict(r) for r in db.execute("SELECT * FROM connection_versions")]
            + [dict(r) for r in db.execute("SELECT * FROM secrets")]
        )
    )
    assert "private-first-secret" not in raw and "private-second-secret" not in raw
    assert "app_secret" not in changed["config"]


async def test_missing_master_key_does_not_replace_existing_connections(runtime):
    await with_target(runtime)
    runtime.settings.key_path.unlink()
    with pytest.raises(RuntimeError, match="主密钥缺失"):
        await Vault(runtime.store, runtime.settings.key_path).initialize()
    assert not runtime.settings.key_path.exists()


async def test_recovery_preserves_queue_and_marks_unknown_delivery(runtime):
    t = await with_target(runtime)
    await formal(runtime, t["id"], "first", {"title": "结果"})
    sending = await runtime.delivery.claim()
    await runtime.tasks.admit(t["id"], RunRequest(), "second")
    running = await runtime.tasks.claim()
    other = await task(runtime)
    queued = await runtime.tasks.admit(other["id"], RunRequest(), "queued")
    await runtime.recover()
    assert (await runtime.tasks.get_run(running["id"]))["status"] == "interrupted"
    assert (await runtime.tasks.get_run(queued["run_id"]))["status"] == "queued"
    assert (
        await runtime.store.read(
            lambda db: db.execute("SELECT status FROM outbox WHERE id=?", (sending["id"],)).fetchone()[0]
        )
        == "unknown"
    )


async def test_unknown_retry_requires_check_and_keeps_identity(runtime):
    t = await with_target(runtime)
    await formal(runtime, t["id"], "run", {"title": "结果"})
    delivery = await runtime.delivery.claim()
    await runtime.delivery.finish(delivery, "unknown", None, "响应丢失")
    with pytest.raises(Problem) as e:
        await runtime.delivery.retry(delivery["id"])
    assert e.value.code == "CONFIRMATION_REQUIRED"
    await runtime.delivery.retry(delivery["id"], True, "核实接收方记录未收到")
    retried = await runtime.delivery.claim()
    assert retried["id"] == delivery["id"] and retried["idempotency_key"] == delivery["idempotency_key"]
    assert await runtime.store.read(lambda db: db.execute("SELECT COUNT(*) FROM runs").fetchone()[0]) == 1


async def test_instruction_only_skill_and_tamper_detection(runtime):
    from pathlib import Path

    published = await runtime.catalog.publish(
        SkillPublish(
            manifest={"name": "plain-skill", "display_name": "纯指令技能"},
            instructions="请使用工具阅读资料并归纳。",
        )
    )
    assert published["manifest"]["executor"] == "cody" and "entrypoint" not in published["manifest"]
    assert published["instructions"].startswith("---\n")
    path = Path(published["package_path"]) / "SKILL.md"
    path.chmod(0o600)
    path.write_text("篡改")
    with pytest.raises(Problem) as e:
        await runtime.catalog.verify(published)
    assert e.value.code == "PACKAGE_CHANGED"


async def test_skill_path_escape_is_rejected(runtime):
    with pytest.raises(Problem):
        await runtime.catalog.publish(
            SkillPublish(
                manifest={"name": "bad-skill", "display_name": "测试"},
                instructions="说明",
                files={"../escape.py": "pass"},
            )
        )


def test_cron_timezone_and_interval_anchor():
    import datetime

    stamp = int(datetime.datetime(2026, 12, 3, tzinfo=datetime.timezone.utc).timestamp() * 1000)
    assert (
        next_due({"kind": "cron", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"}, stamp) == stamp + 3600000
    )
    assert next_due({"kind": "interval", "interval_seconds": 60}, stamp + 185000, stamp) == stamp + 240000


async def test_single_instance_lock(runtime):
    with pytest.raises(RuntimeError, match="已经有一个服务"):
        InstanceLock(runtime.settings.data_dir)
    assert len(await runtime.catalog.list()) >= 2


async def test_scheduler_persists_one_run_and_advances_overdue_plan(runtime):
    from codyautomation.store import now_ms

    t = await task(runtime, trigger={"kind": "interval", "interval_seconds": 60}, enabled=True)
    await runtime.store.write(
        lambda db: db.execute("UPDATE automations SET next_due_ms=? WHERE id=?", (now_ms() - 180000, t["id"]))
    )
    await runtime.tasks.tick()
    after = await runtime.tasks.get(t["id"])
    assert after["next_due_ms"] > now_ms() and after["active_run_id"]
    record = await runtime.tasks.get_run(after["active_run_id"])
    assert record["context"]["trigger"]["kind"] == "schedule" and record["mode"] == "execute"
    await runtime.tasks.tick()
    assert await runtime.store.read(lambda db: db.execute("SELECT COUNT(*) FROM runs").fetchone()[0]) == 1
