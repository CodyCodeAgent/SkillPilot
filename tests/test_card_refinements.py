import asyncio
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from codyautomation.card_models import CardSpec
from codyautomation.card_refinements import RefinementRequest
from codyautomation.domain import ConnectionInput, Problem, SkillResult

SAMPLE = {"title": "巡检简报", "data": {"count": 12, "overdue": 2}}
SPEC = {"metrics": [{"path": "data.count", "label": "本次巡检"}, {"path": "data.overdue", "label": "超时"}]}


@pytest.fixture
def designer_cli(tmp_path):
    binary = tmp_path / "design agent"
    binary.write_text(
        "#!"
        + sys.executable
        + "\n"
        + r"""
import json,os,sys,time,subprocess
from pathlib import Path
args=sys.argv[1:];envelope=json.load(sys.stdin)
design=envelope.get('design_request') or envelope['context']['design_request']
assert design['skill']['name']=='workspace-brief'
assert design['data_example']['data']['count']==12
assert 'workdir' not in design
instruction=design['instruction'];spec=design['current_spec']
if '挂起' in instruction:
 child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(100)'])
 Path(__file__).with_suffix('.child').write_text(str(child.pid))
 time.sleep(100)
spec['theme']='blue'
spec['metrics']=list(reversed(spec['metrics']))
if '三列' in instruction:spec['columns']=3
if '新增金额' in instruction:spec['metrics'].append({'path':'data.amount','label':'金额'})
if '无效配置' in instruction:spec['javascript']='alert(1)'
spec['report_base_url']='https://unwanted.example'
with Path(__file__).with_suffix('.calls').open('a') as file:file.write(json.dumps({'args':args,'home':os.environ.get('CODEX_HOME') or os.environ.get('GEMINI_CLI_HOME') or os.environ.get('TRAE_HOME')})+'\n')
raw={'title':'卡片调整','body':'已将超时指标排在前面并调整主题。','data_json':'{}','state_json':'null','events':[],'warnings':[],'presentation_json':json.dumps(spec)}
if '--output-last-message' in args:
 assert args[args.index('--sandbox')+1]=='read-only'
 print(json.dumps({'type':'thread.started','thread_id':'design-test'}))
 Path(args[args.index('--output-last-message')+1]).write_text(json.dumps(raw))
 print(json.dumps({'type':'turn.completed','usage':{'input_tokens':10,'output_tokens':20}}))
elif '--output-format' in args:
 assert args[args.index('--approval-mode')+1]=='plan'
 print(json.dumps({'type':'init','session_id':'gemini-design'}))
 print(json.dumps({'type':'message','role':'assistant','content':json.dumps(raw)}))
 print(json.dumps({'type':'result','status':'success','stats':{'total_tokens':30}}))
else:
 assert envelope['purpose']=='card_refinement' and envelope['environment']['allowed_tools']==[]
 print(json.dumps({'skill_result':{'title':raw['title'],'body':raw['body'],'presentation':spec},'execution':{'tools':[]}}))
"""
    )
    binary.chmod(0o700)
    return binary


async def wait(runtime, job_id):
    for _ in range(150):
        job = await runtime.card_refinements.get(job_id)
        if job["status"] not in {"running", "queued"}:
            return job
        await asyncio.sleep(0.02)
    pytest.fail("Design did not finish")


async def configure(runtime, binary, tmp_path, backend="codex"):
    home = tmp_path / (backend + "-home")
    home.mkdir(exist_ok=True)
    config = {"backend": backend, "binary": str(binary)}
    if backend != "custom":
        config["config_home"] = str(home)
    engine = await runtime.vault.save(ConnectionInput(name="已有设计引擎", kind="engine", config=config))
    return engine, home


