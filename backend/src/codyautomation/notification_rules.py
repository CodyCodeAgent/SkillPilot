"""Deterministic, fail-closed evaluation of user-configured group mentions."""

from __future__ import annotations

import copy
import re

from .cards import MISSING, lookup
from .domain import MentionRule, Problem
from .store import dump


def evaluate_condition(condition, result):
    value = lookup(result, condition["path"])
    op, expected = condition["op"], condition.get("value")
    found = value is not MISSING
    matched, reason = False, "条件未满足"
    if op in {"exists", "not_exists"}:
        matched = found if op == "exists" else not found
        reason = "字段存在" if found else "结果未提供此字段"
    elif not found:
        reason = "结果未提供此字段，不触发提醒"
    else:
        number = type(value) in {int, float} and type(expected) in {int, float}
        same_type = type(value) is type(expected) or number
        if op in {"gt", "gte", "lt", "lte"}:
            if number:
                matched = {
                    "gt": value > expected,
                    "gte": value >= expected,
                    "lt": value < expected,
                    "lte": value <= expected,
                }[op]
            else:
                reason = "字段不是数值，不触发提醒"
        elif op in {"eq", "ne"}:
            if same_type:
                matched = (value == expected) if op == "eq" else (value != expected)
            else:
                reason = "字段和值类型不同，不触发提醒"
        elif op == "contains":
            if isinstance(value, str) and isinstance(expected, str):
                matched = expected in value
            elif isinstance(value, list):
                matched = any(
                    (type(v) is type(expected) or type(v) in {int, float} and type(expected) in {int, float})
                    and v == expected
                    for v in value
                )
            else:
                reason = "字段不是文本或列表，不触发提醒"
    if matched:
        reason = "条件满足"
    observed = None if not found else value if not isinstance(value, (dict, list)) else f"{len(value)} 个条目"
    if isinstance(observed, str):
        observed = observed[:200]
    return {**condition, "found": found, "observed": observed, "matched": matched, "reason": reason}


def evaluate_rules(rules, result):
    outcomes, people = [], {}
    for raw in rules:
        rule = MentionRule.model_validate(raw).model_dump()
        conditions = [evaluate_condition(c, result) for c in rule["conditions"]]
        matched = rule["enabled"] and (
            all(c["matched"] for c in conditions)
            if rule["match"] == "all"
            else any(c["matched"] for c in conditions)
        )
        outcomes.append(
            {
                "id": rule["id"],
                "name": rule["name"],
                "enabled": rule["enabled"],
                "matched": matched,
                "conditions": conditions,
                "people": rule["people"],
            }
        )
        if matched:
            people.update({p["open_id"]: p for p in rule["people"]})
    return {"rules": outcomes, "mentions": list(people.values())}


def mention_rule_names(evaluation):
    return list(
        dict.fromkeys(
            r["name"]
            for r in (evaluation or {}).get("rules", [])
            if r.get("enabled", True) and r.get("notified_keys") and r.get("resolved_watchers")
        )
    )


