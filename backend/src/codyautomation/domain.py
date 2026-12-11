from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from croniter import croniter
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    field_validator,
    model_validator,
)

from .card_models import CardSpec


class Problem(Exception):
    def __init__(self, code: str, message: str, status: int = 422):
        self.code, self.message, self.status = code, message, status
        super().__init__(message)


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Parameter(Model):
    type: Literal["string", "number", "integer", "boolean", "object"] = "string"
    label: str = ""
    description: str = ""
    default: Any = None
    required: bool = False
    min: float | None = None
    max: float | None = None
    choices: list[Any] = Field(default_factory=list)


class SkillManifest(Model):
    schema_version: Literal[1] = 1
    name: str = Field(pattern=r"^[a-z][a-z0-9-]{1,63}$")
    display_name: str = Field(min_length=1, max_length=80)
    description: str = Field(default="", max_length=1000)
    # Retained for already published packages; the task chooses the execution backend.
    executor: Literal["cody"] = "cody"
    input_schema: dict[str, Parameter] = Field(default_factory=dict)
    defaults: dict[str, Any] = Field(default_factory=dict)
    presentation: CardSpec | None = None
    allowed_tools: list[
        Literal[
            "read_file",
            "list_directory",
            "glob",
            "grep",
            "exec_command",
            "read_skill",
            "list_skills",
            "webfetch",
            "mcp_call",
            "mcp_list_tools",
        ]
    ] = Field(default_factory=list)

    @model_validator(mode="after")
    def entry(self):
        if self.name.endswith("-") or "--" in self.name:
            raise ValueError("Skill 名称不能以连字符结尾或包含连续连字符")
        return self


class SkillPublish(Model):
    manifest: SkillManifest
    instructions: str = Field(min_length=1, max_length=65536)
    files: dict[str, str] = Field(default_factory=dict)


class Ref(Model):
    id: str
    revision: int | None = None


class Trigger(Model):
    kind: Literal["manual", "interval", "cron", "webhook"] = "manual"
    interval_seconds: int = Field(default=3600, ge=60, le=31536000)
    cron: str = "0 9 * * *"
    timezone: str = "Asia/Shanghai"

    @model_validator(mode="after")
    def schedule(self):
        try:
            ZoneInfo(self.timezone)
        except ZoneInfoNotFoundError as e:
            raise ValueError("未知时区") from e
        if self.kind == "cron" and (len(self.cron.split()) != 5 or not croniter.is_valid(self.cron)):
            raise ValueError("Cron 需为有效的五字段表达式")
        return self


class Watcher(Model):
    open_id: str = Field(pattern=r"^ou_[A-Za-z0-9_-]{1,100}$")
    name: str = Field(min_length=1, max_length=200)
    app_id: str | None = Field(default=None, max_length=120)


ConditionOp = Literal[
    "eq",
    "ne",
    "gt",
    "gte",
    "lt",
    "lte",
    "contains",
    "exists",
    "not_exists",
    "increased",
    "decreased",
    "changed",
    "new_items",
]
DELTA_OPS = {"increased", "decreased", "changed", "new_items"}


class StructuredCondition(Model):
    path: str = Field(max_length=300, pattern=r"^data(?:\.[\w-]+){1,12}$")
    op: ConditionOp = "gt"
    value: StrictBool | StrictInt | StrictFloat | StrictStr | None = 0

    @model_validator(mode="after")
    def bounded(self):
        if isinstance(self.value, str) and len(self.value) > 2000:
            raise ValueError("条件值不得超过 2000 字符")
        if self.op in {"gt", "gte", "lt", "lte"} and type(self.value) not in {int, float}:
            raise ValueError("大小比较需要数值")
        if self.op in DELTA_OPS:
            self.value = None
        return self


class WatchRule(Model):
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    name: str = Field(min_length=1, max_length=80)
    enabled: bool = True
    kind: Literal["run_status", "structured", "skill_event", "semantic"] = "structured"
    nl_prompt: str = Field(default="", max_length=2000)
    explanation: str = Field(default="", max_length=1000)
    run_statuses: list[Literal["failed", "timeout", "cancelled"]] = Field(
        default_factory=lambda: ["failed", "timeout"], max_length=3
    )
    match: Literal["all", "any"] = "all"
    conditions: list[StructuredCondition] = Field(default_factory=list, max_length=8)
    event_types: list[str] = Field(default_factory=list, max_length=20)
    semantic_criteria: str = Field(default="", max_length=2000)
    watcher_mode: Literal["inherit", "override"] = "inherit"
    watchers: list[Watcher] = Field(default_factory=list, max_length=20)
    dedup_key_path: str | None = Field(default=None, max_length=300, pattern=r"^data(?:\.[\w-]+){1,12}$")
    cooldown_minutes: int = Field(default=60, ge=0, le=10080)

    @model_validator(mode="after")
    def validate_kind_fields(self):
        if self.kind == "run_status" and not self.run_statuses:
            raise ValueError("运行异常规则至少选择一个运行状态")
        if self.kind == "structured" and not self.conditions:
            raise ValueError("结构化规则至少配置一条判断条件")
        if self.kind == "skill_event" and (
            not self.event_types or any(not t.strip() or len(t) > 200 for t in self.event_types)
        ):
            raise ValueError("Skill 事件规则至少指定一种有效事件类型")
        if self.kind == "semantic" and not (self.semantic_criteria.strip() or self.nl_prompt.strip()):
            raise ValueError("语义理解规则需填写白话判定描述")
        if self.watcher_mode == "override" and not self.watchers:
            raise ValueError("单独指定关注人时至少选择一位成员")
        return self


