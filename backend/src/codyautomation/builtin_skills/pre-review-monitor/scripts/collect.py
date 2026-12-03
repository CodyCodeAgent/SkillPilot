"""Skill-owned read-only helper. Adapted from the MIT-licensed Cody monitor Skill."""

import argparse
import json
import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path


def collect(inputs):
    stamp = time.time_ns() // 1_000_000
    path = Path(inputs["database_path"]).expanduser().resolve(strict=True)
    hours = int(inputs.get("window_hours", 24))
    stale_minutes = int(inputs.get("stale_after_minutes", 15))
    if not 1 <= hours <= 168 or not 1 <= stale_minutes <= 1440:
        raise ValueError("统计窗口或过期阈值超出允许范围")
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=3) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        keys = ("last_success_ms", "last_error", "consecutive_failures", "overdue_ms")
        meta = {
            key: json.loads(value)
            for key, value in db.execute("SELECT key,value FROM meta WHERE key IN (?,?,?,?)", keys)
        }
        source = meta.get("last_success_ms")
        if (
            isinstance(source, bool)
            or not isinstance(source, (int, float))
            or not 0 < source <= stamp + 60000
        ):
            raise ValueError("快照没有有效采集时间，请检查原监控状态")
        as_of = min(stamp, int(source))
        since = as_of - hours * 3600000
        rounds = db.execute(
            "SELECT task_status,overall_result FROM tasks WHERE submitted_ms>=? AND submitted_ms<=?",
            (since, as_of),
        ).fetchall()
        current = db.execute(
            "SELECT task_id,task_status,overall_result,submitted_ms FROM tasks WHERE is_current=1 AND main_status=1 AND submitted_ms<=?",
            (as_of,),
        ).fetchall()
        active = [r for r in current if not (r[1] == 5 and r[2] in (1, 2, 3))]
        threshold = int(meta.get("overdue_ms", 1200000))
        overdue = sum(as_of - r[3] >= threshold for r in active)
        queue = dict(db.execute("SELECT state,COUNT(*) FROM alerts GROUP BY state"))
        incidents = None
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='incidents' AND type='table'").fetchone():
            incidents = db.execute("SELECT COUNT(*) FROM incidents WHERE status='open'").fetchone()[0]

    def utc(value):
        return datetime.fromtimestamp(value / 1000, timezone.utc).isoformat()

    return {
        "source_time": utc(source),
        "read_time": utc(stamp),
        "since": utc(since),
        "as_of": utc(as_of),
        "fresh": stamp - source <= stale_minutes * 60000,
        "degraded": bool(meta.get("last_error") or meta.get("consecutive_failures")),
        "window_hours": hours,
        "overdue_minutes": threshold // 60000,
        "totals": {
            "submitted_rounds": len(rounds),
            "result_ready": sum(r[0] == 5 and r[1] in (1, 2, 3) for r in rounds),
            "technical_failed": sum(r[0] == 6 for r in rounds),
            "in_flight": len(active),
            "overdue": overdue,
            "open_incidents": incidents,
        },
        "notification_queue": queue,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--context", required=True)
    args = parser.parse_args()
    context = json.loads(Path(args.context).read_text())
    print(json.dumps(collect(context["inputs"]), ensure_ascii=False))
