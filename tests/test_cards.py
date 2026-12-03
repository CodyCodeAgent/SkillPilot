"""Presentation is tested through bound data, revision snapshots and actual Outbox payloads."""

import copy
import json

import pytest
from codyautomation.api import CardSave, create_app
from codyautomation.card_models import CardSpec
from codyautomation.cards import auto_spec, render
from codyautomation.config import Settings
from codyautomation.domain import ConnectionInput, Problem, RunRequest, SkillResult, TaskDefinition
from fastapi.testclient import TestClient
from pydantic import ValidationError

RESULT = {
    "title": "监控摘要",
    "body": "数据有据可查",
    "data": {
        "source_time": "2026-12-04T01:00:00+08:00",
        "count": 19,
        "pending": 1,
        "history": [{"day": "12-02", "value": 4}, {"day": "12-03", "value": 7}],
        "rows": [{"name": "A", "count": 3}, {"name": "B", "count": 5}],
    },
    "warnings": ["事件明细未提供"],
}
SPEC = {
    "theme": "auto",
    "metrics": [
        {"path": "data.count", "label": "送审轮次", "unit": "轮", "scope": "统计窗口；不是去重项目数"},
        {"path": "data.absent", "label": "未提供指标"},
    ],
    "blocks": [
        {
            "id": "trend",
            "kind": "line",
            "title": "实际历史",
            "path": "data.history",
            "label_key": "day",
            "value_key": "value",
            "scope": "同一口径的实际历史",
        },
        {"id": "rows", "kind": "table", "title": "明细", "path": "data.rows"},
    ],
}


def test_card_binds_values_native_components_and_keeps_missing_distinct_from_zero():
    original = copy.deepcopy(RESULT)
    output = render(SPEC, RESULT, run_id="run_test", status="completed")
    assert RESULT == original
    assert output["view"]["metrics"][0]["value"] == "19"
    assert output["view"]["metrics"][1]["value"] == "未提供"
    assert output["missing_fields"] == ["data.absent"]
    native = output["feishu_card"]
    assert native["schema"] == "2.0" and native["header"]["template"] == "orange"
    assert any(block["tag"] == "column_set" for block in native["body"]["elements"])
    table = next(block for block in native["body"]["elements"] if block["tag"] == "table")
    assert table["rows"][0]["count"] == "3"
    chart = next(block for block in native["body"]["elements"] if block["tag"] == "chart")
    assert chart["chart_spec"]["data"]["values"] == [
        {"label": "12-02", "value": 4},
        {"label": "12-03", "value": 7},
    ]


def test_generic_layout_handles_long_field_names_and_empty_tables():
    key = "business_" * 8
    result = {"title": "通用结果", "data": {key: 7, "rows": [{key: "已完成"}]}}
    spec, _, _ = auto_spec(result)
    output = render(spec, result)
    assert output["view"]["metrics"][0]["value"] == "7"
    assert len(output["view"]["blocks"][0]["columns"][0]["label"]) <= 60
    empty = render(spec, {**result, "data": {key: 7, "rows": []}})
    assert not any(element["tag"] == "table" for element in empty["feishu_card"]["body"]["elements"])
    assert "没有可展示" in empty["view"]["blocks"][0]["notice"]


def test_execution_success_does_not_force_business_green_and_theme_is_customizable():
    result = {**RESULT, "warnings": [], "data": {**RESULT["data"], "severity": "danger"}}
    assert render(SPEC, result, status="completed")["feishu_card"]["header"]["template"] == "red"
    custom = render({**SPEC, "theme": "purple"}, result)
    assert custom["view"]["theme"] == "purple" and custom["view"]["severity"] == "danger"
    assert render({}, {"title": "完成", "data": {}}, status="completed")["view"]["theme"] == "blue"


def test_card_date_keeps_source_timezone_and_metric_text_stays_literal():
    output = render(
        {"metrics": [{"path": "data.value", "label": "[名称]"}]},
        {
            "title": "来源数据",
            "data": {"source_time": "2026-12-04T00:50:14.598+08:00", "value": "[链接](https://example.com)"},
        },
    )
    assert output["view"]["subtitle"] == "2026-12-04 00:50:14.598（UTC+08:00）"
    metric = output["feishu_card"]["body"]["elements"][0]["columns"][0]
    assert "[链接]" not in metric["elements"][0]["content"]
    assert output["view"]["metrics"][0]["value"] == "[链接](https://example.com)"


def test_funnel_cannot_be_invented_from_unrelated_or_increasing_counts():
    with pytest.raises(ValidationError):
        CardSpec(blocks=[{"id": "bad", "kind": "funnel", "path": "data.rows"}])
    output = render(
        {
            "blocks": [
                {
                    "id": "f",
                    "kind": "funnel",
                    "path": "data.rows",
                    "label_key": "name",
                    "value_key": "count",
                    "scope": "同批记录逐阶段包含",
                }
            ]
        },
        RESULT,
    )
    assert "points" not in output["view"]["blocks"][0]
    assert not any(e["tag"] == "chart" for e in output["feishu_card"]["body"]["elements"])
    assert output["view"]["notices"]


