from __future__ import annotations

import argparse
import asyncio
import importlib.metadata
import json
import os
import platform
import shutil
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

from .codex_cli import probe
from .config import InstanceLock, Settings
from .runtime import Runtime


def arguments():
    parser = argparse.ArgumentParser(description="Agent / Skill 自动化工作台")
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--key-path", type=Path)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("init", help="初始化本地数据与初始登录信息")
    serve = sub.add_parser("serve", help="启动工作台与后台循环")
    serve.add_argument("--host", default=None)
    serve.add_argument("--port", type=int, default=None)
    sub.add_parser("doctor", help="检查本机安装与配置；不调用模型，不发送消息")
    backup = sub.add_parser("backup", help="停服后备份数据与 Skill；主密钥单独备份")
    backup.add_argument("destination", type=Path)
    service = sub.add_parser("service", help="生成或管理用户级 systemd 服务")
    service.add_argument("action", choices=["install", "start", "stop", "status"])
    return parser.parse_args()


async def initialize(settings: Settings):
    runtime = Runtime(settings)
    await runtime.start(workers=False)
    try:
        print("初始化完成。用户名：admin")
        password = settings.data_dir / "initial-password"
        if password.exists():
            print("初始密码文件：" + str(password))
            print("首次登录后请设置自己的密码；文件权限仅服务账号可读。")
        else:
            print("已有管理员，保持原密码与数据。")
    finally:
        await runtime.close()


def doctor(settings: Settings):
    sdk = None
    try:
        sdk = importlib.metadata.version("cody-ai")
    except importlib.metadata.PackageNotFoundError:
        pass
    value = {
        "python": platform.python_version(),
        "platform": platform.platform(),
        "sqlite": sqlite3.sqlite_version,
        "agent_sdk": sdk,
        "codex": probe(settings.codex_binary),
        "data_directory": str(settings.data_dir),
        "data_exists": (settings.data_dir / "platform.sqlite3").exists(),
        "master_key_exists": settings.key_path.exists(),
        "cli": {name: shutil.which(name) is not None for name in ("git", "python3", "lark-cli", "bytedcli")},
        "systemd_user": shutil.which("systemctl") is not None,
        "note": "此检查未调用模型或外部目标；实际工具权限与登录状态需通过 Skill 预览核对。",
    }
    print(json.dumps(value, ensure_ascii=False, indent=2))


def backup(settings: Settings, destination: Path):
    lock = InstanceLock(settings.data_dir)
    try:
        if destination.exists() or destination.resolve().is_relative_to(settings.data_dir.resolve()):
            raise RuntimeError("备份目标必须是数据目录之外的新文件")
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            source = settings.data_dir / "platform.sqlite3"
            if not source.exists():
                raise RuntimeError("尚无可备份的数据库")
            with (
                sqlite3.connect(source.as_uri() + "?mode=ro", uri=True) as db,
                sqlite3.connect(root / "platform.sqlite3") as target,
            ):
                db.backup(target)
            if (settings.data_dir / "skills").exists():
                shutil.copytree(settings.data_dir / "skills", root / "skills")
            destination.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as out, tarfile.open(fileobj=out, mode="w:gz") as archive:
                for item in root.iterdir():
                    archive.add(item, arcname=item.name)
        print("备份完成：" + str(destination))
        print("请另行安全备份与该数据库匹配的主密钥。")
    finally:
        lock.close()


def service(settings: Settings, action: str):
    if not shutil.which("systemctl"):
        raise RuntimeError("未发现 systemd；请用进程管理器运行 codyautomation serve，自动重启需另行托管")
    if action == "install":
        binary = Path(sys.executable).parent / "codyautomation"
        path = Path.home() / ".config/systemd/user/codyautomation.service"
        for value in (str(binary), str(settings.data_dir), str(settings.key_path)):
            if any(c in value for c in ('"', "\n", "%", "\\")):
                raise RuntimeError("服务路径包含 systemd 不支持的字符，请使用简单的绝对路径")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(
            "[Unit]\nDescription=CodyAutomation Agent Workbench\nAfter=network-online.target\n\n[Service]\n"
            + f'ExecStart="{binary}" --data-dir "{settings.data_dir}" --key-path "{settings.key_path}" serve --host {settings.host} --port {settings.port}\n'
            + "Restart=on-failure\nRestartSec=3\nKillMode=control-group\nTimeoutStopSec=15\nUMask=0077\n\n[Install]\nWantedBy=default.target\n"
        )
        subprocess.run(["systemctl", "--user", "daemon-reload"], check=True)
        subprocess.run(["systemctl", "--user", "enable", "codyautomation.service"], check=True)
        print("用户级服务已安装。是否支持退出登录或宿主重启后持续运行，取决于用户服务与 linger 配置。")
    else:
        subprocess.run(["systemctl", "--user", action, "codyautomation.service"], check=True)


def main():
    args = arguments()
    settings = Settings.from_env()
    if args.data_dir:
        settings.data_dir = args.data_dir.expanduser().resolve()
    if args.key_path:
        settings.key_path = args.key_path.expanduser().resolve()
    if getattr(args, "host", None):
        settings.host = args.host
    if getattr(args, "port", None):
        settings.port = args.port
    if args.command == "init":
        asyncio.run(initialize(settings))
    elif args.command == "serve":
        import uvicorn

        from .api import create_app

        uvicorn.run(create_app(settings), host=settings.host, port=settings.port, workers=1, access_log=False)
    elif args.command == "doctor":
        doctor(settings)
    elif args.command == "backup":
        backup(settings, args.destination.expanduser().resolve())
    elif args.command == "service":
        service(settings, args.action)


if __name__ == "__main__":
    main()
