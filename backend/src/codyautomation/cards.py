"""Bound presentation, deterministic auto layout and native Feishu JSON 2.0 compilation."""

from __future__ import annotations

import html
import json
import math
import re
from datetime import datetime
from urllib.parse import quote, urlsplit

from pydantic import ValidationError

from .card_models import Block, CardSpec, CardTemplateSpec, Metric, TableColumn, TemplateVariable
from .domain import Problem, SkillResult
from .store import audit, dump, new_id, now_ms

MISSING = object()
PRIVATE_KEY = re.compile(r"password|secret|token|authorization|api_key|webhook", re.I)


def lookup(root, path):
    value = root
    for key in path.split("."):
        if isinstance(value, dict) and key in value:
            value = value[key]
        elif isinstance(value, list) and key.isdigit() and int(key) < len(value):
            value = value[int(key)]
        else:
            return MISSING
    return value


def field_list(root):
    fields = []

    def visit(value, path, depth=0):
        if depth > 6 or len(fields) >= 200 or len(path) > 300:
            return
        kind = (
            "object"
            if isinstance(value, dict)
            else "array"
            if isinstance(value, list)
            else "boolean"
            if isinstance(value, bool)
            else "number"
            if isinstance(value, (float, int))
            else "null"
            if value is None
            else "string"
        )
        fields.append(
            {"path": path, "type": kind, "example": "" if kind in {"object", "array"} else str(value)[:100]}
        )
        if isinstance(value, dict):
            for key, child in value.items():
                if re.fullmatch(r"[A-Za-z0-9_-]+", key) and not PRIVATE_KEY.search(key):
                    visit(child, path + "." + key, depth + 1)

    for key in ("title", "body", "data", "warnings", "run_id", "task_name", "run_url"):
        if key in root:
            visit(root[key], key)
    return fields


def markdown_table(text):
    lines = text.splitlines()
    for index in range(len(lines) - 1):
        headers = [cell.strip() for cell in lines[index].strip().strip("|").split("|")]
        separator = lines[index + 1].strip().strip("|").split("|")
        if (
            len(headers) < 2
            or len(headers) != len(separator)
            or not all(re.fullmatch(r"\s*:?-{3,}:?\s*", cell) for cell in separator)
        ):
            continue
        rows = []
        for line in lines[index + 2 :]:
            if not line.strip() or "|" not in line:
                break
            cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
            if len(cells) == len(headers):
                rows.append({"c" + str(i): cell for i, cell in enumerate(cells[:6])})
        return [{"key": "c" + str(i), "label": cell[:60]} for i, cell in enumerate(headers[:6])], rows
    return None


def auto_spec(result, manifest=None):
    """Skill or Agent hints take priority; inference never invents chart data or units."""
    manifest = manifest or {}
    notes = []
    for source, hint in (("agent", result.get("presentation")), ("skill", manifest.get("presentation"))):
        if hint:
            try:
                return CardSpec.model_validate(hint), source, notes
            except (ValidationError, TypeError):
                notes.append("展示建议不符合协议，已按实际结果字段生成基础布局。")
    spec = CardSpec()
    fields = field_list(result)
    spec.metrics = [
        Metric(path=item["path"], label=item["path"].removeprefix("data.").replace("_", " · ")[:80])
        for item in fields
        if item["type"] == "number" and item["path"].startswith("data.")
    ][:6]
    for item in fields:
        if item["type"] != "array" or not item["path"].startswith("data."):
            continue
        rows = lookup(result, item["path"])
        if not rows or not isinstance(rows[0], dict):
            continue
        keys = [
            key
            for key in rows[0]
            if re.fullmatch(r"[A-Za-z0-9_-]{1,80}", key) and not PRIVATE_KEY.search(key)
        ][:6]
        if keys:
            spec.blocks.append(
                Block(
                    id="data_" + str(len(spec.blocks)),
                    kind="table",
                    title=item["path"].removeprefix("data.").replace("_", " ")[:100],
                    path=item["path"],
                    columns=[TableColumn(key=key, label=key[:60]) for key in keys],
                )
            )
        if len(spec.blocks) >= 3:
            break
    if not spec.blocks:
        if markdown_table(result.get("body", "")):
            spec.blocks.append(Block(id="report_table", kind="table", title="结果明细", path="body"))
        else:
            spec.blocks.append(Block(id="summary", kind="text", title="结果摘要", path="body"))
    return spec, "automatic", notes


