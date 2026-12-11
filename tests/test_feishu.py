import json
import sys
import time

import pytest
from codyautomation.config import Settings
from codyautomation.domain import Problem


@pytest.fixture
def lark_cli(tmp_path):
    binary = tmp_path / "test lark cli"
    binary.write_text(
        "#!"
        + sys.executable
        + "\n"
        + r"""
import base64,json,sys
from pathlib import Path
root=Path(__file__).parent
state_path=root/'feishu-state.json'
state=json.loads(state_path.read_text()) if state_path.exists() else {'logged_in':True,'app_id':'cli_test'}
if state.get('hang'):
    import os,time
    (root/'hanging-pid').write_text(str(os.getpid()));time.sleep(30)
if state.get('large_output'):
    print('x'*1100000);raise SystemExit(0)
args=sys.argv[1:]
if '--profile' in args:
    i=args.index('--profile');args=args[:i]+args[i+2:]
def emit(value):print(json.dumps(value))
if args[:2]==['auth','status']:
    emit({'appId':state['app_id'],'identities':{'bot':{'appName':'日报助手','openId':'ou_test_bot','verified':True,'status':'ready'},'user':{'userName':'测试用户' if state['logged_in'] else None,'openId':'ou_test_user','verified':state['logged_in'],'status':'ready' if state['logged_in'] else 'not_logged_in','access_token':'synthetic-token-not-for-browser','refresh_token':'synthetic-refresh-not-for-browser'}}})
elif args[:2]==['auth','logout']:
    state['logged_in']=False;state_path.write_text(json.dumps(state));emit({'loggedOut':True})
elif args[:1]==['whoami']:emit({'profile':'test-profile','appId':state['app_id']})
elif args[:2]==['im','+chat-list']:
    if state.get('groups_denied'):
        emit({'ok':False,'error':{'code':99991672}});raise SystemExit(1)
    rows=[{'chat_id':'oc_third','name':'第三个通知群'}] if '--page-token' in args else [{'chat_id':'oc_test_group','name':'通知联调测试群'},{'chat_id':'oc_daily_group','name':'业务日报群'}]
    page={'chats':rows,'has_more':'--page-token' not in args,'page_token':'next' if '--page-token' not in args else ''}
    emit({'ok':True,'data':state.get('group_page',page)})
elif args[:3]==['im','chat.members','get']:
    params=json.loads(args[args.index('--params')+1]);assert params['member_id_type']=='open_id'
    (root/'last-member-query.json').write_text(json.dumps(sys.argv[1:]))
    if state.get('members_denied'):emit({'ok':False,'error':{'code':99991672}});raise SystemExit(1)
    page={'items':[{'member_id':'ou_second','name':'第二位负责人'}],'has_more':False} if params.get('page_token') else {'items':[{'member_id':'ou_reviewer','name':'复核负责人'},{'member_id':'ou_engineer','name':'数据负责人'}],'has_more':True,'page_token':'members-next'}
    emit({'ok':True,'data':state.get('member_page',page)})
elif args[:3]==['auth','login','--scope']:
    emit({'device_code':'synthetic-device-secret','verification_url':'https://accounts.feishu.cn/oauth/test?opaque=abc%2Bdef','expires_in':300,'access_token':'not-returned'})
elif args[:3]==['auth','login','--device-code']:
    assert args[3]=='synthetic-device-secret'
    state['logged_in']=True;state_path.write_text(json.dumps(state));emit({'ok':True,'access_token':'not-returned'})
elif args[:2]==['auth','qrcode']:
    assert args[2]=='https://accounts.feishu.cn/oauth/test?opaque=abc%2Bdef'
    fixture=root/'test-qr.png'
    Path('login.png').write_bytes(fixture.read_bytes() if fixture.exists() else base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='))
elif args[:2]==['im','+messages-send']:
    (root/'last-send.json').write_text(json.dumps(args))
    if state.get('unknown'):emit({'ok':False,'error':{'code':'network_timeout'}})
    elif state.get('rejected'):emit({'ok':False,'error':{'code':230002}})
    else:emit({'ok':True,'data':{'message_id':'om_test_receipt'}})
else:raise SystemExit('unsupported test command')
"""
    )
    binary.chmod(0o700)
    return binary


@pytest.fixture
async def feishu(runtime, lark_cli):
    runtime.settings.lark_binary = str(lark_cli)
    return runtime.feishu


