"""Isolated workbench acceptance data and Agent; no real credentials or messages."""

import asyncio
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from codyautomation.api import CardSave, create_app
from codyautomation.card_models import CardSpec
from codyautomation.config import Settings
from codyautomation.domain import ConnectionInput, RunRequest, SkillPublish, TaskDefinition
from codyautomation.store import dump, now_ms

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "tests"))
from test_codex_execution import fake_cli  # noqa: E402
from test_feishu import lark_cli  # noqa: E402
from test_workbench import legacy_source  # noqa: E402

directory = Path(
    os.environ.get("WORKBENCH_FIXTURE_DIR", str(root / ".runtime/workbench-ui-acceptance"))
).resolve()
port = int(os.environ.get("WORKBENCH_FIXTURE_PORT", "8784"))
if port != 8784:
    raise RuntimeError("本次隔离验证仅使用 8784 端口")
directory.mkdir(parents=True, exist_ok=True)
codex = fake_cli.__wrapped__(directory)
lark = lark_cli.__wrapped__(directory)
# Keep the original test fixture unchanged; adapt only this private generated fake CLI.
fake = (
    lark.read_text()
    .replace("复核负责人", "吴伟")
    .replace("数据负责人", "勾超")
    .replace("第二位负责人", "李明")
)
fake = fake.replace(
    "i=args.index('--profile');args=args[:i]+args[i+2:]",
    "i=args.index('--profile');profile=args[i+1];args=args[:i]+args[i+2:];state['app_id']='cli_second' if profile=='second-profile' else state['app_id']",
)
fake = fake.replace("'ou_test_bot'", "('ou_second_bot' if state['app_id']=='cli_second' else 'ou_test_bot')")
fake = fake.replace(
    "'appName':'日报助手'", "'appName':('第二机器人' if state['app_id']=='cli_second' else '日报助手')"
)
fake = fake.replace(
    "'profile':'test-profile'",
    "'profile':('second-profile' if state['app_id']=='cli_second' else 'test-profile')",
)
fake = fake.replace("'ou_reviewer'", "('ou_new_member' if state['app_id']=='cli_second' else 'ou_reviewer')")
lark.write_text(fake)
old = directory / "legacy"
old.mkdir(exist_ok=True)
source = old / "old/automations.sqlite3"
if not source.exists():
    source = legacy_source(old, skill="workbench-demo", name="旧版每日简报")
os.environ["CODYAUTOMATION_LEGACY_DB"] = str(source)
os.environ["CODYAUTOMATION_BUILD_REVISION"] = "workbench-isolated-fixture"
agent = directory / "controlled agent"
agent.write_text("#!" + sys.executable + "\n" + (root / "scripts/watch_fixture_agent.py").read_text())
agent.chmod(0o700)
(directory / "sample.json").write_text(
    dump(
        {
            "title": "巡检简报",
            "body": "已读取隔离样例数据。\n\n12 条记录中有 2 项需要关注。",
            "data": {
                "total": 12,
                "attention": 2,
                "success": 10,
                "pending_items": ["item-a"],
                "issue_id": "issue-a",
            },
        }
    )
)
app = create_app(
    Settings(
        data_dir=directory / "data",
        key_path=directory / "key",
        port=port,
        codex_binary=str(codex),
        lark_binary=str(lark),
    ),
    static_dir=root / "frontend/dist",
)
original_lifespan = app.router.lifespan_context


