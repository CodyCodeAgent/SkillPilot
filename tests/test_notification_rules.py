import copy
import json

import httpx
import pytest
from codyautomation.delivery import card
from codyautomation.domain import Action, ConnectionInput, MentionRule, Problem, RunRequest, SkillResult
from codyautomation.notification_rules import evaluate_rules, with_mentions
from conftest import task
from pydantic import ValidationError
from test_api import authenticate, logged_in
from test_feishu import feishu, lark_cli  # noqa: F401


def rule(**overrides):
    return {
        "id": "review",
        "name": "待复核提醒",
        "conditions": [{"path": "data.pending", "op": "gt", "value": 0}],
        "people": [{"open_id": "ou_reviewer", "name": "复核负责人"}],
        **overrides,
    }


@pytest.mark.parametrize(
    "data,op,expected,hit",
    [
        ({"pending": 3}, "gt", 0, True),
        ({"pending": 0}, "gt", 0, False),
        ({}, "ne", 0, False),
        ({"pending": "3"}, "gt", 0, False),
        ({"pending": True}, "eq", 1, False),
        ({"pending": "待复核"}, "eq", "待复核", True),
        ({"pending": ["异常", "待复核"]}, "contains", "待复核", True),
        ({"pending": None}, "exists", None, True),
        ({}, "not_exists", None, True),
    ],
)
def test_strict_conditions_and_missing_values(data, op, expected, hit):
    value = evaluate_rules(
        [rule(conditions=[{"path": "data.pending", "op": op, "value": expected}])], {"data": data}
    )
    assert bool(value["mentions"]) is hit


def test_combined_disabled_and_overlapping_rules_deduplicate_people():
    first = rule(
        conditions=[
            {"path": "data.pending", "op": "gt", "value": 0},
            {"path": "data.health", "op": "lt", "value": 0.9},
        ]
    )
    second = rule(id="backup", match="any", conditions=first["conditions"])
    off = rule(id="off", enabled=False, people=[{"open_id": "ou_other", "name": "其他人"}])
    value = evaluate_rules([first, second, off], {"data": {"pending": 1, "health": 1}})
    assert [r["matched"] for r in value["rules"]] == [False, True, False]
    assert [p["open_id"] for p in value["mentions"]] == ["ou_reviewer"]
    with pytest.raises(ValidationError):
        MentionRule.model_validate(rule(people=[{"open_id": "all", "name": "所有人"}]))
    with pytest.raises(ValidationError):
        Action(id="notify", kind="http", target_id="unused", mention_rules=[rule()])
    with pytest.raises(ValidationError):
        Action(
            id="notify",
            kind="feishu_app",
            target_id="unused",
            card_mode="template",
            card_template_ref={"id": "template", "revision": 1},
            mention_rules=[rule()],
        )


def test_mentions_preserve_original_card_and_are_idempotent_in_both_schemas():
    people = rule()["people"]
    for original in [
        {"schema": "2.0", "body": {"elements": [{"tag": "markdown", "content": "业务结果"}]}},
        {"elements": [{"tag": "markdown", "content": "业务结果"}]},
    ]:
        before = copy.deepcopy(original)
        rendered = with_mentions(original, people)
        assert original == before
        assert with_mentions(rendered, people) == rendered
        assert card({"feishu_card": rendered, "mentions": people}) == rendered
        assert json.dumps(rendered).count('<at id=\\"ou_reviewer\\"></at>') == 1
        assert "业务结果" in json.dumps(rendered, ensure_ascii=False)
    fallback = card({"title": "简报", "body": "报告", "run_id": "test", "mentions": people})
    assert "ou_reviewer" in json.dumps(fallback)
    with pytest.raises(Problem):
        with_mentions({"type": "template"}, people)


