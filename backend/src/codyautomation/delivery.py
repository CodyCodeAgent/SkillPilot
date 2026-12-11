from __future__ import annotations

import base64
import hashlib
import hmac
import json
import time

import httpx

from .domain import Problem
from .net import Network
from .security import Vault
from .store import Store, audit, dump, now_ms


def card(payload):
    from .notification_rules import mention_rule_names, with_mentions

    rule_names = mention_rule_names(payload.get("watch_evaluation"))

    if payload.get("card_error"):
        raise Problem("CARD_RENDER_FAILED", payload["card_error"]["message"])
    if payload.get("feishu_card"):
        return with_mentions(
            payload["feishu_card"], payload.get("mentions", []), payload.get("mention_var"), rule_names
        )
    body = payload["body"]
    if payload.get("warnings"):
        body = "**数据提示**\n" + "\n".join(payload["warnings"]) + "\n\n" + body
    if len(body.encode()) > 24000:
        body = body.encode()[:23500].decode(errors="ignore") + "\n\n（卡片已节选，完整报告请在工作台查看。）"
    details = []
    if payload.get("task_name"):
        details.append("任务：" + payload["task_name"])
    if payload.get("status"):
        details.append(
            "状态："
            + {"completed": "执行完成", "test": "连接测试", "failed": "执行失败"}.get(
                payload["status"], payload["status"]
            )
        )
    elements = (
        [{"tag": "div", "text": {"tag": "plain_text", "content": " · ".join(details)}}] if details else []
    )
    elements += [
        {"tag": "markdown", "content": body},
        {"tag": "note", "elements": [{"tag": "plain_text", "content": "运行编号：" + payload["run_id"]}]},
    ]
    return with_mentions(
        {
            "config": {"wide_screen_mode": True},
            "header": {
                "title": {"tag": "plain_text", "content": payload["title"]},
                "template": "green" if payload.get("status") == "completed" else "turquoise",
            },
            "elements": elements,
        },
        payload.get("mentions", []),
        rule_names=rule_names,
    )


