from __future__ import annotations

import asyncio
import importlib.util
import json
import logging
import time
from pathlib import Path

from .automations import Automations
from .card_refinements import CardRefinements
from .cards import Cards
from .catalog import Catalog
from .config import InstanceLock, Settings
from .delivery import Delivery
from .domain import Problem
from .executors import ProcessExecutor, kill_owned_process
from .feishu import Feishu
from .net import Network
from .security import Auth, Vault
from .store import Store, dump, event, now_ms
from .watch_drafts import WatchDrafts

log = logging.getLogger(__name__)
DEFAULT_TOOLS = [
    "read_file",
    "list_directory",
    "glob",
    "grep",
    "exec_command",
    "read_skill",
    "list_skills",
    "webfetch",
]


class Runtime:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.lock = None
        self.store = Store(settings.data_dir / "platform.sqlite3")
        self.catalog = Catalog(self.store, settings.data_dir / "skills")
        self.auth = Auth(self.store, settings.data_dir, settings.session_seconds)
        self.vault = Vault(self.store, settings.key_path)
        self.feishu = Feishu(settings, self.vault)
        self.tasks = Automations(self.store, self.catalog, self.vault, settings)
        self.network = None
        self.delivery = None
        self.executor = ProcessExecutor(self.store, settings.data_dir / "work")
        self.loops = []
        self.started = False
        self.cards = Cards(self.store, self.catalog, self.vault)
        self.card_refinements = CardRefinements(self)
        self.watch_drafts = WatchDrafts(self)
        self.tasks.watch_drafts = self.watch_drafts
        self._codex_probe = None
        self._codex_checked_at = 0

    async def codex_status(self, refresh=False, config=None):
        from .codex_cli import probe

        if config is not None:
            return await asyncio.to_thread(
                probe,
                config.get("binary") or config.get("codex_binary") or self.settings.codex_binary,
                config,
            )
        if refresh or self._codex_probe is None or time.monotonic() - self._codex_checked_at > 30:
            self._codex_probe = await asyncio.to_thread(probe, self.settings.codex_binary)
            self._codex_checked_at = time.monotonic()
        return self._codex_probe

    async def start(self, workers=True):
        self.lock = InstanceLock(self.settings.data_dir)
        try:
            await self.store.open()
            await self.vault.initialize()
            await self.auth.initialize()
            await self.recover()
            await self.card_refinements.recover()
            await self.watch_drafts.recover()
            self.network = Network(self.settings)
            self.feishu.network = self.network
            self.delivery = Delivery(self.store, self.vault, self.network, self.feishu)
            from .builtins import install

            await install(self.catalog)
            workspace = self.settings.data_dir / "workspace"
            workspace.mkdir(exist_ok=True)
            if workers:
                self.loops = [asyncio.create_task(self.schedule_loop(), name="scheduler")]
                self.loops += [
                    asyncio.create_task(self.run_loop(), name=f"executor-{i}")
                    for i in range(self.settings.concurrency)
                ]
                self.loops += [
                    asyncio.create_task(self.delivery_loop(), name=f"delivery-{i}")
                    for i in range(self.settings.delivery_concurrency)
                ]
            self.started = True
        except BaseException:
            await self.close()
            raise

    async def recover(self):
        rows = await self.store.read(
            lambda db: db.execute(
                "SELECT id,pid,pid_start FROM runs WHERE status IN ('running','cancelling') AND pid IS NOT NULL"
            ).fetchall()
        )
        for row in rows:
            await asyncio.to_thread(kill_owned_process, row["pid"], row["pid_start"])

        def recover(db):
            stamp = now_ms()
            for row in db.execute(
                "SELECT id,status FROM runs WHERE status IN ('running','cancelling')"
            ).fetchall():
                status = "cancelled" if row["status"] == "cancelling" else "interrupted"
                db.execute(
                    "UPDATE runs SET status=?,error=?,finished_at=?,pid=NULL,pid_start=NULL WHERE id=?",
                    (
                        status,
                        dump({"code": "RUN_INTERRUPTED", "message": "服务中断，本次 Agent 未自动重跑"}),
                        stamp,
                        row["id"],
                    ),
                )
                db.execute("UPDATE automations SET active_run_id=NULL WHERE active_run_id=?", (row["id"],))
                event(db, row["id"], status)
            db.execute(
                "UPDATE outbox SET status='unknown',error='服务在投递过程中中断，请核实目标是否收到' WHERE status='sending'"
            )

        await self.store.write(recover)

    async def close(self):
        await self.watch_drafts.close()
        await self.card_refinements.close()
        self.feishu.pending.clear()
        for task in self.loops:
            task.cancel()
        await asyncio.gather(*self.loops, return_exceptions=True)
        self.loops = []
        if self.store.db:
            await self.recover()
        if self.network:
            await self.network.close()
            self.network = None
        await self.store.close()
        if self.lock:
            self.lock.close()
            self.lock = None
        self.started = False

    async def schedule_loop(self):
        while True:
            await self.tasks.tick()
            await asyncio.sleep(self.settings.tick_seconds)

    async def environment(self, definition):
        workdir = self.settings.data_dir / "workspace"
        value = {
            "workdir": str(workdir),
            "allowed_roots": [],
            "allowed_tools": DEFAULT_TOOLS,
            "max_tool_calls": 20,
            "mcp_servers": [],
            "env": {},
        }
        if definition["environment_ref"]:
            ref = definition["environment_ref"]
            configured = await self.vault.get(ref["id"], ref["revision"], reveal=True)
            value.update(configured["config"])
        workspace = Path(value["workdir"]).expanduser().resolve()
        if not workspace.is_dir():
            raise Problem("WORKSPACE_UNAVAILABLE", "Agent 的工作目录不存在或不可访问")
        value["workdir"] = str(workspace)
        value["allowed_roots"] = [str(Path(p).expanduser().resolve()) for p in value["allowed_roots"]]
        return value

    async def run_one(self, run):
        value, context = json.loads(run["definition_json"]), json.loads(run["context_json"])
        backend = value.get("executor", "cody")
        if backend == "cody" and not importlib.util.find_spec("cody"):
            raise Problem("EXECUTOR_UNAVAILABLE", "尚未安装 Agent 执行器，请安装 ai 扩展")
        async with asyncio.timeout(value["timeout_seconds"]):
            skill = await self.catalog.get(value["skill_name"], value["skill_version"])
            await self.catalog.verify(skill)
            environment = await self.environment(value)
            model = {}
            if backend == "cody":
                ref = value["model_ref"]
                model = (await self.vault.get(ref["id"], ref["revision"], reveal=True))["config"]
            else:
                if value.get("engine_ref"):
                    ref = value["engine_ref"]
                    engine = await self.vault.get(ref["id"], ref["revision"], reveal=True)
                    environment.update(engine["config"])
                environment["codex_binary"] = environment.get("codex_binary") or self.settings.codex_binary
                environment["backend"] = backend
                if backend != "codex":
                    environment.pop("codex_binary", None)
                environment["codex_sandbox"] = value.get("codex_sandbox", "read-only")
            await self.store.write(
                lambda db: event(
                    db,
                    run["id"],
                    "agent.started",
                    {
                        "skill": value["skill_name"],
                        "version": value["skill_version"],
                        "workdir": environment["workdir"],
                        "executor": backend,
                    },
                )
            )

            async def progress(event_type, payload):
                safe = json.loads(await self.vault.redact(dump(payload)))

                def write(db):
                    current = db.execute(
                        "SELECT status,execution_token FROM runs WHERE id=?", (run["id"],)
                    ).fetchone()
                    if (
                        current
                        and current["status"] == "running"
                        and current["execution_token"] == run["execution_token"]
                    ):
                        event(db, run["id"], event_type, safe)

                await self.store.write(write)

            result, execution = await self.executor.execute(
                run, skill, context, model, environment, backend=backend, on_progress=progress
            )
        safe_execution = json.loads(await self.vault.redact(dump(execution)))
        context["execution"] = safe_execution
        for tool in [] if safe_execution.get("tools_streamed") else safe_execution.get("tools", []):
            await self.store.write(lambda db, item=tool: event(db, run["id"], "agent.tool", item))
        # The Agent has finished. Watch semantics has its own bounded budget and must
        # not discard the successful business result when that budget expires.
        await self.tasks.complete(run, context, result)

    async def watch_cancel(self, run_id, active):
        while not active.done():
            status = await self.store.read(
                lambda db: db.execute("SELECT status FROM runs WHERE id=?", (run_id,)).fetchone()[0]
            )
            if status == "cancelling":
                active.cancel()
                return
            await asyncio.sleep(0.15)

    async def run_loop(self):
        while True:
            run = await self.tasks.claim()
            if not run:
                await asyncio.sleep(self.settings.tick_seconds)
                continue
            active = asyncio.create_task(self.run_one(run))
            watcher = asyncio.create_task(self.watch_cancel(run["id"], active))
            try:
                await active
            except asyncio.CancelledError:
                await self.tasks.fail(run, "CANCELLED", "Agent 执行已取消或服务已停止")
                if asyncio.current_task().cancelling():
                    raise
            except TimeoutError:
                await self.tasks.fail(run, "RUN_TIMEOUT", "Agent 达到任务时间上限，执行资源已回收")
            except Problem as e:
                await self.tasks.fail(run, e.code, e.message)
            except Exception as e:
                log.error("run %s failed: %s", run["id"], type(e).__name__)
                await self.tasks.fail(run, "EXECUTION_ERROR", "Agent 执行失败，请检查 Skill、模型和运行环境")
            finally:
                watcher.cancel()
                await asyncio.gather(watcher, return_exceptions=True)

    async def delivery_loop(self):
        while True:
            intent = await self.delivery.claim()
            if not intent:
                await asyncio.sleep(self.settings.tick_seconds)
                continue
            try:
                outcome = await self.delivery.send(intent)
                await self.delivery.finish(intent, *outcome)
            except asyncio.CancelledError:
                await self.delivery.finish(intent, "unknown", None, "服务停止时尚未确认发送结果")
                raise
            except Exception as e:
                log.error("delivery %s failed: %s", intent["id"], type(e).__name__)
                await self.delivery.finish(intent, "unknown", None, "投递过程中发生异常，请核实目标是否收到")

    def health(self):
        return {
            "ready": self.started and bool(self.loops) and all(not task.done() for task in self.loops),
            "agent_installed": bool(importlib.util.find_spec("cody")),
            "workers": [{"name": task.get_name(), "alive": not task.done()} for task in self.loops],
        }
