from __future__ import annotations

import fcntl
import os
from dataclasses import dataclass
from pathlib import Path


@dataclass
class Settings:
    data_dir: Path
    key_path: Path
    host: str = "127.0.0.1"
    port: int = 8770
    concurrency: int = 4
    delivery_concurrency: int = 2
    queue_limit: int = 100
    tick_seconds: float = 0.5
    allow_http_hosts: tuple[str, ...] = ()
    cookie_secure: bool = False
    session_seconds: int = 86400
    proxy_url: str | None = None
    codex_binary: str = "codex"
    lark_binary: str = "lark-cli"
    lark_profile: str | None = None

    def __post_init__(self):
        self.data_dir = self.data_dir.expanduser().resolve()
        self.key_path = self.key_path.expanduser().resolve()
        if (
            not 1 <= self.port <= 65535
            or not 1 <= self.concurrency <= 32
            or not 1 <= self.delivery_concurrency <= 8
            or not 1 <= self.queue_limit <= 10000
        ):
            raise ValueError("端口或并发、队列配置超出允许范围")

    @classmethod
    def from_env(cls):
        data = Path(os.environ.get("CODYAUTOMATION_DATA_DIR", "~/.local/share/codyautomation")).expanduser()
        key = Path(
            os.environ.get("CODYAUTOMATION_KEY_PATH", "~/.config/codyautomation/master.key")
        ).expanduser()
        return cls(
            data_dir=data,
            key_path=key,
            host=os.environ.get("CODYAUTOMATION_HOST", "127.0.0.1"),
            port=int(os.environ.get("CODYAUTOMATION_PORT", "8770")),
            allow_http_hosts=tuple(
                filter(None, os.environ.get("CODYAUTOMATION_ALLOW_HTTP_HOSTS", "").split(","))
            ),
            cookie_secure=os.environ.get("CODYAUTOMATION_COOKIE_SECURE") == "1",
            proxy_url=os.environ.get("CODYAUTOMATION_PROXY") or os.environ.get("HTTPS_PROXY") or None,
            concurrency=int(os.environ.get("CODYAUTOMATION_CONCURRENCY", "4")),
            delivery_concurrency=int(os.environ.get("CODYAUTOMATION_DELIVERY_CONCURRENCY", "2")),
            queue_limit=int(os.environ.get("CODYAUTOMATION_QUEUE_LIMIT", "100")),
            codex_binary=os.environ.get("CODYAUTOMATION_CODEX_BIN", "codex"),
            lark_binary=os.environ.get("CODYAUTOMATION_LARK_BIN", "lark-cli"),
            lark_profile=os.environ.get("CODYAUTOMATION_LARK_PROFILE") or None,
        )


class InstanceLock:
    def __init__(self, data_dir: Path):
        data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.file = (data_dir / "service.lock").open("a+")
        try:
            fcntl.flock(self.file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            self.file.close()
            raise RuntimeError("该数据目录已经有一个服务实例在运行") from None
        self.file.seek(0)
        self.file.truncate()
        self.file.write(str(os.getpid()))
        self.file.flush()

    def close(self):
        if not self.file.closed:
            fcntl.flock(self.file, fcntl.LOCK_UN)
            self.file.close()
