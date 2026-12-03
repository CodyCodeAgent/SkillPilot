"""Real subprocesses exercising provider protocols against controlled local data."""

import json
import sys
from pathlib import Path

import pytest
from codyautomation.domain import ConnectionInput, Problem, RunRequest, TaskDefinition
from codyautomation.engines import probe, validate


@pytest.fixture
def agent_cli(tmp_path):
    binary = tmp_path / "agent program"
    binary.write_text(
        "#!"
        + sys.executable
        + "\n"
        + r"""
import json,os,sys,time
from pathlib import Path
args=sys.argv[1:]
if args==['--version']:
    print('agent-test 2.0.0');raise SystemExit()
if args[-1:]==['--help']:
    print('--json --output-schema --sandbox --output-format --approval-mode');raise SystemExit()
if args[-2:]==['login','status']:raise SystemExit()
assert '--yolo' not in args and '--dangerously-bypass-approvals-and-sandbox' not in args
payload=json.load(sys.stdin)
mode=os.environ.get('TEST_AGENT_MODE','')
if mode=='hang':
    import subprocess
    child=subprocess.Popen([sys.executable,'-c','import time; time.sleep(100)'])
    Path('child.pid').write_text(str(child.pid));time.sleep(100)
if mode=='oversize':print('x'*1100000);raise SystemExit()
if not args:
    Path('custom-envelope.json').write_text(json.dumps(payload))
    result={'title':'自定义报告','body':'读取本地数据','data':{'total':len(json.loads(Path('records.json').read_text()))}}
    print(json.dumps({'skill_result':result,'execution':{'tools':[]}}));raise SystemExit()
assert Path(payload['skill_file']).is_file()
assert Path(payload['context_file']).stat().st_mode & 0o777 == 0o600
root=Path(args[args.index('--cd')+1]) if '--cd' in args else Path.cwd()
total=len(json.loads((root/'records.json').read_text()))
raw={'title':'Agent 报告','body':'实际记录 '+str(total),'data_json':json.dumps({'total':total,'gemini_home':os.environ.get('GEMINI_CLI_HOME'),'trae_home':os.environ.get('TRAE_HOME')}),'state_json':'null','events':[],'warnings':[]}
if '--output-format' in args:
    assert args[args.index('--approval-mode')+1]=='plan'
    print(json.dumps({'type':'init','session_id':'gemini-test'}))
    print(json.dumps({'type':'tool_use','tool_name':'read_file','tool_id':'read-1','parameters':{'file_path':'records.json'}}))
    print(json.dumps({'type':'tool_result','tool_id':'read-1','status':'success','output':str(total)}))
    print(json.dumps({'type':'message','role':'assistant','content':'bad' if mode=='bad-result' else json.dumps(raw)}))
    print(json.dumps({'type':'result','status':'error' if mode=='failure' else 'success','stats':{'total_tokens':20}}))
else:
    assert '--no-daemon' not in args and args[args.index('-a')+1]=='never'
    assert args[args.index('--profile')+1]=='test'
    print(json.dumps({'type':'thread.started','thread_id':'trae-test'}))
    print(json.dumps({'type':'turn.completed','usage':{'input_tokens':3}}))
    Path(args[args.index('--output-last-message')+1]).write_text(json.dumps(raw))
"""
    )
    binary.chmod(0o700)
    return binary


async def configured_task(runtime, binary, tmp_path, backend, mode=""):
    workspace = tmp_path / (backend + "-workspace")
    workspace.mkdir(exist_ok=True)
    (workspace / "records.json").write_text("[1,2,3,4]")
    home = tmp_path / (backend + "-home")
    home.mkdir(exist_ok=True)
    config = {"backend": backend, "binary": str(binary)}
    if backend != "custom":
        config["config_home"] = str(home)
    if backend == "trae":
        config["profile"] = "test"
    engine = await runtime.vault.save(ConnectionInput(name=backend, kind="engine", config=config))
    env = await runtime.vault.save(
        ConnectionInput(
            name="工作区",
            kind="environment",
            config={"workdir": str(workspace), "env": {"TEST_AGENT_MODE": mode}},
        )
    )
    definition = TaskDefinition(
        name="适配任务",
        skill_name="workspace-brief",
        engine_ref={"id": engine["id"]},
        environment_ref={"id": env["id"]},
        enabled=True,
    )
    return await runtime.tasks.save(definition), workspace, home


