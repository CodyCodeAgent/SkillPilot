"""Local Skill directory discovery, safety filtering, import and sync tests."""

import pytest
from codyautomation.api import create_app
from codyautomation.catalog import normalize_skill_slug
from codyautomation.config import Settings
from codyautomation.domain import Problem
from fastapi.testclient import TestClient


def test_normalize_skill_slug_handles_underscores_and_leading_digits():
    assert normalize_skill_slug("get_bytedance_cloud_token") == "get-bytedance-cloud-token"
    assert normalize_skill_slug("123_Demo Skill!") == "s-123-demo-skill"
    assert normalize_skill_slug("a") == "a-skill"


async def test_discover_inspect_import_and_sync_local_skill(runtime, tmp_path):
    root = tmp_path / "local-skills"
    root.mkdir()

    # Non-skill folder should be ignored
    (root / "not-a-skill").mkdir()
    (root / "not-a-skill" / "README.md").write_text("ignore me")

    # Symlinked top-level skill (like ~/.agents/skills/database-toolbox)
    real_target = tmp_path / "external-store" / "my_tool_skill"
    real_target.mkdir(parents=True)
    (real_target / "SKILL.md").write_text(
        "---\nname: my_tool_skill\ndescription: 工具查询示例\n---\n\n## 步骤\n运行 scripts/run.py。\n",
        encoding="utf-8",
    )
    (real_target / "scripts").mkdir()
    (real_target / "scripts" / "run.py").write_text("print('v1')\n", encoding="utf-8")
    # Ignored dirs/files, internal symlink, and binary file
    (real_target / ".git").mkdir()
    (real_target / ".git" / "config").write_text("secret", encoding="utf-8")
    (real_target / "__pycache__").mkdir()
    (real_target / "__pycache__" / "run.cpython-312.pyc").write_bytes(b"\x00\xff")
    (real_target / "scripts" / "data.bin").write_bytes(b"\x80\x81\x82\xff")
    secret_outside = tmp_path / "secret.txt"
    secret_outside.write_text("do-not-read", encoding="utf-8")
    (real_target / "escape.txt").symlink_to(secret_outside)

    (root / "my_tool_skill").symlink_to(real_target)

    discovered = await runtime.catalog.discover_local(custom_path=str(root))
    assert len(discovered["items"]) == 1
    item = discovered["items"][0]
    assert item["suggested_name"] == "my-tool-skill"
    assert item["source_path"] == str(real_target.resolve())
    assert item["already_installed"] is False

    inspected = await runtime.catalog.inspect_local(item["source_path"])
    assert inspected["over_limit"] is False
    assert "scripts/run.py" in inspected["files"]
    assert ".git/config" not in inspected["files"]
    assert "escape.txt" not in inspected["files"]
    assert "scripts/data.bin" not in inspected["files"]
    skipped_paths = {s["path"] for s in inspected["skipped_files"]}
    assert "escape.txt" in skipped_paths
    assert "scripts/data.bin" in skipped_paths

    imported = await runtime.catalog.import_local(
        item["source_path"],
        display_name="本地工具技能",
        allowed_tools=["read_file", "exec_command"],
    )
    assert imported["skill_name"] == "my-tool-skill"
    assert imported["source_path"] == str(real_target.resolve())
    v1 = imported["version_id"]

    # Local change -> sync_local publishes new version while preserving allowed_tools
    (real_target / "scripts" / "run.py").write_text("print('v2')\n", encoding="utf-8")
    synced = await runtime.catalog.sync_local("my-tool-skill")
    assert synced["version_id"] != v1
    assert synced["files"]["scripts/run.py"] == "print('v2')\n"
    assert synced["manifest"]["allowed_tools"] == ["read_file", "exec_command"]


async def test_inspect_and_import_rejects_oversized_local_skill(runtime, tmp_path):
    big = tmp_path / "oversized-skill"
    big.mkdir()
    (big / "SKILL.md").write_text("---\nname: big-skill\ndescription: too large\n---\n\nbody\n")
    (big / "big.txt").write_text("x" * (520 * 1024), encoding="utf-8")

    inspected = await runtime.catalog.inspect_local(str(big))
    assert inspected["over_limit"] is True
    assert inspected["warnings"]

    with pytest.raises(Problem) as exc:
        await runtime.catalog.import_local(str(big))
    assert exc.value.status == 413


async def test_sync_local_requires_bound_source(runtime):
    with pytest.raises(Problem) as exc:
        await runtime.catalog.sync_local("workspace-brief")
    assert exc.value.status == 404