@asynccontextmanager
async def lifespan(app):
    async with original_lifespan(app):
        runtime = app.state.runtime
        await runtime.feishu.target("oc_test_group")
        await runtime.feishu.target("oc_daily_group")
        await runtime.vault.save(
            ConnectionInput(
                name="第二机器人 → 隔离群",
                kind="feishu_app",
                config={
                    "transport": "lark_cli",
                    "app_id": "cli_second",
                    "chat_id": "oc_test_group",
                    "chat_name": "第二机器人隔离群",
                    "bot_name": "第二机器人",
                    "bot_open_id": "ou_second_bot",
                    "cli_profile": "second-profile",
                    "cli_binary": str(lark),
                },
            )
        )
        if not any(s["name"] == "workbench-demo" for s in await runtime.catalog.list()):
            manifest = {
                "name": "workbench-demo",
                "display_name": "巡检业务 Skill",
                "description": "读取隔离样例并整理结果。",
                "presentation": {
                    "title_text": "巡检简报",
                    "theme": "purple",
                    "metrics": [
                        {"path": "data.total", "label": "记录总数"},
                        {"path": "data.attention", "label": "需要关注"},
                        {"path": "data.success", "label": "正常记录"},
                    ],
                },
            }
            await runtime.catalog.publish(
                SkillPublish(manifest=manifest, instructions="读取本机隔离数据，整理巡检报告。")
            )
            engine = await runtime.vault.save(
                ConnectionInput(
                    name="隔离 Agent", kind="engine", config={"backend": "custom", "binary": str(agent)}
                )
            )
            workspace = await runtime.vault.save(
                ConnectionInput(name="隔离工作区", kind="environment", config={"workdir": str(directory)})
            )
            tasks = []
            for name, enabled, trigger in [
                ("每日巡检简报", True, {"kind": "manual"}),
                ("停用的日报", False, {"kind": "cron", "cron": "0 9 * * *"}),
                ("按需处理任务", False, {"kind": "webhook"}),
            ]:
                tasks.append(
                    await runtime.tasks.save(
                        TaskDefinition(
                            name=name,
                            skill_name="workbench-demo",
                            engine_ref={"id": engine["id"]},
                            environment_ref={"id": workspace["id"]},
                            enabled=enabled,
                            trigger=trigger,
                        )
                    )
                )
            accepted = await runtime.tasks.admit(tasks[0]["id"], RunRequest(), "fixture-first-preview")
            for _ in range(150):
                run = await runtime.tasks.get_run(accepted["run_id"])
                if run["status"] == "completed":
                    break
                if run["status"] == "failed":
                    raise RuntimeError("受控 Agent 运行失败：" + str(run["error"]))
                await asyncio.sleep(0.05)
            else:
                raise RuntimeError("受控 Agent 未及时完成")
            proposed = await runtime.cards.suggest("workbench-demo", accepted["run_id"])
            await runtime.cards.save(
                CardSave(
                    skill_name="workbench-demo",
                    name="巡检默认样式",
                    source_run_id=accepted["run_id"],
                    spec=CardSpec.model_validate(proposed["spec"]),
                    set_default=True,
                )
            )
            await runtime.catalog.publish(
                SkillPublish(
                    manifest=manifest, instructions="读取本机隔离数据，整理巡检报告。\n增加异常项说明。"
                )
            )

            def history(db):
                template = dict(db.execute("SELECT * FROM runs WHERE id=?", (accepted["run_id"],)).fetchone())
                stamp = now_ms() - 10000
                for i in range(57):
                    created = stamp - i * 60000
                    row = {
                        **template,
                        "id": "run_" + f"{i + 3000:032x}",
                        "automation_id": tasks[1]["id"],
                        "trigger_key": f"workbench-seeded-{i}",
                        "created_at": created,
                        "started_at": created,
                        "finished_at": created + 1000,
                        "mode": "execute",
                        "status": "failed" if i % 3 == 0 else "completed",
                        "error": dump({"code": "RUN_TIMEOUT", "message": "隔离样例：执行达到任务时限"})
                        if i % 3 == 0
                        else None,
                        "definition_json": dump(tasks[1]["definition"]),
                        "result_json": None if i % 3 == 0 else template["result_json"],
                    }
                    db.execute(
                        "INSERT INTO runs(" + ",".join(row) + ") VALUES(" + ",".join("?" for _ in row) + ")",
                        tuple(row.values()),
                    )
                run_id = "run_" + f"{3000:032x}"
                for i in range(1, 607):
                    db.execute(
                        "INSERT INTO run_events(run_id,sequence,event_type,payload,created_at) VALUES(?,?,?,?,?)",
                        (run_id, i, "agent.progress", dump({"message": f"隔离日志 {i}"}), stamp + i),
                    )

            await runtime.store.write(history)
        yield


app.router.lifespan_context = lifespan
if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=port, access_log=False)
