import json
import sys
from pathlib import Path

import pytest
from codyautomation.codex_runner import execute
from codyautomation.domain import Problem
from codyautomation.watch_cli_policy import codex_overrides, gemini_policy


@pytest.mark.parametrize("attempt", [False, True])
async def test_watch_cli_disables_native_and_configured_mcp_tools(tmp_path, monkeypatch, attempt):
    home = tmp_path / "login"
    home.mkdir()
    original = '[mcp_servers.business]\ncommand="never-start"\n[profiles.work.mcp_servers.extra]\nurl="https://example.invalid"\n'
    (home / "config.toml").write_text(original)
    binary = tmp_path / "controlled-cli"
    binary.write_text(
        "#!"
        + sys.executable
        + "\n"
        + """
import json,sys
from pathlib import Path
args=sys.argv[1:];prompt=json.load(sys.stdin)
assert 'skill_file' not in prompt and 'context_file' not in prompt
assert 'features.shell_tool=false' in args and 'features.apps=false' in args
assert 'web_search="disabled"' in args
assert 'mcp_servers."business".enabled=false' in args
assert 'mcp_servers."extra".enabled=false' in args
print(json.dumps({'type':'turn.started'}),flush=True)
if ATTEMPT:
 print(json.dumps({'type':'item.started','item':{'type':'mcp_tool_call','tool':'forbidden'}}),flush=True)
else:
 Path(args[args.index('--output-last-message')+1]).write_text(json.dumps({'title':'判断','data_json':json.dumps({'verdict':'triggered','reason':'合成资料','evidence':[]}), 'body':'','state_json':'null','events':[],'warnings':[]}))
 print(json.dumps({'type':'turn.completed'}),flush=True)
""".replace("ATTEMPT", repr(attempt))
    )
    binary.chmod(0o700)
    monkeypatch.chdir(tmp_path)
    envelope = {
        "purpose": "watch_semantic",
        "instructions": "只看提供的资料",
        "manifest": {},
        "skill_path": str(tmp_path),
        "environment": {
            "backend": "codex",
            "binary": str(binary),
            "config_home": str(home),
            "workdir": str(tmp_path),
            "codex_sandbox": "read-only",
        },
        "context": {
            "watch_request": {"criteria": "变化"},
            "task_prompt": "判断",
            "inputs": {},
            "event": {},
            "state": {},
            "mode": "preview",
        },
    }
    if attempt:
        with pytest.raises(Problem) as error:
            await execute(envelope)
        assert error.value.code == "WATCH_TOOLS_FORBIDDEN"
    else:
        result = await execute(envelope)
        assert result["skill_result"]["data"]["verdict"] == "triggered"
        assert result["execution"]["tools"] == []
    assert (home / "config.toml").read_text() == original


def test_watch_policy_is_ephemeral_and_fails_closed_on_unreadable_config(tmp_path, monkeypatch):
    (tmp_path / "config.toml").write_text("invalid = [")
    with pytest.raises(Problem) as error:
        codex_overrides({"backend": "codex", "config_home": str(tmp_path)})
    assert error.value.code == "WATCH_TOOL_POLICY"
    monkeypatch.setattr(Path, "glob", lambda *_: [])
    args = gemini_policy(tmp_path)
    policy = Path(args[1])
    assert args[0] == "--admin-policy" and 'decision = "deny"' in policy.read_text()
    assert policy.stat().st_mode & 0o777 == 0o600
    assert json.loads(json.dumps(args))[1].startswith(str(tmp_path))
