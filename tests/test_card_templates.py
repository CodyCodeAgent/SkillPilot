"""CardKit template validation, binding, revision freeze and Outbox delivery tests."""

import json

import httpx
import pytest
from codyautomation.api import CardTemplateSave, create_app
from codyautomation.card_models import CardTemplateSpec
from codyautomation.cards import render_template
from codyautomation.config import Settings
from codyautomation.domain import ConnectionInput, Problem, RunRequest, SkillResult, TaskDefinition
from fastapi.testclient import TestClient
from pydantic import ValidationError

TEMPLATE_SPEC = {
    "template_id": "AAqigYkzabcef",
    "template_version_name": "1.0.0",
    "editor_url": "https://open.larkoffice.com/cardkit?tpl=AAqigYkzabcef",
    "variables": [
        {"name": "title", "kind": "string", "required": True, "path": "title"},
        {"name": "zero_count", "kind": "number", "required": True, "path": "data.zero"},
        {"name": "flag", "kind": "boolean", "required": True, "path": "data.ok"},
        {"name": "rows", "kind": "array", "required": False, "path": "data.rows"},
        {"name": "fallback_note", "kind": "string", "required": False, "path": "data.missing", "default": "无备注"},
    ],
}

SAMPLE_RESULT = {
    "title": "巡检报告",
    "body": "正文内容",
    "data": {
        "zero": 0,
        "ok": False,
        "rows": [{"name": "A", "val": 1}],
    },
    "warnings": [],
}


def test_template_spec_validation_rules():
    spec = CardTemplateSpec.model_validate(TEMPLATE_SPEC)
    assert spec.template_id == "AAqigYkzabcef"
    assert spec.template_version_name == "1.0.0"

    with pytest.raises(ValidationError):
        CardTemplateSpec.model_validate({**TEMPLATE_SPEC, "template_version_name": "   "})

    with pytest.raises(ValidationError):
        CardTemplateSpec.model_validate(
            {
                **TEMPLATE_SPEC,
                "variables": [{"name": "x", "kind": "string", "path": "data.a + data.b"}],
            }
        )

    with pytest.raises(ValidationError):
        CardTemplateSpec.model_validate(
            {
                **TEMPLATE_SPEC,
                "variables": [
                    {"name": "dup", "kind": "string", "path": "title"},
                    {"name": "dup", "kind": "string", "path": "body"},
                ],
            }
        )

    with pytest.raises(ValidationError):
        CardTemplateSpec.model_validate(
            {**TEMPLATE_SPEC, "editor_url": "https://user:pass@open.larkoffice.com/cardkit"}
        )


def test_render_template_preserves_zero_and_false_and_enforces_types():
    out = render_template(TEMPLATE_SPEC, SAMPLE_RESULT, run_id="run_1", strict=True)
    card = out["feishu_card"]
    assert card == {
        "type": "template",
        "data": {
            "template_id": "AAqigYkzabcef",
            "template_version_name": "1.0.0",
            "template_variable": {
                "title": "巡检报告",
                "zero_count": 0,
                "flag": False,
                "rows": [{"name": "A", "val": 1}],
                "fallback_note": "无备注",
            },
        },
    }
    assert out["errors"] == []

    # Type mismatch (bool is not a number) & missing required under strict=True
    bad_result = {"title": "巡检", "body": "", "data": {"zero": True}}
    preview_err = render_template(TEMPLATE_SPEC, bad_result, strict=False)
    assert len(preview_err["errors"]) == 2
    with pytest.raises(Problem) as exc:
        render_template(TEMPLATE_SPEC, bad_result, strict=True)
    assert exc.value.code == "CARD_TEMPLATE_BINDING_INVALID"