class WatchPolicy(Model):
    on_uncertain: Literal["record_only", "mention_watchers"] = "record_only"
    default_cooldown_minutes: int = Field(default=60, ge=0, le=10080)


class MentionPerson(Model):
    open_id: str = Field(pattern=r"^ou_[A-Za-z0-9_-]{1,100}$")
    name: str = Field(min_length=1, max_length=200)


class MentionCondition(Model):
    path: str = Field(max_length=300, pattern=r"^data(?:\.[\w-]+){1,12}$")
    op: Literal["eq", "ne", "gt", "gte", "lt", "lte", "contains", "exists", "not_exists"] = "gt"
    value: StrictBool | StrictInt | StrictFloat | StrictStr | None = 0

    @model_validator(mode="after")
    def bounded(self):
        if isinstance(self.value, str) and len(self.value) > 2000:
            raise ValueError("条件值不得超过 2000 字符")
        if self.op in {"gt", "gte", "lt", "lte"} and type(self.value) not in {int, float}:
            raise ValueError("大小比较需要数值")
        return self


class MentionRule(Model):
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    name: str = Field(min_length=1, max_length=80)
    enabled: bool = True
    match: Literal["all", "any"] = "all"
    conditions: list[MentionCondition] = Field(min_length=1, max_length=8)
    people: list[MentionPerson] = Field(min_length=1, max_length=20)


class Action(Model):
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]{0,63}$")
    kind: Literal["artifact", "feishu_app", "feishu_webhook", "http"]
    target_id: str | None = None
    target_revision: int | None = None
    when: Literal["always", "on_event"] = "always"
    event_types: list[str] = Field(default_factory=list)
    template: str = Field(default="{{title}}\n\n{{body}}", max_length=32768)
    card_mode: Literal["auto", "design", "template", "text"] = "auto"
    card_design_ref: Ref | None = None
    card_template_ref: Ref | None = None
    mention_rules: list[MentionRule] = Field(default_factory=list, max_length=8)
    delivery_mode: Literal["always_mention_on_hit", "only_on_hit"] = "always_mention_on_hit"
    watchers: list[Watcher] = Field(default_factory=list, max_length=20)
    watch_rules: list[WatchRule] = Field(default_factory=list, max_length=12)
    watch_policy: WatchPolicy = Field(default_factory=WatchPolicy)

    @model_validator(mode="before")
    @classmethod
    def migrate_mentions(cls, raw):
        if not isinstance(raw, dict) or not raw.get("mention_rules") or raw.get("watch_rules"):
            return raw
        value = dict(raw)
        rules, people = [], {}
        for original in raw["mention_rules"]:
            item = MentionRule.model_validate(original).model_dump()
            rules.append(
                {
                    "id": item["id"],
                    "name": item["name"],
                    "enabled": item["enabled"],
                    "kind": "structured",
                    "match": item["match"],
                    "conditions": item["conditions"],
                    "watcher_mode": "override",
                    "watchers": item["people"],
                    "cooldown_minutes": 0,
                    "explanation": "由旧版条件提醒转换，保留原关注人和每次命中提醒行为",
                }
            )
            people.update({p["open_id"]: p for p in item["people"]})
        value["watch_rules"], value["watchers"] = rules, list(people.values())
        return value

    @model_validator(mode="after")
    def target(self):
        if self.watch_rules:
            if self.kind != "feishu_app":
                raise ValueError("关注与提醒仅支持飞书应用通知目标")
            if len({r.id for r in self.watch_rules}) != len(self.watch_rules):
                raise ValueError("关注规则 ID 需要唯一")
            if any(r.enabled and r.watcher_mode == "inherit" for r in self.watch_rules) and not self.watchers:
                raise ValueError("请先选择任务默认关注人")
            people = [*self.watchers, *(p for r in self.watch_rules for p in r.watchers)]
            if len({p.open_id for p in people}) > 20:
                raise ValueError("同一通知最多选择 20 位关注人")
        if self.mention_rules:
            if self.kind != "feishu_app":
                raise ValueError("条件 @ 需使用可读取群成员的飞书应用通知目标")
            if self.card_mode == "template":
                raise ValueError("条件 @ 请使用自动卡片、自定义样式或文本卡片；官方模板需单独配置提及变量")
            if len({r.id for r in self.mention_rules}) != len(self.mention_rules):
                raise ValueError("提醒规则 ID 需要唯一")
            if len({p.open_id for r in self.mention_rules for p in r.people}) > 20:
                raise ValueError("同一通知最多选择 20 位关注人")
        if self.kind != "artifact" and not self.target_id:
            raise ValueError("外部动作需要选择发送目标")
        if self.card_mode == "design" and not self.card_design_ref:
            raise ValueError("请选择固定卡片样式")
        if self.card_mode == "template" and not self.card_template_ref:
            raise ValueError("请选择固定 CardKit 官方模板")
        variables = re.findall(r"\{\{(.*?)\}\}", self.template)
        if any(v not in {"title", "body", "run_id", "source_time"} for v in variables):
            raise ValueError("模板仅支持 title、body、run_id、source_time")
        return self


