# SkillPilot「关注与提醒（Watch & Remind）」产品设计与技术施工规范

> [!NOTE]
> 本文档为 **首期合并交付版（Phase 1 + Phase 2）** 的完整设计与施工规范，整合了产品架构、交互规范、3 张 1440×900 高保真桌面 UI 设计稿、Pydantic/SQLite 数据模型、REST API 契约、自然语言规则编译与运行时判定链路，以及对当前工作区未提交草稿的迁移改造方案。文档可直接用于前端与后端工程施工，**不包含任何密钥、Token、密码或个人开发机连接信息**。

---

## 1. 需求对齐矩阵（已确认决策 vs 首期范围 vs 后续演进）

| 维度 | 状态 | 明确结论与设计约束 |
| :--- | :--- | :--- |
| **产品抽象与命名** | 已确认 | 全面去业务化，停用「负责人 / 复核 / 审批人」文案，统一使用通用概念**「关注人（Watcher）」**与**「关注规则（WatchRule）」**；卡片顶部提醒标识统一为 **`关注提醒`**。 |
| **首期交付渠道与形式** | 已确认 | **原群发送飞书卡片 + 同卡片顶部 `@` 指定关注人**；不额外发第二条 `@` 消息，不做跨群/私聊/邮件路由。 |
| **桌面视觉与设计语言** | 已确认 | 遵循 `DESIGN.md` 紫白 B 方案（画布 `#f3f4f9`、表面 `#ffffff`、主色 `#625bca`、浅紫激活 `#eeedf9`），以 **1440×900** 桌面 Web 为主，不做手机端，不引入第二套组件库，不做业务 DAG。 |
| **职责边界** | 已确认 | **Skill/Agent 负责业务取数与判断，平台负责调度、状态留痕、通用关注判定与通知投递**；不向平台硬编码任何具体巡检或业务字段逻辑。 |
| **`uncertain`（无法判断）默认策略** | 用户拍板 | 默认采用 **`record_only`（仅记录并标黄提示，不误 `@` 扰民）**；支持任务级高级策略切换为 `mention_watchers`，但强约束不允许将「未知」静默伪装为「未命中/正常」。 |
| **默认通知方式（Delivery Mode）** | 用户拍板 | 配置关注规则后默认选中 **`always_mention_on_hit`（常规发卡片 + 命中时 `@`）**，契合日报/巡检群常态同步习惯；界面同屏提供一键切换至 **`only_on_hit`（仅命中时发卡片并 `@`）** 静默模式。 |
| **首期交付范围** | 用户拍板 | **Phase 1 + Phase 2 合并首期落地**：包含任务级默认关注人名单、4 类通用触发源（`run_status` / `structured`+`delta` / `skill_event` / `semantic`）、白话规则自然语言编译、三态历史预演、冷却去重与完整运行快照回看。 |
| **暂不纳入首期（仅预留扩展位）** | 明确延期 | 1. 按结果文本动态解析人名→BSM/飞书目录反查 `open_id`（首期人员仅来自绑定群成员列表，严禁模型猜 `open_id`）；<br>2. 私聊/跨群/Webhook/HTTP 规则触发与分流；<br>3. 独立跨任务「全局规则中心」；<br>4. 官方 CardKit 模板如未声明 `mention_var` 提及变量，保存时明确拒绝并引导切回原生卡片。 |

---

## 2. 核心对象关系与 8 项关键设计定稿

### 2.1 对象关系总览

```mermaid
flowchart LR
  Task["TaskDefinition (任务定义)"] --> Action["Action (feishu_app 通知动作)"]
  Action --> Watchers["watchers[] (任务默认关注人名单)"]
  Action --> Mode["delivery_mode (常规发卡+命中@ / 仅命中发卡+@)"]
  Action --> Policy["watch_policy (on_uncertain=record_only, cooldown)"]
  Action --> Rules["watch_rules[] (启用状态 + 4类通用规则)"]
  Run["Run (运行实例: complete 或 fail)"] --> Eval["WatchEvaluation (三态判定快照)"]
  Rules --> Eval
  Watchers --> Eval
  Policy --> Eval
  Eval -->|"triggered (通过冷却)"| CardMention["原生卡片顶部插入 关注提醒 @人"]
  Eval -->|"uncertain"| YellowLog["仅记录并标黄提示 (不误 @)"]
  Eval -->|"not_triggered"| ModeGate{"判定 delivery_mode"}
  ModeGate -->|"always_mention_on_hit"| Outbox["写入 Outbox + 投递回执"]
  ModeGate -->|"only_on_hit"| Silent["仅留存运行快照，不发群消息"]
  CardMention --> Outbox
```