def printable(value, limit=500):
    if value is MISSING or value is None:
        return "未提供"
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, (dict, list)):
        return dump(value)[:limit]
    return str(value)[:limit]


def valid_url(value):
    if not isinstance(value, str):
        return False
    try:
        parts = urlsplit(value)
        return (
            parts.scheme in {"http", "https"}
            and bool(parts.hostname)
            and not parts.username
            and not parts.password
        )
    except ValueError:
        return False


def display_time(value):
    """Only format explicit ISO dates; preserve the source timezone and precision."""
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)?", value):
        return value
    try:
        stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
        text = stamp.strftime("%Y-%m-%d %H:%M:%S")
        if stamp.microsecond:
            text += "." + f"{stamp.microsecond:06d}".rstrip("0")
        offset = stamp.strftime("%z")
        return text + (f"（UTC{offset[:3]}:{offset[3:]}）" if offset else "")
    except ValueError:
        return value


def resolve(spec, root):
    spec = CardSpec.model_validate(spec) if isinstance(spec, dict) else spec
    missing, notices = [], []

    def read(path):
        value = lookup(root, path)
        if value is MISSING or value is None:
            if path not in missing:
                missing.append(path)
        return value

    severity = lookup(root, spec.severity_path) if spec.severity_path else MISSING
    severity = {
        "red": "danger",
        "error": "danger",
        "critical": "danger",
        "yellow": "warning",
        "warn": "warning",
        "green": "success",
    }.get(str(severity), severity)
    if not isinstance(severity, str) or severity not in {"info", "success", "warning", "danger", "neutral"}:
        severity = (
            "warning"
            if root.get("warnings")
            or any(
                isinstance(value := lookup(root, path), (int, float)) and value > 0
                for path in spec.attention_paths
            )
            else "info"
        )
    theme = (
        {"warning": "orange", "danger": "red", "success": "green"}.get(severity, "blue")
        if spec.theme == "auto"
        else spec.theme
    )
    view = {
        "title": spec.title_text or printable(lookup(root, spec.title_path), 160),
        "subtitle": printable(display_time(lookup(root, spec.subtitle_path)), 160)
        if spec.subtitle_path and lookup(root, spec.subtitle_path) not in (MISSING, None)
        else "",
        "theme": theme,
        "severity": severity,
        "columns": spec.columns,
        "metrics": [],
        "blocks": [],
        "warnings": list(root.get("warnings", []))[:5] if spec.show_warnings else [],
        "buttons": [],
        "task_name": root.get("task_name", ""),
        "run_id": root.get("run_id", ""),
        "status": root.get("status", ""),
    }
    for item in spec.metrics:
        value = read(item.path)
        if isinstance(value, (dict, list)):
            notices.append(item.label + " 不是单值，未作为指标展示。")
            value = MISSING
        text = printable(value, 60)
        if item.precision is not None and isinstance(value, (int, float)) and not isinstance(value, bool):
            text = f"{value:.{item.precision}f}"
        view["metrics"].append(
            {**item.model_dump(), "value": text, "missing": value is MISSING or value is None}
        )
    for block in spec.blocks:
        value = read(block.path)
        resolved = {**block.model_dump(), "missing": value is MISSING or value is None}
        if resolved["missing"]:
            resolved["notice"] = "本次未提供该区块的数据。"
        elif block.kind == "text":
            text = printable(value, 900)
            # Summaries keep prose; tables are rendered through dedicated native blocks.
            if re.search(r"(?m)^\s*\|", text):
                text = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("|"))
                notices.append("正文表格未加入摘要；可使用表格区块展示明细。")
            resolved["text"] = text
        elif block.kind == "facts":
            if isinstance(value, dict):
                columns = (
                    block.columns
                    or [
                        TableColumn(key=k, label=k[:60])
                        for k, v in value.items()
                        if re.fullmatch(r"[A-Za-z0-9_-]{1,80}", k)
                        and not PRIVATE_KEY.search(k)
                        and not isinstance(v, (dict, list))
                    ][: block.limit]
                )
                resolved["facts"] = [
                    {"label": col.label, "value": printable(value.get(col.key, MISSING), 100)}
                    for col in columns[: block.limit]
                ]
            else:
                resolved["notice"] = "分组需要对象数据。"
        elif block.kind == "table":
            parsed = markdown_table(value) if isinstance(value, str) else None
            if parsed:
                resolved["columns"], resolved["rows"] = parsed[0], parsed[1][: min(block.limit, 10)]
            elif isinstance(value, list) and all(isinstance(row, dict) for row in value):
                columns = (
                    block.columns
                    or [
                        TableColumn(key=key, label=key[:60])
                        for key in (value[0] if value else {})
                        if re.fullmatch(r"[A-Za-z0-9_-]{1,80}", key) and not PRIVATE_KEY.search(key)
                    ][:6]
                )
                resolved["columns"] = [col.model_dump() for col in columns]
                resolved["rows"] = [
                    {col.key: printable(row.get(col.key, MISSING), 80) for col in columns}
                    for row in value[: min(block.limit, 10)]
                ]
            else:
                resolved["notice"] = "表格需要结构化对象数组。"
            if "notice" not in resolved and (not resolved.get("columns") or not resolved.get("rows")):
                resolved["notice"] = "本次没有可展示的表格行。"
        else:
            if block.unit:
                resolved["scope"] = (block.scope + " · " if block.scope else "") + "单位：" + block.unit
            rows = value if isinstance(value, list) else []
            valid = bool(rows) and all(
                isinstance(row, dict)
                and isinstance(row.get(block.value_key), (int, float))
                and not isinstance(row.get(block.value_key), bool)
                and math.isfinite(row[block.value_key])
                and isinstance(row.get(block.label_key), (str, int, float))
                for row in rows
            )
            if valid and block.kind == "funnel":
                values = [row[block.value_key] for row in rows]
                valid = (
                    bool(block.scope)
                    and all(v >= 0 for v in values)
                    and values == sorted(values, reverse=True)
                )
            if not valid:
                resolved["notice"] = "数据不满足图表要求，未绘制；漏斗还需同口径、非负且逐阶段不增加的数据。"
            else:
                resolved["points"] = [
                    {"label": str(row[block.label_key])[:80], "value": row[block.value_key]}
                    for row in rows[: block.limit]
                ]
        if resolved.get("notice"):
            notices.append((block.title or block.id) + "：" + resolved["notice"])
        view["blocks"].append(resolved)
    if spec.show_report and root.get("body"):
        view["blocks"].append(
            {
                "id": "full_report",
                "kind": "text",
                "title": "报告节选",
                "text": printable(root["body"], 1200),
                "collapsed": True,
                "scope": "完整内容请在工作台查看",
            }
        )
    for button in spec.buttons:
        value = lookup(root, button.path)
        if valid_url(value):
            view["buttons"].append({"label": button.label, "url": value})
    if missing:
        notices.append("未提供的绑定字段不会按 0 展示：" + "、".join(missing[:8]))
    view["notices"] = list(dict.fromkeys(notices))[:8]
    return view, missing


