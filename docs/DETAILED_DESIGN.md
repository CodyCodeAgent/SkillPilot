# SkillPilot 模块与详细设计

更新：2026-12-03。业务处理从 Skill 进入 Agent，平台没有执行前业务取数层。

## 1. 模块职责

| 模块 | 职责 |
| --- | --- |
| SkillCatalog | 发布 SKILL.md 和可选资源，校验包内路径、生成 SHA-256 版本 |
| AutomationService | 绑定 Skill、任务要求、参数、工作区、引擎、计划与通知 |
| AdmissionService | 入站认证、触发幂等、同任务互斥、容量与配置快照 |
| Scheduler | 扫描到期计划，原子接纳并推进日程 |
| AgentExecutor | 子进程加载确定版本 Skill，选择本机 Codex CLI 或公开 Cody SDK |
| RuntimeEnvironment | 独立工作区：工作目录与工具环境；独立运行引擎：程序、登录目录、Profile |
| ResultService | 校验 Agent 结果，同事务保存报告、业务状态、事件与 Outbox |
| DeliveryWorker | 独立发送、保存回执、失败退避与未知结果处理 |
| ConnectionVault | 加密模型、环境与通知凭据；提供脱敏配置 |
| QueryService | 查询 Run、工具记录、报告、事件与投递状态 |

平台通用模块不包含具体业务查询、监控 SQL 或业务数据源注册。需要的辅助脚本保存在 Skill 内，由 Agent 决定调用。

当前 SDK 适配使用 `from cody.sdk import Cody` 构建客户端，通过公开 `client.get_runner().run(...)` 执行模型与工具循环。独立项目负责外层 Run；不再套用 Cody 自带工作流审批控制器。工具同时受 Skill 范围、所选环境与宿主账号权限约束。CLI 工具以服务账号身份运行，首版不提供操作系统级多租户隔离。

## 2. Skill 包与版本

标准包的必需文件为 SKILL.md，包含 name、description 的 YAML 头部和 Markdown 指令。可选目录为 scripts/、references/、assets/。平台附加的 skill.json 保存中文名称、参数表单元数据和进一步收窄的 Cody SDK 工具范围，不作为业务流程定义。

脚本属于 Agent 可调用的资源，不设置平台自动执行的脚本入口。仅写 SKILL.md 也可以成为可运行 Skill；Agent 是否能完成任务取决于指令、可用工具、模型和实际权限。

发布 API 接收 manifest、instructions、files。没有 YAML 头部时由平台补齐；已有头部时校验 name 与登记名称一致。文件不能为绝对路径、包含路径逃逸或符号链接；Python 辅助脚本先检查语法。发布后绑定完整 SHA-256 版本，后续编辑产生新版本。

Skill 文件布局保留名称目录，使 SDK 可正常发现：
skills / 名称 / 版本 / 名称 / SKILL.md。

运行前校验包摘要，拒绝发布后被修改的内容。任务升级版本需显式保存，不在每次执行时偷偷读取“最新”。

## 3. 任务定义

任务字段包括 name、skill_name、skill_version、task_prompt、inputs、executor、engine_ref、model_ref、environment_ref、codex_sandbox、trigger、actions、timeout_seconds、enabled。

task_prompt 描述本次要做什么。inputs 为可选结构化业务参数，不是数据源配置。引擎、模型与工作区引用在保存时解析到确定修订；凭据值不进入 Run 快照。

更换 Skill、任务要求、业务参数、工作区或引擎时创建新的 state_epoch，旧运行只能提交到自己的代次。修改日程或通知保持业务状态。修改日程同时产生 schedule_epoch，避免不同计划的触发标识冲突。

新任务默认停用；可以先保存未配置模型的草稿，Cody SDK 执行需要绑定 API 模型，Codex 执行使用 CLI 登录，不要求 model_ref。停用阻止新定时/Webhook 并取消排队，正在运行的 Agent 通过单独取消操作处理。删除软删除且拒绝有活动 Run 的任务。

## 4. Agent 执行协议

平台输入包含 schema_version、run_id、mode、task_prompt、inputs、event、previous_state、Skill 文件位置与运行环境引用。不包含预先取得的业务数据，也不要求 source_refs。

Cody 执行器通过公开 SDK 配置模型、Skill 目录、工作目录、工具范围、前后工具钩子、取消与调用预算。Agent 先加载 Skill，再在运行中选择工具。配置的 MCP 由 SDK 接入；宿主 CLI 使用对应运行环境的 PATH、认证与必要环境变量。

Cody SDK 工具许可由运行环境授予，Skill 只能进一步收窄。SDK include_tools 与执行前钩子共同落实范围；未开放的工具不能仅靠提示词临时获得。exec_command 属于可信代码执行能力，目录限制不等于强操作系统沙箱。

Agent 最终返回统一结果：
schema_version=1、title、body、data、events、state、warnings。
可选 presentation 描述卡片组件与字段绑定；展示建议校验失败时回退基础布局，不影响业务报告。
业务输出格式可以在 Skill 中定义，再归入正文或结构化 data；title/body 用于统一报告和通知。

