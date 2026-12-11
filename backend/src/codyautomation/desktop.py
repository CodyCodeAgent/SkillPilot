"""Read-only desktop projections; no scheduling, execution or delivery side effects."""

import json

from .domain import next_due
from .store import now_ms


def schedule_preview(trigger, stamp=None):
    stamp = now_ms() if stamp is None else stamp
    kind, explanation = trigger["kind"], "手动触发，不安排自动执行"
    if kind == "webhook":
        explanation = "收到带有效令牌的 Webhook 事件时触发"
    elif kind == "interval":
        explanation = f"每 {trigger['interval_seconds'] / 60:g} 分钟执行一次"
    elif kind == "cron":
        minute, hour, day, month, week = trigger["cron"].split()
        explanation = "按 Cron " + trigger["cron"] + " 执行"
        if minute.isdigit() and hour.isdigit() and month == "*":
            clock = f"{int(hour):02}:{int(minute):02}"
            if day == "*":
                if week == "*":
                    explanation = "每天 " + clock
                elif week == "1-5":
                    explanation = "工作日 " + clock
                elif week in {"0", "1", "2", "3", "4", "5", "6", "7"}:
                    explanation = "每周" + "日一二三四五六日"[int(week)] + " " + clock
            elif day.isdigit() and week == "*":
                explanation = f"每月 {int(day)} 日 {clock}"
    times, cursor = [], stamp
    for _ in range(3):
        following = next_due(trigger, cursor, stamp)
        if following is None:
            break
        times.append(following)
        cursor = following
    return {"explanation": explanation, "timezone": trigger["timezone"], "next_occurrences": times}


def run_notification_summaries(db, rows):
    """Project a page in two queries, without returning people or complete contexts."""
    if not rows:
        return []
    ids = [row["id"] for row in rows]
    marks = ",".join("?" for _ in ids)
    deliveries = {}
    for run_id, status, count in db.execute(
        f"SELECT run_id,status,count(*) FROM outbox WHERE run_id IN ({marks}) GROUP BY run_id,status",
        ids,
    ):
        deliveries.setdefault(run_id, {})[status] = count
    items = []
    for row in rows:
        context, definition = json.loads(row["context_json"]), json.loads(row["definition_json"])
        evaluations = (context.get("watch_evaluations") or context.get("mention_evaluations") or {}).values()
        people, uncertain, triggered, suppressed = set(), 0, 0, []
        for value in evaluations:
            people.update(p["open_id"] for p in value.get("mentions", []))
            uncertain += value.get("summary", {}).get("uncertain", 0)
            triggered += value.get("summary", {}).get("triggered", 0)
            if value.get("suppressed_reason"):
                suppressed.append(value["suppressed_reason"])
        summary = {
            "counts": deliveries.get(row["id"], {}),
            "mentions": len(people),
            "uncertain": uncertain,
            "triggered": triggered,
            "suppressed_reasons": suppressed,
            "has_targets": any(a.get("target_id") for a in definition.get("actions", [])),
        }
        items.append(
            {
                **{k: row[k] for k in row.keys() if k not in {"context_json", "definition_json"}},
                "notification_summary": summary,
            }
        )
    return items
