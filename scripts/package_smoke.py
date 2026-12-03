"""Check an installed release using only the stdlib; no model or external messages."""

from __future__ import annotations

import argparse
import http.cookiejar
import json
import os
import re
import secrets
import socket
import subprocess
import tarfile
import time
import urllib.error
import urllib.request
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--python", required=True, type=Path)
parser.add_argument("--data-dir", required=True, type=Path)
parser.add_argument("--key-path", required=True, type=Path)
args = parser.parse_args()
binary = args.python.parent / "codyautomation"
data = args.data_dir.resolve()
if not (data / "initial-password").exists():
    raise SystemExit("请使用发行包刚初始化的隔离测试目录，不要指向日常实例")
environment = {
    **os.environ,
    "CODYAUTOMATION_DATA_DIR": str(data),
    "CODYAUTOMATION_KEY_PATH": str(args.key_path.resolve()),
}
password = (data / "initial-password").read_text().strip()
new_password = secrets.token_urlsafe(24)
cookie = http.cookiejar.CookieJar()
client = urllib.request.build_opener(
    urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(cookie)
)


def request(url, payload=None, csrf=None):
    headers = {"Content-Type": "application/json"}
    if csrf:
        headers["X-CSRF-Token"] = csrf
    value = urllib.request.Request(
        url, data=json.dumps(payload).encode() if payload is not None else None, headers=headers
    )
    with client.open(value, timeout=5) as response:
        return response.status, response.read()


for attempt in range(2):
    with socket.socket() as channel:
        channel.bind(("127.0.0.1", 0))
        port = channel.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    log = (data.parent / "package-service.log").open("a")
    process = subprocess.Popen(
        [str(binary), "serve", "--port", str(port)], env=environment, cwd=data.parent, stdout=log, stderr=log
    )
    try:
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError("已安装服务提前退出，请检查 package-service.log")
            try:
                assert request(base + "/api/v1/health/ready")[0] == 200
                break
            except (urllib.error.URLError, AssertionError):
                time.sleep(0.1)
        else:
            raise RuntimeError("已安装服务未就绪")
        _, html = request(base + "/")
        assets = re.findall(rb'(?:src|href)="(/assets/[^\"]+)"', html)
        assert len(assets) >= 2
        for asset in assets:
            assert request(base + asset.decode())[0] == 200
        _, response = request(base + "/api/v1/auth/login", {"username": "admin", "password": password})
        session = json.loads(response)
        if attempt == 0:
            assert session["must_change_password"]
            request(base + "/api/v1/auth/password", {"password": new_password}, session["csrf_token"])
            password = new_password
        else:
            assert not session["must_change_password"]
        _, response = request(base + "/api/v1/skills")
        assert len(json.loads(response)["items"]) == 3
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        log.close()

backup = data.parent / "package-backup.tar.gz"
subprocess.run([str(binary), "backup", str(backup)], env=environment, check=True)
with tarfile.open(backup) as archive:
    names = archive.getnames()
    assert "platform.sqlite3" in names
    assert len([name for name in names if name.endswith("/SKILL.md")]) == 3
subprocess.run([str(args.python), "-m", "pip", "check"], check=True)
subprocess.run(
    [
        str(args.python),
        "-c",
        "from pathlib import Path; import codyautomation; from codyautomation.codex_cli import output_schema; assert '/site-packages/' in str(Path(codyautomation.__file__)); assert output_schema()['type']=='object'; print('Installed application and Codex adapter import passed')",
    ],
    check=True,
    cwd=data.parent,
)
(data.parent / "package-result.json").write_text(
    json.dumps(
        {
            "status": "passed",
            "checks": [
                "fresh venv install",
                "packaged frontend assets",
                "first login and password change",
                "three builtin Skills",
                "service restart",
                "offline backup",
                "pip check",
                "installed Codex adapter import",
            ],
            "model_calls": 0,
            "external_messages": 0,
        },
        indent=2,
    )
)
print("独立安装检查通过：前端、登录、Skill、重启、备份与依赖；未调用模型或发送消息。")
