# CodyAutomation 模块与详细设计

日期：2026-12-03。状态：待实现的设计契约。总体职责见 [整体架构](ARCHITECTURE.md)。

## 1. 模块划分

| 模块 | 输入与输出 | 拥有的职责与数据 | 不承担的职责 |
| --- | --- | --- | --- |
| SkillCatalog | 业务包 → 不可变版本 | 校验名称、文件、入口、参数说明，计算版本摘要 | 触发任务、读取渠道凭据 |
| AutomationService | 任务配置 → 修订与 next_due | 绑定 Skill/连接/动作，维护启停与业务状态代次 | 执行业务代码 |
| AdmissionService | 触发命令 → Run ID | 鉴权后去重、互斥、队列限额和配置快照 | 等待任务结束 |
| Scheduler | 当前时间与到期计划 → 接纳命令 | 计算日程、合并错过周期、记录忙碌跳过 | 执行脚本或外发 |
| RunWorker | queued Run → 执行结果 | 有限并发、超时、取消、执行事件和子运行引用 | 直接管理消息重试 |
| ExecutorRegistry | 执行上下文 → SkillResult | 选择脚本或 AI 适配器，落实执行器契约 | 解析任意上游命令 |
| SourceRegistry | 源引用与查询 → DataSnapshot | 连接与权限、源时间、读取错误归一化 | 决定发送目标 |
| ResultService | SkillResult → 本地事务提交 | 校验、报告、游标、事件消费、Outbox、Run 终态 | 在事务内调用外部服务 |
| DeliveryWorker | Outbox → 回执或明确状态 | 目标修订、幂等键、适配器、退避与未知结果 | 重跑 Skill |
| ConnectionVault | 凭据写入与引用 → 受控明文 | 加密、服务端解析、轮换与脱敏 | 向页面回显密钥 |
| QueryService | 查询条件 → 任务/运行/报告/投递视图 | 分页、鉴权、产物归属校验 | 改写业务结果 |

核心端口采用类型接口隔离，以下签名用于约束职责，不是已实现代码：

```python
from typing import Any, Protocol

class Executor(Protocol):
    async def execute(self, context: dict[str, Any]) -> dict[str, Any]: ...

class SourceAdapter(Protocol):
    async def read(self, query: dict[str, Any], context: dict[str, Any]) -> dict[str, Any]: ...

class ActionAdapter(Protocol):
    async def send(self, intent: dict[str, Any], context: dict[str, Any]) -> dict[str, Any]: ...
```

这些端口的正式实现需使用下文的类型模型替代通用字典，并保留相同业务语义。

## 2. 业务包与版本

### 2.1 业务包结构

```text
skills/daily-report/
├── SKILL.md       名称、描述与业务规则
├── skill.json     协议版本、执行器、入口、参数和工具声明
└── run.py         脚本型入口，可选
```

示例 `skill.json`：

```json
{
  "schema_version": 1,
  "name": "daily-report",
  "display_name": "业务日报",
  "executor": "script",
  "entrypoint": "run.py",
  "input_schema": {
    "window_hours": {"type": "number", "label": "统计小时数", "default": 24, "min": 1, "max": 168}
  },
  "required_sources": {},
  "allowed_tools": [],
  "defaults": {"window_hours": 24}
}
```

首版 input_schema 是受支持字段的表单元数据，不冒充完整 JSON Schema 引擎。服务端按类型与范围校验通用字段，业务包继续校验业务参数。AI 包声明执行器 `cody` 和获准工具，不注册 Python 入口。

### 2.2 发布语义

发布时对规范化 manifest 和包内文件内容计算 SHA-256，完整摘要作为 version_id，界面显示短摘要。入口必须位于包内，拒绝路径逃逸、外部符号链接和未声明的入口类型。

先写临时版本目录并校验，再原子改名到不可变目录，最后登记数据库可用版本。文件写入失败不得登记；未登记的孤立目录可以后续清理。已发布版本只读，编辑产生新版本。

任务绑定 version_id。任务运行时读取该版本，不能按“最新版本”临时替换。版本删除或归档不得破坏已绑定任务与历史 Run 的可追溯性。

## 3. 任务、连接与业务状态

任务定义包括：id、name、skill_name、skill_version、executor、inputs、trigger、actions、timeout_seconds、enabled，以及连接引用。调度字段为手动、间隔、五字段 Cron 或 Webhook，默认时区 Asia/Shanghai。

