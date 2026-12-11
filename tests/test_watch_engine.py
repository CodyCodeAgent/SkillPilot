import copy

import pytest
from codyautomation.domain import Action, WatchRule
from codyautomation.notification_rules import evaluate_watch, filter_cooldowns, watch_condition, with_mentions
from pydantic import ValidationError


def action(**changes):
    rule = {
        "id": "risk",
        "name": "关注变化",
        "kind": "structured",
        "conditions": [{"path": "data.count", "op": "gt", "value": 0}],
    }
    return Action.model_validate(
        {
            "id": "notify",
            "kind": "feishu_app",
            "target_id": "target",
            "watchers": [{"open_id": "ou_watch", "name": "关注人", "app_id": "cli_fixture"}],
            "watch_rules": [rule],
            **changes,
        }
    ).model_dump()


def test_schema_defaults_and_legacy_conversion_do_not_mutate_input():
    old = {
        "id": "notify",
        "kind": "feishu_app",
        "target_id": "target",
        "mention_rules": [
            {
                "id": "legacy",
                "name": "旧条件",
                "conditions": [{"path": "data.count", "op": "gt", "value": 0}],
                "people": [{"open_id": "ou_watch", "name": "关注人"}],
            }
        ],
    }
    before = copy.deepcopy(old)
    converted = Action.model_validate(old)
    assert old == before and converted.watchers[0].open_id == "ou_watch"
    assert converted.watch_rules[0].watcher_mode == "override"
    assert converted.delivery_mode == "always_mention_on_hit"
    assert converted.watch_policy.on_uncertain == "record_only"
    assert WatchRule(id="failure", name="运行异常", kind="run_status").run_statuses == ["failed", "timeout"]
    with pytest.raises(ValidationError):
        Action.model_validate({**action(), "watchers": []})


@pytest.mark.parametrize(
    "op,current,previous,hit",
    [
        ("increased", 3, 2, True),
        ("decreased", 2, 3, True),
        ("changed", "a", "a", False),
        ("changed", {"a": 1}, {"a": 2}, True),
        ("new_items", ["a", "b"], ["a"], True),
        ("new_items", ["a"], ["a", "b"], False),
    ],
)
def test_delta_uses_explicit_formal_baseline(op, current, previous, hit):
    result = watch_condition(
        {"path": "data.value", "op": op},
        {"data": {"value": current}},
        {"id": "baseline", "result": {"data": {"value": previous}}},
    )
    assert result["verdict"] == ("triggered" if hit else "not_triggered")
    assert (
        watch_condition({"path": "data.value", "op": op}, {"data": {"value": current}}, None)["verdict"]
        == "uncertain"
    )


@pytest.mark.parametrize(
    "data",
    [{}, {"count": "1"}, {"count": True}, {"count": None}, {"count": float("nan")}, {"count": float("inf")}],
)
def test_absence_and_type_mismatch_are_uncertain(data):
    evaluated = evaluate_watch(action(), {"data": data})
    snapshot, writes = filter_cooldowns(evaluated, action(), {"data": data})
    assert snapshot["rules"][0]["verdict"] == "uncertain"
    assert snapshot["mentions"] == [] and writes == []
    assert snapshot["summary"]["uncertain"] == 1


def test_all_any_three_state_and_uncertain_policy():
    config = action()
    config["watch_rules"][0]["conditions"] += [{"path": "data.unknown", "op": "gt", "value": 0}]
    for mode, count, expected in [
        ("all", 0, "not_triggered"),
        ("all", 1, "uncertain"),
        ("any", 1, "triggered"),
        ("any", 0, "uncertain"),
    ]:
        config["watch_rules"][0]["match"] = mode
        value = evaluate_watch(config, {"data": {"count": count}})
        assert value["rules"][0]["verdict"] == expected
    config["watch_policy"]["on_uncertain"] = "mention_watchers"
    current, updates = filter_cooldowns(evaluate_watch(config, {"data": {}}), config, {"data": {}})
    assert len(current["mentions"]) == 1 and updates


def test_cooldown_only_on_hit_and_different_keys():
    config = action(delivery_mode="only_on_hit")
    config["watch_rules"][0]["dedup_key_path"] = "data.item"
    result = {"data": {"count": 1, "item": "a"}}
    before = evaluate_watch(config, result, evaluated_at=1000)
    first, writes = filter_cooldowns(before, config, result, now=1000)
    records = {(rule, key): timestamp for rule, key, timestamp in writes}
    second, skipped = filter_cooldowns(before, config, result, cooldowns=records, now=2000)
    assert first["should_send_card"] and len(first["mentions"]) == 1
    assert not second["should_send_card"] and not skipped
    assert second["suppressed_reason"] == "only_on_hit_no_trigger"
    assert second["summary"]["cooldown_skipped"] == 1
    different = {"data": {"count": 1, "item": "b"}}
    assert filter_cooldowns(evaluate_watch(config, different), config, different, records, now=2000)[0][
        "mentions"
    ]
    assert filter_cooldowns(before, config, result, records, now=3601001)[0]["mentions"]
    assert before["summary"]["cooldown_skipped"] == 0


def test_cardkit_declared_variable_and_native_top_notice():
    people = action()["watchers"]
    template = {"type": "template", "data": {"template_variable": {"body": "原内容"}}}
    rendered = with_mentions(template, people, "watch_mentions")
    assert "关注提醒" in rendered["data"]["template_variable"]["watch_mentions"]
    assert rendered["data"]["template_variable"]["body"] == "原内容"
    assert template["data"]["template_variable"] == {"body": "原内容"}
    native = with_mentions({"schema": "2.0", "body": {"elements": []}}, people)
    assert native["body"]["elements"][0]["content"].startswith("**关注提醒**")
    from codyautomation.card_models import CardTemplateSpec

    with pytest.raises(ValidationError):
        CardTemplateSpec(
            template_id="fixture_template",
            template_version_name="1.0",
            mention_var="notice",
            variables=[{"name": "notice", "kind": "number", "path": "data.count"}],
        )
