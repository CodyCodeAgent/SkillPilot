import asyncio
import copy
import json
import sqlite3

import pytest
from codyautomation.domain import ConnectionInput, RunRequest, SkillResult, TaskDefinition
from conftest import task
from test_api import authenticate, logged_in


def rule(**changes):
    return {
        "id": "watch",
        "name": "关注变化",
        "kind": "structured",
        "conditions": [{"path": "data.count", "op": "gt", "value": 0}],
        **changes,
    }


async def configured(runtime, rules=None, mode="always_mention_on_hit"):
    target = await runtime.vault.save(
        ConnectionInput(
            name="隔离群",
            kind="feishu_app",
            config={"app_id": "cli_fixture", "app_secret": "synthetic-only", "chat_id": "oc_fixture"},
        )
    )
    saved = await task(
        runtime,
        executor="codex",
        actions=[
            {"id": "report", "kind": "artifact"},
            {
                "id": "notify",
                "kind": "feishu_app",
                "target_id": target["id"],
                "watchers": [{"open_id": "ou_fixture", "name": "关注人", "app_id": "cli_fixture"}],
                "delivery_mode": mode,
                "watch_rules": rules if rules is not None else [rule()],
            },
        ],
    )
    return saved


async def run_result(runtime, saved, count=1, mode="execute", key="one", **data):
    admitted = await runtime.tasks.admit(saved["id"], RunRequest(mode=mode), key)
    running = await runtime.tasks.claim()
    await runtime.tasks.complete(
        running,
        json.loads(running["context_json"]),
        SkillResult(title="隔离报告", body="业务内容", data={"count": count, **data}),
    )
    return await runtime.tasks.get_run(admitted["run_id"])


async def test_baseline_excludes_preview_and_snapshots_survive_later_edits(runtime):
    saved = await configured(
        runtime, [rule(conditions=[{"path": "data.count", "op": "increased"}], cooldown_minutes=0)]
    )
    first = await run_result(runtime, saved, count=1)
    assert first["context"]["watch_evaluations"]["notify"]["summary"]["uncertain"] == 1
    preview = await run_result(runtime, saved, count=100, mode="preview", key="preview")
    assert preview["deliveries"] == []
    next_run = await run_result(runtime, saved, count=2, key="next")
    evaluation = next_run["context"]["watch_evaluations"]["notify"]
    assert evaluation["baseline_run_id"] == first["id"] and evaluation["summary"]["triggered"] == 1
    snap = copy.deepcopy(next_run["context"]["watch_snapshots"])
    definition = copy.deepcopy(saved["definition"])
    definition["actions"][1]["watch_rules"][0]["conditions"] = [
        {"path": "data.count", "op": "gt", "value": 999}
    ]
    await runtime.tasks.save(
        TaskDefinition.model_validate(definition), saved["id"], saved["current_revision"]
    )
    assert (await runtime.tasks.get_run(next_run["id"]))["context"]["watch_snapshots"] == snap


async def test_only_on_hit_suppresses_nonmatches_and_cooldowns_atomically(runtime):
    saved = await configured(runtime, [rule(dedup_key_path="data.issue")], mode="only_on_hit")
    nohit = await run_result(runtime, saved, count=0)
    assert nohit["deliveries"] == []
    assert nohit["context"]["watch_evaluations"]["notify"]["suppressed_reason"] == "only_on_hit_no_trigger"
    first = await run_result(runtime, saved, key="first", issue="a")
    assert len(first["deliveries"]) == 1
    cooldown = await runtime.store.read(
        lambda db: [tuple(r) for r in db.execute("SELECT * FROM watch_cooldowns")]
    )
    repeated = await run_result(runtime, saved, key="repeat", issue="a")
    assert (
        repeated["deliveries"] == []
        and repeated["context"]["watch_evaluations"]["notify"]["summary"]["cooldown_skipped"] == 1
    )
    preview = await run_result(runtime, saved, key="preview", issue="b", mode="preview")
    assert preview["deliveries"] == []
    assert (
        await runtime.store.read(lambda db: [tuple(r) for r in db.execute("SELECT * FROM watch_cooldowns")])
        == cooldown
    )
    different = await run_result(runtime, saved, key="different", issue="b")
    assert len(different["deliveries"]) == 1