async def test_identity_has_user_and_bot_but_never_credentials(feishu):
    status = await feishu.status()
    assert status["user"]["name"] == "测试用户" and status["user"]["verified"]
    assert status["bot"]["name"] == "日报助手" and status["bot"]["verified"]
    assert status["profile"] == "test-profile"
    assert "synthetic-token" not in json.dumps(status)
    assert "refresh_token" not in json.dumps(status)


async def test_group_selection_pins_sender_group_and_supports_pagination(feishu):
    groups = await feishu.groups()
    assert groups["items"][0]["name"] == "通知联调测试群" and groups["next_cursor"] == "next"
    with pytest.raises(Problem, match="该群不在"):
        await feishu.target("oc_not_a_member")
    target = await feishu.target("oc_third", "next")
    assert target["config"]["chat_name"] == "第三个通知群"
    assert target["config"]["app_id"] == "cli_test"
    assert target["config"]["cli_profile"] == "test-profile"
    assert (await feishu.target("oc_third", "next"))["id"] == target["id"]


@pytest.mark.parametrize("group_page", [{"chats": None, "has_more": False}, {"items": None}])
async def test_group_list_treats_null_as_an_empty_page(feishu, lark_cli, group_page):
    (lark_cli.parent / "feishu-state.json").write_text(
        json.dumps({"logged_in": True, "app_id": "cli_test", "group_page": group_page})
    )
    groups = await feishu.groups()
    assert groups["items"] == [] and groups["next_cursor"] is None
    with pytest.raises(Problem, match="该群不在"):
        await feishu.target("oc_test_group")


async def test_group_list_rejects_malformed_non_null_rows(feishu, lark_cli):
    (lark_cli.parent / "feishu-state.json").write_text(
        json.dumps({"logged_in": True, "app_id": "cli_test", "group_page": {"chats": "invalid"}})
    )
    with pytest.raises(Problem) as error:
        await feishu.groups()
    assert error.value.code == "LARK_INVALID_OUTPUT" and error.value.status == 502


async def test_device_login_exact_qr_owner_and_secret_isolation(feishu, lark_cli):
    state = lark_cli.parent / "feishu-state.json"
    state.write_text(json.dumps({"logged_in": False, "app_id": "cli_test"}))
    pending = await feishu.start_login("owner-one")
    assert pending["verification_url"].endswith("opaque=abc%2Bdef")
    assert pending["qr_data_url"].startswith("data:image/png;base64,")
    assert "synthetic-device-secret" not in json.dumps(pending) and "access_token" not in json.dumps(pending)
    with pytest.raises(Problem, match="已有待完成"):
        await feishu.start_login("owner-one")
    with pytest.raises(Problem, match="不属于当前"):
        await feishu.complete_login(pending["id"], "owner-two")
    status = await feishu.complete_login(pending["id"], "owner-one")
    assert status["user"]["verified"]
    assert pending["id"] not in feishu.pending
    assert not list(feishu.settings.data_dir.glob("feishu-qr-*"))


async def test_expired_login_cannot_be_completed(feishu):
    pending = await feishu.start_login("owner")
    feishu.pending[pending["id"]]["expires_at"] = time.monotonic() - 1
    with pytest.raises(Problem, match="已过期"):
        await feishu.complete_login(pending["id"], "owner")


async def test_cli_timeout_reclaims_process(feishu, lark_cli):
    import os

    (lark_cli.parent / "feishu-state.json").write_text(json.dumps({"hang": True}))
    with pytest.raises(Problem, match="尚未完成"):
        await feishu.command(["auth", "status", "--json"], timeout=0.5)
    pid = int((lark_cli.parent / "hanging-pid").read_text())
    with pytest.raises(ProcessLookupError):
        os.kill(pid, 0)


async def test_cli_output_limit_is_enforced(feishu, lark_cli):
    (lark_cli.parent / "feishu-state.json").write_text(json.dumps({"large_output": True}))
    with pytest.raises(Problem, match="超过大小上限"):
        await feishu.command(["auth", "status", "--json"])