### 2.2 对交接文档 8 个核心问题的定稿决议

1. **对象与信息层级归属（为什么挂在 Task `Action` 下？）**
   - 飞书 `open_id` 强绑定发送应用（`app_id`），且群成员名单强绑定具体 `target_id`（Bot + 目标群）。因此 **`watchers`、`watch_rules`、`delivery_mode`、`watch_policy` 全部归属于任务第三步具体的 `feishu_app` Action**，随 `automation_revisions` 版本快照固化，首期不另建脱节的“全局规则中心”。
   - 如任务存在旧草稿中的 `Action.mention_rules`（每条规则自带 `people`），后端反序列化做**只读向后兼容**：自动提取合并去重写入展示层，保存后统一转为 `watchers` + `watch_rules`。

2. **发送与 `@` 的精确组合语义（消除原 `when` 与 `@` 的歧义）**
   - 当 `watch_rules` **为空**时：100% 沿用现有 `action.when`（`always` / `on_event`）逻辑，对未启用关注规则的所有现存任务零破坏。
   - 当配置了启用的 `watch_rules` 时，由 **`action.delivery_mode`** 明确主导发送行为（原 `when` 在 UI 上收敛为底层兼容状态）：
     - `always_mention_on_hit`（**默认推荐**）：无论规则命中与否，每次运行均正常发送原群卡片；仅当至少 1 条规则进入最终提醒（`triggered` 且未全部被冷却抑制，或 `on_uncertain == "mention_watchers"` 时有 `uncertain` 规则）才注入 `@关注人`。
     - `only_on_hit`（**静默模式**）：仅当最终需要提醒的人数 ≥ 1（或失败规则触发需播报系统异常卡）时才创建 Outbox 发送卡片并 `@`；若所有启用规则为 `not_triggered` 或冷却跳过，且无触发策略的 `uncertain`，则跳过 Outbox 入队，并在运行记录中明确标记 `suppressed_reason = "only_on_hit_no_trigger"`。

3. **自然语言规则如何编译并保证可核对**
   - 用户输入白话描述后，平台结合**当前 Skill 的 Manifest（`input_schema`、`presentation`）与最近一次结果的字段示例**，发起一个**有边界、无外部工具调用（Tool-Free）的 LLM 编译作业**（完全复用 `card_refinements.py` 的异步任务/幂等/可取消/超时机制）。
   - **优先确定化原则**：凡可表达为运行状态（`run_status`）、Skill 事件（`skill_event`）或字段与跨次变化比较（`structured` + `delta`）的，必须优先编译为程序直接执行的确定条件；只有涉及自由文本摘要归纳、情绪/重要性判断等无法写成字段规则的语义需求，才编译为 `kind = "semantic"`。
   - 编译器**强制产出一段白话「规则解释（`explanation`）」**供用户保存前核对，并**严禁模型生成或猜测 `open_id`**（人员永远由前端选人器与已确认配置提供）。

4. **变化判定（`delta`）与去重冷却（`cooldown`）定义**
   - **跨次基线选取**：`increased` / `decreased` / `changed` / `new_items` 四类变化算子，在运行时和预演时自动查找**当前任务上一次状态为 `completed` 且 `mode == "execute"` 的正式运行**作为基线（`preview` 运行不污染正式基线）。若尚无基线（如首次运行）或基线缺少该字段，则该规则明确返回 **`uncertain`**（理由：`尚无历史正式基线运行，无法比对变化`），不伪造触发也不误报正常。
   - **去重冷却表 `watch_cooldowns`**：按 `(automation_id, action_id, rule_id, dedup_key)` 持久化上次真正发出提醒的时间戳 `last_notified_at`。若规则配置了 `dedup_key_path`（如 `data.pending_items` 列表或 `data.issue_id`），则仅对冷却窗口期内已提醒过的同 key 事项跳过；当 Skill 不提供稳定标识字段时，`dedup_key` 优雅降级为 `"__rule__"`（整条规则级冷却），并在 UI 规则解释中显式提示“当前按整条规则冷却，如需按单条异常去重请补充唯一标识字段”。

5. **失败 / 超时 / 取消等运行事件处理**
   - 在 `automations.py` 中除 `complete()` 外，同步在 **`fail()`** 中执行关注规则评估：当运行因错误或超时失败时，构造轻量化 `RunLifecycleContext`（含 `status: "failed" | "timeout" | "cancelled"`、`error_code`、`error_message`）。
   - **`run_status` 规则**默认匹配 `["failed", "timeout"]`，**显式默认排除 `cancelled`（用户手动取消不打扰群）**，除非用户在高级条件中主动勾选取消状态。
   - 失败/超时无 `SkillResult` 时，由平台利用已有 `delivery.card()` 结构生成简洁**系统异常摘要卡片**（包含任务名、失败阶段、错误摘要、运行详情链接占位及顶部 `关注提醒 @关注人`），写入 Outbox 投递。

