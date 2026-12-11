"""CLI protocol tests use a controlled executable; no real account/model is called."""

import asyncio
import json
import sys
from pathlib import Path

import pytest
from codyautomation.codex_cli import probe
from codyautomation.domain import ConnectionInput, Problem, RunRequest, TaskDefinition
from codyautomation.store import dump


@pytest.fixture
def fake_cli(tmp_path):
    binary = tmp_path / "my codex binary"
    binary.write_text(
        "#!"
        + sys.executable
        + "\n"
        + """
import json, os, subprocess, sys, time
from pathlib import Path
args=sys.argv[1:]
if args==['--version']:
    print('codex-cli controlled-test'); sys.exit(0)
if args==['exec','--help']:
    print('--json --output-schema --sandbox');sys.exit(0)
if args==['login','status']:
    print('Logged in using ChatGPT'); sys.exit(0)
assert '--dangerously-bypass-approvals-and-sandbox' not in args
assert args[args.index('-a')+1]=='never'
assert '--json' in args and '--ephemeral' in args
assert 'OPENAI_API_KEY' not in os.environ and 'CODEX_API_KEY' not in os.environ
prompt=json.load(sys.stdin)
assert Path(prompt['skill_file']).read_text().startswith('---')
context_path=Path(prompt['context_file'])
context=json.loads(context_path.read_text())
assert context['inputs']==prompt['inputs']
assert context_path.stat().st_mode & 0o777 == 0o600
assert 'sources' not in prompt
cwd=Path(args[args.index('--cd')+1])
assert args[args.index('--sandbox')+1] == (cwd/'sandbox.txt').read_text()
schema=json.loads(Path(args[args.index('--output-schema')+1]).read_text())
assert schema['additionalProperties'] is False
print(json.dumps({'type':'thread.started','thread_id':'controlled-thread'}),flush=True)
print(json.dumps({'type':'turn.started'}),flush=True)
if os.environ.get('CODEX_TEST_MODE')=='hang':
    child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(100)'])
    (cwd/'grandchild.pid').write_text(str(child.pid))
    time.sleep(100)
if os.environ.get('CODEX_TEST_MODE')=='failure':
    print(json.dumps({'type':'turn.failed','error':{'message':'login expired test-only-secret'}}));sys.exit(0)
if os.environ.get('CODEX_TEST_MODE')=='no-output':
    print(json.dumps({'type':'turn.completed'}));sys.exit(0)
total=len(json.loads((cwd/'records.json').read_text()))
print(json.dumps({'type':'item.started','item':{'id':'tool-1','type':'command_execution','command':'read records.json','status':'in_progress'}}),flush=True)
print(json.dumps({'type':'item.completed','item':{'id':'tool-1','type':'command_execution','command':'read records.json','aggregated_output':json.dumps({'total':total,'secret':os.environ.get('TRACE_SECRET','')}),'exit_code':0,'status':'completed'}}),flush=True)
if os.environ.get('CODEX_TEST_MODE')=='progress-pause':
    (cwd/'tool-ready').write_text('ready')
    while not (cwd/'continue').exists():
        time.sleep(.02)
print(json.dumps({'type':'turn.completed','usage':{'input_tokens':10,'output_tokens':5}}))
result={'title':'CLI 测试报告','body':'实际读取记录 '+str(total),'data_json':json.dumps({'total':total,'auth_home':os.environ.get('CODEX_HOME')}),'state_json':'null','events':[],'warnings':[]}
Path(args[args.index('--output-last-message')+1]).write_text(json.dumps(result))
"""
    )
    binary.chmod(0o700)
    return binary


async def setup_cli(runtime, binary, root, mode="normal", sandbox="read-only"):
    workspace = root / "business workspace"
    workspace.mkdir(exist_ok=True)
    (workspace / "records.json").write_text(json.dumps([1, 2, 3]))
    (workspace / "sandbox.txt").write_text(sandbox)
    home = root / "codex login"
    home.mkdir(exist_ok=True)
    engine = await runtime.vault.save(
        ConnectionInput(
            name="测试引擎", kind="engine", config={"codex_binary": str(binary), "codex_home": str(home)}
        )
    )
    profile = await runtime.vault.save(
        ConnectionInput(
            name="业务工作区",
            kind="environment",
            config={"workdir": str(workspace), "env": {"CODEX_TEST_MODE": mode}},
        )
    )
    task = await runtime.tasks.save(
        TaskDefinition(
            name="Codex 无 Key 任务",
            skill_name="workspace-brief",
            codex_sandbox=sandbox,
            engine_ref={"id": engine["id"]},
            environment_ref={"id": profile["id"]},
            enabled=True,
        )
    )
    return task, workspace, home