连接分为数据源、模型配置和发送目标。模型修订保存服务地址、模型名和凭据引用；目标修订保存目的地、消息格式和凭据引用。Run 接纳时冻结修订引用；凭据值不进入快照。

任务保存时解析并绑定确定的连接修订；编辑连接不会静默改动既有任务。管理员显式将新修订应用到任务时生成任务修订。数据源更换地址、数据集或查询语义时同步创建新的 state_epoch；同一密钥引用的正常轮换不改变状态代次。

### 3.1 修订与状态代次

编辑任务产生 definition_revision。每次 Run 保存完整非敏感配置快照、Skill 版本、连接修订与 state_epoch。

只改时间、标题或结果动作时保留业务状态代次；更换 Skill 版本或业务输入时，首版默认创建新的 state_epoch 并从空状态开始，页面提示这一后果。旧 Run 只能写回自己的代次，不能污染新规则的游标。

凭据轮换可以更新相同密钥引用的值，但改变模型端点、收件群或 Webhook URL 需产生配置修订。已排队投递继续使用原目标修订，重新路由需单独授权并记录，不能静默改地址。

### 3.2 启停与删除

停用阻止新的定时/Webhook 接纳，并取消尚未开始的 queued Run；正在运行的任务继续，由单独取消接口处理。停用任务仍允许显式手动试跑，页面预先展示是否会外发及发送目标。

删除采用软删除，存在活动 Run 时返回冲突。运行、报告、事件和回执独立保留，不级联删除历史证据。

## 4. 执行输入输出协议

### 4.1 输入上下文

```json
{
  "schema_version": 1,
  "run_id": "run_example",
  "mode": "execute",
  "inputs": {"window_hours": 24},
  "event": {},
  "state": {},
  "trigger": {"kind": "schedule", "time": "2026-12-04T01:00:00Z"},
  "source_refs": {"monitor": {"id": "monitor-local", "revision": 1}},
  "sources": {
    "monitor": {
      "data": {"count": 23},
      "source_time": "2026-12-04T00:59:00Z",
      "read_time": "2026-12-04T01:00:00Z",
      "freshness": "fresh",
      "source_revision": 1
    }
  }
}
```

source_refs 是按别名组织的连接修订引用，不是数据库口令、模型 Key 或任意宿主路径。后台按连接与执行器策略提供读取能力；sources 是执行前读取的快照，以上数值仅为协议示例。JSON 时间统一为带时区的 UTC ISO 8601，数据库用 UTC 毫秒整数，页面按任务时区展示。

### 4.2 结果上下文

```json
{
  "schema_version": 1,
  "title": "业务日报",
  "body": "最近 24 小时的业务统计。",
  "data": {"count": 23},
  "events": [{"id": "pending-high:1", "type": "threshold.crossed", "payload": {"value": 23}}],
  "state": {"above_threshold": true},
  "warnings": []
}
```

title 必填，最长 300 字符；body、data、events、warnings 缺省为空，拒绝未知根字段。事件 id/type 必须为非空字符串，事件总数最多 100。state 缺省或 null 表示保留旧状态，显式空对象表示清空。首版默认 body 的 UTF-8 编码上限 128 KiB、整个结果 JSON 上限 200 KiB，执行输入与源快照合计上限 1 MiB；超限明确失败。调整上限必须通过服务配置并保持 API 与执行器一致。

脚本 stdin 接收 JSON，stdout 只输出结果 JSON，stderr 用于受限日志。AI 输出先校验，允许在预算内做一次格式修正；最终仍不合法则失败，不生成成功报告或外部动作。

数据来源与时间作为统一 provenance 记录。脚本负责其业务源口径；AI 工具读取的来源、时间和错误由平台记录，不采用模型自行编造的源时间作为事实。

### 4.3 源读取如何交给脚本

首版脚本使用“执行前取数”：任务的源连接修订声明受支持的读取操作、参数映射和最大返回量。工作器调用 SourceRegistry 后，将快照以 `sources` 对象加入输入上下文，键为源别名。每个快照包含 data、source_time、read_time、freshness 和 source_revision。无源任务得到空对象。

Skill 的 required_sources 声明别名与所需操作；任务以 source_refs 将别名绑定到连接修订。发布任务时检查缺项与操作匹配，不能在执行时临时读取未绑定连接。AI 任务还显式绑定 model_ref；无 AI 的任务不要求模型连接。

