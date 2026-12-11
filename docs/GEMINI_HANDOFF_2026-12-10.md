# Gemini 交接：当前工作区与通用「关注与提醒」设计

日期：2026-12-10（北京时间）。本次交接任务是**先做产品与交互设计**，不是直接部署现有草稿。本文件补充并更新 [早期交接](GEMINI_HANDOFF.md) 的当前状态；更早的交接日期、源码基线和“尚未实现”描述不能覆盖当前代码。

## 1. 先看这几条

- 产品名 SkillPilot；仓库目录仍名为 CodyAutomation，Python 包名仍为 `codyautomation`。
- 用户要求继续抽象通知能力，使用「关注人」这个通用概念，避免把产品限定为巡检、复核或审批。
- 用户已选择首期交付方式：**原群发送卡片并 @ 指定人**。
- 一版「结果字段比较 + 固定负责人」草稿已经写好并做过隔离测试，但用户明确指出“这个太不通用了”“能不能抽象一点啊，弄通用一点”。**不能只改名称后把这版发布。**
- 已上线的任务管理优化要保留；本轮先让 Gemini 设计新的「关注与提醒」，确定对象、流程和状态后再实施。
- 目前存在大量未提交文件。同一文件里混有已部署功能和未发布草稿，不能通过整文件恢复、清理或全部提交来代替差异判断。

## 2. Git 与部署状态

以下 Git 信息在本次交接时只读核对；没有执行 fetch，`origin/main` 指本机的远端跟踪引用。

| 项目 | 当前状态 |
| --- | --- |
| 仓库 | `https://github.com/CodyCodeAgent/SkillPilot.git` |
| 检出分支 | `feat/standalone-core` |
| HEAD | `f49269ab75e0c14e52935d6823d9f223efa3d41d` |
| 本地 `main` / 本机 `origin/main` | 同为 `f49269a` |
| HEAD 内容 | 合并 main，保留多 Bot 与空群修复 |
| 暂存区 | 空 |
| 本轮新增提交、推送 | 均未执行；下面两轮实现仍是工作区修改 |
| 8770 正在运行的构建 | `f49269a+workbench-c1db42bfc2`，由未提交的任务管理优化代码构建 |
| 8770 健康 | 本机与 LAN 的 live/ready 本次均核对为 HTTP 200 |
| 8770 数据快照 | 1 个任务、5 条运行、2 条通知记录 |
| 旧日报 | 本次只读核对仍停用；没有自动迁移或恢复通知 |

近几条提交：

```text
f49269a Merge main into standalone-core, preserving multi-Bot and empty-group handling
1082d8e feat: add recursive/filtered local Skill scanner and multi-Bot Feishu switching
3898b3a Merge pull request #1 from CodyCodeAgent/codex/fix-feishu-empty-groups
5e70588 fix: handle empty Feishu notification groups
7926d12 feat: visualize system guide with diagrams and fix Feishu identity detection
```

**三个位置不能混为一谈：**Git HEAD 是已提交基线；8770 静态资源和进程是上一轮任务管理版本；当前工作区及 `frontend/dist` 已包含后来未发布的条件提醒草稿。直接重启当前源码或覆盖静态资源可能激活用户尚未认可的草稿。

共享站点地址沿用原交接会话提供的地址。本文件不保存个人开发机地址、密码、Token、飞书凭据或主密钥。

## 3. 已完成并部署：任务管理与运行追踪

这一轮已经得到实施授权并完成验收，应在后续设计中保留：

- 任务列表启用/停用开关，包含手动任务；启用手动任务不会生成自动计划。
- 点击任务名进入专属运行历史；提供搜索、状态/触发方式筛选、分页和最近运行入口。
- 最近运行与上次正式运行的通知结果分开展示，避免预览覆盖通知状态。
- 停用取消排队项、阻止新自动触发；已经执行的运行通过详情单独取消。
- 日志按游标增量加载，支持超过 500 条；中途断网恢复后不丢日志。
- 编辑草稿离开提醒、保存前配置检查、Skill 新旧版本比较和显式升级。
- 连接中断保留旧数据并标记状态；任务快照陈旧时保护写操作，重连不自动重试发送。
- 旧 Cody 任务显式只读预览/导入，导入后始终停用；旧历史独立标记，不重放任务或通知。
- 卡片采用同一份结果对比调整前后，保存前查看影响范围，历史运行与已有通知不重绘、不重发。