def native_card(view):
    elements = []

    def literal(value):
        return re.sub(r"[\[\]*_`~\\]", lambda match: f"&#{ord(match[0])};", html.escape(value))

    def markdown(content, **style):
        return {"tag": "markdown", "content": content, **style}

    def text_block(content):
        return {"tag": "div", "text": {"tag": "plain_text", "content": content}}

    labels = {"warning": "需关注", "danger": "异常", "success": "正常", "info": "简报", "neutral": "简报"}
    metrics = view["metrics"]
    for offset in range(0, len(metrics), view["columns"]):
        columns = []
        for metric in metrics[offset : offset + view["columns"]]:
            color = {
                "blue": "blue",
                "warning": "orange",
                "danger": "red",
                "success": "green",
                "neutral": "grey",
            }[metric["tone"]]
            value = literal(metric["value"] + ("" if metric["missing"] else metric["unit"]))
            content = [
                markdown(
                    f"<font color='{color}'>**{value}**</font>", text_size="heading-0", text_align="center"
                ),
                markdown(literal(metric["label"]), text_align="center"),
            ]
            if metric["scope"]:
                content.append(markdown(literal(metric["scope"]), text_size="notation", text_align="center"))
            columns.append(
                {
                    "tag": "column",
                    "width": "weighted",
                    "weight": 1,
                    "vertical_align": "center",
                    "background_style": {
                        "warning": "orange-50",
                        "danger": "red-50",
                        "success": "green-50",
                    }.get(metric["tone"], "grey-50"),
                    "padding": "16px",
                    "elements": content,
                }
            )
        elements.append({"tag": "column_set", "horizontal_spacing": "8px", "columns": columns})
    for block in view["blocks"]:
        content = []
        if block.get("notice"):
            content.append(text_block(block["notice"]))
        elif block["kind"] == "text":
            content.append(markdown(block.get("text") or "暂无内容"))
        elif block["kind"] == "facts":
            content += [text_block(item["label"] + "：" + item["value"]) for item in block.get("facts", [])]
        elif block["kind"] == "table":
            if block.get("columns"):
                content.append(
                    {
                        "tag": "table",
                        "page_size": min(10, max(1, len(block["rows"]))),
                        "row_height": "low",
                        "columns": [
                            {"name": col["key"], "display_name": col["label"], "data_type": "text"}
                            for col in block["columns"]
                        ],
                        "rows": block["rows"],
                    }
                )
        elif block.get("points"):
            kind = block["kind"]
            spec = {
                "type": "funnel" if kind == "funnel" else "line" if kind == "line" else "bar",
                "data": {"values": block["points"]},
                "label": {"visible": True},
            }
            if kind == "funnel":
                spec.update(categoryField="label", valueField="value", isTransform=True)
            elif kind == "bar":
                spec.update(direction="horizontal", xField="value", yField="label")
            else:
                spec.update(xField="label", yField="value")
            content.append({"tag": "chart", "aspect_ratio": "16:9", "chart_spec": spec})
        if block.get("scope"):
            content.append(text_block(block["scope"]))
        # Tables must stay at the body root in JSON 2.0.
        if block.get("collapsed") and block["kind"] != "table":
            elements.append(
                {
                    "tag": "collapsible_panel",
                    "expanded": False,
                    "header": {"title": {"tag": "plain_text", "content": block.get("title") or "详情"}},
                    "elements": content,
                }
            )
        else:
            if block.get("title"):
                elements.append(markdown("**" + literal(block["title"]) + "**"))
            elements += content
    warnings = [*view["warnings"], *view["notices"]]
    if warnings:
        elements.append(
            {
                "tag": "collapsible_panel",
                "expanded": True,
                "header": {"title": {"tag": "plain_text", "content": "数据与口径提示"}},
                "elements": [text_block(str(item)[:300]) for item in warnings[:8]],
            }
        )
    for button in view["buttons"]:
        elements.append(
            {
                "tag": "button",
                "type": "primary",
                "text": {"tag": "plain_text", "content": button["label"]},
                "behaviors": [{"type": "open_url", "default_url": button["url"]}],
            }
        )
    footnote = " · ".join(
        text
        for text in [
            "任务：" + view["task_name"] if view["task_name"] else "",
            "Agent 执行完成" if view["status"] == "completed" else "设计预览",
            "运行编号：" + view["run_id"] if view["run_id"] else "",
        ]
        if text
    )
    elements.append(markdown(literal(footnote), text_size="notation"))
    card = {
        "schema": "2.0",
        "config": {"update_multi": True},
        "header": {
            "title": {"tag": "plain_text", "content": view["title"]},
            "template": view["theme"],
            "text_tag_list": [
                {
                    "tag": "text_tag",
                    "text": {"tag": "plain_text", "content": labels[view["severity"]]},
                    "color": "orange"
                    if view["severity"] == "warning"
                    else "red"
                    if view["severity"] == "danger"
                    else "blue",
                }
            ],
        },
        "body": {"elements": elements},
    }
    if view["subtitle"]:
        card["header"]["subtitle"] = {"tag": "plain_text", "content": "数据截至 " + view["subtitle"]}
    if len(dump(card).encode()) > 28000:
        raise Problem(
            "CARD_TOO_LARGE", "卡片超过发送大小限制，请减少指标、区块或表格行数；完整报告仍保存在工作台"
        )
    return card