脚本获得业务数据和来源信息，不获得解密后的渠道凭据。首版覆盖固定 HTTPS JSON 读取与监控只读快照适配；查询参数只允许映射到已声明的输入字段，不执行模板表达式。监控查询由业务插件提供，不把生产 SQL 写进调度核心。复杂数据库查询及脚本执行中的动态取数后续另设适配器。

AI 可按获准工具动态取数，由同一 SourceRegistry 处理权限和来源记录。平台保存实际读取轨迹；模型生成的 data 或 sources 文本不能覆盖这些轨迹。

### 4.4 数据新鲜度

源适配器返回数据、源时间、读取时间和 fresh/stale/unavailable 状态。默认过期数据可以生成带警告的历史报告，但保留业务游标，并阻止依赖新鲜数据的业务 HTTP 动作。数据缺失不得伪装为正常零值。

任务可以选择严格失败策略。监控过期提示与业务条件事件分开定义；源健康事件需要稳定标识，避免因游标保留而重复通知。

## 5. 执行与并发控制

### 5.1 触发接纳

接纳顺序为：鉴权与体积检查 → 查幂等记录 → 校验任务状态 → 检查同任务活动 Run → 检查全局队列 → 同一事务插入 queued Run、配置快照与触发标识，并设置任务占用。

同一幂等键必须对应相同请求摘要；重试时参数、事件或执行模式不同则返回 IDEMPOTENCY_MISMATCH，不能将一次新操作误认成旧操作。定时触发的键由任务 ID、计划代次与计划时刻生成；修改计划产生新的计划代次。

定时触发还在该事务内推进 next_due。重复事件返回原 Run ID；同任务忙碌返回 409；队列满返回 429。定时忙碌记录跳过后推进，容量满则保留该到期点，恢复容量后合并处理。

手动、间隔、Cron、Webhook 为任务级四类触发配置；执行上下文将 Cron/间隔统一标为 schedule 来源。间隔以保存时确定的锚点计算，最低 60 秒；Cron 使用五字段表达式与 IANA 时区库，不能手写字符串解析。所有到期比较使用 UTC；夏令时的重复本地时间可以对应不同 UTC 时刻，缺失的本地时刻不补造。错过多个时点仅接纳最近一个已到期时点，然后计算下一时点。

### 5.2 工作器

执行工作器原子领取 queued Run，写入 running 与 execution_token。异步执行不占数据库事务。ResultService 提交时必须匹配 running 状态与 token，防止取消后迟到结果被提交。

timeout_seconds 从领取后开始计入单调时钟，包含取数、执行与允许的格式修正。各外部调用还需设置不超过剩余预算的超时，不能在阶段切换后重新获得一整份预算。

脚本使用参数数组启动固定入口，限制环境变量、工作目录、时长与输出。超时或取消要终止并回收进程组，不能只停止等待。SDK 执行使用公开取消与预算能力；其效果需以适配测试确认。

首版脚本由可信管理员维护，目录约束与受限环境不等于操作系统沙箱。标准发行包是否包含额外隔离后端，不改变这一权限边界。

### 5.3 取消与恢复

queued 可以直接 cancelled；running 先转 cancelling，再回收执行资源并写 cancelled。若结果事务先完成，取消返回冲突。取消不撤销已提交的消息或外部业务动作。

重新取得单实例锁后：queued 继续等待；running 转 interrupted，不自动重跑；cancelling 收敛为 cancelled；sending 投递转 unknown。用户决定是否创建新的执行，旧的幂等触发标识仍指向原 Run。

子进程清理是就绪前置条件。托管方式优先使用进程组/cgroup 清理；备用后台方式记录进程身份与启动时间，确认旧子进程退出后才释放其资源。不能只凭可复用的 PID 终止进程，无法确认归属时启动需报错等待处理。结果 token 只能阻止迟到的本地提交，不能撤销任意脚本已造成的外部写入。

### 5.4 预览与正式执行

手动入口支持 mode=preview 或 execute，默认 preview。预览保存自己的运行和报告，不提交业务游标、事件消费或外部投递；定时与 Webhook 使用 execute。预览仍受权限、超时和同任务互斥约束。

预览只约束平台负责的状态与动作，不能撤销脚本自行发出的外部写入。业务包应遵循“源读取、结果返回、平台动作写入”的分工，不能将预览描述成不受约束脚本的无副作用沙箱。

## 6. 结果事务与事件消费

