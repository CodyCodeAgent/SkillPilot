from __future__ import annotations

import asyncio
import hmac
import importlib.metadata
import json
import logging
import os
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Header, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from . import APP_NAME, __version__
from .card_models import CardSpec, CardTemplateSpec
from .card_refinements import RefinementRequest
from .config import Settings
from .domain import (
    Action,
    ConnectionInput,
    MentionRule,
    Problem,
    RunRequest,
    SkillPublish,
    SkillResult,
    TaskDefinition,
    TaskUpdate,
    Trigger,
    Watcher,
    WatchPolicy,
    WatchRule,
)
from .runtime import DEFAULT_TOOLS, Runtime
from .security import digest
from .store import audit, new_id
from .watch_drafts import DraftRequest

API = "/api/v1"


class Payload(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Login(Payload):
    username: str = Field(max_length=120)
    password: str = Field(max_length=256)


class Password(Payload):
    password: str = Field(min_length=12, max_length=256)


class Retry(Payload):
    confirmed_not_received: bool = False
    reason: str = Field(default="", max_length=500)


class CardSource(Payload):
    skill_name: str = Field(min_length=1, max_length=80)
    source_run_id: str | None = Field(default=None, max_length=100)
    sample_result: dict | None = None


class CardPreview(CardSource):
    spec: CardSpec


class CardSave(CardPreview):
    name: str = Field(min_length=1, max_length=100)
    expected_revision: int | None = Field(default=None, ge=1)
    set_default: bool = False


class CardTest(CardPreview):
    target_id: str = Field(min_length=1, max_length=100)


class CardTemplatePreview(CardSource):
    spec: CardTemplateSpec


class CardTemplateSave(CardTemplatePreview):
    name: str = Field(min_length=1, max_length=100)
    expected_revision: int | None = Field(default=None, ge=1)


class CardTemplateTest(CardTemplatePreview):
    target_id: str = Field(min_length=1, max_length=100)


class LocalSkillRoots(Payload):
    roots: list[str] = Field(default_factory=list, max_length=20)


class LocalSkillInspect(Payload):
    source_path: str = Field(min_length=1, max_length=4096)
    exclude_paths: list[str] = Field(default_factory=list, max_length=200)


class LocalSkillImport(LocalSkillInspect):
    name: str | None = Field(default=None, pattern=r"^[a-z][a-z0-9-]{1,63}$")
    display_name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=1000)
    allowed_tools: list[str] | None = None


class FeishuCLIConfig(Payload):
    binary: str = Field(min_length=1, max_length=4096)
    profile: str = Field(default="", max_length=120)


class FeishuLogout(Payload):
    expected_profile: str = Field(min_length=1, max_length=120)
    expected_user: str = Field(min_length=1, max_length=200)


class TestConnection(Payload):
    send: bool = False


class TaskEnabled(Payload):
    enabled: bool
    expected_revision: int = Field(ge=1)


class MentionPreview(Payload):
    skill_name: str = Field(min_length=1, max_length=200)
    source_run_id: str | None = None
    rules: list[MentionRule] = Field(default_factory=list, max_length=8)