async def test_cli_delivery_uses_bot_receipt_and_rejects_sender_drift(runtime, feishu, lark_cli):
    target = await feishu.target("oc_test_group")
    payload = {"title": "测试报告", "body": "受控结果", "run_id": "test-run"}
    status, receipt, _ = await runtime.delivery.send_target(target, payload, "stable-test-key")
    assert status == "sent" and receipt["message_id"] == "om_test_receipt"
    sent = lark_cli.parent / "last-send.json"
    args = json.loads(sent.read_text())
    assert args[args.index("--msg-type") + 1] == "interactive"
    content = json.loads(args[args.index("--content") + 1])
    assert content["header"]["title"]["content"] == "测试报告"
    assert any(e["tag"] == "markdown" for e in content["elements"])
    assert args[args.index("--as") + 1] == "bot"
    assert args[args.index("--chat-id") + 1] == "oc_test_group"
    assert args[args.index("--idempotency-key") + 1] == "stable-test-key"
    sent.unlink()
    (lark_cli.parent / "feishu-state.json").write_text(
        json.dumps({"logged_in": True, "app_id": "cli_changed"})
    )
    status, _, message = await feishu.send(target["config"], payload, "other-key")
    assert status == "failed" and "身份" in message and not sent.exists()


async def test_cli_delivery_unknown_is_not_success(feishu, lark_cli):
    target = await feishu.target("oc_test_group")
    (lark_cli.parent / "feishu-state.json").write_text(
        json.dumps({"logged_in": True, "app_id": "cli_test", "unknown": True})
    )
    assert (await feishu.send(target["config"], {"title": "测试", "body": "", "run_id": "test"}, "key"))[
        0
    ] == "unknown"


def test_feishu_api_auth_csrf_and_public_identity(tmp_path, lark_cli):
    from codyautomation.api import create_app
    from fastapi.testclient import TestClient

    settings = Settings(
        data_dir=tmp_path / "api-data", key_path=tmp_path / "api-key", lark_binary=str(lark_cli)
    )
    with TestClient(create_app(settings, workers=False)) as client:
        assert client.get("/api/v1/notifications/feishu/status").status_code == 401
        initial = (settings.data_dir / "initial-password").read_text().strip()
        login = client.post("/api/v1/auth/login", json={"username": "admin", "password": initial}).json()
        assert (
            login["username"] == "admin" and client.get("/api/v1/auth/session").json()["username"] == "admin"
        )
        assert (
            client.post("/api/v1/notifications/feishu/targets", json={"chat_id": "oc_test_group"}).status_code
            == 403
        )
        client.headers["X-CSRF-Token"] = login["csrf_token"]
        assert (
            client.post("/api/v1/auth/password", json={"password": "Only-Test-Password-2026"}).status_code
            == 200
        )
        identity = client.get("/api/v1/notifications/feishu/status")
        assert identity.json()["bot"]["name"] == "日报助手" and "synthetic-token" not in identity.text
        target = client.post("/api/v1/notifications/feishu/targets", json={"chat_id": "oc_test_group"})
        assert target.status_code == 201 and target.json()["config"]["chat_name"] == "通知联调测试群"
        assert not (lark_cli.parent / "last-send.json").exists()


async def test_run_destination_uses_pinned_metadata_and_never_credentials(runtime, feishu):
    from codyautomation.domain import ConnectionInput, RunRequest, SkillResult, TaskDefinition

    target = await feishu.target("oc_test_group")
    task = await runtime.tasks.save(
        TaskDefinition(
            name="有通知的任务",
            skill_name="workspace-brief",
            executor="codex",
            actions=[{"id": "notify", "kind": "feishu_app", "target_id": target["id"]}],
        )
    )
    await runtime.tasks.admit(task["id"], RunRequest(mode="execute"), "pinned-destination")
    run = await runtime.tasks.claim()
    await runtime.tasks.complete(run, json.loads(run["context_json"]), SkillResult(title="受控报告"))
    await runtime.vault.save(
        ConnectionInput(
            name="已修改的群",
            kind="feishu_app",
            config={
                **target["config"],
                "chat_name": "另一个群",
                "chat_id": "oc_other_group",
                "app_secret": "synthetic-secret-never-in-run",
            },
            expected_revision=target["revision"],
        ),
        target["id"],
    )
    detail = await runtime.tasks.get_run(run["id"])
    assert detail["notification_targets"][0]["config"]["chat_name"] == "通知联调测试群"
    assert detail["deliveries"][0]["target_id"] == target["id"]
    assert "synthetic-secret" not in json.dumps(detail)


async def test_logout_preserves_bot_and_pinned_targets_and_invalidates_pending(feishu):
    target = await feishu.target("oc_test_group")
    session = await feishu.start_login("owner")
    with pytest.raises(Problem, match="身份已变化"):
        await feishu.logout("test-profile", "other-user")
    status = await feishu.logout("test-profile", "ou_test_user")
    assert not status["user"]["verified"] and status["bot"]["verified"]
    assert await feishu.vault.get(target["id"]) == target
    with pytest.raises(Problem, match="已过期"):
        feishu.login_session(session["id"], "owner")
    new_session = await feishu.start_login("owner")
    assert (await feishu.complete_login(new_session["id"], "owner"))["user"]["verified"]