6. **关注人来源与切换目标群安全边界**
   - 每个 `Watcher` 绑定记录 `{open_id, name, app_id}`。若用户在任务第三步修改了发送 Bot 或目标群（导致 `target_id` 或 `app_id` 变更），UI 立即在「默认关注人」卡片顶部展示**琥珀色警告横幅**：提示成员名单可能已失效或跨应用不互通，提供一键「从新目标群重新校验/选择」或「清空关注人」，**校验未解决前阻断保存修订**。

7. **预演（Preview）、草稿与版本快照隔离**
   - 历史预演接口 `POST /api/v1/notifications/watch/preview` **纯只读计算**：不启动 Agent、不写入 `outbox`、不更新 `watch_cooldowns`。默认仅即时计算确定性规则（毫秒级响应）；当包含 `semantic` 规则时，预演区显式提供「同时试跑语义判断（约 2–5 秒）」开关避免误触模型费用。
   - 任务保存修订生成新 `revision`；所有已入队运行读取创建时锁定的 `definition_json`，已结束运行固化 `watch_evaluation` 快照与投递卡片 `feishu_card` JSON，**后续改规则绝对不改变历史记录展示**。

8. **CardKit 官方模板与非飞书应用通道限制**
   - 原生卡片（`auto` / `design` / `text`）均复用 `with_mentions()` 在顶部插入 `**关注提醒** <at id="ou_..."></at>` Markdown 块（限制 ≤ 20 人、序列化 ≤ 29000 字节）。
   - 若 `card_mode == "template"`（CardKit 官方模板）：首期仅当模板在 `CardTemplateSpec` 中显式声明了 `mention_var`（如 `watch_mentions`）时，才把 `<at>` 字符串绑定进该变量渲染；**若模板未声明提及变量，UI 明确提示限制并在保存时直接拦截**（错误码 `WATCH_TEMPLATE_UNSUPPORTED`），绝不另发一条消息伪装成同卡提醒。`feishu_webhook` 与 `http` 动作同样保持不支持状态并在前端灰置说明。

---

## 3. 桌面 UI/UX 设计与交互规范（1440×900）

### 3.1 页面入口与视觉令牌

- **主入口**：`自动化任务 → 编辑任务 → 步骤 3：结果与通知 →「关注与提醒」子页签`。
- **回看入口**：`运行记录 → 运行详情 →「关注与提醒回看」页签`。
- **语义色严格区分**（对齐 `DESIGN.md`）：
  - **Triggered（触发/正常送达）**：浅绿 `#e8f7ee` / `#2c7a4b` 或主色浅紫 `#eeedf9` / `#625bca`。
  - **Uncertain（无法判断 / 草案未保存）**：温暖琥珀 **`#fff5df` 背景 + `#a85b17` 文字 + `#f3d7a4` 边框**，与红色 Agent 系统错误（`#fdecec` / `#a34f50`）明确区分。
  - **Not Triggered（未触发）**：中性灰 `#f1f2f7` / `#62687a`。

### 3.2 界面设计稿（3 个核心桌面视图）

#### 视图一：任务配置主视图（「结果与通知 → 关注与提醒」）

![任务配置主视图 - 关注与提醒](./assets/watch-remind-main.png)

- **左侧配置区（约 62% 宽）**按“**在哪发 → 提醒谁 → 怎么发 → 何时触发 → 兜底策略**”自上而下组织：
  1. **提醒位置条**：只读回显当前任务的发送 Bot、目标群和卡片能力校验（如 `原生交互卡片 · 支持同卡片 @`），避免重复选群引起身份错乱。
  2. **默认关注人卡片**：展示已选成员 Chip（`吴伟 ×`），支持点击 `+ 从当前群选择关注人` 弹出带搜索、分页加载与错误诊断的群成员选择器。
  3. **通知方式双卡片单选**：默认选中 `常规发卡片 + 命中时 @（默认推荐）`，右侧并排 `仅命中时发卡片并 @（静默模式）`，一键切换。
  4. **关注规则列表**：每张规则卡清晰展示开关 Toggle、规则名称、类型标签、草案/已保存状态、白话原句引用、可读「判断/提醒/冷却」摘要，以及编辑/删除动作。
  5. **默认折叠的高级提醒策略**：一句摘要展示当前兜底策略（`信息不足时仅记录标黄不误 @ · 默认去重冷却 60 分钟`），减少普通用户认知负担。
