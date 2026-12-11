"""Channel-neutral presentation definitions: values are bound, never copied by a designer."""

from __future__ import annotations

import json
import re
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

PALETTE = Literal["auto", "blue", "turquoise", "purple", "green", "orange", "red", "grey"]


def valid_path(value):
    if value and not re.fullmatch(
        r"(?:title|body|data|warnings|run_id|task_name|run_url)(?:\.[A-Za-z0-9_-]+){0,10}", value
    ):
        raise ValueError("数据绑定需使用结果字段路径，如 data.totals.count；不支持表达式或脚本")
    return value


def decode_suggestion(value, encoded=False):
    if encoded:
        try:
            value = json.loads(value) if value is not None else None
        except (ValueError, TypeError):
            return {"invalid_suggestion": True}
    return value if value is None or isinstance(value, dict) else {"invalid_suggestion": True}


class CardModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Metric(CardModel):
    path: str = Field(min_length=1, max_length=300)
    label: str = Field(min_length=1, max_length=80)
    unit: str = Field(default="", max_length=20)
    scope: str = Field(default="", max_length=160)
    tone: Literal["blue", "neutral", "warning", "danger", "success"] = "blue"
    precision: int | None = Field(default=None, ge=0, le=4)
    _path = field_validator("path")(valid_path)


class TableColumn(CardModel):
    key: str = Field(pattern=r"^[A-Za-z0-9_-]{1,80}$")
    label: str = Field(min_length=1, max_length=60)


class Block(CardModel):
    id: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_-]{0,30}$")
    kind: Literal["text", "facts", "table", "bar", "line", "funnel"]
    title: str = Field(default="", max_length=100)
    path: str = Field(min_length=1, max_length=300)
    label_key: str = Field(default="name", pattern=r"^[A-Za-z0-9_-]{1,80}$")
    value_key: str = Field(default="value", pattern=r"^[A-Za-z0-9_-]{1,80}$")
    columns: list[TableColumn] = Field(default_factory=list, max_length=6)
    scope: str = Field(default="", max_length=200)
    unit: str = Field(default="", max_length=20)
    collapsed: bool = False
    limit: int = Field(default=8, ge=1, le=20)
    _path = field_validator("path")(valid_path)

    @model_validator(mode="after")
    def chart_scope(self):
        if self.kind == "funnel" and not self.scope:
            raise ValueError("漏斗图必须说明同一统计口径和阶段包含关系")
        if len({column.key for column in self.columns}) != len(self.columns):
            raise ValueError("表格列的字段不可重复")
        return self


class CardButton(CardModel):
    label: str = Field(default="查看报告与运行详情", min_length=1, max_length=40)
    path: str = "run_url"
    _path = field_validator("path")(valid_path)


class CardSpec(CardModel):
    schema_version: Literal[1] = 1
    theme: PALETTE = "auto"
    title_text: str = Field(default="", max_length=160)
    title_path: str = "title"
    subtitle_path: str = "data.source_time"
    severity_path: str = "data.severity"
    attention_paths: list[str] = Field(default_factory=list, max_length=12)
    columns: Literal[2, 3, 4] = 2
    metrics: list[Metric] = Field(default_factory=list, max_length=12)
    blocks: list[Block] = Field(default_factory=list, max_length=10)
    show_warnings: bool = True
    show_report: bool = False
    report_base_url: str = Field(default="", max_length=2048)
    buttons: list[CardButton] = Field(default_factory=lambda: [CardButton()], max_length=3)
    _paths = field_validator("title_path", "subtitle_path", "severity_path")(valid_path)

    @field_validator("attention_paths")
    @classmethod
    def attention(cls, paths):
        return [valid_path(path) for path in paths]

    @field_validator("report_base_url")
    @classmethod
    def safe_url(cls, value):
        if value:
            parts = urlsplit(value)
            if (
                parts.scheme not in {"http", "https"}
                or not parts.hostname
                or parts.username
                or parts.password
                or parts.query
                or parts.fragment
            ):
                raise ValueError("报告站点需为不含账号密码、查询或片段的 HTTP(S) 地址")
        return value.rstrip("/")

    @model_validator(mode="after")
    def identifiers(self):
        if len({block.id for block in self.blocks}) != len(self.blocks):
            raise ValueError("卡片区块 ID 必须唯一")
        if sum(block.kind in {"bar", "line", "funnel"} for block in self.blocks) > 3:
            raise ValueError("单张卡片最多使用三个图表")
        return self


class TemplateVariable(CardModel):
    name: str = Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")
    kind: Literal["string", "number", "boolean", "object", "array"] = "string"
    required: bool = False
    path: str = Field(default="", max_length=300)
    default: Any = None
    description: str = Field(default="", max_length=200)
    _path = field_validator("path")(valid_path)


class CardTemplateSpec(CardModel):
    schema_version: Literal[1] = 1
    provider: Literal["feishu_cardkit"] = "feishu_cardkit"
    template_id: str = Field(pattern=r"^[A-Za-z0-9_-]{4,128}$")
    template_version_name: str = Field(min_length=1, max_length=64)
    editor_url: str = Field(default="", max_length=2048)
    variables: list[TemplateVariable] = Field(default_factory=list, max_length=50)
    mention_var: str | None = Field(default=None, max_length=80, pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,79}$")

    @field_validator("template_version_name")
    @classmethod
    def check_version_name(cls, value):
        trimmed = value.strip()
        if not trimmed or any(ch in trimmed for ch in ("\n", "\r", "\x00")):
            raise ValueError("请填写明确的 CardKit 模板版本号，不能留空")
        return trimmed

    @field_validator("editor_url")
    @classmethod
    def safe_editor_url(cls, value):
        if value:
            parts = urlsplit(value)
            if (
                parts.scheme not in {"http", "https"}
                or not parts.hostname
                or parts.username
                or parts.password
            ):
                raise ValueError("官方编辑链接需为不含账号密码的 HTTP(S) 地址")
        return value.strip()

    @model_validator(mode="after")
    def unique_vars(self):
        if len({v.name for v in self.variables}) != len(self.variables):
            raise ValueError("CardKit 模板变量名不能重复")
        if self.mention_var and any(
            v.name == self.mention_var and v.kind != "string" for v in self.variables
        ):
            raise ValueError("关注提醒变量必须为 string/Markdown 文本")
        return self