事件包含稳定 id、type 与 payload。state 缺省/null 保留旧状态，空对象表示清空。Agent 负责根据实际证据判断状态；取数失败不能由平台补造零值。源时间与新鲜度的业务解释由 Skill 处理，平台保留实际工具轨迹供核对。

工具记录来自真实 SDK 钩子或 Codex JSONL 工具事件，记录工具名、参数和有界结果摘要。它们与模型正文分开显示。模型自行描述“已调用工具”不替代工具记录。Codex 工具事件在执行中持续脱敏、限量写入，页面以轮询显示已收到的进度与实际耗时；超时和取消保留已收到的记录。SDK 工具轨迹仍在执行结束后回写，不能把两种执行方式都称为实时直播。不展示模型私有推理。

两种适配器均向 Agent 提供私有 context_file，包含任务参数、已隔离的业务状态与运行标识；Skill 脚本可通过该路径读取输入。文件本身不是业务数据预取，查询数据库、读取文件或请求接口仍由 Agent 根据 Skill 决定并调用工具。

### Codex CLI 执行适配

独立运行引擎配置 kind=engine，包含可选 codex_binary、codex_home、codex_profile。工作区仍使用 environment_ref 绑定，两个对象独立修订与复用。任务 engine_ref 指向已保存的 Codex 引擎时，executor 解析为 codex，model_ref 清空；不指定 engine_ref 时可以使用本机默认 Codex。Skill 中历史 executor 字段只保留包兼容，不再限制任务选择引擎。

子进程调用 codex exec --json --ephemeral，明确选择 read-only 或 workspace-write，禁用交互式提权且不使用绕过沙箱参数。设置工作目录与输出 JSON Schema，通过 stdin 交付任务。先读取固定版本 SKILL.md，由 Codex 自主调用实际工具；平台不预取资料。

Codex 登录与模型/MCP 设置由所选 CODEX_HOME 和已有 Profile 管理，平台不解析或保存登录 Token。命令路径按参数数组调用，支持含空格的可执行文件路径，不经 shell 拼接。只保存白名单配置；程序不可执行、登录失效、任务超时或无效结果会失败，不转成成功报告。

Codex 输出对象使用严格 schema，开放业务对象通过 JSON 字符串传输，再校验为统一 SkillResult。JSONL 事件提供实际命令、MCP 与文件操作摘要；回写 Run 时脱敏。CLI 成功退出但没有完成事件或有效结果，仍记失败。Codex 的文件/MCP/规则权限由其自身配置管理，不声称 SDK 的工具白名单或目录限制对 CLI 生效。

当前每次自动化启动独立 CLI 运行；截图中的 App Server 长会话、审批交互与 Thread 复用不是本次实现。需要对话式机器人时，可以继续增加 App Server 适配，不改变工作区、Skill 和任务的边界。

## 5. 时间、并发、取消与恢复

四类触发为手动、间隔、五字段 Cron 和 Webhook。所有到期比较使用 UTC，页面按任务时区显示；默认 Asia/Shanghai。间隔最低 60 秒，Cron 使用成熟库。

同一幂等键必须对应同一任务、触发类型、模式与事件摘要。重试返回原 Run；内容变化返回冲突。接纳事务同时写 queued Run、配置快照和任务占用；定时还原子推进 next_due。忙碌记录跳过，全局容量满保留到期点，错过周期合并处理。

工作器原子领取 Run 并写 execution_token。整体超时覆盖 Agent SDK / Codex CLI 和工具调用。子进程以独立进程组启动，先登记进程身份再交付输入；取消与超时回收进程组。Linux 设置父进程退出保护。

queued 可直接 cancelled；running 先 cancelling 再 cancelled。结果提交只接受 running 和匹配 token，拒绝迟到结果。结果事务先完成则取消不能回滚。

服务启动先取得单实例锁，恢复迁移与配置，再开后台循环。queued 保留；running 中断且不自动重放；sending 投递标 unknown。旧进程身份核实后再清理，不能凭复用的 PID 终止无关进程。

## 6. 结果与通知事务

正式运行成功后，一个 SQLite 写事务完成：校验 token、保存结果与文本产物、提交 state、消费业务事件、创建 Outbox、写 Run 终态并释放占用。

preview 同样运行 Agent，保存本次结果，但不提交业务 state、消费事件或创建平台外发动作。Agent 已获准工具仍可能有副作用，预览不能描述成任意工具的无副作用沙箱。

通知支持保存 Markdown 报告、飞书群机器人、飞书应用机器人和结果 HTTP Webhook。when=always 每次成功执行；when=on_event 只消费新事件。去重键由任务、状态代次、动作、目标与事件 ID 组成。

Outbox 固定目标修订、渲染内容和幂等标识。投递失败只处理原 Delivery，不重跑 Agent。有效回执记 sent；超时或中断导致结果不确定时记 unknown。unknown 重试需要操作者核实未接收并说明，保留原幂等标识。

### 通用卡片与样式版本