业务执行和 JSON 校验成功后，在一个 SQLite 写事务中完成：

1. 校验 Run 状态与 execution_token。
2. 保存结果 JSON 与所选 Markdown/JSON 文本产物。
3. 写入本 Run 对应 state_epoch 的新业务状态。
4. 对每个动作筛选新事件，登记事件消费记录和投递意图。
5. 写输出事件、标记 Run completed、释放活动占用。

事务失败则全部回滚。失败运行另用短事务保存错误与释放占用。首版不在这个原子提交中加入外部大文件存储，后续若引入对象存储需要单独设计引用与恢复。

事件消费唯一键为 `(automation_id, state_epoch, action_id, target_id, event_id)`。一批结果存在新事件时可以合并为一条投递，记录这些事件与 delivery_id 的关联，避免两批部分重叠事件重复消费。

消费记录在投递意图保存时产生，不等待消息送达；发送失败由原 Outbox 继续处理。更换凭据或模板不会自动重放旧事件。历史重放不属于首版隐式行为。

## 7. 投递适配与模板

Action kind 为 artifact、feishu_app、feishu_webhook 或 http，外发动作必须与目标类型一致。action_id 在修订和重排时保持稳定，新建动作才生成新 ID。

`when=always` 表示每次符合策略的成功运行都执行；`when=on_event` 表示仅对新业务事件执行，可以再指定 event_types。artifact 表示生成可下载的格式化文本产物；结果 JSON 与运行记录始终保存。依赖新鲜数据的 HTTP 动作默认 requires_fresh_data=true，不因 Skill 返回一个事件而绕过新鲜度检查。

Outbox 保存已经渲染的内容、结构化动作数据、target_id、target_revision、run_id、稳定 idempotency_key、状态和尝试信息。它不保存解密后的模型或飞书密钥。

| 适配器 | 成功判断 | 幂等与重试 |
| --- | --- | --- |
| 飞书应用机器人 | 原生接口成功且有有效消息编号 | 采用官方接口支持的稳定请求标识，能力在实现时按官方契约验证 |
| 飞书自定义机器人 | HTTP 与业务成功码都符合契约 | 不假定其支持通用幂等；不确定结果转 unknown |
| 通用 HTTPS | 符合预先配置的业务回执契约 | 只有接收端声明支持幂等时才自动重试可能产生副作用的请求 |

模板仅进行受支持的变量替换与结构化字段映射，不执行表达式或任意代码。首版提供日报和事件卡片样式，以及标题、正文和必要字段配置；任意可视化卡片设计器留后续。

适配器返回 sent、retryable、failed 或 unknown 的归一化结果。对明确可安全重试的临时错误采用有上限退避；缺回执、超时或发送中退出不能自动当作失败重发。投递 sent 代表适配器回执确认，不代表成员已读。

failed 可以单独重试；unknown 必须提交“已核实目标未收到”的确认和说明，操作记审计，始终复用原投递幂等键。

自动重试默认最多 5 次尝试，首发之后的退避为 2、5、15、60 秒并加入小幅随机抖动；服务可降低上限。该策略只用于适配器明确认定可安全重试的结果，不能把 unknown 放入这一循环。人工重试增加原投递的尝试记录，不删除旧回执与错误。

## 8. 数据模型

所有外键启用约束，写入使用短事务；名称与逻辑 ID 分开，历史对象不因改名丢失关联。

| 表 | 关键字段 | 约束与用途 |
| --- | --- | --- |
| skills | name、display_name、latest_version、archived | name 唯一；保存目录入口 |
| skill_versions | skill_name、version_id、manifest、package_path、created_at | 联合主键；不可变内容与摘要 |
| automations | id、current_revision、schedule_epoch、enabled、next_due_ms、active_run_id、deleted_at | 到期索引；活动占用与软删除 |
| automation_revisions | automation_id、revision、definition_json、state_epoch | 联合主键；保留配置版本 |
| automation_states | automation_id、state_epoch、state_json、updated_at | 联合主键；不同业务代次隔离 |
| connections / connection_versions | id、kind、revision、encrypted_config、secret_refs | 统一保存源、模型和目标修订；API 脱敏 |
| secrets | id、ciphertext、updated_at | 密钥值单独加密，不进入业务快照 |
| runs | id、automation_id、revision、skill_version、state_epoch、mode、status、trigger_key、request_digest、context_json、result_json、execution_token、error、timestamps | trigger_key 唯一；按任务和状态查询 |
| run_events | id、run_id、sequence、event_type、payload、created_at | `(run_id, sequence)` 唯一；可顺序回读 |
| artifacts | id、run_id、name、mime_type、content、created_at | 首版文本内容保存在 DB；按 Run 归属下载 |
| outbox | id、run_id、action_id、target_id、target_revision、payload、idempotency_key、status、attempts、next_due_ms、receipt、error | 幂等键唯一；pending 与 next_due 组合索引 |
| event_consumptions | automation_id、state_epoch、action_id、target_id、event_id、delivery_id | 业务事件消费唯一键；关联投递 |
| audit_events / auth_sessions | actor、operation、object_id、time / session_hash、expires_at | 操作审计与会话；不记录凭据 |
| admins / service_tokens | login、password_hash / token_hash、enabled、expires_at | 密码使用成熟哈希实现；服务令牌仅保存摘要 |
| settings / schema_migrations | key、value / version、applied_at | 非敏感服务设置、恢复暂停标记和数据库迁移版本 |