async def test_task_freezes_template_revision_and_retry_keeps_snapshot(runtime):
    model = await runtime.vault.save(
        ConnectionInput(name="模型", kind="model", config={"model": "m", "api_key": "k"})
    )
    target = await runtime.vault.save(
        ConnectionInput(
            name="飞书测试群",
            kind="feishu_webhook",
            config={"url": "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook"},
        )
    )
    saved = await runtime.cards.save_template(
        CardTemplateSave(
            skill_name="workspace-brief",
            name="模板绑定",
            spec=CardTemplateSpec.model_validate(TEMPLATE_SPEC),
            sample_result=SAMPLE_RESULT,
        )
    )
    task = await runtime.tasks.save(
        TaskDefinition.model_validate(
            {
                "name": "模板任务",
                "skill_name": "workspace-brief",
                "model_ref": {"id": model["id"]},
                "actions": [
                    {"id": "report", "kind": "artifact", "when": "always"},
                    {
                        "id": "notify",
                        "kind": "feishu_webhook",
                        "target_id": target["id"],
                        "card_mode": "template",
                        "card_template_ref": {"id": saved["id"]},
                    },
                ],
            }
        )
    )
    assert task["definition"]["actions"][1]["card_template_ref"]["revision"] == 1

    # Updating template to r2 with version 2.0.0 must not mutate pinned task or admitted run
    await runtime.cards.save_template(
        CardTemplateSave(
            skill_name="workspace-brief",
            name="模板绑定",
            expected_revision=1,
            spec=CardTemplateSpec.model_validate({**TEMPLATE_SPEC, "template_version_name": "2.0.0"}),
            sample_result=SAMPLE_RESULT,
        ),
        saved["id"],
    )
    with pytest.raises(Problem) as conflict:
        await runtime.cards.save_template(
            CardTemplateSave(
                skill_name="workspace-brief",
                name="冲突",
                expected_revision=1,
                spec=CardTemplateSpec.model_validate(TEMPLATE_SPEC),
                sample_result=SAMPLE_RESULT,
            ),
            saved["id"],
        )
    assert conflict.value.status == 409

    await runtime.tasks.admit(task["id"], RunRequest(mode="execute"), "tpl-freeze")
    run = await runtime.tasks.claim()
    await runtime.tasks.complete(run, {}, SkillResult.model_validate(SAMPLE_RESULT))
    payload_row = await runtime.store.read(
        lambda db: db.execute("SELECT id, payload FROM outbox WHERE run_id=?", (run["id"],)).fetchone()
    )
    payload = json.loads(payload_row["payload"])
    assert payload["feishu_card"]["type"] == "template"
    assert payload["feishu_card"]["data"]["template_version_name"] == "1.0.0"
    assert payload["feishu_card"]["data"]["template_variable"]["zero_count"] == 0

    # Simulate webhook send & failure, verify retry keeps exact snapshot
    sent_bodies = []

    async def fake_request(method, url, **kwargs):
        sent_bodies.append(kwargs["json"])
        return httpx.Response(200, json={"code": 99999, "msg": "permission denied"})

    runtime.delivery.network.request = fake_request
    intent = await runtime.delivery.claim()
    status, receipt, err = await runtime.delivery.send(intent)
    assert status == "failed" and "模板" in err
    await runtime.delivery.finish(intent, status, receipt, err)
    assert sent_bodies[0]["card"]["data"]["template_version_name"] == "1.0.0"

    await runtime.delivery.retry(payload_row["id"], True, "再试一次")
    intent2 = await runtime.delivery.claim()
    await runtime.delivery.send(intent2)
    assert len(sent_bodies) == 2
    assert sent_bodies[1] == sent_bodies[0]