def render(spec, result, *, run_id="", task_name="", status="preview"):
    spec = CardSpec.model_validate(spec) if isinstance(spec, dict) else spec
    root = {**result, "run_id": run_id, "task_name": task_name, "status": status}
    if spec.report_base_url and run_id:
        root["run_url"] = spec.report_base_url + "/#runs?run=" + quote(run_id, safe="")
    view, missing = resolve(spec, root)
    return {
        "spec": spec.model_dump(),
        "view": view,
        "feishu_card": native_card(view),
        "fields": field_list(root),
        "missing_fields": missing,
    }


def coerce_template_value(raw, var: TemplateVariable):
    """Validate and normalize a runtime value against a CardKit TemplateVariable type."""
    if var.kind == "string":
        if isinstance(raw, (dict, list)):
            return None, "对象或数组不能直接绑定为 string 变量"
        return str(raw), None
    if var.kind == "number":
        if (
            isinstance(raw, bool)
            or not isinstance(raw, (int, float))
            or (isinstance(raw, float) and not math.isfinite(raw))
        ):
            return None, "期望有限数值 (number)"
        return raw, None
    if var.kind == "boolean":
        if not isinstance(raw, bool):
            return None, "期望布尔值 (boolean)"
        return raw, None
    if var.kind == "object":
        if not isinstance(raw, dict):
            return None, "期望对象 (object)"
        return raw, None
    if var.kind == "array":
        if not isinstance(raw, list):
            return None, "期望数组 (array)"
        if len(raw) > 100:
            return None, "数组元素数量超过 100 条上限"
        return raw, None
    return None, "不支持的变量类型"