schema_version 与迁移记录用于升级。关键索引覆盖 enabled/next_due、queued Run、任务历史和待投递项。单实例并不免除写竞争与 SQLITE_BUSY 处理，需设置有限 busy_timeout 和明确错误，不无限等待。

## 9. HTTP API 设计

统一前缀 `/api/v1`，管理接口需管理员会话或显式服务令牌。列表使用 cursor、limit（默认 50，最大 100）；所有公开响应排除凭据和执行 token。

| 方法与路径 | 用途与关键约束 |
| --- | --- |
| POST `/auth/login`；POST `/auth/logout` | 登录、退出；会话 Cookie、失败限流与审计 |
| GET `/skills` | 列出业务技能与最新版本 |
| POST `/skills/{name}/versions` | 校验并发布不可变版本 |
| GET `/skills/{name}/versions`；GET `/skills/{name}/versions/{version}` | 查看版本与脱敏业务包说明 |
| GET/POST `/automations` | 列表、新建；创建时解析确定版本与连接 |
| GET/PUT/DELETE `/automations/{id}` | 读取、按 expected_revision 更新、软删除 |
| POST `/automations/{id}/runs` | 手动执行；要求 Idempotency-Key，返回 202 与 Run ID |
| POST `/automations/{id}/webhook-token` | 生成/轮换入站 token，一次性返回明文；保存摘要 |
| POST `/hooks/{id}` | 独立 token 鉴权、事件幂等与体积限制，只有该精确路由跳过管理登录 |
| GET `/runs`；GET `/runs/{id}`；GET `/runs/{id}/events` | 查询状态、报告与按序事件 |
| POST `/runs/{id}/cancel` | 取消排队或执行，完成后不回滚 |
| GET `/runs/{id}/artifacts/{artifact_id}/download` | 验证 Run 与产物归属后下载 |
| GET/POST `/connections`；GET/PUT `/connections/{id}` | 管理数据源、模型与发送目标；更新产生修订 |
| POST `/connections/{id}/test` | 用户显式测试，区分只读连接检查与会发送卡片的测试 |
| GET `/deliveries` | 按 Run、目标或状态查询投递 |
| POST `/deliveries/{id}/retry` | 只重试投递，unknown 需确认未收到 |
| GET `/settings`；PUT `/settings` | 非敏感服务配置，限制可改字段 |
| GET `/health/live`；GET `/health/ready` | 存活与就绪，只返回必要状态 |

Idempotency-Key 的命名空间包含任务与触发类型；客户端在同一次用户操作或同一上游事件的重试中复用该键。Run 状态与投递状态使用独立字段。

错误结构统一为 `error.code / message / details` 与 request_id。401/403 表示认证或权限问题，404 表示对象或产物归属不存在，409 表示修订或活动冲突，413 表示体积超限，422 表示参数无效，429 表示限流/队列满，503 表示依赖暂不可用。

业务错误码至少包括 MODEL_NOT_CONFIGURED、EXECUTOR_UNAVAILABLE、SOURCE_UNAVAILABLE、SOURCE_STALE、INVALID_SKILL_RESULT、IDEMPOTENCY_MISMATCH、RUN_INTERRUPTED 和 DELIVERY_UNKNOWN。错误展示不回显模型 Key、Webhook URL、原始认证响应或数据库口令。

### 9.1 新建任务与试跑示例

