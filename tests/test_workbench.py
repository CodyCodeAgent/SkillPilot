import hashlib
import json
import sqlite3

import pytest
from codyautomation.domain import (
    ConnectionInput,
    Problem,
    RunRequest,
    SkillPublish,
    SkillResult,
    TaskDefinition,
)
from codyautomation.store import dump, now_ms
from codyautomation.workbench import check_configuration, import_legacy, legacy_preview
from conftest import task
from test_api import authenticate, logged_in


async def test_pause_is_available_for_manual_tasks_and_does_not_need_broken_dependencies(
    runtime, monkeypatch
):
    saved = await task(runtime, executor="codex", enabled=True)
    admitted = await runtime.tasks.admit(saved["id"], RunRequest(), "queued-before-disable")

    async def unavailable(*args, **kwargs):
        raise Problem("UNAVAILABLE", "原引擎暂不可用", 503)

    monkeypatch.setattr(runtime.tasks, "resolve", unavailable)
    paused = await runtime.tasks.set_enabled(saved["id"], False, saved["current_revision"])
    assert not paused["enabled"] and paused["next_due_ms"] is None
    assert paused["state_epoch"] == saved["state_epoch"]
    assert paused["definition"]["skill_version"] == saved["definition"]["skill_version"]
    assert (await runtime.tasks.get_run(admitted["run_id"]))["status"] == "cancelled"
    with pytest.raises(Problem) as conflict:
        await runtime.tasks.set_enabled(saved["id"], True, saved["current_revision"])
    assert conflict.value.code == "REVISION_CONFLICT"


async def test_disable_does_not_cancel_running_work_and_reenable_schedules_only_the_future(runtime):
    saved = await task(
        runtime, executor="codex", enabled=True, trigger={"kind": "interval", "interval_seconds": 60}
    )
    admitted = await runtime.tasks.admit(saved["id"], RunRequest(), "running-before-disable")
    await runtime.tasks.claim()
    paused = await runtime.tasks.set_enabled(saved["id"], False, saved["current_revision"])
    assert paused["active_run_id"] == admitted["run_id"]
    assert (await runtime.tasks.get_run(admitted["run_id"]))["status"] == "running"
    resumed = await runtime.tasks.set_enabled(saved["id"], True, paused["current_revision"])
    assert resumed["next_due_ms"] > now_ms()
    same = await runtime.tasks.set_enabled(saved["id"], True, resumed["current_revision"])
    assert same["current_revision"] == resumed["current_revision"]


async def test_task_overview_separates_latest_preview_from_formal_notification(runtime):
    target = await runtime.vault.save(
        ConnectionInput(name="隔离接收器", kind="http", config={"url": "https://example.com/unused"})
    )
    saved = await task(
        runtime,
        executor="codex",
        actions=[
            {"id": "report", "kind": "artifact"},
            {"id": "notify", "kind": "http", "target_id": target["id"]},
        ],
    )
    formal = await runtime.tasks.admit(saved["id"], RunRequest(mode="execute"), "formal")
    run = await runtime.tasks.claim()
    await runtime.tasks.complete(
        run, json.loads(run["context_json"]), SkillResult(title="真实测试结果", body="来自隔离测试")
    )
    preview = await runtime.tasks.admit(saved["id"], RunRequest(mode="preview"), "preview")
    overview = (await runtime.tasks.list())[0]
    assert overview["latest_run"]["id"] == preview["run_id"]
    assert overview["notification_summary"]["run_id"] == formal["run_id"]
    assert overview["notification_summary"]["counts"] == {"pending": 1}


async def test_configuration_check_is_read_only_and_reports_pinned_skill_update(runtime):
    saved = await task(runtime, executor="codex")
    previous = await runtime.catalog.get("workspace-brief")
    await runtime.catalog.publish(
        SkillPublish(manifest=previous["manifest"], instructions=previous["instructions"] + "\n新版规则")
    )
    before = await runtime.store.read(
        lambda db: {
            t: db.execute("SELECT count(*) FROM " + t).fetchone()[0]
            for t in ("automations", "automation_revisions", "runs", "outbox", "audit_events")
        }
    )
    checked = await check_configuration(runtime, TaskDefinition.model_validate(saved["definition"]))
    assert any("旧版 Skill" in w for w in checked["warnings"])
    assert any(c["name"] == "工作区" for c in checked["checks"])
    after = await runtime.store.read(
        lambda db: {t: db.execute("SELECT count(*) FROM " + t).fetchone()[0] for t in before}
    )
    assert before == after


