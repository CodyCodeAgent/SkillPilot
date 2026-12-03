import pytest_asyncio
from codyautomation.config import Settings
from codyautomation.domain import ConnectionInput, TaskDefinition
from codyautomation.runtime import Runtime


@pytest_asyncio.fixture
async def runtime(tmp_path):
    value = Runtime(Settings(data_dir=tmp_path / "data", key_path=tmp_path / "master.key", tick_seconds=0.03))
    await value.start(workers=False)
    yield value
    await value.close()


async def task(runtime, **overrides):
    model = await runtime.vault.save(
        ConnectionInput(
            name="测试模型", kind="model", config={"model": "test-model", "api_key": "test-only-model-key"}
        )
    )
    return await runtime.tasks.save(
        TaskDefinition.model_validate(
            {
                "name": "工作简报",
                "skill_name": "workspace-brief",
                "model_ref": {"id": model["id"]},
                **overrides,
            }
        )
    )