def render_template(spec, result, *, run_id="", task_name="", status="preview", strict=False):
    """Deterministically bind SkillResult fields into a Feishu CardKit template payload."""
    spec = CardTemplateSpec.model_validate(spec) if isinstance(spec, dict) else spec
    root = {**result, "run_id": run_id, "task_name": task_name, "status": status}
    template_variable = {}
    diagnostics = []
    missing_fields = []
    errors = []
    warnings = []

    for var in spec.variables:
        if var.name == spec.mention_var:
            template_variable[var.name] = ""
            diagnostics.append(
                {
                    "name": var.name,
                    "kind": var.kind,
                    "status": "ok",
                    "value": "",
                    "source": "关注提醒在运行时绑定",
                }
            )
            continue
        raw = lookup(root, var.path) if var.path else MISSING
        if raw is not MISSING and raw is not None:
            val, err = coerce_template_value(raw, var)
            if err:
                msg = f"变量 {var.name} 类型不匹配：{err}"
                errors.append(msg)
                diagnostics.append(
                    {
                        "name": var.name,
                        "kind": var.kind,
                        "status": "type_error",
                        "value": None,
                        "message": msg,
                    }
                )
            else:
                template_variable[var.name] = val
                diagnostics.append(
                    {"name": var.name, "kind": var.kind, "status": "ok", "value": val, "source": var.path}
                )
        else:
            if raw is MISSING and var.path:
                missing_fields.append(var.path)
            if var.default is not None:
                val, err = coerce_template_value(var.default, var)
                if err:
                    msg = f"变量 {var.name} 默认值不匹配：{err}"
                    errors.append(msg)
                    diagnostics.append(
                        {
                            "name": var.name,
                            "kind": var.kind,
                            "status": "type_error",
                            "value": None,
                            "message": msg,
                        }
                    )
                else:
                    template_variable[var.name] = val
                    diagnostics.append(
                        {
                            "name": var.name,
                            "kind": var.kind,
                            "status": "default",
                            "value": val,
                            "source": "default",
                        }
                    )
            else:
                if var.required:
                    msg = f"缺少必填变量 {var.name}"
                    errors.append(msg)
                    diagnostics.append(
                        {
                            "name": var.name,
                            "kind": var.kind,
                            "status": "missing",
                            "value": None,
                            "message": msg,
                        }
                    )
                else:
                    diagnostics.append(
                        {
                            "name": var.name,
                            "kind": var.kind,
                            "status": "missing",
                            "value": None,
                            "message": "未提供值，将省略该变量",
                        }
                    )

    feishu_card = {
        "type": "template",
        "data": {
            "template_id": spec.template_id,
            "template_version_name": spec.template_version_name,
            "template_variable": template_variable,
        },
    }
    payload_bytes = len(dump(feishu_card).encode("utf-8"))
    if payload_bytes > 28000:
        raise Problem(
            "CARD_TOO_LARGE",
            "CardKit 模板变量负载超过发送大小限制，请精简绑定数组或字段内容",
        )
    if payload_bytes > 18000:
        warnings.append("模板变量负载已超过 18 KB，若发往自定义群机器人 Webhook（上限 20 KB）请适当精简")
    if strict and errors:
        raise Problem(
            "CARD_TEMPLATE_BINDING_INVALID", "CardKit 模板变量绑定校验失败：" + "；".join(errors[:3])
        )

    return {
        "spec": spec.model_dump(),
        "variables": diagnostics,
        "feishu_card": feishu_card,
        "fields": field_list(root),
        "missing_fields": missing_fields,
        "errors": errors,
        "warnings": warnings,
        "payload_bytes": payload_bytes,
    }


