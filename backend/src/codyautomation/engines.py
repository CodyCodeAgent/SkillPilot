"""Shared CLI configuration and bounded, non-model discovery for Agent adapters."""

from __future__ import annotations

import asyncio
import contextlib
import os
import re
import shutil
import signal
from pathlib import Path

from .domain import Problem

ENGINES = {
    "codex": {"name": "Codex CLI", "binary": "codex", "home_env": "CODEX_HOME"},
    "gemini": {"name": "Gemini CLI", "binary": "gemini", "home_env": "GEMINI_CLI_HOME"},
    "trae": {"name": "Trae CLI 2.0", "binary": "traecli", "home_env": "TRAE_HOME"},
    "custom": {"name": "自定义 Agent · JSON 标准输入输出", "binary": "", "home_env": None},
}


def normalize(config):
    backend = config.get("backend", "codex")
    if not isinstance(backend, str) or backend not in ENGINES:
        raise Problem("ENGINE_NOT_SUPPORTED", "请选择 Codex、Gemini、Trae 或自定义 Agent")
    return {
        **config,
        "backend": backend,
        "binary": config.get("binary") or config.get("codex_binary") or ENGINES[backend]["binary"],
        "config_home": config.get("config_home") or config.get("codex_home"),
        "profile": config.get("profile") or config.get("codex_profile"),
    }


def validate(config):
    allowed = {"backend", "binary", "config_home", "profile", "codex_binary", "codex_home", "codex_profile"}
    if set(config) - allowed:
        raise Problem(
            "INVALID_ENGINE_CONFIG", "引擎仅配置类型、程序路径、配置目录和 Profile；工具环境在工作区设置"
        )
    c = normalize(config)
    for key in ("binary", "config_home"):
        if c.get(key) is not None and (
            not isinstance(c[key], str)
            or len(c[key]) > 4096
            or any(ch in c[key] for ch in ("\n", "\r", "\x00"))
        ):
            raise Problem("INVALID_ENGINE_CONFIG", "请填写单个程序或目录路径，不要填写命令参数")
    if c.get("config_home") and not Path(c["config_home"]).expanduser().is_dir():
        raise Problem("CONFIG_HOME_UNAVAILABLE", "配置目录不存在，请先在后台机器创建并完成 CLI 登录")
    if c.get("profile") and (
        not isinstance(c["profile"], str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", c["profile"])
    ):
        raise Problem("INVALID_ENGINE_CONFIG", "Profile 只能使用字母、数字、下划线和短横线")
    if c["profile"] and c["backend"] not in {"codex", "trae"}:
        raise Problem("PROFILE_NOT_SUPPORTED", "该适配器通过配置目录选择登录环境，不支持命名 Profile")
    if c["backend"] == "custom" and (not c["binary"] or c["config_home"]):
        raise Problem(
            "INVALID_ENGINE_CONFIG", "自定义 Agent 需指定实现 JSON 协议的程序；环境变量在工作区配置"
        )


def environment(config):
    c = normalize(config)
    value = {**os.environ, **config.get("env", {})}
    if c["config_home"] and ENGINES[c["backend"]]["home_env"]:
        value[ENGINES[c["backend"]]["home_env"]] = str(Path(c["config_home"]).expanduser().resolve())
    return value


async def inspect_command(args, env):
    process = await asyncio.create_subprocess_exec(
        *args,
        env=env,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        start_new_session=True,
    )
    try:
        async with asyncio.timeout(5):
            output = bytearray()
            while chunk := await process.stdout.read(8192):
                output.extend(chunk)
                if len(output) > 128 * 1024:
                    raise Problem("ENGINE_PROBE_OUTPUT", "程序检测输出超过上限")
            await process.wait()
            return process.returncode, output.decode(errors="replace")
    finally:
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
        await process.wait()


async def probe(config):
    c = normalize(config)
    backend, name = c["backend"], ENGINES[c["backend"]]["name"]
    executable = shutil.which(os.path.expanduser(c["binary"])) if c["binary"] else None
    value = {
        "backend": backend,
        "name": name,
        "installed": bool(executable),
        "binary": executable,
        "compatible": False,
        "logged_in": None,
        "version": None,
        "auth": None,
    }
    if not executable:
        return {**value, "message": "未找到程序，请安装后重新检测，或填写后台机器上的绝对路径"}
    if backend == "custom":
        return {
            **value,
            "compatible": None,
            "message": "程序路径可执行；需通过任务预览验证 JSON 协议，不代表任意 CLI 都能直接运行",
        }
    try:
        env = environment(c)
        code, version = await inspect_command([executable, "--version"], env)
        if code:
            return {**value, "message": "程序无法启动，请检查路径和运行依赖"}
        match = re.search(r"\b\d+\.\d+(?:\.\d+)?(?:[-+][\w.-]+)?", version)
        value["version"] = match.group()[:80] if match else "已安装"
        code, help_text = await inspect_command(
            [executable, *([] if backend == "gemini" else ["exec"]), "--help"], env
        )
        flags = (
            ["--output-format", "--approval-mode"]
            if backend == "gemini"
            else ["--json", "--output-schema", "--sandbox"]
        )
        value["compatible"] = code == 0 and all(flag in help_text for flag in flags)
        if not value["compatible"]:
            return {**value, "message": "程序已找到，但缺少适配所需的非交互接口；请检查类型或升级 CLI"}
        if backend in {"codex", "trae"}:
            code, _ = await inspect_command(
                [executable, *(["--profile", c["profile"]] if c["profile"] else []), "login", "status"], env
            )
            value["logged_in"] = code == 0
            value["auth"] = "local-login" if code == 0 else None
            message = (
                "已检测到 CLI 登录；模型与额度以任务预览结果为准"
                if code == 0
                else f"尚未登录，请在后台机器运行 {ENGINES[backend]['binary']} login"
            )
        else:
            message = "非交互接口可用；登录需在后台机器运行 gemini 完成，再通过任务预览验证"
        return {**value, "message": message}
    except (TimeoutError, OSError, Problem):
        return {**value, "message": "程序检测未完成，请检查路径、依赖或稍后重试"}