- **右侧粘性预演区（约 38% 宽）**：随时选取任意历史运行（自动附带其前序基线运行编号），一键推演所有规则的**三态结论（触发 / 未触发 / 无法判断）**与卡片顶部 `@` 预览，**全程不重跑 Agent、不发真实飞书消息**。

#### 视图二：规则创建与自然语言编译弹窗（「编辑关注规则」）

![编辑关注规则弹窗](./assets/watch-remind-rule-editor.png)

- **普通用户友好路径（上半区）**：仅需填写规则名并用白话描述关注场景 → 点击 **`结合当前 Skill 生成可执行规则`** → 在高亮浅紫区域查看系统生成的**「规则解释（生成后可核对）」**与执行方式徽标（`确定可执行 · 无需运行时调用模型` 或 `语义理解`）。
- **高级可控路径（下半区可展开）**：
  - 4 个标准触发类型分段切换：`运行异常` | `结果字段与变化` | `Skill 事件` | `语义理解`。
  - 结构化条件与跨次变化行编辑器，支持自动下拉提示当前 Skill 常见 `data.*` 字段。
  - **关注人来源覆盖**：单选「继承默认关注人」或「仅此规则单独指定」（复选默认人或从群成员加选）。
  - **去重与冷却配置**：冷却时长（0 / 15 / 60 / 240 / 1440 分钟或自定义）与可选去重标识字段。

#### 视图三：运行详情不可变快照回看（「运行记录 → 关注与提醒回看」）

![运行详情与卡片快照回看](./assets/watch-remind-run-detail.png)

- **左栏（判定快照 + Outbox 回执）**：展示该次运行锁定版本（如 `r12`）下的每条规则判定结果、观测证据（精确值、基线对比结果、缺失字段标黄说明、冷却跳过情况），以及 Outbox 真实发送回执（Bot、群名、通知模式、投递时间、`message_id`）。
- **右栏（实际送达卡片快照）**：原样渲染该次送达群内的飞书卡片预览（含顶部 `关注提醒 @吴伟 @勾超` 提及条）。无论之后任务规则如何修改、删除或重配，此处历史快照永久保持当时真实送达状态；点击右上角「基于此结果预演规则」可一键跳转用该次真实数据测试新草案。

---

## 4. 跨业务通用性验证（3 个典型异构场景）

| 场景维度 | 场景 A：数据 / 指标监控巡检 | 场景 B：竞品 / 行业情报日报 | 场景 C：线上发布 / 实验回归守望 |
| :--- | :--- | :--- | :--- |
| **Skill 产出特征** | 结构化指标 + 明细列表（`data.review_count`、`data.pending_items`） | 非结构化长 Markdown 摘要，几乎无数值阈值 | Agent 主动抛出业务事件（`events[]`），多数时段无异常 |
| **通知方式 (`delivery_mode`)** | **`always_mention_on_hit`**（每日例行在群播报大盘，仅异常时顶部 `@` 相关人） | **`always_mention_on_hit`**（每日团队固定看日报，出现重大情报时精准 `@`） | **`only_on_hit`**（平常完全静默不刷屏，仅回归或任务故障时建卡 `@`） |
| **核心规则类型 (`kind`)** | 1. `structured`（`review_count > 0` 或 `pending_items` `new_items`）<br>2. `run_status`（`failed` / `timeout`） | **`semantic`**（“正文出现竞品重磅降价、新补贴或核心政策变动时提醒”） | 1. **`skill_event`**（`event.type == "regression_detected"`）<br>2. **`run_status`**（`failed` / `timeout`） |
| **信息不足 / 防打扰设计** | 首次运行缺基线或某通路缺字段 → 标黄 `uncertain`，仅记录不误 `@` | 模型超时或异常 → 降级标黄 `uncertain`；常规日报仍照常发送保证不漏看 | `dedup_key_path = "data.experiment_id"` + `cooldown_minutes = 120`，同一实验故障 2 小时内只 `@` 一次 |
| **首期交付渠道** | 原群原生卡片顶部 `@吴伟 @勾超` | 原群日报卡片顶部 `@行业关注人` | 仅异常时原群发告警卡片并 `@值班研发` |

---

## 5. 完整数据模型规范（Pydantic & SQLite）

### 5.1 `backend/src/codyautomation/domain.py` 模型定义

