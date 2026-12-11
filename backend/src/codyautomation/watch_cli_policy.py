"""Per-invocation tool restrictions; never rewrite a user's CLI configuration."""

import json
import os
import tomllib
from pathlib import Path

from .domain import Problem


def codex_overrides(config):
    backend = config["backend"]
    home = Path(
        config.get("config_home")
        or os.environ.get(
            "CODEX_HOME" if backend == "codex" else "TRAE_HOME",
            str(Path.home() / (".codex" if backend == "codex" else ".trae")),
        )
    ).expanduser()
    # Read only server names. Authentication and model selection remain with the CLI.
    files = [home / "config.toml"]
    if config.get("profile"):
        files.append(home / (config["profile"] + ".config.toml"))
    servers = set()
    try:
        for file in files:
            if file.is_file():
                data = tomllib.loads(file.read_text())
                servers.update(data.get("mcp_servers", {}))
                for profile in data.get("profiles", {}).values():
                    servers.update(profile.get("mcp_servers", {}))
    except (OSError, ValueError, TypeError):
        raise Problem("WATCH_TOOL_POLICY", "无法读取 CLI 工具配置，已拒绝启动；可改用 API 模型") from None
    values = {
        **{
            f"features.{name}": "false"
            for name in (
                "shell_tool",
                "unified_exec",
                "apps",
                "browser_use",
                "computer_use",
                "view_image",
                "multi_agent",
                "multi_agent_v2",
                "code_mode_host",
                "remote_plugin",
                "skill_mcp_dependency_install",
                "sleep_tool",
                "goals",
                "artifact",
            )
        },
        "agents.enabled": "false",
        "web_search": '"disabled"',
        **{f"mcp_servers.{json.dumps(name)}.enabled": "false" for name in servers},
    }
    return [argument for key, value in values.items() for argument in ("-c", key + "=" + value)]


def gemini_policy(folder):
    # Gemini ignores supplemental admin policies when a central policy is installed.
    # Fail closed in that case, rather than silently falling back to prompt-only control.
    if list(Path("/etc/gemini-cli/policies").glob("*.toml")):
        raise Problem("WATCH_TOOL_POLICY", "当前 Gemini 由系统策略托管，无法确认无工具执行；请改用 API 模型")
    policy = folder / "watch-deny-tools.toml"
    policy.write_text('[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n')
    policy.chmod(0o600)
    return ["--admin-policy", str(policy)]