async def test_template_binding_failure_preserves_completed_business_report(runtime):
    model = await runtime.vault.save(
        ConnectionInput(name="模型", kind="model", config={"model": "m", "api_key": "k"})
    )
    target = await runtime.vault.save(
        ConnectionInput(
            name="飞书应用",
            kind="feishu_app",
            config={"app_id": "cli_test", "app_secret": "sec_test", "chat_id": "oc_12345"},
        )
    )
    saved = await runtime.cards.save_template(
        CardTemplateSave(
            skill_name="workspace-brief",
            name="严格模板",
            spec=CardTemplateSpec.model_validate(TEMPLATE_SPEC),
            sample_result=SAMPLE_RESULT,
        )
    )
    task = await runtime.tasks.save(
        TaskDefinition.model_validate(
            {
                "name": "严格任务",
                "skill_name": "workspace-brief",
                "model_ref": {"id": model["id"]},
                "actions": [
                    {"id": "report", "kind": "artifact", "when": "always"},
                    {
                        "id": "notify",
                        "kind": "feishu_app",
                        "target_id": target["id"],
                        "card_mode": "template",
                        "card_template_ref": {"id": saved["id"]},
                    },
                ],
            }
        )
    )
    admitted = await runtime.tasks.admit(task["id"], RunRequest(mode="execute"), "tpl-err")
    run = await runtime.tasks.claim()
    # Missing required data.zero & data.ok
    await runtime.tasks.complete(run, {}, SkillResult.model_validate({"title": "ok", "body": "业务报告完整"}))
    detail = await runtime.tasks.get_run(admitted["run_id"])
    assert detail["status"] == "completed"
    assert detail["result"]["body"] == "业务报告完整"
    payload = json.loads(
        await runtime.store.read(
            lambda db: db.execute("SELECT payload FROM outbox WHERE run_id=?", (run["id"],)).fetchone()[0]
        )
    )
    assert payload["card_error"]["code"] == "CARD_TEMPLATE_BINDING_INVALID"
    assert "feishu_card" not in payload


async def test_webhook_20kb_template_limit_enforced(runtime):
    target = await runtime.vault.save(
        ConnectionInput(
            name="群Webhook",
            kind="feishu_webhook",
            config={"url": "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook"},
        )
    )
    big_card = {
        "type": "template",
        "data": {
            "template_id": "AAqigYkzabcef",
            "template_version_name": "1.0.0",
            "template_variable": {"title": "a" * 21000},
        },
    }
    status, receipt, err = await runtime.delivery.send_target(
        {**target, "config": {"url": "https://open.feishu.cn/open-apis/bot/v2/hook/test-hook"}},
        {"feishu_card": big_card, "title": "big", "body": "", "run_id": "r1"},
        "k1",
    )
    assert status == "failed" and receipt["code"] == "WEBHOOK_PAYLOAD_TOO_LARGE"
    assert "20 KB" in err


def test_card_template_api_lifecycle(tmp_path):
    settings = Settings(data_dir=tmp_path / "data", key_path=tmp_path / "key")
    with TestClient(create_app(settings, workers=False)) as client:
        assert client.get("/api/v1/card-templates").status_code == 401
        login = client.post(
            "/api/v1/auth/login",
            json={
                "username": "admin",
                "password": (settings.data_dir / "initial-password").read_text().strip(),
            },
        ).json()
        body = {
            "skill_name": "workspace-brief",
            "name": "API模板",
            "spec": TEMPLATE_SPEC,
            "sample_result": SAMPLE_RESULT,
        }
        assert client.post("/api/v1/card-templates", json=body).status_code == 403
        client.headers["X-CSRF-Token"] = login["csrf_token"]
        client.post("/api/v1/auth/password", json={"password": "Only-Template-Test-2026"})

        prev = client.post(
            "/api/v1/card-templates/preview",
            json={"skill_name": "workspace-brief", "spec": TEMPLATE_SPEC, "sample_result": SAMPLE_RESULT},
        )
        assert prev.status_code == 200
        assert prev.json()["feishu_card"]["data"]["template_variable"]["flag"] is False

        created = client.post("/api/v1/card-templates", json=body)
        assert created.status_code == 201
        tid = created.json()["id"]
        assert client.get("/api/v1/card-templates").json()["items"][0]["id"] == tid
        assert client.get(f"/api/v1/card-templates/{tid}").json()["revision"] == 1

        updated = client.put(
            f"/api/v1/card-templates/{tid}",
            json={
                **body,
                "expected_revision": 1,
                "spec": {**TEMPLATE_SPEC, "template_version_name": "1.0.1"},
            },
        )
        assert updated.status_code == 200 and updated.json()["revision"] == 2
        assert (
            client.put(f"/api/v1/card-templates/{tid}", json={**body, "expected_revision": 1}).status_code
            == 409
        )
