from codyautomation.api import create_app
from codyautomation.config import Settings
from fastapi.testclient import TestClient


def logged_in(tmp_path):
    settings = Settings(data_dir=tmp_path / "data", key_path=tmp_path / "key")
    client = TestClient(create_app(settings, workers=False))
    return client, settings


def authenticate(client, settings):
    password = (settings.data_dir / "initial-password").read_text().strip()
    response = client.post("/api/v1/auth/login", json={"username": "admin", "password": password})
    assert response.status_code == 200
    client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    assert (
        client.post("/api/v1/auth/password", json={"password": "Only-Test-Password-2026"}).status_code == 200
    )


def test_admin_login_initial_password_and_csrf(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        assert client.get("/api/v1/automations").status_code == 401
        password = (settings.data_dir / "initial-password").read_text().strip()
        response = client.post("/api/v1/auth/login", json={"username": "admin", "password": password})
        assert response.json()["must_change_password"]
        assert "HttpOnly" in response.headers["set-cookie"]
        assert client.post("/api/v1/automations", json={}).status_code == 403
        client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
        assert (
            client.post("/api/v1/automations", json={}).json()["error"]["code"] == "PASSWORD_CHANGE_REQUIRED"
        )
        assert (
            client.post("/api/v1/auth/password", json={"password": "Only-Test-Password-2026"}).status_code
            == 200
        )
        assert not (settings.data_dir / "initial-password").exists()


def test_plain_skill_task_save_reload_and_no_data_platform(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        authenticate(client, settings)
        publish = client.post(
            "/api/v1/skills/plain-test/versions",
            json={
                "manifest": {"name": "plain-test", "display_name": "业务技能"},
                "instructions": "使用本机 CLI 获取业务数据并生成结果。",
            },
        )
        assert publish.status_code == 201, publish.text
        assert "package_path" not in publish.json()
        t = client.post(
            "/api/v1/automations",
            json={
                "name": "定时使用业务技能",
                "skill_name": "plain-test",
                "task_prompt": "请根据 Skill 获取昨天的数据并整理日报。",
            },
        )
        assert t.status_code == 201, t.text
        saved = client.get("/api/v1/automations/" + t.json()["id"]).json()
        assert saved["definition"]["skill_version"] == publish.json()["version_id"]
        assert "source_refs" not in saved["definition"] and not saved["enabled"]
        run = client.post(
            "/api/v1/automations/" + saved["id"] + "/runs",
            json={"mode": "preview"},
            headers={"Idempotency-Key": "request"},
        )
        assert run.status_code == 409 and run.json()["error"]["code"] == "MODEL_NOT_CONFIGURED"
        assert client.get("/api/v1/sources").status_code == 404


def test_connection_secrets_not_echoed_and_invalid_inputs_redacted(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        authenticate(client, settings)
        c = client.post(
            "/api/v1/connections",
            json={
                "name": "模型",
                "kind": "model",
                "config": {"model": "test", "api_key": "synthetic-private-key"},
            },
        )
        assert c.status_code == 201
        assert "synthetic-private-key" not in c.text
        assert "api_key" in c.json()["configured_fields"]
        assert "synthetic-private-key" not in client.get("/api/v1/connections").text
        bad = client.post(
            "/api/v1/connections",
            json={"name": "模型", "kind": "unsupported", "config": {"api_key": "synthetic-private-key"}},
        )
        assert bad.status_code == 422 and "synthetic-private-key" not in bad.text


def test_webhook_independent_auth_and_duplicate_event(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        authenticate(client, settings)
        c = client.post(
            "/api/v1/connections",
            json={"name": "模型", "kind": "model", "config": {"model": "test", "api_key": "test-only-key"}},
        ).json()
        t = client.post(
            "/api/v1/automations",
            json={
                "name": "事件任务",
                "skill_name": "workspace-brief",
                "model_ref": {"id": c["id"]},
                "trigger": {"kind": "webhook"},
            },
        ).json()
        token = client.post("/api/v1/automations/" + t["id"] + "/webhook-token", json={}).json()
        updated = client.put(
            "/api/v1/automations/" + t["id"],
            json={**t["definition"], "enabled": True, "expected_revision": t["current_revision"]},
        )
        assert updated.status_code == 200, updated.text
        client.cookies.clear()
        assert client.post(token["path"], json={}).status_code == 401
        headers = {"Authorization": "Bearer " + token["token"], "Idempotency-Key": "event-1"}
        first = client.post(token["path"], json={"id": "event-1"}, headers=headers)
        again = client.post(token["path"], json={"id": "event-1"}, headers=headers)
        assert first.status_code == again.status_code == 202
        assert again.json()["run_id"] == first.json()["run_id"] and again.json()["duplicate"]
        assert client.get("/api/v1/connections", headers=headers).status_code == 401


def test_body_limit(tmp_path):
    instance, _ = logged_in(tmp_path)
    with instance as client:
        r = client.post("/api/v1/hooks/anything", content=b"x" * (1024 * 1024 + 1))
        assert r.status_code == 413


def test_workspace_and_engine_are_independent_and_codex_needs_no_model(tmp_path):
    instance, settings = logged_in(tmp_path)
    with instance as client:
        authenticate(client, settings)
        workspace = client.post(
            "/api/v1/connections",
            json={"name": "我的工作区", "kind": "environment", "config": {"workdir": str(tmp_path)}},
        ).json()
        engine = client.post(
            "/api/v1/connections",
            json={
                "name": "我的 Codex",
                "kind": "engine",
                "config": {"codex_binary": "/opt/my-codex/bin/codex"},
            },
        )
        assert engine.status_code == 201, engine.text
        engine = engine.json()
        bad = client.post(
            "/api/v1/connections",
            json={"name": "混合配置", "kind": "engine", "config": {"workdir": str(tmp_path)}},
        )
        assert bad.status_code == 422 and bad.json()["error"]["code"] == "INVALID_ENGINE_CONFIG"
        task = client.post(
            "/api/v1/automations",
            json={
                "name": "无需 API Key",
                "skill_name": "workspace-brief",
                "engine_ref": {"id": engine["id"]},
                "environment_ref": {"id": workspace["id"]},
                "enabled": True,
            },
        )
        assert task.status_code == 201, task.text
        saved = task.json()
        assert saved["definition"]["executor"] == "codex" and saved["definition"]["model_ref"] is None
        assert saved["definition"]["engine_ref"]["revision"] == 1
        admitted = client.post(
            "/api/v1/automations/" + saved["id"] + "/runs",
            json={"mode": "preview"},
            headers={"Idempotency-Key": "no-api-key"},
        )
        assert admitted.status_code == 202, admitted.text
        detail = client.get("/api/v1/runs/" + admitted.json()["run_id"]).json()
        assert detail["definition"]["engine_ref"]["id"] != detail["definition"]["environment_ref"]["id"]
        explicit_task = client.post(
            "/api/v1/automations",
            json={
                "name": "Codex 显式配置权限",
                "skill_name": "workspace-brief",
                "engine_ref": {"id": engine["id"]},
                "codex_sandbox": "danger-full-access",
            },
        )
        assert explicit_task.status_code == 201, explicit_task.text
        assert explicit_task.json()["definition"]["codex_sandbox"] == "danger-full-access"
        denied = client.post(
            "/api/v1/automations",
            json={
                "name": "不支持该配置的引擎",
                "skill_name": "workspace-brief",
                "executor": "gemini",
                "codex_sandbox": "danger-full-access",
            },
        )
        assert denied.status_code == 422 and denied.json()["error"]["code"] == "INVALID_SANDBOX"


def test_engine_probe_uses_chosen_login_directory(tmp_path, monkeypatch):
    from unittest.mock import AsyncMock

    instance, settings = logged_in(tmp_path)
    with instance as client:
        authenticate(client, settings)
        checker = AsyncMock(return_value={"installed": True, "logged_in": True, "auth": "chatgpt"})
        monkeypatch.setattr(client.app.state.runtime, "codex_status", checker)
        engine = client.post(
            "/api/v1/connections",
            json={
                "name": "另一个 CLI 配置",
                "kind": "engine",
                "config": {"codex_binary": "/opt/codex", "codex_home": str(tmp_path)},
            },
        ).json()
        checked = client.post("/api/v1/connections/" + engine["id"] + "/test", json={})
        assert checked.status_code == 200 and checked.json()["codex"]["logged_in"]
        assert checker.call_args.kwargs["config"]["codex_home"] == str(tmp_path)
        assert client.post("/api/v1/runtimes/codex/check", json={}).status_code == 200
