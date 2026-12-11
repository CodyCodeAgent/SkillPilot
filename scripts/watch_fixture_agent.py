"""Synthetic stdio adapter copied into the 8784 fixture, never a real provider."""

import json
import os
import sys
import time
from pathlib import Path

root = Path(__file__).parent
envelope = json.load(sys.stdin)
purpose = envelope.get("purpose")
context = envelope["context"]


def emit(result):
    print(
        json.dumps(
            {
                "type": "automation.result",
                "result": {
                    "skill_result": result,
                    "execution": {"tools": [], "tools_streamed": True, "usage": {}},
                },
            }
        ),
        flush=True,
    )


if purpose in {"watch_compile", "watch_semantic"}:
    request = context["watch_request"]
    environment = envelope["environment"]
    assert environment["allowed_tools"] == [] and environment["max_tool_calls"] == 0
    assert environment["mcp_servers"] == [] and context["mode"] == "preview"
    text = json.dumps(request, ensure_ascii=False)
    assert len(text.encode()) <= 16384
    assert '"open_id":' not in text and '"app_id":' not in text
    with (root / "watch-calls.jsonl").open("a") as log:
        log.write(
            json.dumps(
                {
                    "purpose": purpose,
                    "bytes": len(text.encode()),
                    "tools": [],
                    "max_tool_calls": 0,
                    "mcp_servers": [],
                    "pid": os.getpid(),
                }
            )
            + "\n"
        )
    if purpose == "watch_compile":
        prompt = request["nl_prompt"]
        if "取消测试" in prompt:
            time.sleep(30)
        candidate = {
            "id": "fixture_rule",
            "name": "指标变化关注",
            "kind": "structured",
            "explanation": "当需要关注的记录数量大于 0 时提醒；缺少该字段时标记无法判断。",
            "conditions": [{"path": "data.attention", "op": "gt", "value": 0}],
        }
        if "新增" in prompt:
            candidate.update(
                conditions=[{"path": "data.pending_items", "op": "new_items"}],
                dedup_key_path="data.pending_items",
                explanation="将本次事项与上一次正式成功结果比对，仅有新增事项时提醒。",
            )
        elif "增加" in prompt:
            candidate.update(
                conditions=[{"path": "data.attention", "op": "increased"}],
                explanation="需要关注的记录数量比上一次正式成功结果增加时提醒。",
            )
        elif "失败" in prompt:
            candidate.update(
                kind="run_status",
                conditions=[],
                run_statuses=["failed", "timeout"],
                explanation="运行失败或超时才提醒，手动取消默认不提醒。",
            )
        elif "事件" in prompt:
            candidate.update(
                kind="skill_event",
                conditions=[],
                event_types=["regression_detected"],
                explanation="Skill 输出 regression_detected 事件时提醒。",
            )
        elif "语义" in prompt or "重大" in prompt:
            candidate.update(
                kind="semantic",
                conditions=[],
                semantic_criteria=prompt,
                explanation="结合正文判断是否存在值得关注的重大变化；无法判断时标黄。",
            )
        time.sleep(0.5)
        emit({"title": "隔离规则编译", "data": {"rule": candidate}})
    else:
        criteria = request["criteria"]
        if "超时测试" in criteria:
            time.sleep(30)
        data = {"verdict": "triggered", "reason": "合成正文包含重大变化", "evidence": []}
        if "非法测试" in criteria:
            data = {"verdict": "invalid-json-contract"}
        emit({"title": "隔离语义判定", "data": data})
elif purpose == "card_refinement":
    request = context["design_request"]
    spec = request["current_spec"]
    spec["theme"] = "blue" if "蓝" in request["instruction"] else "purple"
    if "三列" in request["instruction"]:
        spec["columns"] = 3
    time.sleep(0.5)
    emit({"title": "隔离卡片调整", "body": "已调整主题与布局", "presentation": spec})
else:
    assert (Path(envelope["skill_path"]) / "SKILL.md").is_file()
    event = context.get("event", {})
    if event.get("fixture_mode") == "failed":
        print(
            json.dumps(
                {
                    "type": "automation.result",
                    "result": {"error": {"code": "FIXTURE_FAILURE", "message": "合成执行异常"}},
                }
            ),
            flush=True,
        )
        raise SystemExit(0)
    if event.get("fixture_mode") in {"slow", "timeout"}:
        time.sleep(30)
    result = json.loads((root / "sample.json").read_text())
    result["data"].update(event.get("fixture_data", {}))
    if event.get("fixture_events"):
        result["events"] = event["fixture_events"]
    print(
        json.dumps(
            {
                "type": "automation.progress",
                "event_type": "agent.tool",
                "payload": {
                    "tool": "fixture.read_file",
                    "status": "completed",
                    "message": "读取隔离样例",
                    "result_excerpt": "读取了合成记录",
                },
            }
        ),
        flush=True,
    )
    time.sleep(0.5)
    emit(result)
