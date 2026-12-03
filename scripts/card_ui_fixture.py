"""Isolated card designer: local Agent program + synthetic Feishu, no external calls."""

import json
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import uvicorn
from codyautomation.api import CardSave, create_app
from codyautomation.card_models import CardSpec
from codyautomation.config import Settings
from codyautomation.domain import ConnectionInput, RunRequest, SkillManifest, SkillPublish, TaskDefinition

root = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(root / "tests"))
from test_feishu import lark_cli  # noqa: E402

directory = root / ".runtime/card-ui"
directory.mkdir(exist_ok=True)
lark = lark_cli.__wrapped__(directory)
previous_qr = root / ".runtime/feishu-ui/test-qr.png"
if previous_qr.exists():
    (directory / "test-qr.png").write_bytes(previous_qr.read_bytes())
agent = directory / "card agent"
agent.write_text(
    "#!"
    + sys.executable
    + "\n"
    + r"""
import json,os,sys
from pathlib import Path
envelope=json.load(sys.stdin)
if envelope.get('purpose')=='card_refinement':
    import time
    design=envelope['context']['design_request']
    spec=design['current_spec'];instruction=design['instruction']
    if '等待取消' in instruction:
        import subprocess
        child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(100)'])
        Path(__file__).with_name('design-child.pid').write_text(str(child.pid));time.sleep(100)
    time.sleep(.8)
    spec['theme']='purple' if '紫色' in instruction else 'blue'
    if '三列' in instruction: spec['columns']=3
    if '超时' in instruction:
        spec['metrics'].sort(key=lambda item: 0 if ('超时' in item['label'] or '失败' in item['label']) else 1)
    if '折叠' in instruction:
        for block in spec['blocks']: block['collapsed']=True
    if '缺失字段' in instruction: spec['metrics'].append({'path':'data.missing_money','label':'未提供金额'})
    print(json.dumps({'type':'automation.result','result':{'skill_result':{'title':'卡片设计','body':'已按描述调整标题主题、指标顺序与内容折叠，数值继续绑定已有结果。','presentation':spec},'execution':{'adapter':'isolated-design-cli','tools':[],'usage':{'input_tokens':120,'output_tokens':80}}}}),flush=True)
    raise SystemExit()
skill=Path(envelope['skill_path'])/'SKILL.md'
assert skill.is_file()
source=Path(os.environ['CARD_DATASET'])
result=json.loads(source.read_text())
print(json.dumps({'type':'automation.progress','event_type':'agent.tool','payload':{'tool':'fixture.read_dataset','arguments':{'path':str(source)},'status':'completed','result_excerpt':'实际读取本机隔离测试数据'}}),flush=True)
print(json.dumps({'type':'automation.result','result':{'skill_result':result,'execution':{'tools':[],'tools_streamed':True,'usage':{}}}}),flush=True)
"""
)
agent.chmod(0o700)
app = create_app(
    Settings(data_dir=directory / "data", key_path=directory / "key", lark_binary=str(lark)),
    static_dir=root / "frontend/dist",
)
old_lifespan = app.router.lifespan_context


