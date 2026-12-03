"""Isolated desktop acceptance server; all Agent and Feishu calls are synthetic."""

import os
import shutil
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from codyautomation.api import create_app
from codyautomation.config import Settings
from codyautomation.domain import ConnectionInput, TaskDefinition

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "tests"))
from test_codex_execution import fake_cli  # noqa: E402
from test_engines import agent_cli  # noqa: E402
from test_feishu import lark_cli  # noqa: E402

directory = root / ".runtime/engine-ui"
directory.mkdir(exist_ok=True)
codex = fake_cli.__wrapped__(directory)
agent = agent_cli.__wrapped__(directory)
lark = lark_cli.__wrapped__(directory)
for name in ("gemini", "traecli"):
    path = directory / name
    if not path.exists():
        path.symlink_to(agent)
os.environ["PATH"] = str(directory) + os.pathsep + os.environ["PATH"]
if (root / ".runtime/feishu-ui/test-qr.png").exists():
    shutil.copyfile(root / ".runtime/feishu-ui/test-qr.png", directory / "test-qr.png")
workspace = directory / "workspace"
workspace.mkdir(exist_ok=True)
(workspace / "records.json").write_text("[1,2,3,4]")
app = create_app(
    Settings(
        data_dir=directory / "data",
        key_path=directory / "key",
        codex_binary=str(codex),
        lark_binary=str(lark),
    )
)
previous_lifespan = app.router.lifespan_context


@asynccontextmanager
async def lifespan(app):
    async with previous_lifespan(app):
        runtime = app.state.runtime
        connections = await runtime.vault.list()
        if not any(c["name"] == "联调 Gemini" for c in connections):
            environment = await runtime.vault.save(
                ConnectionInput(name="联调工作区", kind="environment", config={"workdir": str(workspace)})
            )
            for backend, name in [
                ("gemini", "联调 Gemini"),
                ("trae", "联调 Trae"),
                ("custom", "联调自定义 Agent"),
            ]:
                engine = await runtime.vault.save(
                    ConnectionInput(
                        name=name,
                        kind="engine",
                        config={
                            "backend": backend,
                            "binary": str(agent),
                            **({"profile": "test"} if backend == "trae" else {}),
                        },
                    )
                )
                await runtime.tasks.save(
                    TaskDefinition(
                        name=name + "任务",
                        skill_name="workspace-brief",
                        engine_ref={"id": engine["id"]},
                        environment_ref={"id": environment["id"]},
                    )
                )
        yield


app.router.lifespan_context = lifespan
if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8774, access_log=False)
