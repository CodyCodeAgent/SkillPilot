from __future__ import annotations

import asyncio
import ipaddress
import socket
from urllib.parse import urlsplit

import httpx

from .config import Settings
from .domain import Problem


class Network:
    def __init__(self, settings: Settings):
        self.settings = settings
        options = {"timeout": 15, "follow_redirects": False, "trust_env": False}
        self.public = httpx.AsyncClient(**options, proxy=settings.proxy_url)
        self.direct = httpx.AsyncClient(**options)

    async def checked(self, url: str):
        try:
            parts = urlsplit(url)
            host = parts.hostname
            port = parts.port or (443 if parts.scheme == "https" else 80)
        except ValueError:
            raise Problem("INVALID_URL", "目标地址无效") from None
        if not host or parts.username or parts.password or parts.fragment:
            raise Problem("INVALID_URL", "目标必须有主机名，且不能包含账号密码或片段")
        allowed = host in self.settings.allow_http_hosts or f"{host}:{port}" in self.settings.allow_http_hosts
        if parts.scheme != "https" and not (allowed and parts.scheme == "http"):
            raise Problem("HTTPS_REQUIRED", "默认仅允许 HTTPS；内部 HTTP 需管理员配置白名单")
        if allowed:
            return self.direct
        try:
            answers = await asyncio.to_thread(socket.getaddrinfo, host, port, type=socket.SOCK_STREAM)
        except OSError:
            raise Problem("DNS_FAILED", "无法解析目标域名", 503) from None
        if not answers or any(not ipaddress.ip_address(a[4][0].split("%")[0]).is_global for a in answers):
            raise Problem("TARGET_NOT_ALLOWED", "目标包含本地、私网或保留地址，需要管理员显式配置白名单")
        return self.public

    async def request(self, method: str, url: str, **kwargs) -> httpx.Response:
        client = await self.checked(url)
        async with client.stream(method, url, **kwargs) as response:
            chunks, size = [], 0
            async for chunk in response.aiter_bytes():
                size += len(chunk)
                if size > 1024 * 1024:
                    raise Problem("RESPONSE_TOO_LARGE", "外部响应超过 1 MiB", 503)
                chunks.append(chunk)
            await response.aclose()
            return httpx.Response(response.status_code, headers=response.headers, content=b"".join(chunks))

    async def close(self):
        await self.public.aclose()
        await self.direct.aclose()
