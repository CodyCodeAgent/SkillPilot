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
if args==['login','status']:
    print('Logged in using ChatGPT'); sys.exit(0)
assert '--dangerously-bypass-approvals-and-sandbox' not in args
assert args[args.index('-a')+1]=='never'
assert '--json' in args and '--ephemeral' in args
assert args[args.index('--sandbox')+1] in ['read-only','workspace-write']
assert 'OPENAI_API_KEY' not in os.environ and 'CODEX_API_KEY' not in os.environ
prompt=json.load(sys.stdin)
assert Path(prompt['skill_file']).read_text().startswith('---')
assert 'sources' not in prompt
cwd=Path(args[args.index('--cd')+1])
schema=json.loads(Path(args[args.index('--output-schema')+1]).read_text())
assert schema['additionalProperties'] is False
if os.environ.get('CODEX_TEST_MODE')=='hang':
    child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(100)'])
    (cwd/'grandchild.pid').write_text(str(child.pid))
    time.sleep(100)
if os.environ.get('CODEX_TEST_MODE')=='failure':
    print(json.dumps({'type':'turn.failed','error':{'message':'login expired test-only-secret'}}));sys.exit(0)
if os.environ.get('CODEX_TEST_MODE')=='no-output':
    print(json.dumps({'type':'turn.completed'}));sys.exit(0)
total=len(json.loads((cwd/'records.json').read_text()))
print(json.dumps({'type':'thread.started','thread_id':'controlled-thread'}))
print(json.dumps({'type':'item.completed','item':{'id':'tool-1','type':'command_execution','command':'read records.json','aggregated_output':json.dumps({'total':total}),'exit_code':0,'status':'completed'}}))
print(json.dumps({'type':'turn.completed','usage':{'input_tokens':10,'output_tokens':5}}))
result={'title':'CLI 测试报告','body':'实际读取记录 '+str(total),'data_json':json.dumps({'total':total,'auth_home':os.environ.get('CODEX_HOME')}),'state_json':'null','events':[],'warnings':[]}
Path(args[args.index('--output-last-message')+1]).write_text(json.dumps(result))
"""
    )
    binary.chmod(0o700)
    return binary


async def setup_cli(runtime, binary, root, mode="normal"):
    workspace = root / "business workspace"
    workspace.mkdir(exist_ok=True)
    (workspace / "records.json").write_text(json.dumps([1, 2, 3]))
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
            engine_ref={"id": engine["id"]},
            environment_ref={"id": profile["id"]},
            enabled=True,
        )
    )
    return task, workspace, home


async def test_codex_runs_pinned_skill_without_sdk_or_api_key(runtime, fake_cli, tmp_path, monkeypatch):
    task, workspace, home = await setup_cli(runtime, fake_cli, tmp_path)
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
    assert saved["context"]["execution"]["tools"][0]["tool"] == "codex.command_execution"
    assert saved["definition"]["model_ref"] is None
    assert saved["definition"]["engine_ref"]["revision"] == 1
    assert saved["deliveries"] == [] and len(saved["artifacts"]) == 1
    assert not (runtime.settings.data_dir / "work" / claimed["id"]).exists()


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