@pytest.mark.parametrize("sandbox", ["read-only", "danger-full-access"])
async def test_codex_runs_pinned_skill_without_sdk_or_api_key(runtime, fake_cli, tmp_path, monkeypatch, sandbox):
    task, workspace, home = await setup_cli(runtime, fake_cli, tmp_path, sandbox=sandbox)
    (workspace / "records.json").write_text(json.dumps([1, 2, 3, 4, 5]))
    monkeypatch.setenv("OPENAI_API_KEY", "must-not-reach-child")
    monkeypatch.setattr("codyautomation.runtime.importlib.util.find_spec", lambda name: None)
    run = await runtime.tasks.admit(task["id"], RunRequest(), "no-key")
    claimed = await runtime.tasks.claim()
    await runtime.run_one(claimed)
    saved = await runtime.tasks.get_run(run["run_id"])
    assert saved["status"] == "completed" and saved["result"]["data"]["total"] == 5
    assert saved["result"]["data"]["auth_home"] == str(home)
    assert saved["context"]["execution"]["adapter"] == "codex-cli"
    assert saved["context"]["execution"]["sandbox"] == sandbox
    assert saved["context"]["execution"]["tools"][0]["tool"] == "codex.command_execution"
    assert saved["definition"]["model_ref"] is None
    assert saved["definition"]["engine_ref"]["revision"] == 1
    assert saved["deliveries"] == [] and len(saved["artifacts"]) == 1
    assert not (runtime.settings.data_dir / "work" / claimed["id"]).exists()


async def test_codex_progress_is_visible_before_result_and_redacted(runtime, fake_cli, tmp_path):
    task, workspace, _ = await setup_cli(runtime, fake_cli, tmp_path, "progress-pause")
    profile_ref = task["definition"]["environment_ref"]
    profile = await runtime.vault.get(profile_ref["id"], reveal=True)
    profile = await runtime.vault.save(
        ConnectionInput(
            name="业务工作区",
            kind="environment",
            config={
                **profile["config"],
                "env": {"CODEX_TEST_MODE": "progress-pause", "TRACE_SECRET": "trace-test-private"},
            },
            expected_revision=profile["revision"],
        ),
        profile["id"],
    )
    task = await runtime.tasks.save(
        TaskDefinition.model_validate({**task["definition"], "environment_ref": {"id": profile["id"]}}),
        task["id"],
        task["current_revision"],
    )
    await runtime.tasks.admit(task["id"], RunRequest(), "live-progress")
    run = await runtime.tasks.claim()
    active = asyncio.create_task(runtime.run_one(run))
    try:
        for _ in range(200):
            events = await runtime.store.read(
                lambda db: [
                    dict(e)
                    for e in db.execute(
                        "SELECT event_type,payload FROM run_events WHERE run_id=? ORDER BY sequence",
                        (run["id"],),
                    )
                ]
            )
            if any(e["event_type"] == "agent.tool" for e in events):
                break
            await asyncio.sleep(0.02)
        else:
            raise AssertionError("报告完成前没有收到实际工具记录")
        saved = await runtime.tasks.get_run(run["id"])
        assert not active.done() and saved["status"] == "running" and saved["result"] is None
        assert "trace-test-private" not in json.dumps(events)
        assert "凭据已隐藏" in str(events)
        assert any("tool_running" in e["payload"] for e in events)
        (workspace / "continue").write_text("go")
        await asyncio.wait_for(active, timeout=5)
        count = await runtime.store.read(
            lambda db: db.execute(
                "SELECT COUNT(*) FROM run_events WHERE run_id=? AND event_type='agent.tool'", (run["id"],)
            ).fetchone()[0]
        )
        assert count == 1
    finally:
        if not active.done():
            active.cancel()
        await asyncio.gather(active, return_exceptions=True)


async def test_cancellation_keeps_partial_progress_without_outputs(runtime, fake_cli, tmp_path):
    task, _, _ = await setup_cli(runtime, fake_cli, tmp_path, "progress-pause")
    await runtime.tasks.admit(task["id"], RunRequest(), "partial-cancel")
    run = await runtime.tasks.claim()
    active = asyncio.create_task(runtime.run_one(run))
    for _ in range(200):
        count = await runtime.store.read(
            lambda db: db.execute(
                "SELECT COUNT(*) FROM run_events WHERE run_id=? AND event_type='agent.tool'", (run["id"],)
            ).fetchone()[0]
        )
        if count:
            break
        await asyncio.sleep(0.02)
    else:
        active.cancel()
        await asyncio.gather(active, return_exceptions=True)
        raise AssertionError("未收到工具记录")
    active.cancel()
    with pytest.raises(asyncio.CancelledError):
        await active
    await runtime.tasks.fail(run, "CANCELLED", "测试取消")
    saved = await runtime.tasks.get_run(run["id"])
    assert saved["status"] == "cancelled" and saved["result"] is None
    assert not saved["artifacts"] and not saved["deliveries"]
    assert (
        await runtime.store.read(
            lambda db: db.execute(
                "SELECT COUNT(*) FROM run_events WHERE run_id=? AND event_type='agent.tool'", (run["id"],)
            ).fetchone()[0]
        )
        == 1
    )


