from __future__ import annotations

import asyncio
import json
import os
import shutil
import signal
import sys
from pathlib import Path

from .card_models import decode_suggestion
from .domain import Problem, SkillResult
from .store import Store, dump


def process_start(pid: int) -> str | None:
    try:
        return Path(f"/proc/{pid}/stat").read_text().rpartition(")")[2].split()[19]
    except (OSError, IndexError):
        return None


def kill_owned_process(pid: int, started: str):
    current = process_start(pid)
    if current is None:
        return
    if current != started:
        return
    if os.getpgid(pid) != pid:
        raise RuntimeError("发现无法确认归属的旧进程，请核对后再启动服务")
    os.killpg(pid, signal.SIGKILL)


async def bounded_read(pipe, limit: int, strict: bool):
    chunks, length = [], 0
    while chunk := await pipe.read(8192):
        length += len(chunk)
        if strict and length > limit:
            raise Problem("OUTPUT_TOO_LARGE", "执行输出超过大小上限")
        remaining = limit - sum(map(len, chunks))
        if remaining > 0:
            chunks.append(chunk[:remaining])
    return b"".join(chunks)


async def read_codex_output(pipe, on_progress):
    final, size, count = None, 0, 0
    while line := await pipe.readline():
        size += len(line)
        if size > 4 * 1024 * 1024:
            raise Problem("OUTPUT_TOO_LARGE", "Agent 运行输出超过大小上限")
        try:
            value = json.loads(line)
        except (ValueError, TypeError):
            raise Problem("INVALID_EXECUTOR_OUTPUT", "Agent 执行器返回了无效的进度数据") from None
        if value.get("type") == "automation.progress":
            count += 1
            if (
                count > 500
                or value.get("event_type") not in {"agent.progress", "agent.tool"}
                or not isinstance(value.get("payload"), dict)
            ):
                raise Problem("INVALID_EXECUTOR_OUTPUT", "Agent 进度数据超出允许范围")
            if on_progress:
                await on_progress(value["event_type"], value["payload"])
        else:
            if final is not None:
                raise Problem("INVALID_EXECUTOR_OUTPUT", "Agent 返回了重复的最终结果")
            final = value.get("result") if value.get("type") == "automation.result" else value
    if final is None:
        raise Problem("INVALID_EXECUTOR_OUTPUT", "Agent 未返回最终结果")
    return dump(final).encode()