创建时可以显式使用 skill_version=latest，由服务端解析为已发布的确定摘要并存入修订；后续定时执行不再临时查找最新版本。

```json
{
  "name": "业务日报",
  "skill_name": "daily-report",
  "skill_version": "latest",
  "executor": "script",
  "enabled": false,
  "inputs": {"window_hours": 24},
  "trigger": {"kind": "cron", "cron": "0 9 * * *", "timezone": "Asia/Shanghai"},
  "timeout_seconds": 120,
  "actions": [
    {"id": "report", "kind": "artifact", "when": "always"},
    {"id": "notify", "kind": "feishu_webhook", "target_id": "target_test", "when": "always", "template": "{{title}}\n\n{{body}}"}
  ]
}
```

其中 daily-report 和 target_test 必须预先存在。对该任务的手动试跑请求携带 Idempotency-Key，请求体为：

```json
{"mode":"preview","event":{}}
```

返回 202 与 `run_id / duplicate / status`，通过 Run 查询接口读取后续结果。更新任务必须携带 expected_revision，冲突时读取最新定义后重新编辑，不静默覆盖。

## 10. 认证、凭据与访问范围

首版单管理员，首次启动生成初始登录信息并引导修改。管理会话采用 HttpOnly、SameSite Cookie；写操作提供 CSRF 防护；生产入口使用 HTTPS。入站 Webhook 使用独立随机 token、恒定时间比较、体积限制和限流。

采用成熟加密库加密连接中的敏感字段，主密钥在数据库之外管理。Webhook URL 也按敏感配置处理；明文不进入 Outbox、日志、普通 GET 响应或浏览器持久存储。备份数据库时需安全备份匹配的主密钥，否则无法恢复外部连接。

通用 HTTP 目标默认要求 HTTPS，禁止 URL 内嵌用户名密码和重定向；默认限制本地、元数据地址及私网目的地。内部业务入口通过管理员配置的精确域名/网络白名单启用，不能由事件正文临时决定目标。

不新增任意宿主目录浏览与任意 Shell API。脚本属于管理员授予的代码执行能力；已知凭据脱敏不等于任意业务日志都已匿名化。

## 11. 代码组织与施工边界

```text
CodyAutomation/
├── backend/src/codyautomation/
│   ├── api/                 管理、查询、鉴权与 Webhook
│   ├── domain/              业务类型、状态与规则
│   ├── services/            Catalog、任务、接纳、结果与查询
│   ├── workers/             调度、执行、投递与恢复
│   ├── ports/               存储、源、执行器与动作接口
│   ├── adapters/            SQLite、脚本、Cody、HTTP 与飞书
│   └── bootstrap/           配置、迁移、锁、日志与生命周期
├── frontend/                独立工作台
├── skills/                  内置示例与业务包
├── deploy/                  原生与容器安装
├── tests/                   独立项目测试
└── docs/                    本设计基线与使用文档
```

保留旧项目中已验证的协议思想、业务口径、表单经验和卡片逻辑，按上述端口迁移。运行权威、事务边界、凭据与版本管理需要按新项目实现；不能仅更换包名后沿用内部依赖。

完整流程见 [运行流程与时序](FLOWS_AND_SEQUENCES.md)，测试和上线前提见 [交付与验收](DELIVERY_AND_ACCEPTANCE.md)。

## 12. 真实监控 Skill 的落地示例

该插件作为首个业务验收对象，名称为 monitor-daily-report，默认脚本执行。它声明名为 monitor 的必需数据源，操作为 snapshot；任务绑定原监控的只读快照连接。平台不接管原采集器的生产访问、限流、退避和原有告警。

业务包的 SKILL.md 说明统计窗口、指标来源、异常与数据缺失的处理方式；参数表单先提供统计小时数与是否显示明细。源适配器读取既有快照，按原有表结构和口径输出确定性统计，再由 run.py 生成标题、正文、结构化数据和警告。实际字段必须在接入时核对原库，不预设某个缺失字段等于零。

先创建停用任务，配置每天 09:00、Asia/Shanghai，动作选择保存报告与飞书测试目标。预览核对窗口、源时间和指标样本；显式测试目标后再启用。一次验收要同时关联计划时刻、Skill/源版本、Run、报告、Delivery 和回读的消息，不能用手工发送卡片替代真实定时链路。

日报验证通过后，同一平台可以换成其他 Skill 和数据源，承载数据收集、周期汇总或条件事件；新增场景无需在调度核心增加特定业务分支。