async def test_actual_run_freezes_mentions_and_preview_never_creates_delivery(runtime):
    target = await runtime.vault.save(
        ConnectionInput(
            name="测试通知群",
            kind="feishu_app",
            config={"app_id": "fixture", "app_secret": "test-only-secret", "chat_id": "oc_fixture"},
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
                "mention_rules": [rule(), rule(id="second")],
            },
        ],
    )
    for mode, pending, key in [("preview", 3, "preview"), ("execute", 3, "formal"), ("execute", 0, "normal")]:
        admitted = await runtime.tasks.admit(saved["id"], RunRequest(mode=mode), key)
        run = await runtime.tasks.claim()
        await runtime.tasks.complete(
            run,
            json.loads(run["context_json"]),
            SkillResult(title="巡检", body="业务报告", data={"pending": pending}),
        )
        finished = await runtime.tasks.get_run(admitted["run_id"])
        evaluation = finished["context"]["mention_evaluations"]["notify"]
        assert bool(evaluation["mentions"]) == bool(pending)
        if mode == "preview":
            assert finished["deliveries"] == []
        else:
            payload = await runtime.store.read(
                lambda db: json.loads(
                    db.execute("SELECT payload FROM outbox WHERE run_id=?", (run["id"],)).fetchone()[0]
                )
            )
            assert len(payload["mentions"]) == (1 if pending else 0)
            assert payload["mention_evaluation"] == evaluation
            assert (
                '<at id="ou_reviewer"></at>' in json.dumps(card(payload)).replace('\\"', '"')
                if pending
                else "<at" not in json.dumps(card(payload))
            )
            assert len(finished["deliveries"]) == 1


async def test_members_use_pinned_bot_and_paginate_without_exposing_secrets(feishu, lark_cli):  # noqa: F811
    target = await feishu.target("oc_test_group")
    first = await feishu.members(target["id"], target["revision"])
    assert first["items"][0]["open_id"] == "ou_reviewer" and first["next_cursor"]
    second = await feishu.members(target["id"], target["revision"], first["next_cursor"])
    assert second["items"][0]["open_id"] == "ou_second" and second["next_cursor"] is None
    query = json.loads((lark_cli.parent / "last-member-query.json").read_text())
    assert (
        "test-profile" in query
        and json.loads(query[query.index("--params") + 1])["chat_id"] == "oc_test_group"
    )
    assert "secret" not in json.dumps(first) and "token" not in json.dumps(first)
    (lark_cli.parent / "feishu-state.json").write_text(
        json.dumps({"logged_in": True, "app_id": "changed-app"})
    )
    with pytest.raises(Problem, match="身份已改变"):
        await feishu.members(target["id"])


async def test_open_api_members_use_selected_app(runtime):
    requests = []

    async def response(request):
        requests.append(request)
        if "tenant_access_token" in request.url.path:
            return httpx.Response(
                200, json={"code": 0, "tenant_access_token": "synthetic-members-token", "expire": 3600}
            )
        if "/bot/" in request.url.path:
            return httpx.Response(200, json={"code": 0, "bot": {"open_id": "ou_bot", "app_name": "测试 Bot"}})
        assert request.headers["authorization"] == "Bearer synthetic-members-token"
        assert str(request.url).endswith("/members?member_id_type=open_id&page_size=100")
        return httpx.Response(
            200,
            json={
                "code": 0,
                "data": {
                    "items": [{"member_id": "ou_reviewer", "name": "复核负责人"}],
                    "trigger_security_conf_limit": True,
                },
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(response)) as client:
        runtime.feishu.network = client
        target = await runtime.vault.save(
            ConnectionInput(
                name="应用群",
                kind="feishu_app",
                config={"app_id": "app_fixture", "app_secret": "test-only-secret", "chat_id": "oc_group"},
            )
        )
        result = await runtime.feishu.members(target["id"])
        assert result["limited"] and result["items"][0]["name"] == "复核负责人"
        assert result["app_id"] == "app_fixture"


def test_preview_auth_csrf_and_empty_data_are_read_only(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        url = "/api/v1/notifications/mentions/preview"
        assert client.post(url, json={"skill_name": "workspace-brief", "rules": [rule()]}).status_code == 401
        authenticate(client, settings)
        response = client.post(url, json={"skill_name": "workspace-brief", "rules": [rule()]})
        assert response.status_code == 200
        result = response.json()
        assert result["mentions"] == [] and not result["rules"][0]["conditions"][0]["found"]
        assert client.get("/api/v1/runs").json()["items"] == []
        assert client.get("/api/v1/automations").json()["items"] == []
        client.headers.pop("X-CSRF-Token", None)
        assert client.post(url, json={"skill_name": "workspace-brief", "rules": [rule()]}).status_code == 403