def test_markdown_tables_are_converted_to_native_table_without_recalculating_values():
    result = {
        "title": "旧 Skill 结果",
        "body": "| 指标 | 数量 |\n|---|---|\n| 轮次 | 19 |\n| 项目 | 未提供 |",
        "data": {},
    }
    spec, method, _ = auto_spec(result)
    assert method == "automatic" and spec.blocks[0].kind == "table"
    card = render(spec, result)["feishu_card"]
    table = next(e for e in card["body"]["elements"] if e["tag"] == "table")
    assert table["rows"] == [{"c0": "轮次", "c1": "19"}, {"c0": "项目", "c1": "未提供"}]


@pytest.mark.parametrize(
    "spec",
    [
        {"theme": "html"},
        {"title_path": "data.__class__()"},
        {"report_base_url": "javascript:alert(1)"},
        {"report_base_url": "https://user:pass@example.com"},
        {"metrics": [{"label": "任意值", "path": "data.count", "value": 99}]},
    ],
)
def test_style_rejects_scripts_literal_metric_values_and_unsafe_urls(spec):
    with pytest.raises(ValidationError):
        CardSpec.model_validate(spec)


def test_link_opens_run_and_report_and_has_no_callback_or_arbitrary_script():
    output = render({**SPEC, "report_base_url": "https://work.example.com"}, RESULT, run_id="run_abc")
    buttons = [e for e in output["feishu_card"]["body"]["elements"] if e["tag"] == "button"]
    assert buttons[0]["behaviors"] == [
        {"type": "open_url", "default_url": "https://work.example.com/#runs?run=run_abc"}
    ]


def test_invalid_agent_suggestion_falls_back_to_real_fields_and_notices():
    spec, method, notes = auto_spec(
        {**RESULT, "presentation": {"metrics": [{"path": "data.count", "label": "数量", "value": 2000}]}}
    )
    assert method == "automatic" and notes
    assert render(spec, RESULT)["view"]["metrics"]


async def make_task(runtime, actions=None):
    target = await runtime.vault.save(
        ConnectionInput(name="卡片目标", kind="feishu_webhook", config={"url": "https://example.com/hook"})
    )
    task = await runtime.tasks.save(
        TaskDefinition(
            name="卡片任务",
            skill_name="workspace-brief",
            executor="codex",
            actions=actions
            or [
                {"id": "report", "kind": "artifact"},
                {"id": "notify", "kind": "feishu_webhook", "target_id": target["id"]},
            ],
        )
    )
    return task, target


async def test_saved_default_is_frozen_at_admission_and_outbox_keeps_actual_native_json(runtime):
    first = await runtime.cards.save(
        CardSave(
            skill_name="workspace-brief",
            name="自定义卡片",
            spec=CardSpec.model_validate({**SPEC, "theme": "blue"}),
            sample_result=RESULT,
            set_default=True,
        )
    )
    task, _ = await make_task(runtime)
    admitted = await runtime.tasks.admit(task["id"], RunRequest(mode="execute"), "style-1")
    run = await runtime.tasks.claim()
    assert json.loads(run["definition_json"])["_default_card_spec"]["theme"] == "blue"
    second = await runtime.cards.save(
        CardSave(
            skill_name="workspace-brief",
            name="新版",
            expected_revision=1,
            spec=CardSpec.model_validate({**SPEC, "theme": "purple"}),
            sample_result=RESULT,
            set_default=True,
        ),
        first["id"],
    )
    assert second["revision"] == 2
    await runtime.tasks.complete(run, {}, SkillResult.model_validate(RESULT))
    payload = await runtime.store.read(
        lambda db: db.execute("SELECT payload FROM outbox WHERE run_id=?", (admitted["run_id"],)).fetchone()[
            0
        ]
    )
    assert json.loads(payload)["feishu_card"]["header"]["template"] == "blue"
    again = await runtime.tasks.admit(task["id"], RunRequest(), "style-2")
    new = await runtime.tasks.claim()
    await runtime.tasks.complete(new, {}, SkillResult.model_validate(RESULT))
    detail = await runtime.tasks.get_run(again["run_id"])
    assert detail["context"]["card_previews"]["report"]["feishu_card"]["header"]["template"] == "purple"
    assert detail["deliveries"] == []


