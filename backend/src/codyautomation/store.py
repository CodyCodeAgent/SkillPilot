from __future__ import annotations

import asyncio
import json
import sqlite3
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable, TypeVar

T = TypeVar("T")


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def new_id(prefix: str) -> str:
    return prefix + "_" + uuid.uuid4().hex


def dump(value) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


SCHEMA = """
CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS admins(login TEXT PRIMARY KEY, password_hash TEXT NOT NULL, must_change INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS auth_sessions(token_hash TEXT PRIMARY KEY, csrf TEXT NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS skills(name TEXT PRIMARY KEY, latest_version TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS skill_versions(
 skill_name TEXT NOT NULL REFERENCES skills(name), version_id TEXT NOT NULL,
 manifest TEXT NOT NULL, instructions TEXT NOT NULL, package_path TEXT NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(skill_name,version_id));
CREATE TABLE IF NOT EXISTS skill_sources(
 skill_name TEXT PRIMARY KEY REFERENCES skills(name),
 source_path TEXT NOT NULL, exclude_json TEXT NOT NULL DEFAULT '[]', synced_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS secrets(id TEXT PRIMARY KEY, ciphertext TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS connections(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS connection_versions(
 connection_id TEXT NOT NULL REFERENCES connections(id),revision INTEGER NOT NULL,config TEXT NOT NULL,
 created_at INTEGER NOT NULL,PRIMARY KEY(connection_id,revision));
CREATE TABLE IF NOT EXISTS automations(
 id TEXT PRIMARY KEY,current_revision INTEGER NOT NULL,schedule_epoch INTEGER NOT NULL,
 enabled INTEGER NOT NULL,next_due_ms INTEGER,anchor_ms INTEGER NOT NULL,active_run_id TEXT,
 webhook_hash TEXT,deleted_at INTEGER,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS automation_revisions(
 automation_id TEXT NOT NULL REFERENCES automations(id),revision INTEGER NOT NULL,
 definition_json TEXT NOT NULL,state_epoch INTEGER NOT NULL,
 PRIMARY KEY(automation_id,revision));
CREATE TABLE IF NOT EXISTS automation_states(
 automation_id TEXT NOT NULL REFERENCES automations(id),state_epoch INTEGER NOT NULL,
 state_json TEXT NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(automation_id,state_epoch));
CREATE TABLE IF NOT EXISTS runs(
 id TEXT PRIMARY KEY,automation_id TEXT NOT NULL REFERENCES automations(id),revision INTEGER NOT NULL,
 skill_version TEXT NOT NULL,state_epoch INTEGER NOT NULL,mode TEXT NOT NULL,status TEXT NOT NULL,
 trigger_key TEXT NOT NULL UNIQUE,request_digest TEXT NOT NULL,context_json TEXT NOT NULL,
 definition_json TEXT NOT NULL,result_json TEXT,execution_token TEXT,error TEXT,created_at INTEGER NOT NULL,
 started_at INTEGER,finished_at INTEGER,pid INTEGER,pid_start TEXT);
CREATE TABLE IF NOT EXISTS run_events(
 id INTEGER PRIMARY KEY AUTOINCREMENT,run_id TEXT NOT NULL REFERENCES runs(id),sequence INTEGER NOT NULL,
 event_type TEXT NOT NULL,payload TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(run_id,sequence));
CREATE TABLE IF NOT EXISTS artifacts(
 id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),name TEXT NOT NULL,mime_type TEXT NOT NULL,
 content TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS outbox(
 id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),action_id TEXT NOT NULL,
 target_id TEXT NOT NULL REFERENCES connections(id),target_revision INTEGER NOT NULL,payload TEXT NOT NULL,
 idempotency_key TEXT NOT NULL UNIQUE,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,
 next_due_ms INTEGER NOT NULL,receipt TEXT,error TEXT,created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS delivery_attempts(
 id INTEGER PRIMARY KEY AUTOINCREMENT,delivery_id TEXT NOT NULL REFERENCES outbox(id),
 attempt INTEGER NOT NULL,status TEXT NOT NULL,receipt TEXT,error TEXT,created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS watch_delivery_receipt_time ON delivery_attempts(delivery_id,status,created_at);
CREATE TABLE IF NOT EXISTS event_consumptions(
 automation_id TEXT NOT NULL,state_epoch INTEGER NOT NULL,action_id TEXT NOT NULL,target_id TEXT NOT NULL,
 event_id TEXT NOT NULL,delivery_id TEXT NOT NULL REFERENCES outbox(id),
 PRIMARY KEY(automation_id,state_epoch,action_id,target_id,event_id));
CREATE TABLE IF NOT EXISTS card_designs(
 id TEXT PRIMARY KEY,skill_name TEXT NOT NULL REFERENCES skills(name),name TEXT NOT NULL,
 revision INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS card_design_versions(
 design_id TEXT NOT NULL REFERENCES card_designs(id),revision INTEGER NOT NULL,
 spec TEXT NOT NULL,sample TEXT NOT NULL,source_run_id TEXT,created_at INTEGER NOT NULL,
 PRIMARY KEY(design_id,revision));
CREATE TABLE IF NOT EXISTS card_defaults(
 skill_name TEXT PRIMARY KEY REFERENCES skills(name),design_id TEXT NOT NULL,revision INTEGER NOT NULL,
 FOREIGN KEY(design_id,revision) REFERENCES card_design_versions(design_id,revision));
CREATE TABLE IF NOT EXISTS card_templates(
 id TEXT PRIMARY KEY,skill_name TEXT NOT NULL REFERENCES skills(name),name TEXT NOT NULL,
 revision INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS card_template_versions(
 template_ref_id TEXT NOT NULL REFERENCES card_templates(id),revision INTEGER NOT NULL,
 spec TEXT NOT NULL,sample TEXT NOT NULL,source_run_id TEXT,created_at INTEGER NOT NULL,
 PRIMARY KEY(template_ref_id,revision));
CREATE TABLE IF NOT EXISTS card_refinements(
 id TEXT PRIMARY KEY,skill_name TEXT NOT NULL REFERENCES skills(name),source_run_id TEXT,
 request_key TEXT NOT NULL UNIQUE,request_digest TEXT NOT NULL,request_json TEXT NOT NULL,
 provider TEXT NOT NULL,status TEXT NOT NULL,execution_token TEXT NOT NULL,
 progress TEXT,result_json TEXT,error TEXT,pid INTEGER,pid_start TEXT,
 created_at INTEGER NOT NULL,started_at INTEGER,finished_at INTEGER);
CREATE TABLE IF NOT EXISTS audit_events(
 id INTEGER PRIMARY KEY AUTOINCREMENT,operation TEXT NOT NULL,object_id TEXT NOT NULL,payload TEXT NOT NULL,
 created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS legacy_imports(
 task_id TEXT PRIMARY KEY REFERENCES automations(id),source_key TEXT NOT NULL UNIQUE,
 source_path TEXT NOT NULL,legacy_id TEXT NOT NULL,history_json TEXT NOT NULL,
 history_count INTEGER NOT NULL,imported_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS watch_cooldowns(
 automation_id TEXT NOT NULL,action_id TEXT NOT NULL,rule_id TEXT NOT NULL,dedup_key TEXT NOT NULL,
 last_notified_at INTEGER NOT NULL,last_run_id TEXT NOT NULL,
 PRIMARY KEY(automation_id,action_id,rule_id,dedup_key));
CREATE TABLE IF NOT EXISTS watch_rule_drafts(
 id TEXT PRIMARY KEY,skill_name TEXT NOT NULL,source_run_id TEXT,request_key TEXT UNIQUE NOT NULL,
 request_digest TEXT NOT NULL,request_json TEXT NOT NULL,provider TEXT NOT NULL,status TEXT NOT NULL,
 progress TEXT,result_json TEXT,error TEXT,pid INTEGER,pid_start INTEGER,
 created_at INTEGER NOT NULL,started_at INTEGER,finished_at INTEGER);
CREATE INDEX IF NOT EXISTS automation_due ON automations(enabled,next_due_ms);
CREATE INDEX IF NOT EXISTS run_queue ON runs(status,created_at);
CREATE INDEX IF NOT EXISTS run_history ON runs(automation_id,created_at);
CREATE INDEX IF NOT EXISTS outbox_due ON outbox(status,next_due_ms);
CREATE INDEX IF NOT EXISTS outbox_run ON outbox(run_id);
"""


