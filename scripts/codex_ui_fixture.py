"""Isolated browser fixture: synthetic files and controlled CLI, no real model account."""

import sys
from pathlib import Path

import uvicorn
from codyautomation.api import create_app
from codyautomation.config import Settings

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "tests"))
from test_codex_execution import fake_cli  # noqa: E402

if __name__ == "__main__":
    directory = root / ".runtime/codex-ui"
    directory.mkdir(exist_ok=True)
    binary = fake_cli.__wrapped__(directory)
    workspace = directory / "workspace"
    workspace.mkdir(exist_ok=True)
    (workspace / "records.json").write_text("[1,2,3]")
    (directory / "auth-home").mkdir(exist_ok=True)
    settings = Settings(data_dir=directory / "data", key_path=directory / "key", codex_binary=str(binary))
    uvicorn.run(create_app(settings), host="127.0.0.1", port=8771, access_log=False)