def freeze_card_specs(db, definition):
    """Called inside admission: defaults and revisions cannot change an accepted run."""
    row = db.execute(
        "SELECT v.spec FROM card_defaults d JOIN card_design_versions v ON v.design_id=d.design_id AND v.revision=d.revision WHERE d.skill_name=?",
        (definition["skill_name"],),
    ).fetchone()
    definition["_default_card_spec"] = json.loads(row[0]) if row else None
    for action in definition["actions"]:
        ref = action.get("card_design_ref")
        if action.get("card_mode") == "design" and ref:
            row = db.execute(
                "SELECT spec FROM card_design_versions WHERE design_id=? AND revision=?",
                (ref["id"], ref["revision"]),
            ).fetchone()
            if not row:
                raise Problem("CARD_DESIGN_UNAVAILABLE", "卡片样式版本不可用，请重新选择")
            action["_card_spec"] = json.loads(row[0])
        tref = action.get("card_template_ref")
        if action.get("card_mode") == "template" and tref:
            row = db.execute(
                "SELECT spec FROM card_template_versions WHERE template_ref_id=? AND revision=?",
                (tref["id"], tref["revision"]),
            ).fetchone()
            if not row:
                raise Problem("CARD_TEMPLATE_UNAVAILABLE", "CardKit 模板版本不可用，请重新选择")
            action["_card_template_spec"] = json.loads(row[0])