class Store:
    """Only this thread owns SQLite; network and child execution never enter transactions."""

    def __init__(self, path: Path):
        self.path = path
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="automation-sqlite")
        self.db: sqlite3.Connection | None = None

    def _open(self):
        self.db = sqlite3.connect(self.path, isolation_level=None, timeout=5)
        self.path.chmod(0o600)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA foreign_keys=ON")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript(SCHEMA)
        cols = {r[1] for r in self.db.execute("PRAGMA table_info(skill_sources)").fetchall()}
        if "exclude_json" not in cols:
            self.db.execute("ALTER TABLE skill_sources ADD COLUMN exclude_json TEXT NOT NULL DEFAULT '[]'")
        self.db.execute("INSERT OR IGNORE INTO schema_migrations VALUES(1,?)", (now_ms(),))

    async def open(self):
        await asyncio.get_running_loop().run_in_executor(self.pool, self._open)

    async def read(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        return await asyncio.get_running_loop().run_in_executor(self.pool, fn, self.db)

    async def write(self, fn: Callable[[sqlite3.Connection], T]) -> T:
        def transaction(db):
            db.execute("BEGIN IMMEDIATE")
            try:
                value = fn(db)
                db.execute("COMMIT")
                return value
            except BaseException:
                db.execute("ROLLBACK")
                raise

        return await self.read(transaction)

    async def close(self):
        if self.db:
            await self.read(lambda db: db.close())
            self.db = None
        self.pool.shutdown(wait=True)


def event(db, run_id: str, kind: str, payload: dict | None = None):
    sequence = db.execute(
        "SELECT COALESCE(MAX(sequence),0)+1 FROM run_events WHERE run_id=?", (run_id,)
    ).fetchone()[0]
    db.execute(
        "INSERT INTO run_events(run_id,sequence,event_type,payload,created_at) VALUES(?,?,?,?,?)",
        (run_id, sequence, kind, dump(payload or {}), now_ms()),
    )


def audit(db, operation: str, object_id: str, payload: dict | None = None):
    db.execute(
        "INSERT INTO audit_events(operation,object_id,payload,created_at) VALUES(?,?,?,?)",
        (operation, object_id, dump(payload or {}), now_ms()),
    )
