import importlib.util
import json
import sqlite3
import time
from pathlib import Path


def test_skill_helper_uses_real_readonly_snapshot_and_preserves_business_meaning(tmp_path):
    path = (
        Path(__file__).parents[1]
        / "backend/src/codyautomation/builtin_skills/pre-review-monitor/scripts/collect.py"
    )
    spec = importlib.util.spec_from_file_location("monitor_skill_collect", path)
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    database = tmp_path / "monitor.sqlite"
    stamp = time.time_ns() // 1_000_000
    with sqlite3.connect(database) as db:
        db.executescript(
            "CREATE TABLE meta(key TEXT,value TEXT); CREATE TABLE tasks(task_id TEXT,task_status INTEGER,overall_result INTEGER,submitted_ms INTEGER,is_current INTEGER,main_status INTEGER); CREATE TABLE alerts(state TEXT);"
        )
        db.executemany(
            "INSERT INTO meta VALUES(?,?)",
            [("last_success_ms", json.dumps(stamp)), ("overdue_ms", "1200000")],
        )
        db.executemany(
            "INSERT INTO tasks VALUES(?,?,?,?,?,?)",
            [
                ("red", 5, 1, stamp - 100000, 1, 1),
                ("green", 5, 3, stamp - 100000, 1, 1),
                ("failed", 6, 0, stamp - 100000, 1, 2),
                ("pending", 2, 0, stamp - 1800000, 1, 1),
            ],
        )
        db.execute("INSERT INTO alerts VALUES('pending')")
    before = database.read_bytes()
    result = helper.collect({"database_path": str(database), "window_hours": 24, "stale_after_minutes": 15})
    assert result["totals"] == {
        "submitted_rounds": 4,
        "result_ready": 2,
        "technical_failed": 1,
        "in_flight": 1,
        "overdue": 1,
        "open_incidents": None,
    }
    assert result["fresh"] and result["notification_queue"]["pending"] == 1
    assert database.read_bytes() == before