```python
class Watcher(Model):
    """Task or rule-level watch recipient bound to a Feishu app scope."""
    open_id: str = Field(pattern=r"^ou_[A-Za-z0-9_-]{1,100}$")
    name: str = Field(min_length=1, max_length=200)
    app_id: str | None = Field(default=None, max_length=120)


ConditionOp = Literal[
    "eq", "ne", "gt", "gte", "lt", "lte", "contains", "exists", "not_exists",
    "increased", "decreased", "changed", "new_items",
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
    # kind == "run_status"
    run_statuses: list[Literal["failed", "timeout", "cancelled"]] = Field(
        default_factory=lambda: ["failed", "timeout"], max_length=3
    )
    # kind == "structured"
    match: Literal["all", "any"] = "all"
    conditions: list[StructuredCondition] = Field(default_factory=list, max_length=8)
    # kind == "skill_event"
    event_types: list[str] = Field(default_factory=list, max_length=20)
    # kind == "semantic"
    semantic_criteria: str = Field(default="", max_length=2000)
    # Watcher resolution & cooldown
    watcher_mode: Literal["inherit", "override"] = "inherit"
    watchers: list[Watcher] = Field(default_factory=list, max_length=20)
    dedup_key_path: str | None = Field(
        default=None, max_length=300, pattern=r"^data(?:\.[\w-]+){1,12}$"
    )
    cooldown_minutes: int = Field(default=60, ge=0, le=10080)

    @model_validator(mode="after")
    def validate_kind_fields(self):
        if self.kind == "run_status" and not self.run_statuses:
            raise ValueError("运行异常规则至少选择一个运行状态")
        if self.kind == "structured" and not self.conditions:
            raise ValueError("结构化规则至少配置一条判断条件")
        if self.kind == "skill_event" and not self.event_types:
            raise ValueError("Skill 事件规则至少指定一种事件类型")
        if self.kind == "semantic" and not (self.semantic_criteria.strip() or self.nl_prompt.strip()):
            raise ValueError("语义理解规则需填写白话判定描述")
        if self.watcher_mode == "override" and not self.watchers:
            raise ValueError("单独指定关注人时至少选择一位成员")
        return self


class WatchPolicy(Model):
    on_uncertain: Literal["record_only", "mention_watchers"] = "record_only"
    default_cooldown_minutes: int = Field(default=60, ge=0, le=10080)
```

- **`Action` 新增与兼容字段**：
  - `delivery_mode: Literal["always_mention_on_hit", "only_on_hit"] = "always_mention_on_hit"`
  - `watchers: list[Watcher] = Field(default_factory=list, max_length=20)`
  - `watch_rules: list[WatchRule] = Field(default_factory=list, max_length=12)`
  - `watch_policy: WatchPolicy = Field(default_factory=WatchPolicy)`
  - **向后兼容校验器**：若输入仍携带未发布草稿的 `mention_rules` 且 `watch_rules` 为空，自动转换为 `WatchRule(kind="structured", watcher_mode="override", watchers=...)` 并汇总写入 `watchers`，保证旧草稿单元测试与历史测试夹具平滑过渡；当 `watch_rules` 非空且 `watcher_mode == "inherit"` 的启用规则存在时，校验任务级 `watchers` 不得为空，且 `action.kind` 必须为 `"feishu_app"`、`card_mode` 不为不支持的模板。

### 5.2 运行快照结构（`WatchEvaluation`）

存入 Outbox Payload 与运行详情记录（`runs` / `run_events`）：

```json
{
  "schema_version": 1,
  "delivery_mode": "always_mention_on_hit",
  "on_uncertain": "record_only",
  "baseline_run_id": "run_20261209_1119",
  "should_send_card": true,
  "suppressed_reason": null,
  "mentions": [{ "open_id": "ou_xxx", "name": "吴伟", "app_id": "cli_xxx" }],
  "summary": { "triggered": 1, "not_triggered": 1, "uncertain": 1, "cooldown_skipped": 0 },
  "rules": [
    {
      "id": "r_review_up",
      "name": "新增待复核项或异常数上升",
      "kind": "structured",
      "enabled": true,
      "verdict": "triggered",
      "reason": "条件满足：data.review_count = 3 (> 0)；对比基线新增 is_catering_account",
      "evidence": [{ "path": "data.review_count", "op": "gt", "observed": 3, "baseline": 2, "verdict": "triggered" }],
      "resolved_watchers": [{ "open_id": "ou_xxx", "name": "吴伟" }],
      "cooldown_skipped_keys": [],
      "evaluated_at": 1796873822100
    }
  ]
}
```

### 5.3 SQLite 新增表结构（`backend/src/codyautomation/store.py`）

通过幂等 `CREATE TABLE IF NOT EXISTS` 追加，**不修改现有业务表主结构**：