@pytest.mark.parametrize("backend", ["gemini", "trae", "custom"])
async def test_native_or_custom_agent_uses_pinned_context_and_emits_report(
    runtime, agent_cli, tmp_path, backend
):
    task, workspace, home = await configured_task(runtime, agent_cli, tmp_path, backend)
    assert task["definition"]["executor"] == backend and task["definition"]["model_ref"] is None
    run = await runtime.tasks.admit(task["id"], RunRequest(), "test")
    await runtime.run_one(await runtime.tasks.claim())
    saved = await runtime.tasks.get_run(run["run_id"])
    assert saved["status"] == "completed" and saved["result"]["data"]["total"] == 4
    assert saved["deliveries"] == []
    if backend == "gemini":
        assert saved["result"]["data"]["gemini_home"] == str(home)
        assert saved["context"]["execution"]["tools"][0]["tool"] == "gemini.read_file"
        count = await runtime.store.read(
            lambda db: db.execute(
                "SELECT COUNT(*) FROM run_events WHERE run_id=? AND event_type='agent.tool'", (run["run_id"],)
            ).fetchone()[0]
        )
        assert count == 1
    if backend == "trae":
        assert saved["result"]["data"]["trae_home"] == str(home)
    if backend == "custom":
        assert json.loads((workspace / "custom-envelope.json").read_text())["context"]["mode"] == "preview"


@pytest.mark.parametrize("mode", ["bad-result", "failure", "oversize"])
async def test_gemini_failure_does_not_commit_result(runtime, agent_cli, tmp_path, mode):
    task, _, _ = await configured_task(runtime, agent_cli, tmp_path, "gemini", mode)
    run = await runtime.tasks.admit(task["id"], RunRequest(), "test")
    with pytest.raises(Problem):
        await runtime.run_one(await runtime.tasks.claim())
    saved = await runtime.tasks.get_run(run["run_id"])
    assert saved["result"] is None and saved["deliveries"] == []


@pytest.mark.parametrize("backend", ["gemini", "trae"])
async def test_discovery_checks_native_protocol_without_model_call(agent_cli, backend):
    value = await probe({"backend": backend, "binary": str(agent_cli)})
    assert value["compatible"] and value["version"] == "2.0.0"
    assert value["logged_in"] is (True if backend == "trae" else None)


@pytest.mark.parametrize(
    "config",
    [
        {"backend": "unknown"},
        {"backend": "gemini", "profile": "wrong"},
        {"backend": "custom"},
        {"binary": "bad\ncommand"},
        {"backend": "trae", "workdir": "/tmp"},
    ],
)
def test_engine_configuration_rejects_unsupported_or_mixed_fields(config):
    with pytest.raises(Problem):
        validate(config)


@pytest.mark.parametrize("backend", ["gemini", "custom"])
async def test_other_adapters_timeout_reclaims_descendants(runtime, agent_cli, tmp_path, backend):
    import asyncio

    from codyautomation.executors import process_start

    task, workspace, _ = await configured_task(runtime, agent_cli, tmp_path, backend, "hang")
    await runtime.tasks.admit(task["id"], RunRequest(), "test")
    job = asyncio.create_task(runtime.run_one(await runtime.tasks.claim()))
    for _ in range(100):
        if (workspace / "child.pid").exists():
            break
        await asyncio.sleep(0.03)
    assert (workspace / "child.pid").exists()
    child = int((workspace / "child.pid").read_text())
    assert process_start(child)
    job.cancel()
    with pytest.raises(asyncio.CancelledError):
        await job
    for _ in range(50):
        if process_start(child) is None or Path(f"/proc/{child}/stat").read_text().split()[2] == "Z":
            break
        await asyncio.sleep(0.02)
    assert process_start(child) is None or Path(f"/proc/{child}/stat").read_text().split()[2] == "Z"
