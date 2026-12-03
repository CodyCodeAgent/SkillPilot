"""Real public SDK + actual tools; only the remote model HTTP responses are controlled."""

import asyncio
import json
import re
import shlex
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from codyautomation.config import Settings
from codyautomation.domain import ConnectionInput, RunRequest, SkillPublish, TaskDefinition
from codyautomation.runtime import Runtime


class ModelServer:
    def __init__(self):
        self.calls = []
        self.received = []
        self.command = ""
        self.mode = "normal"
        self.requested = threading.Event()
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                value = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if self.path == "/notifications":
                    owner.received.append(
                        {"payload": value, "idempotency_key": self.headers.get("Idempotency-Key")}
                    )
                    raw = json.dumps({"accepted": True}).encode()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return
                owner.calls.append(value)
                owner.requested.set()
                if owner.mode == "delay":
                    import time

                    time.sleep(10)
                messages = value.get("messages", [])
                tools = [m for m in messages if m.get("role") == "tool"]
                if not tools:
                    name, arguments = "read_skill", {"skill_name": "tool-proof"}
                elif len(tools) == 1:
                    name, arguments = "exec_command", {"command": owner.command, "timeout": 8}
                else:
                    match = re.search(r'"total"\s*:\s*(\d+)', str(tools[-1].get("content", "")))
                    if not match:
                        output = {
                            "title": "工具未取得数据",
                            "body": str(tools[-1].get("content", "")),
                            "warnings": ["取数失败"],
                        }
                    else:
                        total = int(match.group(1))
                        output = {
                            "title": "Skill 工具链验证",
                            "body": f"Agent 通过 Skill 脚本实际读取了 {total} 条测试记录。",
                            "data": {"total": total},
                        }
                    message = {"role": "assistant", "content": json.dumps(output, ensure_ascii=False)}
                    name = None
                if name:
                    message = {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [
                            {
                                "id": "call_" + str(len(tools)),
                                "type": "function",
                                "function": {"name": name, "arguments": json.dumps(arguments)},
                            }
                        ],
                    }
                response = {
                    "id": "chatcmpl-controlled-test",
                    "object": "chat.completion",
                    "created": 1,
                    "model": "test-model",
                    "choices": [
                        {"index": 0, "message": message, "finish_reason": "tool_calls" if name else "stop"}
                    ],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 10, "total_tokens": 20},
                }
                streaming = value.get("stream", False)
                if streaming:
                    delta = {"role": "assistant"}
                    if name:
                        delta["tool_calls"] = [{"index": 0, **message["tool_calls"][0]}]
                    else:
                        delta["content"] = message["content"]
                    chunks = [
                        {
                            "id": response["id"],
                            "object": "chat.completion.chunk",
                            "created": 1,
                            "model": "test-model",
                            "choices": [{"index": 0, "delta": delta, "finish_reason": None}],
                        },
                        {
                            "id": response["id"],
                            "object": "chat.completion.chunk",
                            "created": 1,
                            "model": "test-model",
                            "choices": [
                                {"index": 0, "delta": {}, "finish_reason": "tool_calls" if name else "stop"}
                            ],
                        },
                    ]
                    raw = (
                        b"".join(b"data: " + json.dumps(chunk).encode() + b"\n\n" for chunk in chunks)
                        + b"data: [DONE]\n\n"
                    )
                else:
                    raw = json.dumps(response).encode()
                try:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream" if streaming else "application/json")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    def start(self):
        self.thread.start()
        return self

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server.server_port}/v1"


async def setup_agent(tmp_path, server):
    r = Runtime(Settings(data_dir=tmp_path / "data", key_path=tmp_path / "key", tick_seconds=0.03))
    await r.start(workers=True)
    r.test_diagnostics = []
    execute = r.executor.execute

    async def diagnostic(*args, **kwargs):
        try:
            return await execute(*args, **kwargs)
        except Exception as error:
            r.test_diagnostics.append(getattr(error, "diagnostic", repr(error)))
            raise

    r.executor.execute = diagnostic
    workspace = tmp_path / "business"
    workspace.mkdir()
    (workspace / "records.json").write_text(json.dumps([{"id": i} for i in range(7)]))
    skill = await r.catalog.publish(
        SkillPublish(
            manifest={
                "name": "tool-proof",
                "display_name": "工具链验证",
                "allowed_tools": ["read_skill", "exec_command"],
            },
            instructions="先加载本 Skill，再通过 exec_command 运行 scripts/collect.py，从工作目录 records.json 取得实际记录数量，然后给出报告。",
            files={
                "scripts/collect.py": 'import json\nfrom pathlib import Path\nprint(json.dumps({"total": len(json.loads(Path("records.json").read_text()))}))\n'
            },
        )
    )
    model = await r.vault.save(
        ConnectionInput(
            name="受控测试模型",
            kind="model",
            config={"model": "test-model", "api_key": "not-a-real-api-key", "base_url": server.url},
        )
    )
    env = await r.vault.save(
        ConnectionInput(
            name="测试工作目录",
            kind="environment",
            config={"workdir": str(workspace), "allowed_tools": ["read_skill", "exec_command"]},
        )
    )
    t = await r.tasks.save(
        TaskDefinition(
            name="Agent 自行取数验证",
            skill_name="tool-proof",
            model_ref={"id": model["id"]},
            environment_ref={"id": env["id"]},
            timeout_seconds=40,
        )
    )
    server.command = (
        shlex.quote(sys.executable)
        + " "
        + shlex.quote(str(Path(skill["package_path"]) / "scripts/collect.py"))
    )
    return r, t, workspace