class TaskDefinition(Model):
    name: str = Field(min_length=1, max_length=120)
    skill_name: str
    skill_version: str = "latest"
    executor: Literal["cody", "codex", "gemini", "trae", "custom"] = "cody"
    codex_sandbox: Literal["read-only", "workspace-write", "danger-full-access"] = "read-only"
    task_prompt: str = Field(
        default="请按该 Skill 完成本次任务，并给出有依据的结果。", min_length=1, max_length=16384
    )
    inputs: dict[str, Any] = Field(default_factory=dict)
    model_ref: Ref | None = None
    engine_ref: Ref | None = None
    environment_ref: Ref | None = None
    trigger: Trigger = Field(default_factory=Trigger)
    actions: list[Action] = Field(default_factory=lambda: [Action(id="report", kind="artifact")])
    timeout_seconds: int = Field(default=120, ge=1, le=3600)
    enabled: bool = False

    @field_validator("actions")
    @classmethod
    def unique_actions(cls, values):
        if len(values) > 20 or len({v.id for v in values}) != len(values):
            raise ValueError("动作 ID 需要唯一，最多 20 个动作")
        return values


class TaskUpdate(TaskDefinition):
    expected_revision: int = Field(ge=1)


class RunRequest(Model):
    mode: Literal["preview", "execute"] = "preview"
    event: dict[str, Any] = Field(default_factory=dict)


class Event(Model):
    id: str = Field(min_length=1, max_length=200)
    type: str = Field(min_length=1, max_length=120)
    payload: dict[str, Any] = Field(default_factory=dict)


class SkillResult(Model):
    schema_version: Literal[1] = 1
    title: str = Field(min_length=1, max_length=300)
    body: str = ""
    data: dict[str, Any] = Field(default_factory=dict)
    events: list[Event] = Field(default_factory=list, max_length=100)
    state: dict[str, Any] | None = None
    warnings: list[str] = Field(default_factory=list, max_length=100)
    presentation: dict[str, Any] | None = None

    @model_validator(mode="after")
    def bounded(self):
        if len(self.body.encode()) > 128 * 1024 or len(self.model_dump_json().encode()) > 200 * 1024:
            raise ValueError("结果超过大小上限")
        if len({e.id for e in self.events}) != len(self.events):
            raise ValueError("同批事件 ID 不得重复")
        return self


class ConnectionInput(Model):
    name: str = Field(min_length=1, max_length=120)
    kind: Literal["environment", "engine", "model", "feishu_app", "feishu_bot", "feishu_webhook", "http"]
    config: dict[str, Any]
    expected_revision: int | None = None


def validate_inputs(manifest: SkillManifest, inputs: dict) -> dict:
    values = {k: p.default for k, p in manifest.input_schema.items() if p.default is not None}
    values.update(manifest.defaults)
    if set(inputs) - set(manifest.input_schema):
        raise Problem("INVALID_INPUT", "参数包含 Skill 未声明的字段")
    values.update(inputs)
    types = {"string": str, "number": (int, float), "integer": int, "boolean": bool, "object": dict}
    for key, field in manifest.input_schema.items():
        v = values.get(key)
        if v is None:
            if field.required:
                raise Problem("INVALID_INPUT", f"请填写 {field.label or key}")
            continue
        if not isinstance(v, types[field.type]) or (
            isinstance(v, bool) and field.type in {"number", "integer"}
        ):
            raise Problem("INVALID_INPUT", f"{field.label or key} 的类型不正确")
        if field.type in {"number", "integer"}:
            if (field.min is not None and v < field.min) or (field.max is not None and v > field.max):
                raise Problem("INVALID_INPUT", f"{field.label or key} 超出允许范围")
        if field.choices and v not in field.choices:
            raise Problem("INVALID_INPUT", f"{field.label or key} 不在允许选项内")
    json.dumps(values, allow_nan=False)
    return values


def next_due(trigger: dict, after_ms: int, anchor_ms: int | None = None) -> int | None:
    if trigger["kind"] == "interval":
        step = trigger["interval_seconds"] * 1000
        anchor = anchor_ms if anchor_ms is not None else after_ms
        return anchor + max(1, (after_ms - anchor) // step + 1) * step
    if trigger["kind"] == "cron":
        dt = datetime.fromtimestamp(after_ms / 1000, ZoneInfo(trigger["timezone"]))
        return int(croniter(trigger["cron"], dt).get_next(datetime).timestamp() * 1000)
    return None


def iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat().replace("+00:00", "Z")