def with_mentions(card, people, mention_var=None, rule_names=None):
    if not people:
        return card
    if len(people) > 20 or any(
        not re.fullmatch(r"ou_[A-Za-z0-9_-]{1,100}", str(p.get("open_id", ""))) for p in people
    ):
        raise Problem("INVALID_MENTIONS", "关注人 ID 无效或超过 20 人")
    names = list(dict.fromkeys(rule_names or []))
    # Rule names are user text, not Markdown or Feishu markup.
    shown = [re.sub(r"[<>\[\]()*_`\r\n&]", "", str(name))[:32] for name in names[:2]]
    suffix = "（" + "、".join(shown) + (f" 等 {len(names)} 项" if len(names) > 2 else "") + "）" if shown else ""
    notice_text = "**关注提醒**" + suffix + " "
    if card.get("type") == "template":
        if not mention_var or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,79}", mention_var):
            raise Problem(
                "WATCH_TEMPLATE_UNSUPPORTED", "官方模板未声明提及变量，请改用原生卡片或配置 mention_var"
            )
        result = copy.deepcopy(card)
        result.setdefault("data", {}).setdefault("template_variable", {})[mention_var] = (
            notice_text + " ".join(f'<at id="{p["open_id"]}"></at>' for p in people)
        )
        if len(dump(result).encode()) > 29000:
            raise Problem("MENTION_CARD_TOO_LARGE", "加入关注提醒后的卡片过大，请精简卡片内容")
        return result
    ids = list(dict.fromkeys(p["open_id"] for p in people))
    if len(ids) > 20 or any(not re.fullmatch(r"ou_[A-Za-z0-9_-]{1,100}", value) for value in ids):
        raise Problem("INVALID_MENTIONS", "关注人 ID 无效或超过 20 人")
    result = copy.deepcopy(card)
    elements = (
        result.setdefault("body", {}).setdefault("elements", [])
        if result.get("schema") == "2.0"
        else result.setdefault("elements", [])
    )
    notice = {
        "tag": "markdown",
        "content": notice_text + " ".join(f'<at id="{value}"></at>' for value in ids),
    }
    if not elements or elements[0] != notice:
        elements.insert(0, notice)
    if len(dump(result).encode()) > 29000:
        raise Problem("MENTION_CARD_TOO_LARGE", "加入负责人提醒后的卡片过大，请精简卡片内容")
    return result


# The legacy bool helpers above remain available for old callers. New watch APIs and
# lifecycle hooks use the three-state evaluator below; absence is never healthy.
def canonical_action(raw):
    from .domain import Action

    return {
        **raw,
        **Action.model_validate({k: v for k, v in raw.items() if not k.startswith("_")}).model_dump(),
    }


def evidence_value(value):
    if value is MISSING:
        return None
    if isinstance(value, (dict, list)):
        encoded = dump(value)
        return value if len(encoded) <= 2000 else {"excerpt": encoded[:1800], "truncated": True}
    return value[:1000] if isinstance(value, str) else value


def watch_condition(condition, result, baseline):
    from .domain import DELTA_OPS

    c = condition if isinstance(condition, dict) else condition.model_dump()
    observed = lookup(result or {}, c["path"])
    before = lookup((baseline or {}).get("result") or {}, c["path"])
    item = {
        "path": c["path"],
        "op": c["op"],
        "expected": c.get("value"),
        "observed": evidence_value(observed),
        "baseline": evidence_value(before),
        "verdict": "uncertain",
        "reason": "",
    }
    if observed is MISSING:
        item["reason"] = "结果缺少字段 " + c["path"]
        return item
    op, expected = c["op"], c.get("value")
    if op in DELTA_OPS and (not baseline or before is MISSING):
        item["reason"] = "尚无历史正式基线运行，无法比对变化" if not baseline else "基线缺少字段 " + c["path"]
        return item
    try:
        import math

        if any(
            type(v) is float and not math.isfinite(v)
            for v in ((observed, expected, before) if op in DELTA_OPS else (observed, expected))
        ):
            raise ValueError("比较值不是有限数值")
        numeric = type(observed) in {int, float} and type(expected) in {int, float}
        if op in {"increased", "decreased"}:
            if type(observed) not in {int, float} or type(before) not in {int, float}:
                raise ValueError("当前值或基线不是数值")
            hit = observed > before if op == "increased" else observed < before
        elif op == "new_items":
            if not isinstance(observed, list) or not isinstance(before, list):
                raise ValueError("新增条目比较需要当前值和基线均为列表")
            old = {dump(v) for v in before}
            added = [v for v in observed if dump(v) not in old]
            item["new_items"] = evidence_value(added)
            hit = bool(added)
        elif op == "changed":
            if not (
                type(observed) is type(before)
                or type(observed) in {int, float}
                and type(before) in {int, float}
            ):
                raise ValueError("当前值与基线类型不同")
            hit = dump(observed) != dump(before) if isinstance(observed, (dict, list)) else observed != before
        elif op in {"gt", "gte", "lt", "lte"}:
            if not numeric:
                raise ValueError("字段与条件值必须是数值")
            hit = {
                "gt": observed > expected,
                "gte": observed >= expected,
                "lt": observed < expected,
                "lte": observed <= expected,
            }[op]
        elif op in {"eq", "ne"}:
            if not (type(observed) is type(expected) or numeric):
                raise ValueError("字段和值类型不同")
            hit = observed == expected if op == "eq" else observed != expected
        elif op == "contains":
            if isinstance(observed, str) and isinstance(expected, str):
                hit = expected in observed
            elif isinstance(observed, list):
                hit = any(
                    (type(v) is type(expected) or type(v) in {int, float} and type(expected) in {int, float})
                    and v == expected
                    for v in observed
                )
            else:
                raise ValueError("包含比较需要文本或列表")
        elif op in {"exists", "not_exists"}:
            hit = op == "exists"
        else:
            raise ValueError("不支持的条件算子")
        item.update(
            verdict="triggered" if hit else "not_triggered", reason="条件满足" if hit else "条件未满足"
        )
    except (ValueError, TypeError, OverflowError):
        item["reason"] = "字段类型不匹配或比较失败，无法判断"
    return item