@asynccontextmanager
async def lifespan(app):
    async with old_lifespan(app):
        runtime = app.state.runtime
        if not await runtime.cards.list():
            health_presentation = {
                "theme": "blue",
                "metrics": [
                    {"path": "data.hosts", "label": "巡检节点", "unit": "个", "scope": "本次巡检"},
                    {
                        "path": "data.alert_count",
                        "label": "需关注项",
                        "unit": "项",
                        "tone": "warning",
                        "scope": "未关闭告警",
                    },
                ],
                "blocks": [
                    {
                        "id": "trend",
                        "kind": "line",
                        "title": "同一节点 CPU 趋势",
                        "path": "data.history",
                        "label_key": "time",
                        "value_key": "value",
                        "unit": "%",
                        "scope": "同一节点、等间隔采样",
                    },
                    {
                        "id": "alerts",
                        "kind": "table",
                        "title": "告警明细",
                        "path": "data.alerts",
                        "columns": [{"key": "name", "label": "节点"}, {"key": "message", "label": "现象"}],
                    },
                ],
            }
            await runtime.catalog.publish(
                SkillPublish(
                    manifest=SkillManifest(
                        name="health-digest",
                        display_name="研发巡检日报",
                        description="按 Skill 汇总巡检数据与历史趋势。",
                        presentation=CardSpec.model_validate(health_presentation),
                    ),
                    instructions="先读取工作区提供的巡检数据。仅按实际数据汇总，历史指标同口径展示，不修改资源或自行发送通知。",
                )
            )
            cases = [
                (
                    "health-digest",
                    "研发巡检日报",
                    {
                        "title": "研发巡检 · 2 项需关注",
                        "body": "本次巡检发现两个需关注项，详见结构化记录。",
                        "data": {
                            "severity": "warning",
                            "source_time": "2026-12-04T01:00:00+08:00",
                            "hosts": 12,
                            "alert_count": 2,
                            "history": [
                                {"time": "00:00", "value": 23},
                                {"time": "00:15", "value": 31},
                                {"time": "00:30", "value": 28},
                                {"time": "00:45", "value": 46},
                            ],
                            "alerts": [
                                {"name": "node-a", "message": "CPU 突升"},
                                {"name": "node-b", "message": "慢查询待核对"},
                            ],
                        },
                        "warnings": [],
                    },
                ),
                (
                    "pre-review-monitor",
                    "预审监控简报",
                    {
                        "title": "AI 预审监控：1 轮超时，1 轮技术失败",
                        "body": "统计按送审轮次，不能等同于项目数。\n\n| 指标 | 数量 |\n|---|---|\n| 送审 | 19 |\n| 有效业务结论 | 17 |",
                        "data": {
                            "source_time": "2026-12-04T01:00:00+08:00",
                            "read_time": "2026-12-04T01:02:00+08:00",
                            "window_hours": 24,
                            "snapshot_age_seconds": 120,
                            "fresh": True,
                            "degraded": False,
                            "totals": {
                                "submitted_rounds": 19,
                                "result_ready": 17,
                                "technical_failed": 1,
                                "overdue": 1,
                                "in_flight": 1,
                                "open_incidents": 3,
                            },
                        },
                        "warnings": ["源未提供事件明细、失败原因与独立送达回执。"],
                    },
                ),
            ]
            engine = await runtime.vault.save(
                ConnectionInput(
                    name="隔离 Agent", kind="engine", config={"backend": "custom", "binary": str(agent)}
                )
            )
            for skill, name, dataset in cases:
                workspace = directory / skill
                workspace.mkdir(exist_ok=True)
                file = workspace / "dataset.json"
                file.write_text(json.dumps(dataset, ensure_ascii=False))
                environment = await runtime.vault.save(
                    ConnectionInput(
                        name=name + "工作区",
                        kind="environment",
                        config={"workdir": str(workspace), "env": {"CARD_DATASET": str(file)}},
                    )
                )
                task = await runtime.tasks.save(
                    TaskDefinition(
                        name=name + "（隔离联调）",
                        skill_name=skill,
                        engine_ref={"id": engine["id"]},
                        environment_ref={"id": environment["id"]},
                    )
                )
                admitted = await runtime.tasks.admit(task["id"], RunRequest(), "fixture-" + skill)
                # Background workers may already claim this task.
                for _ in range(100):
                    import asyncio

                    detail = await runtime.tasks.get_run(admitted["run_id"])
                    if detail["status"] == "completed":
                        break
                    await asyncio.sleep(0.05)
                else:
                    raise RuntimeError("卡片样例 Agent 未完成")
                proposed = await runtime.cards.suggest(skill, admitted["run_id"])
                proposed["spec"]["report_base_url"] = "http://127.0.0.1:8775"
                await runtime.cards.save(
                    CardSave(
                        skill_name=skill,
                        name=name + " · 指标与详情",
                        source_run_id=admitted["run_id"],
                        spec=CardSpec.model_validate(proposed["spec"]),
                        set_default=True,
                    )
                )
            await runtime.feishu.target("oc_test_group")
        yield


app.router.lifespan_context = lifespan
if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8775, access_log=False)