```sql
CREATE TABLE IF NOT EXISTS watch_cooldowns(
  automation_id TEXT NOT NULL,
  action_id TEXT NOT NULL,
  rule_id TEXT NOT NULL,
  dedup_key TEXT NOT NULL,
  last_notified_at INTEGER NOT NULL,
  last_run_id TEXT NOT NULL,
  PRIMARY KEY(automation_id, action_id, rule_id, dedup_key)
);

CREATE TABLE IF NOT EXISTS watch_rule_drafts(
  id TEXT PRIMARY KEY,
  skill_name TEXT NOT NULL,
  source_run_id TEXT,
  request_key TEXT UNIQUE NOT NULL,
  request_digest TEXT NOT NULL,
  request_json TEXT NOT NULL,
  provider TEXT NOT NULL,
  status TEXT NOT NULL,
  progress TEXT,
  result_json TEXT,
  error TEXT,
  pid INTEGER,
  pid_start INTEGER,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
```

---

## 6. 自然语言编译与运行时判断全链路

```mermaid
sequenceDiagram
  autonumber
  actor User as 用户 (桌面工作台)
  participant UI as WatchRuleModal
  participant API as FastAPI + watch_drafts
  participant LLM as CLI/API 模型 (无外部工具/限时)
  participant Auto as automations.py (complete / fail)
  participant DB as SQLite (runs / watch_cooldowns / outbox)

  Note over User,LLM: 阶段一：配置期自然语言编译 (Design Time)
  User->>UI: 输入白话关注描述，点击「生成可执行规则」
  UI->>API: POST /notifications/watch/drafts (含 skill_name + source_run_id)
  API-->>UI: 202 Accepted {job_id}
  API->>LLM: 注入 Skill Manifest + 脱敏采样字段 schema（Tool-Free 仅输出严格 JSON）
  LLM-->>API: 输出规则候选 (优先 structured/delta/run_status/skill_event，必要时 semantic) + 白话 explanation
  UI->>API: 轮询 GET /watch/drafts/{job_id}
  UI-->>User: 展示「规则解释」与可选高级条件，支持预演、微调后应用

  Note over Auto,DB: 阶段二：运行期判定与投递 (Runtime)
  Auto->>DB: 查询最近一次 completed + execute 历史运行作为 delta 基线
  Auto->>Auto: 1) 先执行确定性规则 (run_status / structured+delta / skill_event)
  opt 存在启用的 semantic 规则
    Auto->>LLM: 仅传入裁剪后 SkillResult 摘要 + semantic_criteria (超时 25s，Tool-Free)
    LLM-->>Auto: {verdict: triggered|not_triggered|uncertain, reason, evidence} (异常自动降级 uncertain)
  end
  Auto->>DB: 查 watch_cooldowns 过滤冷却期事项；汇总 mentions 并按 delivery_mode 决定是否入队
  Auto->>DB: 单事务写 runs/run_events + outbox (带 with_mentions 原生卡片) + 更新 watch_cooldowns
```

### 运行时安全与降级硬约束

1. **模型严禁触达业务工具与账号标识**：不论配置期编译还是运行时 `semantic` 判定，均复用 `card_refinements.py` 的无工具只读模式（Codex/Claude/Gemini CLI `--tools ""` / API Tool-Free），Prompt 仅包含裁剪脱敏后的结果摘要（上限 16 KB）与固定 JSON Output Schema。
2. **绝不把未知当正常**：
   - `structured` 遇到路径缺失、基线缺失、字段类型不匹配 → 该条件记 `uncertain`；在 `ALL` 匹配下若有条件明确 `not_triggered` 则整条为 `not_triggered`，否则只要存在 `uncertain` 且未全部确定满足则整条规则为 `uncertain`；在 `ANY` 匹配下只要任一条件 `triggered` 则为 `triggered`，否则存在 `uncertain` 即为 `uncertain`。
   - `semantic` 遇到 CLI/API 不可用、25 秒超时或 JSON 解析失败 → 直接记为 `uncertain`，错误摘要记入 `reason`，不阻塞主卡片正常发送。
3. **冷却写入原子性**：仅当 `mode == "execute"` 且卡片真实进入 `outbox` 入队成功时，才在同一 SQLite 写事务内 `UPSERT watch_cooldowns`。预览模式（`mode == "preview"`）与历史预演接口绝不写入冷却时间。

---

## 7. REST API 契约清单