async def terminal(r, run_id, timeout=50):
    async with asyncio.timeout(timeout):
        while True:
            value = await r.tasks.get_run(run_id)
            if value["status"] not in {"queued", "running", "cancelling"}:
                return value
            await asyncio.sleep(0.05)


async def test_public_agent_loads_skill_then_calls_script_for_actual_data(tmp_path):
    server = ModelServer().start()
    r = None
    try:
        r, t, workspace = await setup_agent(tmp_path, server)
        # The business content changes after task creation; only the Agent's tool reads it.
        (workspace / "records.json").write_text(json.dumps([{"id": i} for i in range(11)]))
        admitted = await r.tasks.admit(t["id"], RunRequest(), "proof")
        result = await terminal(r, admitted["run_id"])
        assert result["status"] == "completed", [result.get("error"), r.test_diagnostics]
        assert result["result"]["data"]["total"] == 11, result["result"]
        assert "sources" not in result["context"] and "source_refs" not in result["context"]
        tools = result["context"]["execution"]["tools"]
        assert {"read_skill", "exec_command"} <= {t["tool"] for t in tools}
        offered = {tool["function"]["name"] for call in server.calls for tool in call.get("tools", [])}
        assert "write_file" not in offered and "exec_command" in offered
        assert len(server.calls) >= 3
    finally:
        if r:
            await r.close()
        server.close()


async def test_agent_cancel_reclaims_child_and_preserves_no_outputs(tmp_path):
    server = ModelServer().start()
    server.mode = "delay"
    r = None
    try:
        r, t, _ = await setup_agent(tmp_path, server)
        admitted = await r.tasks.admit(t["id"], RunRequest(mode="execute"), "cancel-real-agent")
        assert await asyncio.to_thread(server.requested.wait, 30), "Agent did not reach controlled model"
        await r.tasks.cancel(admitted["run_id"])
        result = await terminal(r, admitted["run_id"], timeout=8)
        assert result["status"] == "cancelled"
        assert result["result"] is None and result["artifacts"] == []
        assert (await r.tasks.get(t["id"]))["active_run_id"] is None
        assert not (r.settings.data_dir / "work" / admitted["run_id"]).exists()
    finally:
        if r:
            await r.close()
        server.close()


async def test_agent_report_and_actual_outbox_delivery(tmp_path):
    server = ModelServer().start()
    r = None
    try:
        r, t, _ = await setup_agent(tmp_path, server)
        r.settings.allow_http_hosts = ("127.0.0.1",)
        target = await r.vault.save(
            ConnectionInput(
                name="本机联调接收方",
                kind="http",
                config={
                    "url": server.url.removesuffix("/v1") + "/notifications",
                    "success_field": "accepted",
                    "success_value": True,
                },
            )
        )
        t = await r.tasks.save(
            TaskDefinition.model_validate(
                {
                    **t["definition"],
                    "actions": [
                        {"id": "report", "kind": "artifact"},
                        {"id": "notify", "kind": "http", "target_id": target["id"]},
                    ],
                }
            ),
            t["id"],
            t["current_revision"],
        )
        admitted = await r.tasks.admit(t["id"], RunRequest(mode="execute"), "formal-chain")
        result = await terminal(r, admitted["run_id"])
        assert result["status"] == "completed" and result["artifacts"]
        async with asyncio.timeout(8):
            while True:
                latest = await r.tasks.get_run(admitted["run_id"])
                if latest["deliveries"] and latest["deliveries"][0]["status"] == "sent":
                    break
                await asyncio.sleep(0.05)
        assert len(server.received) == 1
        assert server.received[0]["payload"]["data"]["total"] == 7
        assert server.received[0]["idempotency_key"]
    finally:
        if r:
            await r.close()
        server.close()
