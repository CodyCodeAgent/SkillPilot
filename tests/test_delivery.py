import httpx
import pytest
from codyautomation.domain import Problem


@pytest.mark.parametrize(
    "body,expected", [({"code": 0}, "sent"), ({"code": 19021}, "failed"), ({"ok": True}, "unknown")]
)
async def test_feishu_requires_business_receipt(runtime, monkeypatch, body, expected):
    async def request(*args, **kwargs):
        return httpx.Response(200, json=body)

    monkeypatch.setattr(runtime.network, "request", request)
    result = await runtime.delivery.send_target(
        {"kind": "feishu_webhook", "config": {"url": "https://example.com/hook"}},
        {"title": "测试", "body": "报告", "run_id": "test"},
        "same-key",
    )
    assert result[0] == expected


async def test_read_timeout_is_unknown_not_retryable(runtime, monkeypatch):
    async def request(*args, **kwargs):
        raise httpx.ReadTimeout("response lost")

    monkeypatch.setattr(runtime.network, "request", request)
    result = await runtime.delivery.send_target(
        {"kind": "http", "config": {"url": "https://example.com/action"}},
        {"title": "test", "body": "", "run_id": "test"},
        "same-key",
    )
    assert result[0] == "unknown"


async def test_targets_reject_local_network_and_redirects(runtime):
    with pytest.raises(Problem) as e:
        await runtime.network.checked("https://127.0.0.1/private")
    assert e.value.code == "TARGET_NOT_ALLOWED"
    with pytest.raises(Problem):
        await runtime.network.checked("https://user:password@example.com")