卡片设计页读取已有运行或样例结果，根据 Agent/Skill 展示建议生成 CardSpec，可预览、调整和保存。正式运行接纳时固定默认或指定样式，完成时编译飞书 JSON 2.0 原生组件并写入 Run 上下文与 Outbox；已生成的通知不受后续样式修改影响。新增 card_designs、card_design_versions、card_defaults 三表。详细组件、API 与协议见 [通用卡片设计](card-designer.md)。

### 飞书身份与目的地

通知渠道区分工作台账号、飞书用户与应用 Bot。Feishu 适配器使用后端机器上配置的 lark-cli：只读状态查询展示已校验身份；群列表按 Bot 成员身份分页读取；保存时再次查询同一页，只有当前 Bot 已加入的群才能成为已核验目标。

新目标沿用 feishu_app 类型，config.transport=lark_cli，保存 cli_profile、app_id、bot_open_id、bot_name、chat_id、chat_name。已有 App ID/Secret 目标与群 Webhook 保持兼容。投递前按固定 Profile 核对应用和 Bot，调用 CLI 时显式 --as bot，复用投递幂等标识；身份不一致不发送，缺可信回执记 unknown。运行详情按本次固定目标修订读取展示信息，消息状态前置，原始技术回执折叠。

扫码授权分成发起与完成两次请求。发起时只申请 im:chat:read，原样返回验证链接并生成二维码；短期 device_code 仅在服务端内存，绑定当前工作台会话并设置到期时间。用户完成扫码后显式校验；取消、过期或服务重启丢弃待完成会话。CLI 继续维护自己的 Token，平台不将个人 Token 复制进数据库。此设计不是多用户 OAuth 托管。

新增管理接口：GET notifications/feishu/status、GET notifications/feishu/groups、POST notifications/feishu/targets、POST notifications/feishu/login、POST notifications/feishu/login/{id}/complete、DELETE notifications/feishu/login/{id}，均受管理员会话保护，写入要求 CSRF。CLI 调用有超时、输出上限与进程回收。

平台本地事务不包含外部请求，不承诺跨系统 exactly-once。Agent 自行通过工具造成的业务写入也不属于 Outbox 事务，因此中断后不能盲目重放整个 Skill。

## 7. 数据模型

| 表 | 核心用途 |
| --- | --- |
| skills / skill_versions | 名称、不可变内容摘要、包位置与发布信息 |
| automations / automation_revisions | 当前任务、历史定义、日程与状态代次 |
| automation_states | Skill 返回的每任务业务状态 |
| connections / connection_versions / secrets | 运行引擎、模型、工作区、通知目标及加密凭据 |
| runs / run_events | 配置快照、Run 状态、Agent 轨迹、结果与错误 |
| artifacts | 按 Run 归属的 Markdown 文本产物 |
| outbox / delivery_attempts | 外发意图、尝试与回执 |
| event_consumptions | 业务事件消费去重 |
| admins / auth_sessions / audit_events | 单管理员认证、会话与操作审计 |
| settings / schema_migrations | 非敏感设置、恢复暂停标记与迁移版本 |

所有写入是短事务；网络、Agent 与工具运行不在 SQL 写事务中。首版文本产物与结果统一存入本地 SQLite。

## 8. 管理 API

统一 /api/v1，管理员会话登录、写操作 CSRF、入站 Webhook 独立 token。错误使用 code/message 和 request_id；不回显口令或完整认证错误。

| 接口 | 用途 |
| --- | --- |
| POST auth/login、auth/password、auth/logout；GET auth/session | 登录、初始密码更换与退出 |
| GET skills；POST skills/{name}/versions | Skill 列表与版本发布 |
| GET skills/{name}/versions/{version} | 查看 SKILL.md、参数与附加文件 |
| GET/POST automations；GET/PUT/DELETE automations/{id} | 任务创建、查询、带 expected_revision 修改与软删除 |
| POST automations/{id}/runs | 指定 preview/execute，以 Idempotency-Key 发起 |
| POST automations/{id}/webhook-token；POST hooks/{id} | 入站 token 与外部事件触发 |
| GET runs、runs/{id}、runs/{id}/events | 状态、结果与实际执行记录 |
| POST runs/{id}/cancel；GET runs/{id}/artifacts/{id}/download | 取消与按归属下载 |
| GET/POST connections；GET/PUT connections/{id} | 工作区、运行引擎、API 模型与通知目标 |
| POST connections/{id}/test | 检查指定 Codex 引擎登录、静态配置或显式发送测试卡片 |
| POST runtimes/codex/check | 重新检测服务账号默认 Codex 位置与登录；不发起模型任务 |
| GET deliveries；POST deliveries/{id}/retry | 查询与单独处理投递 |
| GET settings、health/live、health/ready | 配置视图与服务诊断 |

没有“数据源中心”接口，也没有“业务步骤 DAG”接口。

## 9. 真实监控 Skill

监控读取方法写在 pre-review-monitor/SKILL.md 与 scripts/collect.py 中。Agent 读取指令后，通过 exec_command 执行该辅助脚本，脚本只读原监控 SQLite，再由 Agent 按口径生成简报。

快照路径是这个 Skill 的业务参数，不是全平台必须配置的数据源。平台无需知道监控表名或指标口径。原采集器继续负责生产取数、限流和原告警。
