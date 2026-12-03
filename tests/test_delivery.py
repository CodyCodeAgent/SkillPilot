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


def test_feishu_card_has_task_status_report_and_run_id():
    from codyautomation.delivery import card

    value = card(
        {
            "title": "日报已生成",
            "task_name": "每天汇总",
            "status": "completed",
            "body": "报告正文",
            "warnings": ["数据提示"],
            "run_id": "run_test",
        }
    )
    assert value["header"]["template"] == "green"
    assert value["elements"][0]["text"]["tag"] == "plain_text"
    assert "每天汇总" in value["elements"][0]["text"]["content"]
    assert "执行完成" in value["elements"][0]["text"]["content"]
    assert "报告正文" in value["elements"][1]["content"]
    assert value["elements"][-1]["elements"][0]["content"] == "运行编号：run_test"


async def test_webhook_also_sends_interactive_card(runtime, monkeypatch):
    async def request(method, url, **kwargs):
        payload = kwargs["json"]
        assert payload["msg_type"] == "interactive"
        assert payload["card"]["header"]["title"]["content"] == "卡片结果"
        return httpx.Response(200, json={"code": 0})

    monkeypatch.setattr(runtime.network, "request", request)
    assert (
        await runtime.delivery.send_target(
            {"kind": "feishu_webhook", "config": {"url": "https://example.com/hook"}},
            {"title": "卡片结果", "body": "正文", "run_id": "run_test"},
            "key",
        )
    )[0] == "sent"
