# 飞书 CardKit 官方模板联动能力核对与最小接入说明

本文档对应 `GEMINI_HANDOFF.md` 第 12 节，区分飞书开放平台**已证实公开能力**与**未确认能力**，说明 SkillPilot 本轮落地的最小接入架构（“已发布模板 + 明确版本 + 变量绑定”）以及后续真实验收计划。

---

## 1. 官方公开能力矩阵（基于飞书开放平台公开文档核对）

| 能力项 | 状态 | 说明与约束 | 官方文档参考 |
| --- | --- | --- | --- |
| 发送已发布 CardKit 模板 | **已证实** | `msg_type: "interactive"` 消息体支持 `{"type": "template", "data": {"template_id": "...", "template_version_name": "...", "template_variable": {...}}}`。适用自建应用 `im/v1/messages`、自定义群机器人 Webhook 以及 `lark-cli im +messages-send`。 | [发送飞书卡片](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/send-feishu-card) |
| 模板版本固定 | **已证实** | 请求体中 `template_version_name` 为可选项，**不填会默认取最新发布版本**；为保证历史 Run/Outbox 可追溯，SkillPilot 强制要求绑定明确版本号。 | [发送飞书卡片](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/send-feishu-card) |
| 协作者与发送应用权限分离 | **已证实** | 模板编辑协作者与“允许使用该模板的应用/自定义机器人”在 CardKit 后台分别授权。应用已在群内或 CLI 已登录，不能替代模板使用授权。 | [管理卡片模板](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/feishu-card-cardkit/manage-card-template) |
| Webhook 请求体上限 | **已证实** | 自定义机器人 Webhook 整个请求体不超过 **20 KB**（自建应用一般为 30 KB，SkillPilot 本地卡片上限 28000 B，模板 Webhook 严格校验 20480 B）。 | [自定义机器人使用指南](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot) |
| CardKit v1 卡片实体接口 | **已证实** | `POST /open-apis/cardkit/v1/cards` 等用于创建和流式/局部更新单次发送的卡片实体（`card_id`，14 天有效、仅发送一次），支持 `type: "template"` 作为实体来源。 | [CardKit 概览](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/feishu-card-cardkit/feishu-cardkit-overview) |
| 源文件导入/导出（`.card`） | **已证实（手动工具）** | 新版搭建工具支持导出/导入 `.card` 文件及旧版搭建工具正式导出 JSON；直接复制的卡片发送 JSON 不能当作旧工具源文件导入。 | [导入和导出卡片](https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/feishu-card-cardkit/import-and-export-cards) |
| 模板列表 / 详情 / 变量 Schema 读取 API | **未确认** | 公开服务端 OpenAPI 围绕卡片实体（`card_id`）展开，未见公开的第三方模板目录列举、变量结构元数据读取接口；首版采用操作者人工维护变量清单。 | — |
| 官方渲染预览 / 编辑器内嵌 SDK / AI 写回云端模板 | **未确认** | CardKit 网页搭建工具具备变量、AI 辅助与“向我发送预览”，但未提供可嵌入第三方平台的正式编辑器 SDK、服务端渲染接口或编程发布 `.card` 接口。 | — |

---

## 2. 本轮推荐最小路径与架构边界

SkillPilot 采用与现有本地 `CardSpec` 平行共存的 **CardKit 官方模板模式（`card_mode = "template"`）**：

1. **职责分离**：飞书 CardKit 官方工具负责精细排版、组件和发布版本；SkillPilot 负责 Skill 执行取数、模板引用（`template_id` + 明确 `template_version_name`）、字段路径绑定校验、Run 接纳冻结、Outbox 快照固化与 Bot 投递。
2. **禁止隐式降级或转换**：官方模板无需转换为本地较小的 `CardSpec` 子集，避免丢失官方组件与交互样式。
3. **版本与快照规则**：
   - `card_templates` / `card_template_versions` 独立持久化，保存需带 `expected_revision`（冲突返回 409）。
   - 任务保存与 Run 接纳时通过 `card_template_ref`（`{id, revision}`）冻结模板引用；此时不预填业务变量值。
   - Run 完成后确定性解析结果路径（严格区分缺失、`null`、`0`、`false`），通过 `render_template(..., strict=True)` 校验必填与类型，并将完整的 `type: "template"` 负载（含明确 `template_version_name` 与本次 `template_variable` 快照）写入 Outbox。
   - 变量绑定错误时仅将通知标记为失败/写入 `card_error`，**保留已完成的业务报告与状态**；投递重试始终复用原 Outbox 快照，绝不重查最新业务数据或切换最新版模板。
4. **预览边界**：本工作台提供**变量数据预览与发送负载核对**，不承诺在浏览器中 1:1 渲染任意官方 CardKit 模板视觉排版；真实版式以 CardKit 官方工具及测试群实际接收卡片为准。

---

## 3. 待用户指定测试环境后的最小实发验证计划

在后续由管理员指定允许测试的应用/Bot 与测试群后，按以下顺序完成真实验收：

1. **基础模板连通性**：在 CardKit 创建含文本（`string`）、数值（`number`）和对象数组（`array`）变量的模板，发布版本 `1.0.0`，并将测试应用/Bot 加入「允许使用该模板的对象」。在 SkillPilot 绑定并执行测试发送，核对收到可信 `message_id` 与飞书客户端真实渲染。
2. **多版本隔离验证**：在 CardKit 发布版本 `1.0.1` 修改文案，验证绑定 `1.0.0` 的既有任务仍按 `1.0.0` 发送，不受云端新版本影响；验证 Outbox 失败重试后仍携带原快照与 `1.0.0`。
3. **异常与权限归因**：
   - 构造必填变量缺失或类型不匹配的结果，确认任务报告仍保留 `completed` 且卡片绑定报错清晰；
   - 使用未获该模板授权的 Bot 或 Webhook 发送，确认平台返回明确拒绝并提示排查模板版本与使用权限，不引发误重试。
4. **三渠道对照**：分别验证自建应用 API、后台 `lark-cli` Bot、群自定义 Webhook（含 20 KB 上限校验）的发送行为。
