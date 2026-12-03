"""Development-only UI fixture. Controlled model and synthetic files; never production data."""

import asyncio
import sys
from pathlib import Path

import uvicorn

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "tests"))
from codyautomation.api import create_app  # noqa: E402
from codyautomation.domain import TaskDefinition  # noqa: E402
from test_agent_execution import ModelServer, setup_agent  # noqa: E402


async def seed(server):
    directory = root / ".runtime/ui-test"
    directory.mkdir(parents=True, exist_ok=True)
    runtime, task, _ = await setup_agent(directory, server)
    try:
        await runtime.tasks.save(
            TaskDefinition.model_validate(
                {**task["definition"], "name": "联调测试：Agent 按 Skill 自行取数"}
            ),
            task["id"],
            task["current_revision"],
        )
        return runtime.settings
    finally:
        await runtime.close()


if __name__ == "__main__":
    server = ModelServer().start()
    try:
        settings = asyncio.run(seed(server))
        uvicorn.run(create_app(settings), host="127.0.0.1", port=8771, access_log=False)
    finally:
        server.close()