async def test_feishu_cli_configuration_survives_new_instance(runtime, feishu, lark_cli):
    from codyautomation.feishu import Feishu

    status = await feishu.configure(str(lark_cli), "test-profile")
    assert status["user"]["verified"]
    fresh = Feishu(runtime.settings, runtime.vault)
    assert await fresh.configuration() == {"binary": str(lark_cli), "profile": "test-profile"}
    missing = await fresh.configure(str(lark_cli.parent / "missing"), "")
    assert not missing["installed"]
    recovered = await fresh.configure(str(lark_cli), "test-profile")
    assert recovered["bot"]["verified"]


def test_new_engine_and_feishu_configuration_endpoints_are_authenticated(tmp_path, lark_cli):
    from codyautomation.api import create_app
    from fastapi.testclient import TestClient

    settings = Settings(
        data_dir=tmp_path / "web-data", key_path=tmp_path / "web-key", lark_binary=str(lark_cli)
    )
    with TestClient(create_app(settings, workers=False)) as client:
        paths = ["/api/v1/runtimes", "/api/v1/notifications/feishu/status"]
        assert all(client.get(path).status_code == 401 for path in paths)
        login = client.post(
            "/api/v1/auth/login",
            json={
                "username": "admin",
                "password": (settings.data_dir / "initial-password").read_text().strip(),
            },
        ).json()
        body = {"binary": str(lark_cli), "profile": "test-profile"}
        assert client.put("/api/v1/notifications/feishu/connection", json=body).status_code == 403
        assert (
            client.post(
                "/api/v1/notifications/feishu/logout",
                json={"expected_profile": "test-profile", "expected_user": "ou_test_user"},
            ).status_code
            == 403
        )
        client.headers["X-CSRF-Token"] = login["csrf_token"]
        client.post("/api/v1/auth/password", json={"password": "Only-Isolated-Test-Password-2026"})
        configured = client.put("/api/v1/notifications/feishu/connection", json=body)
        assert configured.status_code == 200 and configured.json()["connection"] == body
        assert (
            client.post(
                "/api/v1/notifications/feishu/logout",
                json={"expected_profile": "test-profile", "expected_user": "wrong-user"},
            ).status_code
            == 409
        )
        assert (
            client.post(
                "/api/v1/notifications/feishu/logout",
                json={"expected_profile": "test-profile", "expected_user": "ou_test_user"},
            ).json()["user"]["verified"]
            is False
        )
        checked = client.post(
            "/api/v1/runtimes/check",
            json={
                "name": "指定 Gemini",
                "kind": "engine",
                "config": {"backend": "gemini", "binary": str(tmp_path / "missing")},
            },
        )
        assert checked.status_code == 200 and not checked.json()["installed"]
        assert (
            client.post(
                "/api/v1/runtimes/check",
                json={"name": "无效引擎", "kind": "engine", "config": {"backend": []}},
            ).status_code
            == 422
        )



async def test_status_preserves_verified_user_when_whoami_fails(runtime, tmp_path):
    cli = tmp_path / "partial lark"
    cli.write_text(
        "#!"
        + __import__("sys").executable
        + "\n"
        + r"""
import json, sys
args = sys.argv[1:]
if args[:2] == ["auth", "status"]:
    print(json.dumps({
        "appId": "cli_partial",
        "identities": {
            "user": {"userName": "仅用户", "openId": "ou_u1", "verified": True, "status": "ready"},
            "bot": {"appName": None, "openId": None, "verified": False, "status": "not_connected"},
        },
    }))
else:
    print(json.dumps({"ok": False, "code": 1}))
    raise SystemExit(1)
"""
    )
    cli.chmod(0o700)
    runtime.settings.lark_binary = str(cli)
    status = await runtime.feishu.status(refresh=True)
    assert status["configured"] is True
    assert status["app_id"] == "cli_partial"
    assert status["user"]["verified"] is True
    assert status["user"]["name"] == "仅用户"


def test_resolve_lark_binary_fallback_under_minimal_path(tmp_path, monkeypatch):
    from codyautomation.feishu import resolve_lark_binary

    local_bin = tmp_path / ".local" / "bin"
    local_bin.mkdir(parents=True)
    fake = local_bin / "lark-cli"
    fake.write_text("#!/bin/sh\nexit 0\n")
    fake.chmod(0o755)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("PATH", "")
    assert resolve_lark_binary("lark-cli") == str(fake)