def legacy_source(tmp_path, *, skill="pre-review-monitor", name="原日报"):
    path = tmp_path / "old" / "automations.sqlite3"
    path.parent.mkdir()
    with sqlite3.connect(path) as db:
        db.executescript("""
        CREATE TABLE automations(id TEXT PRIMARY KEY,spec TEXT,created_at REAL);
        CREATE TABLE automation_runs(run_id TEXT,automation_id TEXT,trigger_kind TEXT,created_at REAL);
        CREATE TABLE automation_outbox(run_id TEXT,state TEXT,payload TEXT,receipt TEXT,created_at REAL);
        """)
        db.execute(
            "INSERT INTO automations VALUES(?,?,?)",
            (
                "old_daily",
                dump(
                    {
                        "name": name,
                        "skill": skill,
                        "enabled": True,
                        "trigger": {"kind": "cron", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"},
                        "inputs": {},
                        "actions": [{"kind": "feishu_bot", "target_id": "old-secret-target"}],
                    }
                ),
                1,
            ),
        )
        db.execute(
            "INSERT INTO automation_runs VALUES(?,?,?,?)",
            ("run_" + "a" * 32, "old_daily", "schedule", 1796864400),
        )
        db.execute(
            "INSERT INTO automation_outbox VALUES(?,?,?,?,?)",
            (
                "run_" + "a" * 32,
                "sent",
                dump({"title": "旧日报", "text": "旧版已经生成的报告"}),
                "历史发送回执",
                1796864401,
            ),
        )
    runtime_db = path.parent / "runtime/run.sqlite3"
    runtime_db.parent.mkdir()
    with sqlite3.connect(runtime_db) as db:
        db.execute("CREATE TABLE runtime_runs(run_id TEXT,status TEXT,run_json TEXT)")
        db.execute(
            "INSERT INTO runtime_runs VALUES(?,?,?)",
            ("run_" + "a" * 32, "completed", dump({"completed_at": "2026-12-10T01:00:01+00:00"})),
        )
    return path


async def test_legacy_import_is_disabled_atomic_idempotent_and_preserves_readonly_history(runtime, tmp_path):
    source = legacy_source(tmp_path)
    before = hashlib.sha256(source.read_bytes()).hexdigest()
    preview = await legacy_preview(runtime, str(source))
    assert preview["items"][0]["was_enabled"] and preview["items"][0]["history_count"] == 1
    first = await import_legacy(runtime, str(source), "old_daily")
    again = await import_legacy(runtime, str(source), "old_daily")
    imported = first["task"]
    assert not imported["enabled"] and imported["next_due_ms"] is None
    assert imported["definition"]["trigger"]["cron"] == "0 9 * * *"
    assert imported["source"]["history_count"] == 1
    assert again["duplicate"] and again["task"]["id"] == imported["id"]
    history = await runtime.store.read(
        lambda db: db.execute("SELECT history_json FROM legacy_imports").fetchone()[0]
    )
    assert json.loads(history)[0]["body"] == "旧版已经生成的报告"
    assert await runtime.store.read(lambda db: db.execute("SELECT count(*) FROM runs").fetchone()[0]) == 0
    assert await runtime.store.read(lambda db: db.execute("SELECT count(*) FROM outbox").fetchone()[0]) == 0
    assert hashlib.sha256(source.read_bytes()).hexdigest() == before


async def test_legacy_preview_does_not_substitute_a_different_business_skill(runtime, tmp_path):
    source = legacy_source(tmp_path, skill="data-digest")
    preview = await legacy_preview(runtime, str(source))
    assert preview["items"][0]["skill_name"] == "data-digest"
    assert preview["items"][0]["problem"]
    with pytest.raises(Problem):
        await import_legacy(runtime, str(source), "old_daily")
    assert not await runtime.tasks.list()


async def test_legacy_corrupt_rows_are_reported_without_losing_valid_tasks(runtime, tmp_path):
    source = legacy_source(tmp_path)
    with sqlite3.connect(source) as db:
        db.execute("INSERT INTO automations VALUES('invalid','null',2)")
        db.execute("UPDATE automation_outbox SET payload='null'")
    preview = await legacy_preview(runtime, str(source))
    assert next(i for i in preview["items"] if i["legacy_id"] == "invalid")["problem"]
    imported = await import_legacy(runtime, str(source), "old_daily")
    assert imported["task"]["source"]["history_count"] == 1
    raw = await runtime.store.read(
        lambda db: db.execute("SELECT history_json FROM legacy_imports").fetchone()[0]
    )
    assert json.loads(raw)[0]["body"] == ""


def test_workbench_api_paging_filters_and_incremental_events(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        authenticate(client, settings)
        saved = client.post(
            "/api/v1/automations",
            json={"name": "分页任务", "skill_name": "workspace-brief", "executor": "codex"},
        ).json()
        admitted = client.post(
            f"/api/v1/automations/{saved['id']}/runs",
            json={"mode": "preview"},
            headers={"Idempotency-Key": "page-fixture"},
        ).json()
        with sqlite3.connect(settings.data_dir / "platform.sqlite3") as db:
            db.row_factory = sqlite3.Row
            template = dict(db.execute("SELECT * FROM runs WHERE id=?", (admitted["run_id"],)).fetchone())
            db.execute("DELETE FROM run_events")
            for n in range(1, 604):
                db.execute(
                    "INSERT INTO run_events(run_id,sequence,event_type,payload,created_at) VALUES(?,?,?,?,?)",
                    (admitted["run_id"], n, "agent.progress", "{}", n),
                )
            for n in range(6):
                row = {
                    **template,
                    "id": "run_" + f"{n:032x}",
                    "trigger_key": f"test-page-{n}",
                    "mode": "execute",
                    "status": "failed" if n % 2 else "completed",
                    "created_at": 1000 + n,
                }
                db.execute(
                    "INSERT INTO runs(" + ",".join(row) + ") VALUES(" + ",".join("?" for _ in row) + ")",
                    tuple(row.values()),
                )
        first = client.get(
            "/api/v1/runs", params={"task_id": saved["id"], "status": "failed", "mode": "execute", "limit": 2}
        ).json()
        second = client.get(
            "/api/v1/runs",
            params={
                "task_id": saved["id"],
                "status": "failed",
                "mode": "execute",
                "limit": 2,
                "cursor": first["next_cursor"],
                "before_ms": first["snapshot_before_ms"],
            },
        ).json()
        assert len(first["items"]) == 2 and len(second["items"]) == 1
        assert not {r["id"] for r in first["items"]} & {r["id"] for r in second["items"]}
        assert client.get("/api/v1/runs?status=invalid").status_code == 422
        events = client.get(f"/api/v1/runs/{admitted['run_id']}/events").json()
        assert len(events["items"]) == 500 and events["has_more"] and events["next_after"] == 500
        remaining = client.get(f"/api/v1/runs/{admitted['run_id']}/events?after=500").json()
        assert len(remaining["items"]) == 103 and remaining["next_after"] == 603 and not remaining["has_more"]
        toggled = client.patch(
            f"/api/v1/automations/{saved['id']}/enabled",
            json={"enabled": True, "expected_revision": saved["current_revision"]},
        )
        assert toggled.status_code == 200 and toggled.json()["enabled"]


def test_legacy_api_requires_auth_and_filters_frozen_history(tmp_path):
    source = legacy_source(tmp_path)
    instance, settings = logged_in(tmp_path)
    with instance as client:
        assert client.post("/api/v1/workbench/legacy/preview", json={"path": str(source)}).status_code == 401
        authenticate(client, settings)
        result = client.post(
            "/api/v1/workbench/legacy/import", json={"path": str(source), "legacy_id": "old_daily"}
        )
        assert result.status_code == 201, result.text
        task_id = result.json()["task"]["id"]
        history = client.get(f"/api/v1/automations/{task_id}/legacy-runs?status=completed").json()
        assert len(history["items"]) == 1 and history["items"][0]["origin"] == "legacy_cody"
        assert client.get(f"/api/v1/automations/{task_id}/legacy-runs?status=failed").json()["items"] == []
        malformed = tmp_path / "bad.sqlite3"
        malformed.write_bytes(b"not a database")
        assert (
            client.post("/api/v1/workbench/legacy/preview", json={"path": str(malformed)}).status_code == 422
        )