class ProcessExecutor:
    def __init__(self, store: Store, work_root: Path):
        self.store, self.work_root = store, work_root

    async def execute(
        self,
        run: dict,
        skill: dict,
        context: dict,
        model: dict,
        environment: dict,
        backend="cody",
        on_progress=None,
        *,
        purpose=None,
        process_table="runs",
    ):
        if process_table not in {"runs", "card_refinements", "watch_rule_drafts", None}:
            raise ValueError("Unknown execution owner")
        if process_table is None and purpose != "watch_semantic":
            raise ValueError("Only bounded watch semantic jobs may be ephemeral")
        run_id = run["id"]
        folder = self.work_root / run_id
        folder.mkdir(parents=True, exist_ok=False, mode=0o700)
        manifest = skill["manifest"]
        entry = "--ai" if backend == "cody" else "--cli"
        envelope = {
            "context": context,
            "manifest": manifest,
            "skill_path": skill["package_path"],
            "instructions": skill["instructions"],
            "model": model,
            "environment": environment,
            "stream_progress": backend != "cody",
            "backend": backend,
        }
        if purpose:
            envelope["purpose"] = purpose
        payload = dump(envelope).encode()
        if len(payload) > 1024 * 1024:
            shutil.rmtree(folder)
            raise Problem("INPUT_TOO_LARGE", "执行输入超过 1 MiB")
        proc = None
        readers = []
        try:
            inherited = {}
            if backend != "cody":
                inherited = {
                    k: os.environ[k]
                    for k in (
                        *(
                            {
                                "codex": ("CODEX_HOME", "CODEX_CA_CERTIFICATE"),
                                "trae": ("TRAE_HOME", "TRAECLI_HOST", "TRAECLI_PERSONAL_ACCESS_TOKEN"),
                                "gemini": (
                                    "GEMINI_CLI_HOME",
                                    "GEMINI_API_KEY",
                                    "GOOGLE_API_KEY",
                                    "GOOGLE_APPLICATION_CREDENTIALS",
                                    "GOOGLE_CLOUD_PROJECT",
                                    "GOOGLE_CLOUD_LOCATION",
                                    "GOOGLE_GENAI_USE_VERTEXAI",
                                ),
                            }.get(backend, ())
                        ),
                        "CODEX_CA_CERTIFICATE",
                        "HTTPS_PROXY",
                        "HTTP_PROXY",
                        "ALL_PROXY",
                        "NO_PROXY",
                    )
                    if k in os.environ
                }
            proc = await asyncio.create_subprocess_exec(
                sys.executable,
                "-I",
                "-m",
                "codyautomation.launcher",
                entry,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=folder,
                start_new_session=True,
                limit=2 * 1024 * 1024,
                env={
                    **{
                        k: os.environ[k]
                        for k in (
                            "PATH",
                            "HOME",
                            "USER",
                            "LANG",
                            "KRB5CCNAME",
                            "SSH_AUTH_SOCK",
                            "SSL_CERT_FILE",
                            "REQUESTS_CA_BUNDLE",
                        )
                        if k in os.environ
                    },
                    **inherited,
                    **environment.get("env", {}),
                    "PYTHONUNBUFFERED": "1",
                    "PYTHONDONTWRITEBYTECODE": "1",
                    "CODYAUTOMATION_PARENT_PID": str(os.getpid()),
                },
            )
            started = process_start(proc.pid)
            if not started:
                raise Problem("EXECUTOR_START_FAILED", "无法确认执行进程身份")

            def register(db):
                if process_table == "watch_rule_drafts":
                    return db.execute(
                        "UPDATE watch_rule_drafts SET pid=?,pid_start=? WHERE id=? AND status='running'",
                        (proc.pid, started, run_id),
                    ).rowcount
                return db.execute(
                    f"UPDATE {process_table} SET pid=?,pid_start=? WHERE id=? AND execution_token=? AND status='running'",
                    (proc.pid, started, run_id, run["execution_token"]),
                ).rowcount

            if process_table is not None and not await self.store.write(register):
                raise Problem("CANCELLED", "运行已取消")
            readers = [
                asyncio.create_task(
                    read_codex_output(proc.stdout, on_progress)
                    if backend != "cody"
                    else bounded_read(proc.stdout, 1024 * 1024, True)
                ),
                asyncio.create_task(bounded_read(proc.stderr, 32 * 1024, False)),
            ]
            proc.stdin.write(payload)
            await proc.stdin.drain()
            proc.stdin.close()
            output, stderr = await asyncio.gather(*readers)
            await proc.wait()
            if proc.returncode:
                # Raw stderr may contain credentials. It stays private and is not returned or persisted.
                error = Problem(
                    "EXECUTION_FAILED", f"Agent 执行失败（退出码 {proc.returncode}），请检查模型与运行环境"
                )
                error.diagnostic = stderr.decode(errors="replace")
                raise error
            try:
                value = json.loads(output)
                if value.get("error"):
                    raise Problem(value["error"]["code"], value["error"]["message"])
                execution = value["execution"]
                value = value["skill_result"]
                if "presentation" in value:
                    value["presentation"] = decode_suggestion(value["presentation"])
                result = SkillResult.model_validate(value)
            except (ValueError, KeyError, TypeError):
                raise Problem("INVALID_SKILL_RESULT", "Skill 未返回符合协议的 JSON 结果") from None
            return result, execution
        finally:
            if proc:
                try:
                    os.killpg(proc.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout=0.5)
                except TimeoutError:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    await proc.wait()
                # Also clean descendants if the entry exited while leaving its process group alive.
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            for reader in readers:
                if not reader.done():
                    reader.cancel()
            await asyncio.gather(*readers, return_exceptions=True)
            shutil.rmtree(folder, ignore_errors=True)