async def test_multi_bot_save_list_groups_and_target(runtime, lark_cli):
    import httpx

    runtime.settings.lark_binary = str(lark_cli)

    async def fake_request(method, url, **kwargs):
        if "tenant_access_token" in url:
            assert kwargs["json"]["app_secret"] == "sec_bot_2"
            return httpx.Response(200, json={"code": 0, "tenant_access_token": "t-secret-tok"})
        if "bot/v3/info" in url:
            return httpx.Response(
                200, json={"code": 0, "bot": {"app_name": "财务日报Bot", "open_id": "ou_bot_2"}}
            )
        if "im/v1/chats" in url:
            return httpx.Response(
                200,
                json={
                    "code": 0,
                    "data": {
                        "items": [{"chat_id": "oc_bot2_grp", "name": "财务播报群"}],
                        "has_more": False,
                    },
                },
            )
        raise AssertionError(f"unexpected url {url}")

    runtime.feishu.network.request = fake_request
    saved = await runtime.feishu.save_bot("财务Bot", "cli_bot_2", "sec_bot_2")
    assert saved["bot_name"] == "财务日报Bot"
    assert "sec_bot_2" not in json.dumps(saved)
    assert "t-secret-tok" not in json.dumps(saved)

    bots = await runtime.feishu.list_bots()
    assert len(bots["items"]) == 2
    assert {b["source"] for b in bots["items"]} == {"lark_cli", "feishu_bot"}

    groups = await runtime.feishu.list_bot_groups(saved["id"])
    assert groups["items"] == [{"chat_id": "oc_bot2_grp", "name": "财务播报群"}]

    target = await runtime.feishu.create_bot_target("oc_bot2_grp", bot_id=saved["id"])
    assert target["kind"] == "feishu_app"
    assert target["config"]["transport"] == "open_api"
    assert target["config"]["bot_name"] == "财务日报Bot"
    assert "sec_bot_2" not in json.dumps(target)
    reused = await runtime.feishu.create_bot_target("oc_bot2_grp", bot_id=saved["id"])
    assert reused["id"] == target["id"]


def test_multi_bot_api_routes(tmp_path, monkeypatch):
    import httpx
    from codyautomation.api import create_app
    from fastapi.testclient import TestClient

    settings = Settings(data_dir=tmp_path / "data", key_path=tmp_path / "key")
    with TestClient(create_app(settings, workers=False)) as client:
        async def fake_request(method, url, **kwargs):
            if "tenant_access_token" in url:
                return httpx.Response(200, json={"code": 0, "tenant_access_token": "tok"})
            if "bot/v3/info" in url:
                return httpx.Response(200, json={"code": 0, "bot": {"app_name": "测试二号Bot", "open_id": "ou_b2"}})
            if "im/v1/chats" in url:
                return httpx.Response(
                    200, json={"code": 0, "data": {"items": [{"chat_id": "oc_b2_g1", "name": "二号测试群"}]}}
                )
            raise AssertionError(url)

        monkeypatch.setattr(client.app.state.runtime.feishu.network, "request", fake_request)
        login = client.post(
            "/api/v1/auth/login",
            json={
                "username": "admin",
                "password": (settings.data_dir / "initial-password").read_text().strip(),
            },
        ).json()
        client.headers["X-CSRF-Token"] = login["csrf_token"]
        client.post("/api/v1/auth/password", json={"password": "Only-Bot-API-Test-2026"})

        bot = client.post(
            "/api/v1/notifications/feishu/bots",
            json={"name": "二号Bot", "app_id": "cli_b2", "app_secret": "sec_b2"},
        )
        assert bot.status_code == 201 and bot.json()["bot_name"] == "测试二号Bot"
        bid = bot.json()["id"]
        assert any(b["id"] == bid for b in client.get("/api/v1/notifications/feishu/bots").json()["items"])
        grps = client.get("/api/v1/notifications/feishu/groups", params={"bot_id": bid})
        assert grps.status_code == 200 and grps.json()["items"][0]["chat_id"] == "oc_b2_g1"
        tgt = client.post(
            "/api/v1/notifications/feishu/targets",
            json={"chat_id": "oc_b2_g1", "bot_id": bid},
        )
        assert tgt.status_code == 201 and tgt.json()["config"]["transport"] == "open_api"