@pytest.mark.parametrize(
    "code,cancel,explicit,notify",
    [
        ("RUN_TIMEOUT", False, False, True),
        ("EXECUTION_FAILED", False, False, True),
        ("CANCELLED", True, False, False),
        ("CANCELLED", True, True, True),
    ],
)
async def test_failure_timeout_and_explicit_cancel(runtime, code, cancel, explicit, notify):
    settings = {"kind": "run_status", "conditions": []}
    if explicit:
        settings["run_statuses"] = ["cancelled"]
    saved = await configured(runtime, [rule(**settings)], mode="only_on_hit")
    accepted = await runtime.tasks.admit(saved["id"], RunRequest(mode="execute"), "failure")
    current = await runtime.tasks.claim()
    if cancel:
        await runtime.tasks.cancel(current["id"])
    await runtime.tasks.fail(current, code, "合成错误，不含真实内容")
    finished = await runtime.tasks.get_run(accepted["run_id"])
    assert bool(finished["deliveries"]) is notify
    if notify:
        payload = await runtime.store.read(
            lambda db: json.loads(
                db.execute("SELECT payload FROM outbox WHERE run_id=?", (finished["id"],)).fetchone()[0]
            )
        )
        assert payload["system_failure"] and "关注提醒" in json.dumps(
            payload["feishu_card"], ensure_ascii=False
        )
        assert "ou_fixture" in json.dumps(payload["feishu_card"])


async def test_outbox_failure_rolls_back_run_and_cooldown(runtime):
    saved = await configured(runtime)
    await runtime.store.write(
        lambda db: db.execute(
            "CREATE TRIGGER block_watch BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT,'synthetic transaction failure'); END"
        )
    )
    accepted = await runtime.tasks.admit(saved["id"], RunRequest(mode="execute"), "atomic")
    current = await runtime.tasks.claim()
    with pytest.raises(sqlite3.IntegrityError):
        await runtime.tasks.complete(
            current, json.loads(current["context_json"]), SkillResult(title="隔离报告", data={"count": 1})
        )
    assert (await runtime.tasks.get_run(accepted["run_id"]))["status"] == "running"
    assert (
        await runtime.store.read(lambda db: db.execute("SELECT count(*) FROM watch_cooldowns").fetchone()[0])
        == 0
    )
    assert (
        await runtime.store.read(lambda db: db.execute("SELECT count(*) FROM artifacts").fetchone()[0]) == 0
    )


def test_watch_preview_auth_and_read_only_database(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        payload = {
            "sample_result": {"title": "隔离样例", "data": {}},
            "watchers": [{"open_id": "ou_fixture", "name": "关注人"}],
            "watch_rules": [rule()],
            "delivery_mode": "only_on_hit",
        }
        url = "/api/v1/notifications/watch/preview"
        assert client.post(url, json=payload).status_code == 401
        authenticate(client, settings)
        db_path = settings.data_dir / "platform.sqlite3"

        def counts():
            with sqlite3.connect(db_path) as db:
                return {
                    t: db.execute("SELECT count(*) FROM " + t).fetchone()[0]
                    for t in (
                        "runs",
                        "outbox",
                        "watch_cooldowns",
                        "watch_rule_drafts",
                        "automation_revisions",
                    )
                }

        before = counts()
        response = client.post(url, json=payload)
        assert response.status_code == 200
        assert response.json()["summary"]["uncertain"] == 1
        assert not response.json()["should_send_card"]
        assert counts() == before
        payload["watch_policy"] = {"on_uncertain": "mention_watchers"}
        assert client.post(url, json=payload).json()["mentions"][0]["open_id"] == "ou_fixture"
        assert counts() == before


async def test_watch_semantic_budget_does_not_discard_successful_agent_result(runtime):
    saved = await configured(runtime, [rule(kind="semantic", conditions=[], semantic_criteria="变化")])
    definition = {**saved["definition"], "timeout_seconds": 1}
    saved = await runtime.tasks.save(
        TaskDefinition.model_validate(definition), saved["id"], saved["current_revision"]
    )

    async def executor(*args, **kwargs):
        return SkillResult(title="成功的业务结果", data={"count": 1}), {"tools": []}

    async def slow_semantic(*args, **kwargs):
        await asyncio.sleep(1.1)
        return {"verdict": "uncertain", "reason": "合成语义超时", "evidence": []}

    runtime.executor.execute = executor
    runtime.tasks.watch_drafts = type("ControlledWatch", (), {"semantic": slow_semantic})()
    admitted = await runtime.tasks.admit(saved["id"], RunRequest(mode="execute"), "semantic-budget")
    current = await runtime.tasks.claim()
    await runtime.run_one(current)
    finished = await runtime.tasks.get_run(admitted["run_id"])
    assert finished["status"] == "completed"
    assert finished["context"]["watch_evaluations"]["notify"]["summary"]["uncertain"] == 1
    assert len(finished["deliveries"]) == 1


async def test_snapshot_readback_includes_persisted_delivery_receipt_time(runtime):
    saved = await configured(runtime)
    finished = await run_result(runtime, saved)
    snapshot = copy.deepcopy(finished["context"]["watch_snapshots"])
    assert finished["deliveries"][0]["sent_at"] is None
    pending = await runtime.delivery.claim()
    await runtime.delivery.finish(pending, "sent", {"message_id": "om_fixture_receipt"}, None)
    reread = await runtime.tasks.get_run(finished["id"])
    assert reread["deliveries"][0]["sent_at"] >= finished["finished_at"]
    assert reread["context"]["watch_snapshots"] == snapshot