| 方法与路径 | 用途 | 核心请求 / 响应说明 |
| :--- | :--- | :--- |
| `GET /api/v1/notifications/feishu/targets/{target_id}/members` | 查询群成员（**保留复用**） | 透传 `revision`、`cursor`，返回 `{items:[{open_id,name}], next_cursor, app_id}`，已有加密/权限错误透传保留。 |
| `GET /api/v1/notifications/watch/sources` | 获取任务可选基线、字段与事件列表 | Query：`skill_name`, `automation_id?`。返回：`runs[]`（含是否可用作基线标记）、`paths[]`（推断出的 `data.*` 字段及示例值）、`event_types[]`。 |
| `POST /api/v1/notifications/watch/preview` | 三态历史结果预演（**纯只读**） | Body：`{run_id?, sample_result?, watchers, watch_rules, watch_policy, delivery_mode, run_semantic?: false}`。返回完整 `WatchEvaluation` + `should_send_card` + 首条 `card_mention_preview`。 |
| `POST /api/v1/notifications/watch/drafts` | 提交白话规则编译作业 | Header：`Idempotency-Key`。Body：`{skill_name, source_run_id?, nl_prompt, current_rule?, engine_ref?, model_ref?}`。返回 `202` + `{id, status}`。 |
| `GET /api/v1/notifications/watch/drafts/{job_id}` | 查询编译进度与结果 | 返回 `{status, progress, result?: {rule: WatchRule, compile_mode, warnings[]}, error?}`。 |
| `POST /api/v1/notifications/watch/drafts/{job_id}/cancel` | 取消编译作业 | 中止子进程或协程，原规则草稿不受影响。 |

> 旧草稿接口 `/api/v1/notifications/mentions/sources` 与 `/api/v1/notifications/mentions/preview` 可在过渡期保留别名或与前端一并切换为 `/watch/*`，由测试套件统一校验。

---

## 8. 现有工作区文件迁移与保护矩阵

| 处理策略 | 涉及文件 | 具体说明 |
| :--- | :--- | :--- |
| **100% 原样保留（严禁破坏已部署工作台）** | `backend/src/codyautomation/workbench.py`<br>`frontend/src/TaskWorkbench.tsx`<br>`frontend/src/RunHistory.tsx`<br>`frontend/src/LegacyImport.tsx`<br>`tests/test_workbench.py`<br>`scripts/workbench_browser_smoke.mjs`<br>`docs/workbench.md` | 上轮已上线验收的列表启停、配置检查、历史筛选分页、游标日志、旧版预览/导入功能及前 5 个 `/workbench/*` API、136 个现有测试必须保持全绿。 |
| **直接复用** | `backend/src/codyautomation/feishu.py` (`members`)<br>`backend/src/codyautomation/card_refinements.py`（模式参考与公共限幅辅助） | 复用已打通的 CLI / OpenAPI 分页拉群成员接口与无工具受控模型调用架构。 |
| **升级 / 重构（替换未发布旧草稿）** | `backend/src/codyautomation/domain.py`<br>`backend/src/codyautomation/notification_rules.py`（升级为通用关注与三态引擎，可保留兼容导出）<br>`backend/src/codyautomation/automations.py`（接通 `complete()` 基线与 `fail()` 异常卡、`only_on_hit` 门控）<br>`backend/src/codyautomation/delivery.py`（支持系统异常摘要卡与可选 CardKit 提及变量）<br>`backend/src/codyautomation/store.py`（新增 2 张表）<br>`backend/src/codyautomation/api.py`<br>`frontend/src/NotificationRules.tsx`（拆分为或升级为 `WatchRulesPanel` + `WatchRuleModal`）<br>`frontend/src/main.tsx`（接通运行详情「关注与提醒回看」及切换群失效校验）<br>`frontend/src/workbench.css` | 去除「负责人/复核」绑定，补全 4 类触发、三态判定、白话编译、冷却去重、失败提醒、切换目标群防护及设计稿视觉还原。 |
| **新增文件** | `backend/src/codyautomation/watch_drafts.py`<br>`frontend/src/WatchRuleModal.tsx`（如拆分） | 承载 NL 规则编译作业与弹窗编辑交互。 |
| **测试与夹具升级** | `tests/test_notification_rules.py`<br>`scripts/workbench_ui_fixture.py`<br>`scripts/notification_rules_browser_smoke.mjs` | 在受控 Agent 与假飞书 CLI 下覆盖全部 12 项验收场景（零真实模型调用、零真实飞书发送）。 |

---

## 9. 施工顺序与隔离验收清单

### 9.1 推荐 6 步施工顺序