def combine_verdicts(items, match):
    values = [v["verdict"] for v in items]
    if match == "all":
        return (
            "not_triggered"
            if "not_triggered" in values
            else "uncertain"
            if "uncertain" in values or not values
            else "triggered"
        )
    return (
        "triggered"
        if "triggered" in values
        else "uncertain"
        if "uncertain" in values or not values
        else "not_triggered"
    )


def evaluate_watch(action, result=None, baseline=None, lifecycle=None, semantic=None, evaluated_at=None):
    from .domain import WatchRule
    from .store import now_ms

    action = canonical_action(action)
    stamp = evaluated_at if evaluated_at is not None else now_ms()
    status = (lifecycle or {}).get("status", "completed")
    outcomes = []
    for raw in action["watch_rules"]:
        r = WatchRule.model_validate(raw).model_dump()
        watchers = action["watchers"] if r["watcher_mode"] == "inherit" else r["watchers"]
        evidence, reason, verdict = [], "规则已停用", "not_triggered"
        if r["enabled"]:
            if r["kind"] == "run_status":
                verdict = "triggered" if status in r["run_statuses"] else "not_triggered"
                reason = "本次运行状态：" + status
                evidence = [{"path": "run.status", "observed": status, "verdict": verdict}]
            elif r["kind"] == "structured":
                evidence = [watch_condition(c, result, baseline) for c in r["conditions"]]
                verdict = combine_verdicts(evidence, r["match"])
                reason = "；".join(c["reason"] + "（" + c["path"] + "）" for c in evidence)
            elif r["kind"] == "skill_event":
                events = (result or {}).get("events")
                if not isinstance(events, list) or any(
                    not isinstance(e, dict) or not isinstance(e.get("type"), str) for e in events
                ):
                    verdict, reason = "uncertain", "本次运行未提供有效 Skill 事件"
                else:
                    matching = [
                        e for e in events if isinstance(e, dict) and e.get("type") in r["event_types"]
                    ]
                    verdict = "triggered" if matching else "not_triggered"
                    reason = "匹配到 " + str(len(matching)) + " 个 Skill 事件"
                    evidence = [{"path": "events", "observed": evidence_value(matching), "verdict": verdict}]
            else:
                output = (semantic or {}).get(r["id"]) or {}
                verdict = output.get("verdict", "uncertain")
                if verdict not in {"triggered", "not_triggered", "uncertain"}:
                    verdict = "uncertain"
                reason = str(output.get("reason") or "尚未执行语义判断")[:1000]
                evidence = output.get("evidence", []) if isinstance(output.get("evidence", []), list) else []
        if r["enabled"] and not watchers:
            verdict, reason = "uncertain", "未配置可用关注人"
        outcomes.append(
            {
                "id": r["id"],
                "name": r["name"],
                "kind": r["kind"],
                "enabled": r["enabled"],
                "verdict": verdict,
                "reason": reason,
                "evidence": evidence,
                "resolved_watchers": watchers,
                "watcher_mode": r["watcher_mode"],
                "cooldown_minutes": r["cooldown_minutes"],
                "dedup_key_path": r["dedup_key_path"],
                "cooldown_skipped_keys": [],
                "evaluated_at": stamp,
            }
        )
    return {
        "schema_version": 1,
        "delivery_mode": action["delivery_mode"],
        "on_uncertain": action["watch_policy"]["on_uncertain"],
        "baseline_run_id": (baseline or {}).get("id"),
        "should_send_card": True,
        "suppressed_reason": None,
        "mentions": [],
        "rules": outcomes,
        "summary": {"triggered": 0, "not_triggered": 0, "uncertain": 0, "cooldown_skipped": 0},
    }