实现说明见 [workbench.md](workbench.md)。这一轮完整后端测试为 **136 passed**，六组隔离浏览器验收通过，独立视觉和 UX 走查完成；部署前后原业务/配置表摘要一致，真实站点只读核对通过。

## 4. 本地草稿：哪些可复用，哪些不是最终方案

当前草稿在任务第三步「结果与通知」中增加「条件提醒负责人」，核心模型是 `Action.mention_rules`。

已经实现的技术基础：

- 条件比较：`data.*` 字段、大小/相等/包含/存在性判断，多条件全部/任一匹配。
- 固定选择群成员，绑定已保存目标的 Bot/App/Profile，读取成员支持分页和错误反馈。
- 同卡片插入原生 @；多条规则命中同一人时去重，不额外发一条 @ 消息。
- 用已有运行结果预演，不重跑 Agent、不创建 Outbox。
- 正式结果把命中情况、关注对象和卡片保存在运行/投递快照中；预览不投递。
- CLI 与应用 OpenAPI 两种群成员查询适配。

明确的局限：

- 仍使用「负责人/复核」等业务化文案；人员直接放在每条规则内，没有独立的任务关注人名单。
- 配置依赖技术字段和阈值，**没有自然语言规则生成，也没有语义条件判断**。
- 执行入口在成功的 `complete()` 中；**任务失败/超时提醒尚未实现**。
- 草稿只改变卡片中的 @；原有 `always` / `on_event` 决定卡片是否发送。不是完整的通用条件通知路由。
- 缺字段等情况当前按不命中处理，尚未实现独立的「无法判断」状态。
- 尚无新增事项识别、跨运行比较、冷却时间、恢复通知或通用规则复用。
- 当前条件 @ 限飞书应用通知目标；Webhook/HTTP 不支持该规则入口。原生自动/自定义/文本卡片可用，官方 CardKit 模板暂不支持追加 @，保存时会明确拒绝。

最近代码测试为 **151 passed in 50.07s**；TypeScript/Vite 构建通过。条件提醒浏览器三组验收通过，使用受控 Agent、合成结果和假飞书 CLI，真实模型调用与真实飞书消息均为 0。**这些证据只证明草稿的技术链路，不表示用户认可这套产品设计；本轮草稿没有完成独立视觉/UX 评审，也没有部署。**

## 5. 用户已确认的要求与待设计建议

### 已确认

1. 要通用能力；用户原话包括“这个太不通用了”“能不能抽象一点啊，弄通用一点”。
2. 名称使用「关注人」，表达接收提醒的人，不限定为复核人、处理人或审批人。
3. 某些场景满足时提醒指定人，首期方式是**原群卡片 + @ 指定人**。
4. 平台面向桌面 Web，不做手机端；沿用 B 方案紫白视觉、左侧导航和既有卡片工作室。
5. 继续保留 Skill/Agent 执行业务工作、平台管理调度与通知的职责；不把巡检业务写入平台。
6. 当前交接给 Gemini 的工作是先设计。不要把已有草稿或下述建议当成已经确认的完整 PRD。

### 上一轮提出的设计起点，待 Gemini 推敲

- 独立的任务关注人名单，多条规则默认继承，必要时覆盖。
- 普通模式写自然语言，「字段比较」放到高级条件。
- 根据 Skill 与已有结果生成建议，允许继续修改、预演后保存。
- 分离「何时关注」「关注谁」「如何通知」「卡片如何呈现」。
- 通用触发可涵盖运行状态、结果变化、Skill 事件和语义条件。
- 预演区分触发、不触发、信息不足；展示依据、对象和位置。
- 重复提醒、去重键、冷却时间等作为提醒策略，具体范围与默认值待定。
- 能明确表达的条件由程序执行；需要文本理解的条件复用已有 CLI/API 模型。模型只输出判断或候选，人员与通知目标由已确认配置控制。
- 结果提供人员时如何解析为当前 App 可用账号、遇到同名/缺失/不在群里如何处理，需要专门设计；不能让模型猜 open_id。

## 6. 推荐的页面骨架

入口：**任务 → 编辑 → 结果与通知 → 关注与提醒**。

| 区域 | 用户主要操作 |
| --- | --- |
| 关注人 | 从当前群中选择人，清楚显示选择范围和身份；作为任务可复用名单 |
| 提醒位置 | 沿用当前任务 Bot、目标群和卡片设置，避免重复配置和身份混淆 |
| 关注规则 | 命名、描述何时值得关注，可根据 Skill 生成建议，再继续修改 |
| 规则解释 | 展示实际会如何判断、提醒谁、发到哪里、如何避免重复提醒 |
| 预演 | 选择历史结果，显示命中/未命中/无法判断及原因，不发送消息 |
| 保存与生效 | 草案、已保存、启用/停用分开；继续修改不应影响既有运行快照 |
| 高级设置 | 结构化条件、人员覆盖和必要的去重配置；普通用户无需先理解 JSON 路径 |