def test_local_skill_api_auth_validation_and_import(tmp_path):
    skill_dir = tmp_path / "demo_local"
    skill_dir.mkdir()
    (skill_dir / "SKILL.md").write_text("请按以下步骤完成日报汇总。", encoding="utf-8")
    (skill_dir / "helper.py").write_text("VALUE = 1\n", encoding="utf-8")

    settings = Settings(data_dir=tmp_path / "data", key_path=tmp_path / "key")
    with TestClient(create_app(settings, workers=False)) as client:
        assert client.get("/api/v1/skills/local").status_code == 401
        login = client.post(
            "/api/v1/auth/login",
            json={
                "username": "admin",
                "password": (settings.data_dir / "initial-password").read_text().strip(),
            },
        ).json()
        assert client.post(
            "/api/v1/skills/local/inspect", json={"source_path": str(skill_dir)}
        ).status_code == 403
        client.headers["X-CSRF-Token"] = login["csrf_token"]
        client.post("/api/v1/auth/password", json={"password": "Only-Local-Skill-Test-2026"})

        assert client.get("/api/v1/skills/local?path=/nonexistent-skill-dir-xyz").status_code == 422
        scan = client.get("/api/v1/skills/local", params={"path": str(skill_dir)})
        assert scan.status_code == 200
        assert scan.json()["items"][0]["suggested_name"] == "demo-local"

        inspected = client.post("/api/v1/skills/local/inspect", json={"source_path": str(skill_dir)})
        assert inspected.status_code == 200 and "helper.py" in inspected.json()["files"]

        imported = client.post(
            "/api/v1/skills/local/import",
            json={"source_path": str(skill_dir), "display_name": "本地日报"},
        )
        assert imported.status_code == 201
        body = imported.json()
        assert body["skill_name"] == "demo-local"
        assert body["source_path"] == str(skill_dir.resolve())

        listed = client.get("/api/v1/skills").json()["items"]
        match = next(s for s in listed if s["name"] == "demo-local")
        assert match["source_path"] == str(skill_dir.resolve())

        (skill_dir / "helper.py").write_text("VALUE = 2\n", encoding="utf-8")
        synced = client.post("/api/v1/skills/demo-local/sync-local")
        assert synced.status_code == 201
        assert synced.json()["version_id"] != body["version_id"]


async def test_recursive_hidden_custom_roots_and_exclusions(runtime, tmp_path):
    root = tmp_path / "custom-skills"
    nested = root / "team" / "nested_skill"
    nested.mkdir(parents=True)
    (nested / "skill.md").write_text("嵌套小写 skill.md 示例", encoding="utf-8")

    hidden = root / ".system" / "sys-tool"
    hidden.mkdir(parents=True)
    (hidden / "SKILL.md").write_text("---\nname: sys-tool\ndescription: hidden\n---\n\nbody\n")

    # Without include_hidden, nested skill is found and hidden is skipped
    d1 = await runtime.catalog.discover_local(custom_path=str(root), include_hidden=False)
    names1 = {i["suggested_name"] for i in d1["items"]}
    assert "nested-skill" in names1 and "sys-tool" not in names1

    d2 = await runtime.catalog.discover_local(custom_path=str(root), include_hidden=True)
    names2 = {i["suggested_name"] for i in d2["items"]}
    assert {"nested-skill", "sys-tool"} <= names2

    # Save custom root and confirm default discovery includes it
    saved_roots = await runtime.catalog.set_custom_roots([str(root)])
    assert str(root.resolve()) in saved_roots
    d3 = await runtime.catalog.discover_local()
    assert any(i["suggested_name"] == "nested-skill" for i in d3["items"])

    # Large skill with workspace/ excluded imports & syncs cleanly
    big = tmp_path / "large-with-ws"
    big.mkdir()
    (big / "SKILL.md").write_text("---\nname: large-with-ws\ndescription: big\n---\n\nbody\n")
    (big / "scripts").mkdir()
    (big / "scripts" / "query.py").write_text("print('v1')\n")
    (big / "workspace").mkdir()
    (big / "workspace" / "dump.txt").write_text("x" * (520 * 1024))

    over = await runtime.catalog.inspect_local(str(big))
    assert over["over_limit"] is True

    filtered = await runtime.catalog.inspect_local(str(big), exclude_paths=["workspace/"])
    assert filtered["over_limit"] is False
    assert "scripts/query.py" in filtered["files"]
    assert "workspace/dump.txt" not in filtered["files"]

    imported = await runtime.catalog.import_local(str(big), exclude_paths=["workspace/"])
    assert imported["exclude_paths"] == ["workspace/"]
    assert "scripts/query.py" in imported["files"]

    (big / "scripts" / "query.py").write_text("print('v2')\n")
    synced = await runtime.catalog.sync_local("large-with-ws")
    assert synced["files"]["scripts/query.py"] == "print('v2')\n"


def test_local_skill_roots_and_exclude_api(tmp_path):
    custom_root = tmp_path / "extra-skills"
    skill_dir = custom_root / "group" / "my_skill"
    skill_dir.mkdir(parents=True)
    (skill_dir / "SKILL.md").write_text("测试内容", encoding="utf-8")
    (skill_dir / "big").mkdir()
    (skill_dir / "big" / "huge.txt").write_text("a" * (520 * 1024), encoding="utf-8")

    settings = Settings(data_dir=tmp_path / "data", key_path=tmp_path / "key")
    with TestClient(create_app(settings, workers=False)) as client:
        login = client.post(
            "/api/v1/auth/login",
            json={
                "username": "admin",
                "password": (settings.data_dir / "initial-password").read_text().strip(),
            },
        ).json()
        client.headers["X-CSRF-Token"] = login["csrf_token"]
        client.post("/api/v1/auth/password", json={"password": "Only-Local-Roots-Test-2026"})

        saved = client.put("/api/v1/skills/local/roots", json={"roots": [str(custom_root)]})
        assert saved.status_code == 200
        assert client.get("/api/v1/skills/local/roots").json()["roots"] == [str(custom_root.resolve())]

        scan = client.get("/api/v1/skills/local", params={"path": str(custom_root)})
        assert scan.status_code == 200
        assert scan.json()["items"][0]["suggested_name"] == "my-skill"

        imported = client.post(
            "/api/v1/skills/local/import",
            json={"source_path": str(skill_dir), "exclude_paths": ["big/"]},
        )
        assert imported.status_code == 201
        assert imported.json()["exclude_paths"] == ["big/"]