def dedup_keys(rule, result, baseline=None):
    import hashlib

    path = rule.get("dedup_key_path")
    if not path:
        return ["__rule__"], "当前按整条规则冷却；按事项去重需配置唯一标识字段"
    value = lookup(result or {}, path)
    if value is MISSING or value is None:
        return ["__rule__"], "去重字段缺失，按整条规则冷却：" + path
    # A new_items condition notifies only about newly added values at this path.
    if any(e.get("op") == "new_items" and e.get("path") == path for e in rule.get("evidence", [])):
        old = lookup((baseline or {}).get("result") or {}, path)
        if isinstance(value, list) and isinstance(old, list):
            prior = {dump(v) for v in old}
            value = [v for v in value if dump(v) not in prior]
    values = value if isinstance(value, list) else [value]
    if not values:
        return ["__rule__"], "去重字段为空，按整条规则冷却"
    return list(dict.fromkeys("sha256:" + hashlib.sha256(dump(v).encode()).hexdigest() for v in values)), ""


def filter_cooldowns(evaluation, action, result=None, cooldowns=None, now=None, baseline=None):
    from .store import now_ms

    value = copy.deepcopy(evaluation)
    action = canonical_action(action)
    stamp = now if now is not None else now_ms()
    records = cooldowns or {}
    mentions, writes = {}, []
    active = [r for r in value["rules"] if r["enabled"]]
    for r in active:
        keys, warning = dedup_keys(r, result, baseline)
        if warning:
            r["cooldown_note"] = warning
        if r.get("dedup_key_path") and "字段缺失" in warning and r["verdict"] == "triggered":
            r["verdict"], r["reason"] = "uncertain", warning
        eligible = (
            r["verdict"] == "triggered"
            or r["verdict"] == "uncertain"
            and value["on_uncertain"] == "mention_watchers"
        )
        if eligible:
            fresh = []
            for key in keys:
                last = records.get((r["id"], key))
                if (
                    last is not None
                    and r["cooldown_minutes"] > 0
                    and stamp - last < r["cooldown_minutes"] * 60000
                ):
                    r["cooldown_skipped_keys"].append(key)
                else:
                    fresh.append(key)
            r["notified_keys"] = fresh
            if fresh and r["resolved_watchers"]:
                mentions.update({p["open_id"]: p for p in r["resolved_watchers"]})
                writes.extend((r["id"], key, stamp) for key in fresh)
        value["summary"][r["verdict"]] += 1
        value["summary"]["cooldown_skipped"] += len(r["cooldown_skipped_keys"])
    value["mentions"] = list(mentions.values())
    if value["delivery_mode"] == "only_on_hit" and active and not mentions:
        value["should_send_card"] = False
        value["suppressed_reason"] = "only_on_hit_no_trigger"
    return value, writes


def system_failure_payload(task_name, run_id, lifecycle):
    import html

    status = lifecycle.get("status", "failed")
    labels = {"failed": "执行失败", "timeout": "执行超时", "cancelled": "运行已取消"}
    title = task_name + " · " + labels.get(status, "运行异常")
    body = "\n".join(
        [
            "任务：" + task_name,
            "阶段：" + str(lifecycle.get("stage") or "Agent 执行"),
            "错误：" + str(lifecycle.get("error_code") or status),
            str(lifecycle.get("error_message") or "运行未产生业务结果")[:1000],
            "运行详情：/#runs?run=" + run_id,
        ]
    )
    return {
        "title": title,
        "body": html.escape(body),
        "task_name": task_name,
        "status": "failed",
        "run_id": run_id,
        "data": {},
        "events": [],
        "warnings": [],
        "system_failure": True,
    }