class Delivery:
    def __init__(self, store: Store, vault: Vault, network: Network, feishu=None):
        self.store, self.vault, self.network = store, vault, network
        self.tokens = {}
        self.feishu = feishu

    async def claim(self):
        def claim(db):
            paused = db.execute("SELECT value FROM settings WHERE key='maintenance_paused'").fetchone()
            if paused and paused[0] == "true":
                return None
            row = db.execute(
                "SELECT * FROM outbox WHERE status='pending' AND next_due_ms<=? ORDER BY next_due_ms,id LIMIT 1",
                (now_ms(),),
            ).fetchone()
            if not row:
                return None
            db.execute(
                "UPDATE outbox SET status='sending',attempts=attempts+1 WHERE id=? AND status='pending'",
                (row["id"],),
            )
            return {**dict(row), "attempts": row["attempts"] + 1, "status": "sending"}

        return await self.store.write(claim)

    async def app_token(self, config):
        key = hashlib.sha256((config["app_id"] + config["app_secret"]).encode()).hexdigest()
        token = self.tokens.get(key)
        if token and token[1] > time.monotonic() + 60:
            return token[0]
        response = await self.network.request(
            "POST",
            "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal",
            json={"app_id": config["app_id"], "app_secret": config["app_secret"]},
        )
        value = response.json()
        if response.status_code != 200 or value.get("code") != 0 or not value.get("tenant_access_token"):
            raise Problem("FEISHU_AUTH_FAILED", "飞书应用认证失败，请检查凭据与应用状态")
        self.tokens[key] = (
            value["tenant_access_token"],
            time.monotonic() + min(int(value.get("expire", 3600)), 7200),
        )
        return value["tenant_access_token"]

    async def send(self, intent: dict):
        target = await self.vault.get(intent["target_id"], intent["target_revision"], reveal=True)
        return await self.send_target(target, json.loads(intent["payload"]), intent["idempotency_key"])

    async def send_target(self, target: dict, payload: dict, key: str):
        config, kind = target["config"], target["kind"]
        try:
            if kind == "feishu_app":
                if config.get("transport") == "lark_cli":
                    if not self.feishu:
                        return "failed", None, "飞书渠道尚未就绪"
                    return await self.feishu.send(config, payload, key)
                try:
                    token = await self.app_token(config)
                except (httpx.HTTPError, ValueError, Problem, KeyError):
                    return "failed", None, "飞书应用认证未通过，尚未发送消息"
                card_payload = card(payload)
                response = await self.network.request(
                    "POST",
                    "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id",
                    headers={"Authorization": "Bearer " + token},
                    json={
                        "receive_id": config["chat_id"],
                        "msg_type": "interactive",
                        "content": dump(card_payload),
                        "uuid": key[:40],
                    },
                )
                value = response.json()
                message_id = value.get("data", {}).get("message_id")
                if response.status_code == 200 and value.get("code") == 0 and message_id:
                    return "sent", {"message_id": message_id}, None
                if 400 <= response.status_code < 500 or (
                    value.get("code") is not None and value["code"] != 0
                ):
                    msg = (
                        "飞书明确拒绝了 CardKit 模板消息，请核对模板版本号及该应用在 CardKit 中的模板使用权限"
                        if card_payload.get("type") == "template"
                        else "飞书明确拒绝了消息"
                    )
                    return (
                        "failed",
                        {"http_status": response.status_code, "code": value.get("code")},
                        msg,
                    )
            elif kind == "feishu_webhook":
                card_payload = card(payload)
                body = {"msg_type": "interactive", "card": card_payload}
                if card_payload.get("type") == "template" and len(dump(body).encode("utf-8")) > 20480:
                    return (
                        "failed",
                        {"code": "WEBHOOK_PAYLOAD_TOO_LARGE"},
                        "自定义机器人 Webhook 模板消息超过 20 KB 上限，请精简绑定变量内容",
                    )
                if config.get("signing_secret"):
                    timestamp = str(int(time.time()))
                    sign = hmac.new(
                        (timestamp + "\n" + config["signing_secret"]).encode(), b"", hashlib.sha256
                    ).digest()
                    body.update(timestamp=timestamp, sign=base64.b64encode(sign).decode())
                response = await self.network.request("POST", config["url"], json=body)
                value = response.json()
                code = value.get("code", value.get("StatusCode"))
                if 200 <= response.status_code < 300 and code == 0:
                    return "sent", {"http_status": response.status_code, "code": code}, None
                if (code is not None and code != 0) or 400 <= response.status_code < 500:
                    msg = (
                        "群机器人明确拒绝了 CardKit 模板消息，请核对模板版本号及该自定义机器人在 CardKit 中的模板使用权限"
                        if card_payload.get("type") == "template"
                        else "群机器人明确拒绝了消息"
                    )
                    return (
                        "failed",
                        {"http_status": response.status_code, "code": code},
                        msg,
                    )
            elif kind == "http":
                headers = {**config.get("headers", {}), "Idempotency-Key": key}
                response = await self.network.request(
                    config.get("method", "POST"), config["url"], headers=headers, json=payload
                )
                accepted = response.status_code in config.get("success_statuses", [200, 201, 202, 204])
                if accepted and config.get("success_field"):
                    value = response.json()
                    for part in config["success_field"].split("."):
                        value = value.get(part) if isinstance(value, dict) else None
                    accepted = value == config.get("success_value", 0)
                if accepted:
                    return "sent", {"http_status": response.status_code, "idempotency_key": key}, None
                if 400 <= response.status_code < 500:
                    return "failed", {"http_status": response.status_code}, "业务接口明确拒绝了请求"
            else:
                return "failed", None, "目标类型不支持外部投递"
            return "unknown", {"http_status": response.status_code}, "未取得可信业务回执，请核实目标是否收到"
        except (httpx.ConnectError, httpx.ConnectTimeout):
            return "retryable", None, "连接尚未建立，将有界重试"
        except (httpx.HTTPError, ValueError):
            return "unknown", None, "请求结果不确定，请核实目标是否收到"
        except Problem as error:
            if error.code == "RESPONSE_TOO_LARGE":
                return "unknown", None, "响应过大，无法确认目标是否接收，请核实后再处理"
            return "failed", None, "目标配置或网络访问策略不满足要求"
        except KeyError:
            return "failed", None, "目标配置或网络访问策略不满足要求"

    async def finish(self, intent, status, receipt, error):
        def finish(db):
            current = db.execute("SELECT status,attempts FROM outbox WHERE id=?", (intent["id"],)).fetchone()
            if not current or current["status"] != "sending" or current["attempts"] != intent["attempts"]:
                return
            final, due = status, now_ms()
            if status == "retryable":
                final = "pending" if intent["attempts"] < 5 else "failed"
                delay = [2, 5, 15, 60][min(intent["attempts"] - 1, 3)]
                due += delay * 1000
            db.execute(
                "UPDATE outbox SET status=?,next_due_ms=?,receipt=?,error=? WHERE id=?",
                (final, due, dump(receipt) if receipt else None, error, intent["id"]),
            )
            db.execute(
                "INSERT INTO delivery_attempts(delivery_id,attempt,status,receipt,error,created_at) VALUES(?,?,?,?,?,?)",
                (
                    intent["id"],
                    intent["attempts"],
                    status,
                    dump(receipt) if receipt else None,
                    error,
                    now_ms(),
                ),
            )

        await self.store.write(finish)

    async def retry(self, delivery_id: str, confirmed=False, reason=""):
        def retry(db):
            row = db.execute("SELECT status FROM outbox WHERE id=?", (delivery_id,)).fetchone()
            if not row:
                raise Problem("NOT_FOUND", "投递不存在", 404)
            if row[0] not in {"unknown", "failed"}:
                raise Problem("DELIVERY_ACTIVE", "只有失败或待核实的投递可以重试", 409)
            if row[0] == "unknown" and (not confirmed or not reason.strip()):
                raise Problem("CONFIRMATION_REQUIRED", "请核实目标未收到，并填写说明后再重试", 409)
            db.execute("UPDATE outbox SET status='pending',next_due_ms=? WHERE id=?", (now_ms(), delivery_id))
            audit(
                db,
                "delivery.retry",
                delivery_id,
                {"confirmed_not_received": confirmed, "reason": reason[:500]},
            )

        await self.store.write(retry)
        return {"id": delivery_id, "status": "pending"}