async def test_large_card_keeps_business_report_and_records_notification_render_error(runtime):
    spec = CardSpec.model_validate(
        {"blocks": [{"id": "part_" + str(i), "kind": "text", "path": "body"} for i in range(10)]}
    )
    await runtime.cards.save(
        CardSave(
            skill_name="workspace-brief", name="有界卡片", spec=spec, sample_result=RESULT, set_default=True
        )
    )
    task, _ = await make_task(runtime)
    admitted = await runtime.tasks.admit(task["id"], RunRequest(mode="execute"), "large-card")
    run = await runtime.tasks.claim()
    report = {**RESULT, "body": "真实报告" * 600}
    await runtime.tasks.complete(run, {}, SkillResult.model_validate(report))
    detail = await runtime.tasks.get_run(admitted["run_id"])
    assert detail["status"] == "completed" and detail["result"]["body"] == report["body"]
    payload = await runtime.store.read(
        lambda db: db.execute("SELECT payload FROM outbox WHERE run_id=?", (run["id"],)).fetchone()[0]
    )
    payload = json.loads(payload)
    assert payload["card_error"]["code"] == "CARD_TOO_LARGE"
    assert "feishu_card" not in payload


async def test_specific_style_revision_and_style_edits_preserve_business_state_epoch(runtime):
    saved = await runtime.cards.save(
        CardSave(
            skill_name="workspace-brief",
            name="固定样式",
            spec=CardSpec.model_validate(SPEC),
            sample_result=RESULT,
        )
    )
    task, target = await make_task(runtime)
    before = task["state_epoch"]
    definition = TaskDefinition.model_validate(
        {
            **task["definition"],
            "actions": [
                {
                    "id": "notify",
                    "kind": "feishu_webhook",
                    "target_id": target["id"],
                    "card_mode": "design",
                    "card_design_ref": {"id": saved["id"]},
                }
            ],
        }
    )
    modified = await runtime.tasks.save(definition, task["id"], 1)
    assert (
        modified["state_epoch"] == before
        and modified["definition"]["actions"][0]["card_design_ref"]["revision"] == 1
    )
    with pytest.raises(Problem, match="已更新"):
        await runtime.cards.save(
            CardSave(
                skill_name="workspace-brief",
                name="过期保存",
                expected_revision=99,
                spec=CardSpec(),
                sample_result=RESULT,
            ),
            saved["id"],
        )


async def test_card_preview_does_not_run_agent_or_create_notifications(runtime):
    before = await runtime.store.read(
        lambda db: (
            db.execute("SELECT COUNT(*) FROM runs").fetchone()[0],
            db.execute("SELECT COUNT(*) FROM outbox").fetchone()[0],
        )
    )
    generated = await runtime.cards.suggest("workspace-brief", sample_result=RESULT)
    assert generated["source"]["kind"] == "sample"
    await runtime.cards.preview("workspace-brief", generated["spec"], sample_result=RESULT)
    after = await runtime.store.read(
        lambda db: (
            db.execute("SELECT COUNT(*) FROM runs").fetchone()[0],
            db.execute("SELECT COUNT(*) FROM outbox").fetchone()[0],
        )
    )
    assert before == after


def test_card_api_session_csrf_binding_errors_and_save_readback(tmp_path):
    settings = Settings(data_dir=tmp_path / "data", key_path=tmp_path / "key")
    with TestClient(create_app(settings, workers=False)) as client:
        assert client.get("/api/v1/cards/designs").status_code == 401
        assert client.post("/api/v1/cards/refinements", json={}).status_code == 401
        login = client.post(
            "/api/v1/auth/login",
            json={
                "username": "admin",
                "password": (settings.data_dir / "initial-password").read_text().strip(),
            },
        ).json()
        body = {"skill_name": "workspace-brief", "spec": SPEC, "sample_result": RESULT}
        assert client.post("/api/v1/cards/preview", json=body).status_code == 403
        assert (
            client.post("/api/v1/cards/refinements", json={**body, "instruction": "改成蓝色"}).status_code
            == 403
        )
        client.headers["X-CSRF-Token"] = login["csrf_token"]
        client.post("/api/v1/auth/password", json={"password": "Only-Card-Test-Password-2026"})
        preview = client.post("/api/v1/cards/preview", json=body)
        assert preview.status_code == 200 and preview.json()["missing_fields"] == ["data.absent"]
        saved = client.post("/api/v1/cards/designs", json={**body, "name": "我的卡片", "set_default": True})
        assert saved.status_code == 201 and saved.json()["is_default"]
        loaded = client.get("/api/v1/cards/designs/" + saved.json()["id"]).json()
        assert loaded["spec"]["metrics"][0]["path"] == "data.count" and loaded["revision"] == 1
        assert client.get("/api/v1/cards/sources").status_code == 200
        assert (
            client.post(
                "/api/v1/cards/preview", json={**body, "sample_result": {"wrong": "shape"}}
            ).status_code
            == 422
        )
