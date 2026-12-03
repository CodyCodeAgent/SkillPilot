"""Local CLI discovery. Authentication stays in Codex, never in our database."""

from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path


def resolve_binary(value: str = "codex") -> str | None:
    expanded = os.path.expanduser(value)
    return shutil.which(expanded)


def cli_environment(config: dict | None = None) -> dict:
    config = config or {}
    environment = {**os.environ, **config.get("env", {})}
    if config.get("config_home") or config.get("codex_home"):
        environment["CODEX_HOME"] = str(
            Path(config.get("config_home") or config["codex_home"]).expanduser().resolve()
        )
    return environment


def probe(binary="codex", config: dict | None = None):
    executable = resolve_binary(binary)
    result = {
        "installed": bool(executable),
        "binary": executable,
        "logged_in": False,
        "auth": None,
        "version": None,
    }
    if not executable:
        return {**result, "message": "未找到 Codex CLI，请先安装或指定可执行文件路径"}
    try:
        environment = cli_environment(config)
        version = subprocess.run(
            [executable, "--version"], env=environment, capture_output=True, text=True, timeout=5
        )
        if version.returncode:
            return {**result, "message": "Codex CLI 无法启动，请检查程序路径和运行依赖"}
        result["version"] = next(
            (line[:100] for line in version.stdout.splitlines() if line.startswith("codex")), "已安装"
        )
        login = subprocess.run(
            [
                executable,
                *(
                    ["--profile", config.get("profile") or config.get("codex_profile")]
                    if config and (config.get("profile") or config.get("codex_profile"))
                    else []
                ),
                "login",
                "status",
            ],
            env=environment,
            capture_output=True,
            text=True,
            timeout=5,
        )
        result["logged_in"] = login.returncode == 0
        if result["logged_in"]:
            text = (login.stdout + login.stderr).lower()
            result["auth"] = (
                "chatgpt" if "chatgpt" in text else "api-key" if "api key" in text else "local-login"
            )
        return {
            **result,
            "message": "已检测到本机登录；实际可用性以运行结果为准"
            if result["logged_in"]
            else "尚未登录，请在服务所在机器、同一系统账号下运行 codex login",
        }
    except subprocess.TimeoutExpired:
        return {**result, "message": "Codex CLI 检测超时"}
    except OSError:
        return {**result, "message": "Codex CLI 无法执行，请检查程序路径和权限"}


def output_schema():
    # The final transport has no open objects, so it is accepted by strict structured output.
    return {
        "type": "object",
        "properties": {
            "title": {"type": "string"},
            "body": {"type": "string"},
            "data_json": {"type": "string"},
            "presentation_json": {"type": "string"},
            "state_json": {"type": "string"},
            "events": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "type": {"type": "string"},
                        "payload_json": {"type": "string"},
                    },
                    "required": ["id", "type", "payload_json"],
                    "additionalProperties": False,
                },
            },
            "warnings": {"type": "array", "items": {"type": "string"}},
        },
        "required": ["title", "body", "data_json", "presentation_json", "state_json", "events", "warnings"],
        "additionalProperties": False,
    }
