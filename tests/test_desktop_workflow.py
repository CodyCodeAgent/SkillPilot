import copy
import json
import sqlite3
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest
from codyautomation.desktop import run_notification_summaries, schedule_preview
from codyautomation.domain import Problem, SkillResult, Trigger
from codyautomation.notification_rules import mention_rule_names, with_mentions
from codyautomation.store import dump
from test_api import authenticate, logged_in


@pytest.mark.parametrize(
    "trigger,description",
    [
        ({"kind": "cron", "cron": "0 22 * * *"}, "每天 22:00"),
        ({"kind": "cron", "cron": "0 18 * * 1-5"}, "工作日 18:00"),
        ({"kind": "interval", "interval_seconds": 1800}, "每 30 分钟执行一次"),
    ],
)
def test_schedule_preview_uses_same_timezone_and_next_due(trigger, description):
    stamp = int(datetime(2026, 12, 10, 21, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp() * 1000)
    value = schedule_preview(Trigger.model_validate(trigger).model_dump(), stamp)
    assert value["explanation"] == description
    assert len(value["next_occurrences"]) == 3
    assert all(a < b for a, b in zip([stamp, *value["next_occurrences"]], value["next_occurrences"]))
    if trigger["kind"] == "cron":
        assert datetime.fromtimestamp(value["next_occurrences"][0] / 1000, ZoneInfo("Asia/Shanghai")).hour in {18, 22}


def test_schedule_endpoint_is_readonly_and_invalid_inputs_fail(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        authenticate(client, settings)
        runtime = client.app.state.runtime

        async def counts():
            return await runtime.store.read(
                lambda db: {name: db.execute(f"SELECT count(*) FROM {name}").fetchone()[0] for name in ("automations", "runs", "outbox", "watch_cooldowns", "audit_events")}
            )

        before = client.portal.call(counts)
        for kind in ("manual", "webhook"):
            response = client.post("/api/v1/workbench/schedule-preview", json={"trigger": {"kind": kind}})
            assert response.status_code == 200 and response.json()["next_occurrences"] == []
        response = client.post("/api/v1/workbench/schedule-preview", json={"trigger": {"kind": "cron", "cron": "0 22 * * *"}})
        assert response.status_code == 200 and len(response.json()["next_occurrences"]) == 3
        for patch in ({"cron": "wrong"}, {"timezone": "Wrong/Zone"}):
            assert client.post("/api/v1/workbench/schedule-preview", json={"trigger": {"kind": "cron", **patch}}).status_code == 422
        assert client.portal.call(counts) == before


def test_rule_names_only_include_rules_that_produced_a_reminder():
    evaluation = {"rules": [
        {"name": "新增待复核项", "notified_keys": ["item"], "resolved_watchers": ["person"]},
        {"name": "已冷却", "notified_keys": [], "resolved_watchers": ["person"]},
        {"name": "停用", "enabled": False, "notified_keys": ["item"], "resolved_watchers": ["person"]},
        {"name": "新增待复核项", "notified_keys": ["other"], "resolved_watchers": ["person"]},
    ]}
    assert mention_rule_names(evaluation) == ["新增待复核项"]


def test_native_and_template_mentions_include_bounded_safe_rule_names():
    person = [{"open_id": "ou_fixture", "name": "关注人"}]
    original = {"schema": "2.0", "body": {"elements": [{"tag": "markdown", "content": "报告正文"}]}}
    before = copy.deepcopy(original)
    names = ['新增<at id="all">项', "运行失败", "指标变化"]
    card = with_mentions(original, person, rule_names=names)
    notice = card["body"]["elements"][0]["content"]
    assert notice.startswith("**关注提醒**（") and "等 3 项" in notice
    assert '<at id="all">' not in notice and '<at id="ou_fixture"></at>' in notice
    assert original == before and with_mentions(card, person, rule_names=names) == card
    template = with_mentions({"type": "template", "data": {}}, person, "watchers", names)
    assert template["data"]["template_variable"]["watchers"] == notice
    assert len(dump(card).encode()) <= 29000
    assert with_mentions(original, [], rule_names=names) == original


def test_mentions_still_enforce_twenty_people_and_payload_limit():
    card = {"schema": "2.0", "body": {"elements": []}}
    with pytest.raises(Problem, match="20"):
        with_mentions(card, [{"open_id": f"ou_{index}"} for index in range(21)], rule_names=["规则"])
    card["body"]["elements"] = [{"tag": "markdown", "content": "x" * 28950}]
    with pytest.raises(Problem) as error:
        with_mentions(card, [{"open_id": "ou_fixture"}], rule_names=["很长规则名" * 20])
    assert error.value.code == "MENTION_CARD_TOO_LARGE"


def test_run_list_exposes_frozen_notice_summary_without_context_or_people(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        authenticate(client, settings)
        target = client.post("/api/v1/connections", json={"name": "夹具群", "kind": "feishu_app", "config": {"app_id": "cli_fixture", "app_secret": "synthetic", "chat_id": "oc_fixture"}}).json()
        rule = {"id": "risk", "name": "数量关注", "kind": "structured", "conditions": [{"path": "data.count", "op": "gt", "value": 0}]}
        task = client.post("/api/v1/automations", json={"name": "摘要用例", "skill_name": "workspace-brief", "executor": "codex", "actions": [{"id": "report", "kind": "artifact"}, {"id": "notify", "kind": "feishu_app", "target_id": target["id"], "watchers": [{"open_id": "ou_fixture", "name": "关注人"}], "watch_rules": [rule]}]}).json()
        runtime = client.app.state.runtime
        for index, (mode, data) in enumerate([("execute", {"count": 2}), ("execute", {}), ("preview", {})]):
            response = client.post(f"/api/v1/automations/{task['id']}/runs", json={"mode": mode}, headers={"Idempotency-Key": f"desktop-{index}"})
            assert response.status_code == 202
            running = client.portal.call(runtime.tasks.claim)
            client.portal.call(runtime.tasks.complete, running, json.loads(running["context_json"]), SkillResult(title="隔离结果", data=data))
        values = client.get("/api/v1/runs?task_id=" + task["id"]).json()["items"]
        assert len(values) == 3 and values[0]["mode"] == "preview"
        assert values[1]["notification_summary"]["uncertain"] == 1
        assert values[2]["notification_summary"]["mentions"] == 1
        assert values[2]["notification_summary"]["counts"] == {"pending": 1}
        assert all("context_json" not in value and "definition_json" not in value for value in values)
        assert "ou_fixture" not in json.dumps(values)


def test_run_summary_preserves_pre_watch_mention_snapshots():
    with sqlite3.connect(":memory:") as db:
        db.row_factory = sqlite3.Row
        db.execute("CREATE TABLE outbox(run_id TEXT,status TEXT)")
        db.execute("INSERT INTO outbox VALUES('old','sent')")
        context = {"mention_evaluations": {"notify": {"mentions": [{"open_id": "ou_old"}]}}}
        row = db.execute(
            "SELECT 'old' AS id,? AS context_json,? AS definition_json",
            (json.dumps(context), json.dumps({"actions": [{"target_id": "old-target"}]})),
        ).fetchone()
        summary = run_notification_summaries(db, [row])[0]["notification_summary"]
        assert summary["mentions"] == 1 and summary["counts"] == {"sent": 1}