class WatchPreview(Payload):
    action_id: str = Field(default="notify", pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    run_id: str | None = Field(default=None, max_length=100)
    sample_result: SkillResult | None = None
    skill_name: str | None = None
    automation_id: str | None = None
    watchers: list[Watcher] = Field(default_factory=list, max_length=20)
    watch_rules: list[WatchRule] = Field(default_factory=list, max_length=12)
    watch_policy: WatchPolicy = Field(default_factory=WatchPolicy)
    delivery_mode: str = "always_mention_on_hit"
    run_semantic: bool = False
    engine_ref: dict | None = None
    model_ref: dict | None = None


class LegacySource(Payload):
    path: str = Field(min_length=1, max_length=4096)


class SchedulePreview(Payload):
    trigger: Trigger


class LegacyImport(LegacySource):
    legacy_id: str = Field(min_length=1, max_length=100)
    engine_ref: dict | None = None
    environment_ref: dict | None = None
    target_id: str | None = None


class FeishuTarget(Payload):
    chat_id: str = Field(pattern=r"^oc_[A-Za-z0-9_]{3,128}$")
    cursor: str = Field(default="", max_length=4096)
    bot_id: str = Field(default="lark_cli", min_length=1, max_length=100)


class FeishuBotCreate(Payload):
    name: str = Field(default="", max_length=120)
    app_id: str = Field(min_length=1, max_length=128)
    app_secret: str = Field(min_length=1, max_length=256)


class BodyLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        chunks, size = [], 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            chunk = message.get("body", b"")
            size += len(chunk)
            if size > 1024 * 1024:
                response = JSONResponse(
                    {"error": {"code": "BODY_TOO_LARGE", "message": "请求体超过 1 MiB"}}, 413
                )
                return await response(scope, receive, send)
            chunks.append(chunk)
            if not message.get("more_body", False):
                break
        delivered = False

        async def replay():
            nonlocal delivered
            if not delivered:
                delivered = True
                return {"type": "http.request", "body": b"".join(chunks), "more_body": False}
            return await receive()

        return await self.app(scope, replay, send)


def public_skill(value):
    return {k: v for k, v in value.items() if k != "package_path"}


def validate_connection(value: ConnectionInput, creating: bool):
    c, kind = value.config, value.kind
    required = {
        "model": ("model", "api_key"),
        "feishu_app": ("app_id", "app_secret", "chat_id"),
        "feishu_bot": ("app_id", "app_secret"),
        "feishu_webhook": ("url",),
        "http": ("url",),
        "environment": ("workdir",),
        "engine": (),
    }[kind]
    if creating and any(not c.get(key) for key in required):
        raise Problem("CONNECTION_INCOMPLETE", "连接配置缺少必填项：" + "、".join(required))
    for key in ("url", "base_url"):
        if c.get(key):
            parts = urlsplit(c[key])
            if (
                parts.scheme not in {"http", "https"}
                or not parts.hostname
                or parts.username
                or parts.password
            ):
                raise Problem("INVALID_URL", "地址需为不含账号密码的 HTTP(S) URL")
    if kind == "engine":
        from .engines import validate

        validate(c)
    if kind == "environment":
        if c.get("allowed_tools") is not None and set(c["allowed_tools"]) - set(
            DEFAULT_TOOLS + ["mcp_call", "mcp_list_tools"]
        ):
            raise Problem("INVALID_TOOLS", "运行环境包含首版未支持的工具")
        if c.get("workdir") and not Path(c["workdir"]).expanduser().is_dir():
            raise Problem("WORKSPACE_UNAVAILABLE", "工作目录不存在")
    if kind == "http" and c.get("method", "POST") not in {"POST", "PUT"}:
        raise Problem("INVALID_METHOD", "结果 Webhook 仅支持 POST 或 PUT")


def create_app(settings: Settings | None = None, workers=True, static_dir: Path | None = None):
    settings = settings or Settings.from_env()
    runtime = Runtime(settings)

    @asynccontextmanager
    async def lifespan(app):
        await runtime.start(workers=workers)
        app.state.runtime = runtime
        try:
            yield
        finally:
            await runtime.close()

    app = FastAPI(
        title=APP_NAME,
        version=__version__,
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.runtime = runtime
    login_limits = {}

    @app.exception_handler(Problem)
    async def problem(request, error):
        return JSONResponse(
            {"error": {"code": error.code, "message": error.message}, "request_id": request.state.request_id},
            status_code=error.status,
        )

    @app.exception_handler(RequestValidationError)
    async def invalid(request, error):
        details = [{"field": ".".join(map(str, e["loc"])), "message": e["msg"]} for e in error.errors()]
        return JSONResponse(
            {
                "error": {"code": "INVALID_REQUEST", "message": "请求参数无效", "details": details},
                "request_id": request.state.request_id,
            },
            status_code=422,
        )

    @app.exception_handler(Exception)
    async def internal(request, error):
        logging.getLogger(__name__).error(
            "request %s failed: %s", request.state.request_id, type(error).__name__
        )
        return JSONResponse(
            {
                "error": {"code": "INTERNAL_ERROR", "message": "服务内部错误，请查看诊断记录"},
                "request_id": request.state.request_id,
            },
            status_code=500,
        )

    @app.middleware("http")
    async def authentication(request, call_next):
        request.state.request_id = new_id("req")
        path = request.url.path
        hook = path.startswith(API + "/hooks/") and len(path.removeprefix(API + "/hooks/").split("/")) == 1
        public = path in {API + "/auth/login", API + "/health/live", API + "/health/ready"} or hook
        if path.startswith(API + "/") and not public:
            session = await runtime.auth.session(request.cookies.get("automation_session"))
            if not session:
                return JSONResponse(
                    {"error": {"code": "LOGIN_REQUIRED", "message": "请先登录"}}, status_code=401
                )
            request.state.session = session
            if request.method not in {"GET", "HEAD", "OPTIONS"}:
                if not hmac.compare_digest(request.headers.get("X-CSRF-Token", ""), session["csrf"]):
                    return JSONResponse(
                        {"error": {"code": "CSRF_FAILED", "message": "页面会话失效，请刷新后重试"}},
                        status_code=403,
                    )
                if session["must_change"] and path not in {API + "/auth/password", API + "/auth/logout"}:
                    return JSONResponse(
                        {
                            "error": {
                                "code": "PASSWORD_CHANGE_REQUIRED",
                                "message": "请先设置自己的管理员密码",
                            }
                        },
                        status_code=403,
                    )
        response = await call_next(request)
        response.headers["X-Request-ID"] = request.state.request_id
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "same-origin"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
        )
        if path.startswith(API + "/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.post(API + "/auth/login")
    async def login(value: Login, request: Request):
        client = request.client.host if request.client else "local"
        cutoff = time.monotonic() - 60
        attempts = [stamp for stamp in login_limits.get(client, []) if stamp > cutoff]
        if len(attempts) >= 6:
            raise Problem("LOGIN_RATE_LIMIT", "登录尝试过于频繁，请一分钟后重试", 429)
        attempts.append(time.monotonic())
        login_limits[client] = attempts
        token, csrf, must_change = await runtime.auth.login(value.username, value.password)
        login_limits.pop(client, None)
        response = JSONResponse(
            {"csrf_token": csrf, "must_change_password": must_change, "username": value.username}
        )
        response.set_cookie(
            "automation_session",
            token,
            httponly=True,
            samesite="strict",
            secure=settings.cookie_secure,
            max_age=settings.session_seconds,
        )
        return response

    @app.get(API + "/auth/session")
    async def session(request: Request):
        return {
            "csrf_token": request.state.session["csrf"],
            "must_change_password": bool(request.state.session["must_change"]),
            "username": request.state.session["login"],
        }

    @app.post(API + "/auth/password")
    async def password(value: Password, request: Request):
        await runtime.auth.change_password(value.password, request.state.session["token_hash"])
        return {"changed": True}

    @app.post(API + "/auth/logout")
    async def logout(request: Request):
        await runtime.store.write(
            lambda db: db.execute(
                "DELETE FROM auth_sessions WHERE token_hash=?", (request.state.session["token_hash"],)
            )
        )
        response = JSONResponse({"logged_out": True})
        response.delete_cookie("automation_session")
        return response

    @app.get(API + "/health/live")
    async def live():
        return {"alive": True}

    @app.get(API + "/health/ready")
    async def ready():
        health = runtime.health()
        return JSONResponse({"ready": health["ready"]}, status_code=200 if health["ready"] else 503)

    @app.get(API + "/skills")
    async def skills():
        return {"items": await runtime.catalog.list()}

    @app.get(API + "/skills/local/roots")
    async def local_skill_roots():
        return {"roots": await runtime.catalog.get_custom_roots()}

    @app.put(API + "/skills/local/roots")
    async def save_local_skill_roots(value: LocalSkillRoots):
        return {"roots": await runtime.catalog.set_custom_roots(value.roots)}

    @app.get(API + "/skills/local")
    async def local_skills(path: str | None = None, include_hidden: bool = False):
        workspaces = [str(settings.data_dir / "workspace")]
        for conn in await runtime.vault.list():
            if conn["kind"] == "environment" and conn["config"].get("workdir"):
                workspaces.append(conn["config"]["workdir"])
        return await runtime.catalog.discover_local(
            custom_path=path, workspace=workspaces, include_hidden=include_hidden
        )

    @app.post(API + "/skills/local/inspect")
    async def inspect_local_skill(value: LocalSkillInspect):
        return await runtime.catalog.inspect_local(value.source_path, exclude_paths=value.exclude_paths)

    @app.post(API + "/skills/local/import", status_code=201)
    async def import_local_skill(value: LocalSkillImport):
        return public_skill(
            await runtime.catalog.import_local(
                value.source_path,
                name=value.name,
                display_name=value.display_name,
                description=value.description,
                allowed_tools=value.allowed_tools,
                exclude_paths=value.exclude_paths,
            )
        )

    @app.post(API + "/skills/{name}/sync-local", status_code=201)
    async def sync_local_skill(name: str):
        return public_skill(await runtime.catalog.sync_local(name))

    @app.post(API + "/skills/{name}/versions", status_code=201)
    async def publish(name: str, value: SkillPublish):
        if name != value.manifest.name:
            raise Problem("NAME_MISMATCH", "路径名称与 Skill 名称不一致")
        return public_skill(await runtime.catalog.publish(value))

    @app.get(API + "/skills/{name}/versions")
    async def versions(name: str):
        rows = await runtime.store.read(
            lambda db: db.execute(
                "SELECT version_id,created_at FROM skill_versions WHERE skill_name=? ORDER BY created_at DESC",
                (name,),
            ).fetchall()
        )
        return {"items": [dict(r) for r in rows]}

    @app.get(API + "/skills/{name}/versions/{version}")
    async def skill(name: str, version: str):
        return public_skill(await runtime.catalog.get(name, version, include_files=True))

    @app.get(API + "/automations")
    async def tasks():
        return {"items": await runtime.tasks.list()}

    @app.post(API + "/automations", status_code=201)
    async def new_task(value: TaskDefinition):
        return await runtime.tasks.save(value)

    @app.get(API + "/automations/{task_id}")
    async def task(task_id: str):
        return await runtime.tasks.get(task_id)

    @app.put(API + "/automations/{task_id}")
    async def update_task(task_id: str, value: TaskUpdate):
        definition = TaskDefinition.model_validate(value.model_dump(exclude={"expected_revision"}))
        return await runtime.tasks.save(definition, task_id, value.expected_revision)

    @app.patch(API + "/automations/{task_id}/enabled")
    async def task_enabled(task_id: str, value: TaskEnabled):
        return await runtime.tasks.set_enabled(task_id, value.enabled, value.expected_revision)

    @app.post(API + "/workbench/check")
    async def configuration_check(value: TaskDefinition):
        from .workbench import check_configuration

        return await check_configuration(runtime, value)

    @app.post(API + "/workbench/schedule-preview")
    async def schedule_preview(value: SchedulePreview):
        from .desktop import schedule_preview

        return schedule_preview(value.trigger.model_dump())

    @app.post(API + "/workbench/legacy/preview")
    async def preview_legacy(value: LegacySource):
        from .workbench import legacy_preview

        return await legacy_preview(runtime, value.path)

    @app.post(API + "/workbench/legacy/import", status_code=201)
    async def import_legacy_task(value: LegacyImport):
        from .workbench import import_legacy

        return await import_legacy(
            runtime,
            value.path,
            value.legacy_id,
            engine_ref=value.engine_ref,
            environment_ref=value.environment_ref,
            target_id=value.target_id,
        )

    @app.get(API + "/automations/{task_id}/legacy-runs")
    async def legacy_runs(
        task_id: str, cursor: int = 0, limit: int = 50, status: str | None = None, mode: str | None = None
    ):
        if cursor < 0 or not 1 <= limit <= 100:
            raise Problem("INVALID_PAGE", "分页参数无效")
        await runtime.tasks.get(task_id)
        raw = await runtime.store.read(
            lambda db: db.execute(
                "SELECT history_json FROM legacy_imports WHERE task_id=?", (task_id,)
            ).fetchone()
        )
        rows = json.loads(raw[0]) if raw else []
        if status:
            rows = [r for r in rows if r["status"] == status]
        if mode:
            rows = [r for r in rows if r["mode"] == mode]
        return {
            "items": rows[cursor : cursor + limit],
            "next_cursor": cursor + limit if cursor + limit < len(rows) else None,
        }

    @app.delete(API + "/automations/{task_id}")
    async def delete_task(task_id: str):
        await runtime.tasks.delete(task_id)
        return {"deleted": True}

    @app.post(API + "/automations/{task_id}/runs", status_code=202)
    async def run(task_id: str, value: RunRequest, idempotency_key: str = Header(default="")):
        return await runtime.tasks.admit(task_id, value, idempotency_key)

    @app.post(API + "/automations/{task_id}/webhook-token")
    async def rotate_token(task_id: str):
        await runtime.tasks.get(task_id)
        token = secrets.token_urlsafe(32)

        def save(db):
            db.execute("UPDATE automations SET webhook_hash=? WHERE id=?", (digest(token), task_id))
            audit(db, "webhook.rotated", task_id)

        await runtime.store.write(save)
        return {"token": token, "path": API + "/hooks/" + task_id}

    @app.post(API + "/hooks/{task_id}", status_code=202)
    async def hook(
        task_id: str,
        request: Request,
        value: dict,
        authorization: str = Header(default=""),
        idempotency_key: str = Header(default=""),
    ):
        row = await runtime.store.read(
            lambda db: db.execute(
                "SELECT webhook_hash FROM automations WHERE id=? AND deleted_at IS NULL", (task_id,)
            ).fetchone()
        )
        supplied = authorization.removeprefix("Bearer ") if authorization.startswith("Bearer ") else ""
        if not row or not row[0] or not hmac.compare_digest(row[0], digest(supplied)):
            raise Problem("INVALID_WEBHOOK_TOKEN", "Webhook 认证失败", 401)
        task_value = await runtime.tasks.get(task_id)
        if task_value["definition"]["trigger"]["kind"] != "webhook":
            raise Problem("TRIGGER_MISMATCH", "该任务没有配置 Webhook 触发", 409)
        return await runtime.tasks.admit(
            task_id, RunRequest(mode="execute", event=value), idempotency_key, "webhook"
        )

    @app.get(API + "/runs")
    async def runs(
        task_id: str | None = None,
        limit: int = 50,
        cursor: int = 0,
        status: str | None = None,
        mode: str | None = None,
        before_ms: int | None = None,
    ):
        if not 1 <= limit <= 100 or cursor < 0 or (before_ms is not None and before_ms < 0):
            raise Problem("INVALID_PAGE", "分页参数无效")
        if status is not None and status not in {
            "queued",
            "running",
            "cancelling",
            "completed",
            "failed",
            "cancelled",
            "interrupted",
        }:
            raise Problem("INVALID_STATUS", "运行状态无效")
        if mode is not None and mode not in {"preview", "execute"}:
            raise Problem("INVALID_MODE", "执行方式无效")
        snapshot = before_ms if before_ms is not None else time.time_ns() // 1_000_000

        def fetch(db):
            rows = db.execute(
                "SELECT id,automation_id,mode,status,created_at,started_at,finished_at,error,context_json,definition_json FROM runs "
                "WHERE (? IS NULL OR automation_id=?) AND (? IS NULL OR status=?) "
                "AND (? IS NULL OR mode=?) AND created_at<=? ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",
                (task_id, task_id, status, status, mode, mode, snapshot, limit + 1, cursor),
            ).fetchall()
            from .desktop import run_notification_summaries

            return {
                "items": run_notification_summaries(db, rows[:limit]),
                "next_cursor": cursor + limit if len(rows) > limit else None,
                "snapshot_before_ms": snapshot,
            }

        return await runtime.store.read(fetch)

    @app.get(API + "/runs/{run_id}")
    async def run_detail(run_id: str):
        return await runtime.tasks.get_run(run_id)

    @app.get(API + "/runs/{run_id}/events")
    async def events(run_id: str, after: int = 0):
        if after < 0:
            raise Problem("INVALID_PAGE", "记录游标无效")
        await runtime.tasks.get_run(run_id)
        rows = await runtime.store.read(
            lambda db: db.execute(
                "SELECT sequence,event_type,payload,created_at FROM run_events "
                "WHERE run_id=? AND sequence>? ORDER BY sequence LIMIT 501",
                (run_id, after),
            ).fetchall()
        )
        return {
            "items": [{**dict(row), "payload": json.loads(row["payload"])} for row in rows[:500]],
            "next_after": rows[min(len(rows), 500) - 1]["sequence"] if rows else after,
            "has_more": len(rows) > 500,
        }

    @app.post(API + "/runs/{run_id}/cancel")
    async def cancel(run_id: str):
        return await runtime.tasks.cancel(run_id)

    @app.get(API + "/runs/{run_id}/artifacts/{artifact_id}/download")
    async def download(run_id: str, artifact_id: str):
        row = await runtime.store.read(
            lambda db: db.execute(
                "SELECT * FROM artifacts WHERE id=? AND run_id=?", (artifact_id, run_id)
            ).fetchone()
        )
        if not row:
            raise Problem("NOT_FOUND", "产物不存在或不属于该运行", 404)
        return Response(
            row["content"],
            media_type=row["mime_type"],
            headers={"Content-Disposition": 'attachment; filename="report.md"'},
        )

    @app.get(API + "/notifications/feishu/status")
    async def feishu_status(refresh: bool = False):
        return await runtime.feishu.status(refresh=refresh)

    @app.get(API + "/notifications/feishu/bots")
    async def feishu_bots():
        return await runtime.feishu.list_bots()

    @app.post(API + "/notifications/feishu/bots", status_code=201)
    async def create_feishu_bot(value: FeishuBotCreate):
        return await runtime.feishu.save_bot(value.name, value.app_id, value.app_secret)

    @app.get(API + "/notifications/feishu/groups")
    async def feishu_groups(identity: str = "bot", cursor: str = "", bot_id: str = "lark_cli"):
        return await runtime.feishu.list_bot_groups(bot_id, identity, cursor)

    @app.get(API + "/notifications/feishu/targets/{target_id}/members")
    async def feishu_members(target_id: str, revision: int | None = None, cursor: str = ""):
        return await runtime.feishu.members(target_id, revision, cursor)

    @app.get(API + "/notifications/mentions/sources")
    async def mention_sources(skill_name: str):
        await runtime.catalog.get(skill_name)
        rows = await runtime.store.read(
            lambda db: db.execute(
                "SELECT id,created_at,mode,json_extract(definition_json,'$.name') AS task_name FROM runs "
                "WHERE status='completed' AND json_extract(definition_json,'$.skill_name')=? "
                "ORDER BY created_at DESC,id DESC LIMIT 50",
                (skill_name,),
            ).fetchall()
        )
        return {"items": [dict(r) for r in rows]}

    @app.post(API + "/notifications/mentions/preview")
    async def preview_mentions(value: MentionPreview):
        from .cards import field_list
        from .notification_rules import evaluate_rules

        _, result, source = await runtime.cards.source(value.skill_name, value.source_run_id)
        return {
            "source": source,
            "fields": [f for f in field_list(result) if f["path"].startswith("data.")],
            **evaluate_rules([r.model_dump() for r in value.rules], result),
            "note": "仅使用已有结果预演，不运行任务，不发送消息。实际提醒还需满足任务的通知时机。",
        }

    @app.get(API + "/notifications/watch/sources")
    async def watch_sources(skill_name: str, automation_id: str | None = None):
        from .cards import field_list

        await runtime.catalog.get(skill_name)
        if automation_id:
            task = await runtime.tasks.get(automation_id)
            if task["definition"]["skill_name"] != skill_name:
                raise Problem("WATCH_SOURCE_MISMATCH", "任务不属于所选 Skill")
        rows = await runtime.store.read(
            lambda db: db.execute(
                "SELECT * FROM runs WHERE json_extract(definition_json,'$.skill_name')=? "
                "AND status IN ('completed','failed','cancelled','interrupted') "
                "AND (? IS NULL OR automation_id=?) ORDER BY created_at DESC,rowid DESC LIMIT 50",
                (skill_name, automation_id, automation_id),
            ).fetchall()
        )
        runs, paths, event_types = [], {}, set()
        for row in rows:
            item = dict(row)
            baseline = await runtime.tasks.watch_baseline(item)
            runs.append(
                {
                    "id": item["id"],
                    "task_name": json.loads(item["definition_json"])["name"],
                    "automation_id": item["automation_id"],
                    "created_at": item["created_at"],
                    "status": item["status"],
                    "mode": item["mode"],
                    "revision": item["revision"],
                    "baseline_run_id": baseline["id"] if baseline else None,
                    "can_be_baseline": item["status"] == "completed" and item["mode"] == "execute",
                }
            )
            if item["result_json"]:
                result = json.loads(await runtime.vault.redact(item["result_json"]))
                runs[-1]["result_title"] = str(result.get("title") or "")[:120]
                runs[-1]["result_excerpt"] = str(result.get("body") or "").replace("\n", " ")[:180]
                for field in field_list(result):
                    if field["path"].startswith("data."):
                        paths.setdefault(field["path"], field)
                event_types.update(
                    e["type"]
                    for e in result.get("events", [])
                    if isinstance(e, dict) and isinstance(e.get("type"), str)
                )
        return {"runs": runs, "paths": list(paths.values())[:200], "event_types": sorted(event_types)[:100]}

    @app.post(API + "/notifications/watch/preview")
    async def watch_preview(value: WatchPreview):
        from .notification_rules import evaluate_watch, filter_cooldowns

        result, baseline, life, cooldowns = None, None, None, {}
        source, definition = None, {}
        if value.run_id:
            source = await runtime.tasks.get_run(value.run_id)
            if value.automation_id and source["automation_id"] != value.automation_id:
                raise Problem("WATCH_SOURCE_MISMATCH", "历史运行不属于当前任务")
            if value.skill_name and source["definition"]["skill_name"] != value.skill_name:
                raise Problem("WATCH_SOURCE_MISMATCH", "历史运行不属于当前 Skill")
            if source["status"] not in {"completed", "failed", "cancelled", "interrupted"}:
                raise Problem("WATCH_SOURCE_UNFINISHED", "请选择已结束的历史运行")
            result, definition = source["result"], source["definition"]
            baseline = await runtime.tasks.watch_baseline(source)
            code = (source.get("error") or {}).get("code")
            life = {"status": "timeout" if code == "RUN_TIMEOUT" else source["status"]}
            rows = await runtime.store.read(
                lambda db: db.execute(
                    "SELECT rule_id,dedup_key,last_notified_at FROM watch_cooldowns WHERE automation_id=? AND action_id=? AND last_run_id!=?",
                    (source["automation_id"], value.action_id, source["id"]),
                ).fetchall()
            )
            cooldowns = {(r["rule_id"], r["dedup_key"]): r["last_notified_at"] for r in rows}
        elif value.sample_result:
            result = value.sample_result.model_dump()
        else:
            raise Problem("WATCH_SOURCE_REQUIRED", "请选择历史运行或提供结果样例")
        action = Action(
            id=value.action_id,
            kind="feishu_app",
            target_id="preview",
            watchers=value.watchers,
            watch_rules=value.watch_rules,
            watch_policy=value.watch_policy,
            delivery_mode=value.delivery_mode,
        ).model_dump()
        semantic = {}
        if value.run_semantic:
            definition = {**definition}
            if value.engine_ref or value.model_ref:
                definition.update(engine_ref=value.engine_ref, model_ref=value.model_ref)
            answers = await asyncio.gather(
                *(
                    runtime.watch_drafts.semantic(r, result, definition)
                    for r in action["watch_rules"]
                    if r["enabled"] and r["kind"] == "semantic"
                )
            )
            semantic = dict(
                zip(
                    (r["id"] for r in action["watch_rules"] if r["enabled"] and r["kind"] == "semantic"),
                    answers,
                )
            )
        evaluation = evaluate_watch(action, result, baseline, life, semantic)
        final, _ = filter_cooldowns(evaluation, action, result, cooldowns, baseline=baseline)
        from .notification_rules import mention_rule_names

        return {
            **final,
            "source_run_id": value.run_id,
            "card_mention_preview": {
                "label": "关注提醒",
                "rule_names": mention_rule_names(final),
                "watchers": final["mentions"],
            },
            "note": "使用历史结果、当前规则与当前冷却状态预演；不重跑 Agent，不写入通知或冷却。",
        }

    @app.post(API + "/notifications/watch/drafts", status_code=202)
    async def watch_compile(value: DraftRequest, idempotency_key: str | None = Header(default=None)):
        return await runtime.watch_drafts.submit(value, idempotency_key)

    @app.get(API + "/notifications/watch/drafts/{job_id}")
    async def watch_draft(job_id: str):
        return await runtime.watch_drafts.get(job_id)

    @app.post(API + "/notifications/watch/drafts/{job_id}/cancel")
    async def cancel_watch_draft(job_id: str):
        return await runtime.watch_drafts.cancel(job_id)

    @app.post(API + "/notifications/feishu/targets", status_code=201)
    async def feishu_target(value: FeishuTarget):
        return await runtime.feishu.create_bot_target(value.chat_id, value.cursor, value.bot_id)

    @app.put(API + "/notifications/feishu/connection")
    async def configure_feishu(value: FeishuCLIConfig):
        return await runtime.feishu.configure(value.binary, value.profile)

    @app.post(API + "/notifications/feishu/logout")
    async def logout_feishu(value: FeishuLogout):
        return await runtime.feishu.logout(value.expected_profile, value.expected_user)

    @app.post(API + "/notifications/feishu/login")
    async def feishu_login(request: Request):
        return await runtime.feishu.start_login(request.state.session["token_hash"])

    @app.post(API + "/notifications/feishu/login/{session_id}/complete")
    async def feishu_login_complete(session_id: str, request: Request):
        return await runtime.feishu.complete_login(session_id, request.state.session["token_hash"])

    @app.delete(API + "/notifications/feishu/login/{session_id}")
    async def feishu_login_cancel(session_id: str, request: Request):
        runtime.feishu.login_session(session_id, request.state.session["token_hash"])
        runtime.feishu.pending.pop(session_id, None)
        return {"cancelled": True}

    @app.get(API + "/cards/designs")
    async def card_designs():
        return {"items": await runtime.cards.list()}

    @app.get(API + "/cards/designs/{design_id}")
    async def card_design(design_id: str, revision: int | None = None):
        return await runtime.cards.get(design_id, revision)

    @app.post(API + "/cards/suggest")
    async def suggest_card(value: CardSource):
        return await runtime.cards.suggest(value.skill_name, value.source_run_id, value.sample_result)

    @app.post(API + "/cards/refinements", status_code=202)
    async def refine_card(value: RefinementRequest, idempotency_key: str = Header(default="")):
        return await runtime.card_refinements.submit(value, idempotency_key)

    @app.get(API + "/cards/refinements")
    async def card_refinements(skill_name: str):
        return {"items": await runtime.card_refinements.list(skill_name)}

    @app.get(API + "/cards/refinements/{job_id}")
    async def card_refinement(job_id: str):
        return await runtime.card_refinements.get(job_id)

    @app.post(API + "/cards/refinements/{job_id}/cancel")
    async def cancel_card_refinement(job_id: str):
        return await runtime.card_refinements.cancel(job_id)

    @app.post(API + "/cards/preview")
    async def preview_card(value: CardPreview):
        return await runtime.cards.preview(
            value.skill_name, value.spec, value.source_run_id, value.sample_result
        )

    @app.post(API + "/cards/designs", status_code=201)
    async def save_card(value: CardSave):
        return await runtime.cards.save(value)

    @app.put(API + "/cards/designs/{design_id}")
    async def edit_card(design_id: str, value: CardSave):
        return await runtime.cards.save(value, design_id)

    @app.get(API + "/cards/sources")
    async def card_sources(skill_name: str | None = None):
        rows = await runtime.store.read(
            lambda db: db.execute(
                "SELECT r.id,r.created_at,r.result_json,r.definition_json FROM runs r JOIN automations a ON a.id=r.automation_id WHERE r.status='completed' AND (? IS NULL OR json_extract(r.definition_json,'$.skill_name')=?) ORDER BY r.created_at DESC LIMIT 20",
                (skill_name, skill_name),
            ).fetchall()
        )
        return {
            "items": [
                {
                    "id": row["id"],
                    "created_at": row["created_at"],
                    "title": json.loads(row["result_json"])["title"],
                    "task_name": json.loads(row["definition_json"])["name"],
                    "skill_name": json.loads(row["definition_json"])["skill_name"],
                }
                for row in rows
            ]
        }

    @app.post(API + "/cards/test")
    async def test_card(value: CardTest):
        target = await runtime.vault.get(value.target_id, reveal=True)
        if target["kind"] not in {"feishu_app", "feishu_webhook"}:
            raise Problem("TEST_NOT_SUPPORTED", "请选择飞书通知目标")
        preview = await runtime.cards.preview(
            value.skill_name, value.spec, value.source_run_id, value.sample_result
        )
        outcome = await runtime.delivery.send_target(
            target,
            {
                "title": preview["view"]["title"],
                "body": "卡片设计测试",
                "run_id": value.source_run_id or "design-test",
                "feishu_card": preview["feishu_card"],
            },
            new_id("card_test"),
        )
        await runtime.store.write(
            lambda db: audit(
                db, "card.test_sent", value.target_id, {"status": outcome[0], "receipt": outcome[1]}
            )
        )
        return {"status": outcome[0], "receipt": outcome[1], "message": outcome[2]}

    @app.get(API + "/card-templates")
    async def card_templates():
        return {"items": await runtime.cards.list_templates()}

    @app.get(API + "/card-templates/{template_ref_id}")
    async def card_template(template_ref_id: str, revision: int | None = None):
        return await runtime.cards.get_template(template_ref_id, revision)

    @app.post(API + "/card-templates/preview")
    async def preview_card_template(value: CardTemplatePreview):
        return await runtime.cards.preview_template(
            value.skill_name, value.spec, value.source_run_id, value.sample_result
        )

    @app.post(API + "/card-templates", status_code=201)
    async def save_card_template(value: CardTemplateSave):
        return await runtime.cards.save_template(value)

    @app.put(API + "/card-templates/{template_ref_id}")
    async def edit_card_template(template_ref_id: str, value: CardTemplateSave):
        return await runtime.cards.save_template(value, template_ref_id)

    @app.post(API + "/card-templates/test")
    async def test_card_template(value: CardTemplateTest):
        target = await runtime.vault.get(value.target_id, reveal=True)
        if target["kind"] not in {"feishu_app", "feishu_webhook"}:
            raise Problem("INVALID_CARD_TARGET", "测试发送只支持飞书应用机器人或群机器人")
        _, result, source = await runtime.cards.source(
            value.skill_name, value.source_run_id, value.sample_result
        )
        from .cards import render_template

        preview = render_template(
            value.spec,
            result,
            run_id=value.source_run_id or "",
            task_name=source.get("task_name", ""),
            status="test",
            strict=True,
        )
        outcome = await runtime.delivery.send_target(
            target,
            {
                "kind": target["kind"],
                "title": result.get("title", value.skill_name),
                "body": result.get("body", ""),
                "run_id": value.source_run_id or "card-template-test",
                "status": "test",
                "feishu_card": preview["feishu_card"],
            },
            new_id("cardtest"),
        )
        await runtime.store.write(
            lambda db: audit(
                db,
                "card_template.test_sent",
                value.target_id,
                {"status": outcome[0], "receipt": outcome[1]},
            )
        )
        return {
            "status": outcome[0],
            "receipt": outcome[1],
            "message": outcome[2],
            "preview": preview,
        }

    @app.get(API + "/connections")
    async def connections():
        return {"items": await runtime.vault.list()}

    @app.post(API + "/connections", status_code=201)
    async def new_connection(value: ConnectionInput):
        validate_connection(value, True)
        return await runtime.vault.save(value)

    @app.get(API + "/connections/{connection_id}")
    async def connection(connection_id: str):
        return await runtime.vault.get(connection_id)

    @app.put(API + "/connections/{connection_id}")
    async def edit_connection(connection_id: str, value: ConnectionInput):
        validate_connection(value, False)
        return await runtime.vault.save(value, connection_id)

    @app.post(API + "/connections/{connection_id}/test")
    async def test_connection(connection_id: str, value: TestConnection):
        target = await runtime.vault.get(connection_id, reveal=True)
        if not value.send:
            if target["kind"] == "engine":
                from .engines import probe

                checked = (
                    (await runtime.codex_status(config=target["config"]))
                    if target["config"].get("backend", "codex") == "codex"
                    else await probe(target["config"])
                )
                return {"status": "checked", "engine": checked, "codex": checked}
            return {"status": "configured", "message": "配置可读取；尚未向外部发送请求"}
        if target["kind"] not in {"feishu_app", "feishu_webhook"}:
            raise Problem("TEST_NOT_SUPPORTED", "此入口仅支持向已配置飞书目标发送测试卡片")
        outcome = await runtime.delivery.send_target(
            target,
            {
                "title": APP_NAME + " 联调测试",
                "status": "test",
                "body": "这是一张由工作台显式触发的测试卡片。",
                "warnings": [],
                "run_id": "connection-test",
            },
            new_id("test"),
        )
        await runtime.store.write(
            lambda db: audit(
                db, "connection.test_sent", connection_id, {"status": outcome[0], "receipt": outcome[1]}
            )
        )
        return {"status": outcome[0], "receipt": outcome[1], "message": outcome[2]}

    @app.get(API + "/deliveries")
    async def deliveries(run_id: str | None = None):
        rows = await runtime.store.read(
            lambda db: db.execute(
                "SELECT id,run_id,target_id,status,attempts,receipt,error,created_at "
                "FROM outbox WHERE (? IS NULL OR run_id=?) ORDER BY created_at DESC LIMIT 100",
                (run_id, run_id),
            ).fetchall()
        )
        return {"items": [dict(row) for row in rows]}

    @app.post(API + "/deliveries/{delivery_id}/retry")
    async def retry(delivery_id: str, value: Retry):
        return await runtime.delivery.retry(delivery_id, value.confirmed_not_received, value.reason)

    @app.get(API + "/settings")
    async def settings_view():
        from .workbench import instance_info

        return {
            "version": __version__,
            "runtime": runtime.health(),
            "instance": instance_info(settings),
            "legacy_sources": [
                str(p.resolve())
                for p in (
                    [Path(os.environ["CODYAUTOMATION_LEGACY_DB"])]
                    if os.environ.get("CODYAUTOMATION_LEGACY_DB")
                    else [
                        Path.home() / ".local/state/cody-previews/automation/automations/automations.sqlite3",
                        Path.home() / ".cody/automations/automations.sqlite3",
                    ]
                )
                if p.is_file()
            ],
            "default_tools": DEFAULT_TOOLS,
            "default_workspace": str(settings.data_dir / "workspace"),
            "agent_version": importlib.metadata.version("cody-ai")
            if runtime.health()["agent_installed"]
            else None,
            "codex": await runtime.codex_status(),
        }

    @app.post(API + "/runtimes/codex/check")
    async def check_codex():
        return await runtime.codex_status(refresh=True)

    @app.post(API + "/runtimes/check")
    async def check_engine(value: ConnectionInput):
        if value.kind != "engine":
            raise Problem("CONNECTION_KIND", "此入口只检查运行引擎")
        validate_connection(value, True)
        from .engines import probe

        return await probe(value.config)

    @app.get(API + "/runtimes")
    async def discover_engines():
        import asyncio

        from .engines import probe

        configs = [
            {"backend": backend, **({"binary": settings.codex_binary} if backend == "codex" else {})}
            for backend in ("codex", "gemini", "trae")
        ]
        return {"items": await asyncio.gather(*(probe(config) for config in configs))}

    static = static_dir or Path(__file__).parent / "static"
    if static.exists():
        if (static / "assets").exists():
            app.mount("/assets", StaticFiles(directory=static / "assets"), name="assets")

        @app.get("/")
        async def index():
            return FileResponse(static / "index.html", headers={"Cache-Control": "no-cache"})

    app.add_middleware(BodyLimit)
    return app