@pytest.mark.parametrize("backend", ["codex", "gemini", "trae", "custom"])
async def test_existing_cli_refines_bound_draft_without_business_run_or_save(
    runtime, designer_cli, tmp_path, backend
):
    engine, home = await configure(runtime, designer_cli, tmp_path, backend)
    request = RefinementRequest(
        skill_name="workspace-brief",
        sample_result=SAMPLE,
        spec=SPEC,
        instruction="超时排前，蓝色标题",
        engine_ref={"id": engine["id"]},
    )
    admitted = await runtime.card_refinements.submit(request, "test-" + backend)
    job = await wait(runtime, admitted["id"])
    assert job["status"] == "completed", job["error"]
    assert job["result"]["spec"]["theme"] == "blue"
    assert job["result"]["view"]["metrics"][0]["value"] == "2"
    assert job["result"]["spec"]["report_base_url"] == ""
    assert job["provider"]["engine_ref"]["revision"] == engine["revision"]
    if backend != "custom":
        call = json.loads(designer_cli.with_suffix(".calls").read_text().splitlines()[0])
        assert call["home"] == str(home)
    for table in ("runs", "outbox", "card_design_versions", "automation_states"):
        assert (
            await runtime.store.read(lambda db: db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
            == 0
        )


async def test_design_idempotency_and_followup_use_current_draft(runtime, designer_cli, tmp_path):
    engine, _ = await configure(runtime, designer_cli, tmp_path)
    request = RefinementRequest(
        skill_name="workspace-brief",
        sample_result=SAMPLE,
        spec=SPEC,
        instruction="蓝色",
        engine_ref={"id": engine["id"]},
    )
    first = await runtime.card_refinements.submit(request, "one-call")
    assert (await runtime.card_refinements.submit(request, "one-call"))["id"] == first["id"]
    result = await wait(runtime, first["id"])
    second = request.model_copy(
        update={
            "spec": CardSpec.model_validate(result["result"]["spec"]),
            "instruction": "改成三列",
            "previous_job_id": first["id"],
        }
    )
    with pytest.raises(Problem):
        await runtime.card_refinements.submit(second, "one-call")
    next_job = await wait(runtime, (await runtime.card_refinements.submit(second, "two-call"))["id"])
    assert next_job["result"]["spec"]["columns"] == 3
    assert len(designer_cli.with_suffix(".calls").read_text().splitlines()) == 2


@pytest.mark.parametrize(
    "instruction,code", [("新增金额", "CARD_FIELD_UNAVAILABLE"), ("无效配置", "INVALID_CARD_DESIGN")]
)
async def test_invalid_design_does_not_replace_original(runtime, designer_cli, tmp_path, instruction, code):
    engine, _ = await configure(runtime, designer_cli, tmp_path)
    value = RefinementRequest(
        skill_name="workspace-brief",
        sample_result=SAMPLE,
        spec=SPEC,
        instruction=instruction,
        engine_ref={"id": engine["id"]},
    )
    job = await wait(runtime, (await runtime.card_refinements.submit(value, instruction))["id"])
    assert job["status"] == "failed" and job["error"]["code"] == code
    assert job["result"] is None and await runtime.cards.list() == []


async def test_cancel_reclaims_cli_descendants_and_retains_draft(runtime, designer_cli, tmp_path):
    engine, _ = await configure(runtime, designer_cli, tmp_path)
    request = RefinementRequest(
        skill_name="workspace-brief",
        sample_result=SAMPLE,
        spec=SPEC,
        instruction="挂起",
        engine_ref={"id": engine["id"]},
    )
    job = await runtime.card_refinements.submit(request, "cancel-me")
    child_file = designer_cli.with_suffix(".child")
    for _ in range(100):
        if child_file.exists():
            break
        await asyncio.sleep(0.02)
    pid = int(child_file.read_text())
    cancelled = await runtime.card_refinements.cancel(job["id"])
    assert cancelled["status"] == "cancelled" and cancelled["result"] is None
    proc = Path("/proc") / str(pid) / "status"
    assert not proc.exists() or "\nState:\tZ" in proc.read_text()


async def test_api_model_uses_saved_connection_with_no_tools_and_redacted_metadata(runtime, monkeypatch):
    connection = await runtime.vault.save(
        ConnectionInput(
            name="已有 API 模型",
            kind="model",
            config={"model": "test-model", "api_key": "private-design-key"},
        )
    )

    async def execute(run, skill, context, model, environment, backend, *args, **kwargs):
        assert backend == "cody" and model["api_key"] == "private-design-key"
        assert environment["allowed_tools"] == [] and environment["mcp_servers"] == []
        assert kwargs["process_table"] == "card_refinements"
        return SkillResult(
            title="调整完成", body="所有要求均已完成（模型自述）", presentation={**SPEC, "theme": "blue"}
        ), {"adapter": "cody-sdk-agent-runner"}

    monkeypatch.setattr(runtime.executor, "execute", execute)
    value = RefinementRequest(
        skill_name="workspace-brief",
        sample_result=SAMPLE,
        spec=SPEC,
        instruction="蓝色",
        model_ref={"id": connection["id"]},
    )
    job = await wait(runtime, (await runtime.card_refinements.submit(value, "api-model"))["id"])
    assert job["status"] == "completed" and "private-design-key" not in json.dumps(job)
    assert "蓝色" in job["result"]["summary"] and "所有要求" not in job["result"]["summary"]
    followup = value.model_copy(update={"spec": CardSpec.model_validate(job["result"]["spec"])})
    same = await wait(runtime, (await runtime.card_refinements.submit(followup, "unchanged"))["id"])
    assert same["result"]["changed"] is False and "没有改变" in same["result"]["summary"]


async def test_api_model_executes_sdk_against_controlled_model_without_tools(runtime):
    calls = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_POST(self):
            calls.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            output = {
                "title": "卡片调整",
                "body": "已调整为紫色",
                "presentation": {**SPEC, "theme": "purple"},
            }
            payload = json.dumps(
                {
                    "id": "design-test",
                    "object": "chat.completion",
                    "model": "test-model",
                    "choices": [
                        {
                            "index": 0,
                            "message": {"role": "assistant", "content": json.dumps(output)},
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30},
                }
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        model = await runtime.vault.save(
            ConnectionInput(
                name="受控 API",
                kind="model",
                config={
                    "model": "test-model",
                    "api_key": "local-test-key",
                    "base_url": f"http://127.0.0.1:{server.server_port}/v1",
                },
            )
        )
        value = RefinementRequest(
            skill_name="workspace-brief",
            sample_result=SAMPLE,
            spec=SPEC,
            instruction="紫色标题",
            model_ref={"id": model["id"]},
        )
        job = await wait(runtime, (await runtime.card_refinements.submit(value, "real-sdk"))["id"])
        assert job["status"] == "completed", job["error"]
        assert job["result"]["spec"]["theme"] == "purple"
        assert calls and not calls[0].get("tools")
        assert job["result"]["adapter"] == "cody-sdk-agent-runner"
    finally:
        server.shutdown()
        thread.join(timeout=2)
        server.server_close()


@pytest.mark.parametrize(
    "field,expected", [("data.groups.0.name", "completed"), ("data.secret_key", "failed")]
)
async def test_actual_array_field_can_be_bound_but_private_fields_are_not_suggested(
    runtime, monkeypatch, field, expected
):
    model = await runtime.vault.save(
        ConnectionInput(name="设计模型", kind="model", config={"model": "test-model", "api_key": "test-key"})
    )

    async def execute(*args, **kwargs):
        return SkillResult(title="调整", presentation={"metrics": [{"path": field, "label": "首项"}]}), {
            "adapter": "test"
        }

    monkeypatch.setattr(runtime.executor, "execute", execute)
    value = RefinementRequest(
        skill_name="workspace-brief",
        sample_result={
            "title": "样例",
            "data": {"groups": [{"name": "节点 A"}], "secret_key": "not-for-design"},
        },
        spec={},
        instruction="显示首项",
        model_ref={"id": model["id"]},
    )
    job = await wait(runtime, (await runtime.card_refinements.submit(value, "bind-" + field))["id"])
    assert job["status"] == expected
    if expected == "completed":
        assert job["result"]["view"]["metrics"][0]["value"] == "节点 A"
    else:
        assert job["error"]["code"] == "CARD_FIELD_UNAVAILABLE"


@pytest.mark.parametrize("status", ["queued", "running"])
async def test_restart_interrupts_design_without_replaying_model(runtime, status):
    await runtime.store.write(
        lambda db: db.execute(
            "INSERT INTO card_refinements(id,skill_name,request_key,request_digest,request_json,provider,status,execution_token,created_at) VALUES('old-design','workspace-brief','old-key','digest',?,? ,?,'token',1)",
            (json.dumps({"instruction": "旧设计"}), json.dumps({"name": "CLI"}), status),
        )
    )
    await runtime.card_refinements.recover()
    job = await runtime.card_refinements.get("old-design")
    assert job["status"] == "interrupted" and job["error"]["code"] == "DESIGN_INTERRUPTED"
    assert runtime.card_refinements.jobs == {}


async def test_design_queue_is_bounded(runtime, designer_cli, tmp_path, monkeypatch):
    engine, _ = await configure(runtime, designer_cli, tmp_path)
    blocker = asyncio.Event()

    async def execute(*args, **kwargs):
        await blocker.wait()

    monkeypatch.setattr(runtime.executor, "execute", execute)
    value = RefinementRequest(
        skill_name="workspace-brief",
        sample_result=SAMPLE,
        spec=SPEC,
        instruction="蓝色",
        engine_ref={"id": engine["id"]},
    )
    for i in range(3):
        await runtime.card_refinements.submit(value, "queue-" + str(i))
    with pytest.raises(Problem) as error:
        await runtime.card_refinements.submit(value, "over-queue")
    assert error.value.code == "DESIGN_BUSY"


async def test_design_timeout_reclaims_process(runtime, designer_cli, tmp_path, monkeypatch):
    import codyautomation.card_refinements as module

    monkeypatch.setattr(module, "DESIGN_TIMEOUT_SECONDS", 0.5)
    engine, _ = await configure(runtime, designer_cli, tmp_path)
    value = RefinementRequest(
        skill_name="workspace-brief",
        sample_result=SAMPLE,
        spec=SPEC,
        instruction="挂起",
        engine_ref={"id": engine["id"]},
    )
    job = await wait(runtime, (await runtime.card_refinements.submit(value, "timeout"))["id"])
    assert job["status"] == "failed" and job["error"]["code"] == "DESIGN_TIMEOUT"
    child = designer_cli.with_suffix(".child")
    if child.exists():
        proc = Path("/proc") / child.read_text() / "status"
        assert not proc.exists() or "\nState:\tZ" in proc.read_text()
