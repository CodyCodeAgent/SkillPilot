import asyncio
import json

import pytest
from codyautomation.domain import RunRequest, SkillResult
from codyautomation.watch_drafts import DraftRequest, WatchDrafts
from conftest import task


async def source(runtime):
    saved = await task(runtime, executor="codex")
    accepted = await runtime.tasks.admit(saved["id"], RunRequest(mode="preview"), "compile-source")
    run = await runtime.tasks.claim()
    await runtime.tasks.complete(
        run,
        json.loads(run["context_json"]),
        SkillResult(
            title="结果", body="新变化", data={"count": 3, "app_id": "cli_private", "api_key": "hidden"}
        ),
    )
    return accepted["run_id"]


async def terminal(drafts, identifier):
    for _ in range(200):
        job = await drafts.get(identifier)
        if job["status"] not in {"running", "queued"}:
            return job
        await asyncio.sleep(0.01)
    raise AssertionError("Compilation did not finish")


async def test_compile_tool_free_bounded_context_idempotency_and_no_business_effects(runtime):
    run_id = await source(runtime)
    captured = []

    async def execute(*args, **kwargs):
        captured.append((args, kwargs))
        return SkillResult(
            title="规则",
            data={
                "rule": {
                    "id": "count",
                    "name": "关注数量",
                    "kind": "structured",
                    "conditions": [{"path": "data.count", "op": "gt", "value": 0}],
                    "explanation": "数量大于零时提醒默认关注人",
                }
            },
        ), {"tools": []}

    runtime.executor.execute = execute
    drafts = WatchDrafts(runtime)
    request = DraftRequest(
        skill_name="workspace-brief",
        source_run_id=run_id,
        nl_prompt="数量大于0时提醒；账号 ou_should_not_reach_model",
    )
    pending = await drafts.submit(request, "compile-once")
    final = await terminal(drafts, pending["id"])
    assert final["status"] == "completed"
    assert final["result"]["rule"]["watcher_mode"] == "inherit"
    assert final["result"]["compile_mode"] == "deterministic"
    again = await drafts.submit(request, "compile-once")
    assert again["id"] == final["id"] and len(captured) == 1
    args, kwargs = captured[0]
    assert args[4]["allowed_tools"] == [] and args[4]["max_tool_calls"] == 0 and args[4]["mcp_servers"] == []
    payload = json.dumps(args[2]["watch_request"], ensure_ascii=False)
    assert (
        "ou_should_not_reach_model" not in payload
        and "cli_private" not in payload
        and "hidden" not in payload
    )
    assert len(payload.encode()) <= 16384 and kwargs["purpose"] == "watch_compile"
    assert await runtime.store.read(lambda db: db.execute("SELECT count(*) FROM outbox").fetchone()[0]) == 0
    assert (
        await runtime.store.read(lambda db: db.execute("SELECT count(*) FROM watch_cooldowns").fetchone()[0])
        == 0
    )
    await drafts.close()


@pytest.mark.parametrize("backend", ["codex", "gemini", "trae"])
async def test_implicit_cli_provider_uses_the_source_engine(runtime, backend):
    provider = await WatchDrafts(runtime).provider(source={"executor": backend})
    assert provider["backend"] == backend


async def test_compile_without_explicit_source_freezes_recent_skill_result(runtime):
    run_id = await source(runtime)

    async def execute(*args, **kwargs):
        assert args[2]["watch_request"]["sample"]["data"]["count"] == 3
        return SkillResult(
            title="规则",
            data={
                "rule": {
                    "id": "count",
                    "name": "关注数量",
                    "kind": "structured",
                    "conditions": [{"path": "data.count", "op": "gt", "value": 0}],
                    "explanation": "数量大于零时提醒",
                }
            },
        ), {"tools": []}

    runtime.executor.execute = execute
    drafts = WatchDrafts(runtime)
    job = await drafts.submit(
        DraftRequest(skill_name="workspace-brief", nl_prompt="关注数量"), "latest-skill-source"
    )
    final = await terminal(drafts, job["id"])
    assert final["status"] == "completed" and final["source_run_id"] == run_id


async def test_cancel_compilation_preserves_existing_rule_and_no_late_result(runtime):
    run_id = await source(runtime)
    entered = asyncio.Event()

    async def execute(*args, **kwargs):
        entered.set()
        await asyncio.sleep(10)

    runtime.executor.execute = execute
    drafts = WatchDrafts(runtime)
    job = await drafts.submit(
        DraftRequest(skill_name="workspace-brief", source_run_id=run_id, nl_prompt="关注重要变化"),
        "cancel-rule",
    )
    await entered.wait()
    cancelled = await drafts.cancel(job["id"])
    assert cancelled["status"] == "cancelled" and cancelled["result"] is None
    assert not drafts.jobs


@pytest.mark.parametrize(
    "response",
    [{"verdict": "healthy"}, {"rule": {"id": "bad", "name": "越权", "watchers": [{"open_id": "ou_bad"}]}}],
)
async def test_invalid_or_identity_generating_model_output_is_rejected(runtime, response):
    async def execute(*args, **kwargs):
        return SkillResult(title="无效", data=response), {"tools": []}

    runtime.executor.execute = execute
    drafts = WatchDrafts(runtime)
    job = await drafts.submit(DraftRequest(skill_name="workspace-brief", nl_prompt="关注重要变化"), "invalid")
    assert (await terminal(drafts, job["id"]))["status"] == "failed"


async def test_semantic_timeout_and_invalid_json_are_uncertain_without_database_writes(runtime, monkeypatch):
    import codyautomation.watch_drafts as module

    drafts = WatchDrafts(runtime)
    before = await runtime.store.read(lambda db: db.total_changes)
    monkeypatch.setattr(module, "SEMANTIC_TIMEOUT_SECONDS", 0.03)

    async def hanging(*args, **kwargs):
        await asyncio.sleep(10)

    runtime.executor.execute = hanging
    answer = await drafts.semantic({"semantic_criteria": "重要变化"}, {"body": "资料"}, {})
    assert answer["verdict"] == "uncertain"

    async def invalid(*args, **kwargs):
        return SkillResult(title="输出", data={"verdict": "normal"}), {"tools": []}

    runtime.executor.execute = invalid
    assert (await drafts.semantic({"semantic_criteria": "重要变化"}, {"body": "资料"}, {}))[
        "verdict"
    ] == "uncertain"

    async def used_tool(*args, **kwargs):
        return SkillResult(title="输出", data={"verdict": "triggered", "reason": "工具", "evidence": []}), {
            "tools": [{"tool": "exec"}]
        }

    runtime.executor.execute = used_tool
    assert (await drafts.semantic({"semantic_criteria": "重要变化"}, {"body": "资料"}, {}))[
        "verdict"
    ] == "uncertain"
    assert await runtime.store.read(lambda db: db.total_changes) == before