1. **Schema 与存储层**：更新 `domain.py`（`Watcher` / `StructuredCondition` / `WatchRule` / `WatchPolicy` / `Action.delivery_mode` 及旧草稿兼容转换）与 `store.py`（`watch_cooldowns`、`watch_rule_drafts`）。
2. **三态判定与冷却引擎**：在 `notification_rules.py` 实现 `run_status`、`structured`（含 4 个 `delta` 算子）、`skill_event` 三态求值、规则级与按 Key 冷却过滤、`only_on_hit` 门控与系统异常卡片组装，卡片顶部文案内置改为 `关注提醒`。
3. **NL 编译作业与有界语义判定**：新建 `watch_drafts.py` 复用 `card_refinements.py` 机制实现 `/watch/drafts` 异步编译；补充限时 Tool-Free `semantic` 运行时求值器与超时/解析错误 `uncertain` 降级。
4. **生命周期钩子与 REST API**：在 `automations.py` 的 `complete()` 查询最近 `completed+execute` 基线并执行判定+入队+写冷却；在 `fail()` 对命中 `run_status` 的任务生成异常摘要卡入队；更新 `api.py` `/watch/*` 路由。
5. **前端 UI 改造**：按本规范第 3 节设计与 3 张高保真图实现「关注与提醒」配置面板（默认关注人、通知方式二选一、规则卡、目标群切换防护、三态预演）、NL 编译弹窗，以及「运行详情 → 关注与提醒回看」双栏快照视图。
6. **回归与隔离验收**：扩展单元与 Playwright 浏览器验收脚本，仅在 `8784` 隔离夹具实例（`WORKBENCH_FIXTURE_PORT=8784`）下执行全量测试与浏览器 UI 验收，**严禁接触 `8770` 与真实数据库**。

### 9.2 验收命令与 12 项硬性通过标准

```bash
# 代码质量与单元/集成测试
.venv/bin/ruff check backend/src tests scripts/workbench_ui_fixture.py
.venv/bin/pytest -q
npm --prefix frontend run build

# 8784 隔离浏览器验收（受控 Agent + 假飞书 CLI，零真实消息）
WORKBENCH_FIXTURE_DIR="$PWD/.runtime/gemini-design-fixture" \
WORKBENCH_FIXTURE_PORT=8784 \
.venv/bin/python scripts/workbench_ui_fixture.py
node scripts/notification_rules_browser_smoke.mjs
node scripts/workbench_browser_smoke.mjs
```

| 编号 | 验收项 | 期望可观察结果 |
| :---: | :--- | :--- |
| 1 | **默认参数符合决议** | 新配关注规则时，通知方式默认选中 `always_mention_on_hit`；高级策略默认 `on_uncertain = record_only`。 |
| 2 | **三态严格区分** | 缺字段、缺基线、语义超时均返回琥珀色 `uncertain`，绝不伪装成 `not_triggered`；默认不 `@`，切换策略后可 `@`。 |
| 3 | **静默模式生效** | 切为 `only_on_hit` 且规则全部未命中或冷却跳过时，不生成 Outbox 记录，运行详情明确提示未发群消息原因。 |
| 4 | **跨次变化对比 (`delta`)** | `increased` / `new_items` 能正确比对上一次 `completed + execute` 运行；预演区显示基线 Run ID；首次无基线返回 `uncertain`。 |
| 5 | **运行失败与取消隔离** | 任务失败/超时触发 `run_status` 并向原群发出系统异常卡 + `@关注人`；用户主动取消（`cancelled`）默认不发 `@`。 |
| 6 | **冷却去重机制** | 冷却窗口内同 `dedup_key` 二次触发被跳过并写入快照提示；窗口期满或不同 Key 正常 `@`；预演不污染冷却表。 |
| 7 | **自然语言规则编译** | 输入白话后可在弹窗异步编译出规则与可读「规则解释」，支持取消作业，模型不猜测/不生成 `open_id`。 |
| 8 | **语义规则有界兜底** | `semantic` 规则运行在无工具模式下输出三态 JSON；模拟超时/非法 JSON 自动降级 `uncertain`，不影响主卡片送达。 |
| 9 | **切换目标群安全防护** | 修改发送 Bot 或目标群后立即提示旧关注人绑定风险，未确认清理或重选前阻止保存修订。 |
| 10 | **CardKit 与非应用拦截** | 无提及变量的 CardKit 模板或 Webhook/HTTP 动作明确限制并拦截保存，不通过多发一条消息假装同卡提醒。 |
| 11 | **快照与工作台隔离** | 保存新规则后回看历史运行，判定与送达卡片快照完全不变；原 `test_workbench.py` 与 `workbench_browser_smoke.mjs` 全通过。 |
| 12 | **安全与视觉回归** | 1440×900 桌面无横溢/重叠，零真实飞书发送与真实模型开销，日志与代码无敏感信息泄露。 |