自然语言示例仅作跨业务设计样例，不是写死的默认规则：

> 出现新增异常项，或者已有事项的风险明显上升时提醒；没有重要变化时不提醒。
>
> 任务执行失败，或者结果缺少关键数据时提醒。
>
> 日报出现与我关注主题相关的重要变化时提醒关注人。

可讨论的执行关系：

```mermaid
flowchart LR
  A[运行状态或 Skill 结果与事件] --> B[关注规则判断]
  B --> C{判定结果}
  C -->|触发| D[确定关注人和提醒策略]
  C -->|不触发| G[保留判定记录]
  C -->|无法判断| H[显示信息缺口与待确认状态]
  D --> E[原通知渠道与 Outbox]
  F[卡片样式与数据快照] --> E
```

## 7. Gemini 需要优先解决的设计问题

1. **对象与信息层级**：关注人、规则、通知目标分别归属任务、Skill 还是全局？首期如何够用，又不增加一套复杂规则中心？
2. **发送与 @ 的关系**：未命中时仍发普通卡片，还是整条消息不发？默认关注提醒与原有日报通知如何组合，避免一轮重复发送？
3. **自然语言规则如何可核对**：什么时候转为确定条件，什么时候使用模型？模糊描述、字段不足、模型失败如何表达？不能把“未知”当“正常”。
4. **变化和去重如何定义**：新增、风险上升、同一事项依赖哪些稳定标识与上次状态？Skill 不提供标识时如何降级并告知用户？
5. **失败等运行事件**：没有业务结果的失败、超时、取消需要什么事件结构？用户取消是否应触发提醒，需明确设计。
6. **关注人的来源与边界**：固定关注人、继承名单、结果中人员、不同 App 的 open_id，以及目标群变化怎么处理？
7. **预演与生效**：历史单次结果能证明什么？跨运行变化如何预演？保存、启用、修订、正在执行与历史通知之间如何隔离？
8. **CardKit**：原生卡片可直接加 @；官方模板应通过提及变量设计还是明确限制？不要把附加消息伪装成同一张卡片。

这些问题可以由 Gemini提出具体取舍，不要求一次实现所有扩展方向。

## 8. 代码阅读入口

路径均相对仓库根目录；多数新文件尚未被 Git 跟踪，换机器只拉远端会缺失。

| 文件 | 当前职责 |
| --- | --- |
| `frontend/src/main.tsx` | 全局页面、任务三步编辑、通知目标/时机与卡片选择、运行详情；两轮改动混在同一文件 |
| `frontend/src/NotificationRules.tsx`（新） | 当前字段条件/固定负责人 UI、成员选择、历史预演；是需要重新抽象的草稿 |
| `frontend/src/TaskWorkbench.tsx`（新） | 已部署任务列表、配置检查和 Skill 版本比较 |
| `frontend/src/RunHistory.tsx`、`LegacyImport.tsx`（新） | 已部署历史筛选分页、旧任务显式导入 |
| `frontend/src/workbench.css`（新） | 两轮新增局部样式；保留既有 B 视觉 |
| `frontend/src/FeishuChannel.tsx` | 既有身份、Bot、目标群选择与目的地文案 |
| `frontend/src/CardDesigner.tsx` | 既有自然语言卡片工作室及上轮新增样式对比/影响范围 |
| `backend/src/codyautomation/domain.py` | TaskDefinition、Action、SkillResult；草稿新增 MentionPerson/Condition/Rule |
| `backend/src/codyautomation/notification_rules.py`（新） | 确定条件判断、名单去重、原生卡片加 @ |
| `backend/src/codyautomation/automations.py` | 任务修订、启停、运行提交与 Outbox；草稿在成功结果中评估提醒并固定快照 |
| `backend/src/codyautomation/feishu.py` | 既有身份/群/发送适配，草稿新增指定目标的成员查询 |
| `backend/src/codyautomation/delivery.py` | 持久化投递、回执与卡片发送；草稿加入 @ 包装 |
| `backend/src/codyautomation/api.py` | 任务/历史/卡片/通知入口，两轮 API 都有改动 |
| `backend/src/codyautomation/workbench.py`（新） | 已部署的只读配置检查与旧版导入，不应随提醒重设计删除 |
| `backend/src/codyautomation/cards.py`、`card_refinements.py` | 卡片渲染与既有 CLI/API 自然语言调整，可参考其候选、预览、保存和独立设计任务机制 |
| `tests/test_notification_rules.py`（新） | 草稿的比较类型、缺字段、同卡片 @、预览隔离、成员查询测试 |
| `tests/test_workbench.py`（新） | 任务管理与导入回归，需保留 |