async def test_timeout_keeps_received_tool_progress_without_outputs(runtime, fake_cli, tmp_path):
    task, _, _ = await setup_cli(runtime, fake_cli, tmp_path, "progress-pause")
    task = await runtime.tasks.save(
        TaskDefinition.model_validate({**task["definition"], "timeout_seconds": 2}),
        task["id"],
        task["current_revision"],
    )
    await runtime.tasks.admit(task["id"], RunRequest(), "partial-timeout")
    run = await runtime.tasks.claim()
    with pytest.raises(TimeoutError):
        await runtime.run_one(run)
    await runtime.tasks.fail(run, "RUN_TIMEOUT", "测试达到任务上限")
    saved = await runtime.tasks.get_run(run["id"])
    assert saved["status"] == "failed" and saved["error"]["code"] == "RUN_TIMEOUT"
    assert saved["result"] is None and not saved["artifacts"] and not saved["deliveries"]
    assert (
        await runtime.store.read(
            lambda db: db.execute(
                "SELECT COUNT(*) FROM run_events WHERE run_id=? AND event_type='agent.tool'", (run["id"],)
            ).fetchone()[0]
        )
        == 1
    )
    assert not (runtime.settings.data_dir / "work" / run["id"]).exists()


@pytest.mark.parametrize(
    "mode,code", [("failure", "CODEX_EXECUTION_FAILED"), ("no-output", "INVALID_SKILL_RESULT")]
)
async def test_codex_failure_is_not_a_successful_report(runtime, fake_cli, tmp_path, mode, code):
    task, _, _ = await setup_cli(runtime, fake_cli, tmp_path, mode)
    await runtime.tasks.admit(task["id"], RunRequest(), "failure")
    run = await runtime.tasks.claim()
    with pytest.raises(Problem) as error:
        await runtime.run_one(run)
    assert error.value.code == code
    assert "test-only-secret" not in error.value.message
    saved = await runtime.tasks.get_run(run["id"])
    assert saved["result"] is None and not saved["artifacts"] and not saved["deliveries"]


async def test_codex_cancel_cleans_cli_and_descendant(runtime, fake_cli, tmp_path):
    task, workspace, _ = await setup_cli(runtime, fake_cli, tmp_path, "hang")
    await runtime.tasks.admit(task["id"], RunRequest(), "cancel")
    run = await runtime.tasks.claim()
    active = asyncio.create_task(runtime.run_one(run))
    for _ in range(200):
        if (workspace / "grandchild.pid").exists():
            break
        await asyncio.sleep(0.02)
    else:
        raise AssertionError("受控 CLI 没有启动")
    pid = int((workspace / "grandchild.pid").read_text())
    active.cancel()
    with pytest.raises(asyncio.CancelledError):
        await active
    status = Path(f"/proc/{pid}/status")
    assert not status.exists() or "\nState:\tZ" in status.read_text()
    assert not (runtime.settings.data_dir / "work" / run["id"]).exists()


def test_custom_cli_path_and_missing_cli_diagnostic(fake_cli, tmp_path):
    value = probe(str(fake_cli))
    assert value["logged_in"] and value["auth"] == "chatgpt"
    assert not probe(str(tmp_path / "absent"))["installed"]


async def test_switching_engine_changes_state_epoch_and_preserves_skill_version(runtime, fake_cli, tmp_path):
    from conftest import task as sdk_task

    original = await sdk_task(runtime)
    old = {k: v for k, v in original["definition"].items() if k not in {"codex_sandbox", "engine_ref"}}
    await runtime.store.write(
        lambda db: db.execute(
            "UPDATE automation_revisions SET definition_json=? WHERE automation_id=? AND revision=?",
            (dump(old), original["id"], original["current_revision"]),
        )
    )
    unchanged = await runtime.tasks.save(
        TaskDefinition.model_validate(original["definition"]), original["id"], original["current_revision"]
    )
    assert unchanged["state_epoch"] == original["state_epoch"]
    updated = await runtime.tasks.save(
        TaskDefinition.model_validate({**unchanged["definition"], "executor": "codex"}),
        original["id"],
        unchanged["current_revision"],
    )
    assert updated["state_epoch"] == original["state_epoch"] + 1
    assert updated["definition"]["skill_version"] == original["definition"]["skill_version"]
    assert updated["definition"]["model_ref"] is None