class Cards:
    def __init__(self, store, catalog, vault):
        self.store, self.catalog, self.vault = store, catalog, vault

    async def list(self):
        rows = await self.store.read(
            lambda db: db.execute(
                "SELECT c.*,d.design_id IS NOT NULL AS is_default FROM card_designs c LEFT JOIN card_defaults d ON d.design_id=c.id AND d.revision=c.revision ORDER BY c.updated_at DESC"
            ).fetchall()
        )
        return [dict(row) for row in rows]

    async def get(self, design_id, revision=None):
        row = await self.store.read(
            lambda db: db.execute(
                "SELECT c.id,c.skill_name,c.name,v.revision,v.spec,v.sample,v.source_run_id,c.updated_at,EXISTS(SELECT 1 FROM card_defaults d WHERE d.design_id=c.id AND d.revision=v.revision) AS is_default FROM card_designs c JOIN card_design_versions v ON v.design_id=c.id WHERE c.id=? AND v.revision=COALESCE(?,c.revision)",
                (design_id, revision),
            ).fetchone()
        )
        if not row:
            raise Problem("NOT_FOUND", "卡片样式不存在", 404)
        return {**dict(row), "spec": json.loads(row["spec"]), "sample_result": json.loads(row["sample"])}

    async def source(self, skill_name, run_id=None, sample_result=None):
        skill = await self.catalog.get(skill_name, "latest")
        metadata = {}
        if run_id:
            row = await self.store.read(
                lambda db: db.execute(
                    "SELECT id,result_json,definition_json,skill_version,created_at FROM runs WHERE id=? AND status='completed'",
                    (run_id,),
                ).fetchone()
            )
            if not row or json.loads(row["definition_json"])["skill_name"] != skill_name:
                raise Problem("CARD_SOURCE_UNAVAILABLE", "所选运行未完成或不属于当前 Skill")
            skill = await self.catalog.get(skill_name, row["skill_version"])
            result = json.loads(row["result_json"])
            kind = "run"
            metadata = {
                "task_name": json.loads(row["definition_json"])["name"],
                "created_at": row["created_at"],
            }
            definition = json.loads(row["definition_json"])
            metadata.update({key: definition.get(key) for key in ("executor", "engine_ref", "model_ref")})
        elif sample_result is not None:
            try:
                result = SkillResult.model_validate(sample_result).model_dump()
            except ValidationError:
                raise Problem(
                    "INVALID_CARD_SAMPLE", "样例需为包含 title、body、data 的结果 JSON 对象"
                ) from None
            kind = "sample"
        else:
            result = {"title": skill["manifest"]["display_name"], "body": "", "data": {}, "warnings": []}
            kind = "empty"
        try:
            result = json.loads(await self.vault.redact(dump(result)))
        except (ValueError, TypeError):
            raise Problem("INVALID_CARD_SAMPLE", "样例结果需要可序列化的有限数值和 JSON 数据") from None
        return skill, result, {"kind": kind, "run_id": run_id, **metadata}

    async def suggest(self, skill_name, run_id=None, sample_result=None):
        skill, result, source = await self.source(skill_name, run_id, sample_result)
        # Existing pinned Skill versions may precede the new presentation hints.
        latest = await self.catalog.get(skill_name, "latest")
        spec, method, notes = auto_spec(result, latest["manifest"])
        return {
            **render(
                spec,
                result,
                run_id=run_id or "",
                task_name=source.get("task_name", ""),
                status="completed" if source["kind"] == "run" else "preview",
            ),
            "source": source,
            "sample_result": result,
            "method": method,
            "design_notes": notes,
        }

    async def preview(self, skill_name, spec, run_id=None, sample_result=None):
        _, result, source = await self.source(skill_name, run_id, sample_result)
        return {
            **render(
                spec,
                result,
                run_id=run_id or "",
                task_name=source.get("task_name", ""),
                status="completed" if source["kind"] == "run" else "preview",
            ),
            "source": source,
        }

    async def save(self, value, design_id=None):
        _, sample, _ = await self.source(value.skill_name, value.source_run_id, value.sample_result)
        spec = value.spec.model_dump()
        render(spec, sample, run_id=value.source_run_id or "")
        design_id = design_id or new_id("card")

        def save(db):
            current = db.execute(
                "SELECT revision,skill_name FROM card_designs WHERE id=?", (design_id,)
            ).fetchone()
            if current and (
                current["revision"] != value.expected_revision or current["skill_name"] != value.skill_name
            ):
                raise Problem("REVISION_CONFLICT", "卡片样式已更新或 Skill 不一致，请刷新后保存", 409)
            revision = current["revision"] + 1 if current else 1
            stamp = now_ms()
            db.execute(
                "INSERT INTO card_designs(id,skill_name,name,revision,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,revision=excluded.revision,updated_at=excluded.updated_at",
                (design_id, value.skill_name, value.name, revision, stamp),
            )
            db.execute(
                "INSERT INTO card_design_versions VALUES(?,?,?,?,?,?)",
                (design_id, revision, dump(spec), dump(sample), value.source_run_id, stamp),
            )
            if not value.set_default:
                db.execute(
                    "DELETE FROM card_defaults WHERE skill_name=? AND design_id=?",
                    (value.skill_name, design_id),
                )
            if value.set_default:
                db.execute(
                    "INSERT INTO card_defaults VALUES(?,?,?) ON CONFLICT(skill_name) DO UPDATE SET design_id=excluded.design_id,revision=excluded.revision",
                    (value.skill_name, design_id, revision),
                )
            audit(
                db,
                "card.saved",
                design_id,
                {"revision": revision, "skill_name": value.skill_name, "default": value.set_default},
            )
            return revision

        revision = await self.store.write(save)
        return await self.get(design_id, revision)

    async def list_templates(self):
        rows = await self.store.read(
            lambda db: db.execute(
                "SELECT id,skill_name,name,revision,updated_at FROM card_templates ORDER BY updated_at DESC"
            ).fetchall()
        )
        return [dict(row) for row in rows]

    async def get_template(self, template_ref_id, revision=None):
        row = await self.store.read(
            lambda db: db.execute(
                "SELECT t.id,t.skill_name,t.name,v.revision,v.spec,v.sample,v.source_run_id,t.updated_at "
                "FROM card_templates t JOIN card_template_versions v ON v.template_ref_id=t.id "
                "WHERE t.id=? AND v.revision=COALESCE(?,t.revision)",
                (template_ref_id, revision),
            ).fetchone()
        )
        if not row:
            raise Problem("NOT_FOUND", "CardKit 模板绑定不存在", 404)
        return {**dict(row), "spec": json.loads(row["spec"]), "sample_result": json.loads(row["sample"])}

    async def preview_template(self, skill_name, spec, run_id=None, sample_result=None):
        _, result, source = await self.source(skill_name, run_id, sample_result)
        return {
            **render_template(
                spec,
                result,
                run_id=run_id or "",
                task_name=source.get("task_name", ""),
                status="completed" if source["kind"] == "run" else "preview",
            ),
            "source": source,
        }

    async def save_template(self, value, template_ref_id=None):
        _, sample, _ = await self.source(value.skill_name, value.source_run_id, value.sample_result)
        spec = value.spec.model_dump()
        render_template(spec, sample, run_id=value.source_run_id or "")
        template_ref_id = template_ref_id or new_id("ctpl")

        def save(db):
            current = db.execute(
                "SELECT revision,skill_name FROM card_templates WHERE id=?", (template_ref_id,)
            ).fetchone()
            if current and (
                current["revision"] != value.expected_revision or current["skill_name"] != value.skill_name
            ):
                raise Problem("REVISION_CONFLICT", "CardKit 模板绑定已更新或 Skill 不一致，请刷新后保存", 409)
            revision = current["revision"] + 1 if current else 1
            stamp = now_ms()
            db.execute(
                "INSERT INTO card_templates(id,skill_name,name,revision,updated_at) VALUES(?,?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET name=excluded.name,revision=excluded.revision,updated_at=excluded.updated_at",
                (template_ref_id, value.skill_name, value.name, revision, stamp),
            )
            db.execute(
                "INSERT INTO card_template_versions VALUES(?,?,?,?,?,?)",
                (template_ref_id, revision, dump(spec), dump(sample), value.source_run_id, stamp),
            )
            audit(
                db,
                "card_template.saved",
                template_ref_id,
                {"revision": revision, "skill_name": value.skill_name, "template_id": spec["template_id"]},
            )
            return revision

        revision = await self.store.write(save)
        return await self.get_template(template_ref_id, revision)