未提交 API 包括：

```text
PATCH /api/v1/automations/{id}/enabled
POST  /api/v1/workbench/check
POST  /api/v1/workbench/legacy/preview
POST  /api/v1/workbench/legacy/import
GET   /api/v1/automations/{id}/legacy-runs

GET   /api/v1/notifications/feishu/targets/{id}/members
GET   /api/v1/notifications/mentions/sources
POST  /api/v1/notifications/mentions/preview
```

前五项属已部署任务管理；后三项属未发布提醒草稿。群成员查询是外部只读调用；提醒预演读取既有结果。自然语言关注规则生成/运行时语义判断 API 尚未实现。

## 9. 验证与隔离环境

代码检查与测试命令，在仓库根目录执行：

```bash
.venv/bin/ruff check backend/src tests scripts/workbench_ui_fixture.py
.venv/bin/pytest -q
npm --prefix frontend run build
```

只做设计不必重复运行全量测试。需要交互验证时用隔离数据目录，脚本使用受控 Agent 和假飞书 CLI：

```bash
WORKBENCH_FIXTURE_DIR="$PWD/.runtime/gemini-design-fixture" \
WORKBENCH_FIXTURE_PORT=8784 \
.venv/bin/python scripts/workbench_ui_fixture.py
```

先确认端口未占用；当前会话曾在 8784 留下隔离示例，不要误杀 8770 或其 LAN 转发。初始化凭据通过隔离环境的初始化文件取得，不修改真实账号。浏览器脚本依赖本机可用的 Playwright/Chromium；可通过 `CHROME_PATH` 指定程序。

| 本机证据（均被忽略，不进公开仓库） | 证明范围 |
| --- | --- |
| `.runtime/workbench-final-acceptance/result.json` | 上轮六组桌面验收 |
| `.runtime/workbench-independent-ux/` | 上轮独立 UX 走查 |
| `.runtime/workbench-live-readonly/result.json` | 上轮真实站点只读核对 |
| `.runtime/deployments/20261210T035453Z-workbench/result.json` | 上轮实际部署与数据一致性检查 |
| `.runtime/mention-browser-acceptance/result.json` | 本轮草稿三组浏览器验收；使用模拟发送回执 |
| `scripts/workbench_browser_smoke.mjs` | 上轮交互验收脚本，仅适配 8784/8785 隔离实例 |
| `scripts/notification_rules_browser_smoke.mjs` | 草稿的条件/成员/保存/预演/模拟正式卡片验证，限定 8784 |

## 10. 交付与操作边界

请 Gemini 优先交付：

1. 一份简明的对象关系与职责说明，区分已确认要求、设计建议和待定项。
2. 桌面「关注与提醒」页面/弹窗设计，覆盖创建、继续修改、预演、保存、启停和历史回看。
3. 至少三个不同业务例子，证明抽象可复用，同时说明首期只落地原群卡片 @。
4. 自然语言规则、确定条件、语义判断、人员解析和提醒策略如何连接的具体流程。
5. 原草稿哪些保留、哪些需迁移，已部署任务管理和既有通知如何兼容；列出分阶段实现与验收清单。

设计约束：遵循 [DESIGN.md](../DESIGN.md)，以 1440×900 桌面为主，复用 React/TypeScript 与现有组件；不重新换风格，不引入第二套组件库，不做业务 DAG。

当前不要进行：真实任务执行、真实飞书测试发送、旧日报迁移/启用、线上数据修改、生产重启/部署、提交/推送远端或合并 PR。这些不属于本次设计交接授权。不要输出密码、Token、App Secret 或主密钥；不要把 `.runtime/`、数据库、日志、构建产物和凭据加入源码。

推荐先只读核对 `git status -sb`、`git log -n 5 --oneline --decorate`、`git diff --stat` 和未跟踪文件，再阅读当前页面与上述入口。**保留两轮本地改动，不能把工作区“不干净”当作需要清理的错误。**
