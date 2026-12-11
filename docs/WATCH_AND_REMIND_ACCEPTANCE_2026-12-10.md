# SkillPilot 关注与提醒：Phase 1 + Phase 2 交付与隔离验收报告

日期：2026-12-10。施工基线：`feat/standalone-core`，HEAD `f49269ab75e0c14e52935d6823d9f223efa3d41d`。

**功能实现及隔离验收完成，后经用户授权已部署 8770，未提交、未推送。** 全量 pytest **189 passed**；Ruff、TypeScript/Vite 构建通过；关注功能 **12/12** 项和原工作台 **6/6** 组浏览器验收通过。两位独立评审者分别完成视觉检查、真实页面 UX 走查，相关问题已修正并由实施者复验。部署与实际页面只读验证见第 8 节。

依据：[设计规范](watch-and-remind-design.md)、[Gemini 交接](GEMINI_HANDOFF_2026-12-10.md)、[视觉规范](../DESIGN.md)及三张桌面设计稿。没有新增手机端适配、第二套组件库或业务编排器。

## 1. 安全边界与版本状态

以下记录施工及 8784 隔离验收阶段的边界；后续用户明确授权的 8770 部署单独记录于第 8 节。

- 运行服务只使用 `127.0.0.1:8784`，数据根目录为 `.runtime/watch-remind-phase12/verified-fixture`，Agent 与飞书 CLI 都是合成夹具。
- 未对 8770 执行启动、停止、重启、替换或部署操作；未操作其发布静态资源，也未读写真实数据库及 `.runtime/data/`。
- 没有触发真实任务、真实模型请求或真实飞书消息。浏览器中的结果、身份、群成员与 `om_test_receipt` 均为合成数据或假 CLI 回执。
- 没有 commit、push、远端合并或远端修改。`.runtime/` 没有被 Git 跟踪，凭据、数据库和本机证据不会随普通源码提交进入仓库。
- 本轮在已有未提交工作区上施工。`git status` 中部分工作台文件、视觉文件及交接文档的修改/未跟踪状态在施工前已经存在，不能把整个工作区 diff 当成本轮独占修改。

### 受保护内容

施工前保存 SHA-256 和已有 API 源码块，验收后逐字比较。以下 **7/7 文件完全一致**：

| 文件 | 结果 |
| --- | --- |
| `backend/src/codyautomation/workbench.py` | SHA-256 一致 |
| `frontend/src/TaskWorkbench.tsx` | SHA-256 一致 |
| `frontend/src/RunHistory.tsx` | SHA-256 一致 |
| `frontend/src/LegacyImport.tsx` | SHA-256 一致 |
| `tests/test_workbench.py` | SHA-256 一致 |
| `scripts/workbench_browser_smoke.mjs` | SHA-256 一致 |
| `docs/workbench.md` | SHA-256 一致 |

规范所保护的五个处理函数 `task_enabled`、`configuration_check`、`preview_legacy`、`import_legacy_task`、`legacy_runs` 的原有源码块也 **5/5 完全一致**。

完整比较：[施工前基线](../.runtime/watch-remind-phase12/protected-baseline.json)、[最终保护校验](../.runtime/watch-remind-phase12/protection-result.json)。这些链接指向本机忽略目录。

## 2. 按规范六步完成的实现

| 顺序 | 实现 | 主要文件 |
| --- | --- | --- |
| 1. 模型与存储 | `Watcher`、`StructuredCondition`、四个 delta 算子、`WatchRule`、`WatchPolicy`、Action 的两种通知模式；旧 `mention_rules` 只读转换；新增两张表及回执时间查询索引 | `domain.py`、`store.py` |
| 2. 三态与冷却 | 四种规则统一输出 `triggered/not_triggered/uncertain`；ALL/ANY 三值逻辑；缺字段、类型错误、缺基线及无效输出明确无法判断；按事项或整条规则冷却；静默门控；系统异常卡与同卡顶部提及 | `notification_rules.py`、`delivery.py` |
| 3. 编译与语义 | 自然语言异步编译、幂等、取消、并发限制、180 秒限时；复用 CLI/API 连接；优先确定条件；样例冻结与账号标识过滤；运行时语义判断单独限时 25 秒，异常回退 uncertain | `watch_drafts.py`、`watch_cli_policy.py`、现有执行适配器 |
| 4. 生命周期与 API | complete/fail 统一判定；只选前一次 completed+execute 作为基线；Outbox 入队与冷却更新同事务；预演无业务写入；冻结规则、人员、目标和卡片；开放 `/notifications/watch/*`；从持久化投递尝试读回发送时间 | `automations.py`、`api.py`、`runtime.py` |
| 5. 桌面页面 | 结果与通知子页签、默认关注人、两种通知方式、规则卡、自然语言编辑、四类高级条件、三态预演、切换 Bot/群的失效拦截、不可变历史回看；官方模板可声明提及变量 | `WatchRulesPanel.tsx`、`WatchRuleModal.tsx`、`WatchPeople.tsx`、`WatchRunDetail.tsx`、`watch.ts`、`watch.css`、`main.tsx`、`ui.tsx`、`CardTemplateStudio.tsx` |
| 6. 验收 | 全量回归、原工作台回归、12 项关注验收、1440×900 截图、独立视觉/UX 检查及修正后自查 | 四个 `test_watch_*.py`、隔离夹具与浏览器脚本 |

上表中的后端文件位于 `backend/src/codyautomation/`，前端文件位于 `frontend/src/`。

### 关键行为

- 默认 `always_mention_on_hit`、`on_uncertain=record_only`、新规则冷却 60 分钟。未启用关注规则的任务继续使用原 `when` 行为。
- `only_on_hit` 没有最终提醒时不创建 Outbox，快照保留 `only_on_hit_no_trigger`；全部冷却跳过也适用。
- `increased/decreased/changed/new_items` 只对比当前任务此前的正式成功结果；首次运行、基线缺字段均为 uncertain。任务预览不会成为正式基线。
- 运行异常默认关注 failed、timeout，手动 cancelled 默认不通知；高级配置可以显式选择 cancelled。失败时没有业务结果也能生成系统摘要卡。
- 默认关注人可以逐条覆盖；人员来自绑定群成员列表，模型不生成人员 ID。切换 Bot/群后保留旧名单并阻止保存，直到校验通过或清空重选。
- 规则、关注人、目标与卡片跟随运行冻结。后续修订只影响新运行，历史页面读取旧快照，不重新判定、不补发。
- CardKit 必须声明 `mention_var`；未声明时前端阻断，后端返回 `WATCH_TEMPLATE_UNSUPPORTED`。Webhook/HTTP 的关注配置明确不支持，不通过额外消息补发提及。
- 新任务尚未保存时明确标注使用同 Skill 的历史样例；保存后的历史预演限定本任务。没有历史时显示取得样例的方法，避免借用其他任务基线。选项及详情显示来源任务、中文状态、结果标题和摘要。
- 未显式选择编译样例时，编译作业冻结该 Skill 最近一次成功样例；CLI 无连接引用时根据来源运行的 CLI 类型选择默认适配器。实际候选仍需用户核对并保存修订。

### 模型调用边界

编译与语义只收到最多 16 KiB 的脱敏资料，不承接业务取数，不加载工作区工具授权。API 请求无允许工具、无 MCP；CLI 使用单次工具限制并拒绝工具事件，自定义适配器须遵守无工具协议。编译候选不自动保存任务，语义超时或格式错误不丢弃成功的业务结果。

Codex 的工具开关、MCP 禁用配置参考[官方配置 Schema](https://github.com/openai/codex/blob/main/codex-rs/core/config.schema.json)；Gemini 使用临时 deny 策略，若中央策略令临时策略无法确认生效，则拒绝启动该判断，参考[官方策略文档](https://geminicli.com/docs/reference/policy-engine/)。不支持安全参数或不满足输出协议的 CLI 会显式失败，运行时降为 uncertain。

**本次验证的是受控 CLI/API 协议与失败路径，没有调用真实 Codex/Gemini/Trae/API 账户。不同真实 CLI 版本的连通、额度、登录及最终飞书客户端显示仍需另行授权验证。**

## 3. 质量检查

| 检查 | 最终结果 | 证据 |
| --- | --- | --- |
| 全量 pytest | **189 passed / 55.32 秒，零失败、零错误** | [完整日志](../.runtime/watch-remind-phase12/pytest-final.log)、[JUnit XML](../.runtime/watch-remind-phase12/pytest-final.xml) |
| 新增 Watch 测试 | CLI 策略 3、编译 9、判定引擎 16、生命周期 10，共 38 项 | `tests/test_watch_cli_policy.py`、`test_watch_drafts.py`、`test_watch_engine.py`、`test_watch_lifecycle.py` |
| Ruff | backend、tests、夹具脚本全部通过 | [质量记录](../.runtime/watch-remind-phase12/quality-results.json) |
| TypeScript + Vite | 构建通过；主 JS 484.15 kB，无大于 500 kB 的构建警告 | 同上 |
| 原工作台浏览器回归 | **6/6 通过**，脚本未修改 | [工作台结果](../.runtime/watch-remind-phase12/workbench-evidence/result.json) |
| 关注浏览器验收 | **12/12 通过**，1440×900，零页面异常 | [关注结果](../.runtime/watch-remind-phase12/watch-evidence/result.json) |
| 评审修正后自查 | **6/6 通过**，包括来源范围、紫色 16px 单选及 64px 折叠侧栏 | [自查结果](../.runtime/watch-remind-phase12/review-fixes-result.json) |
| 保护校验与空白检查 | 7 文件、5 函数完全一致，`git diff --check` 通过 | [保护结果](../.runtime/watch-remind-phase12/protection-result.json) |

原工作台 6 组涵盖：手动/定时启停，历史筛选分页及 606 条日志，草稿保护和 Skill 版本核对，旧版只读历史/停用导入，卡片对比与受控 CLI 调整，断线保护及恢复。

验收过程保留调试痕迹：一次全量测试会话被 SIGTERM 中断，随后完整重跑得到上述 189 项结果；最终认定以 JUnit 和完整日志为准。隔离浏览器开发阶段修正过脚本的旧选择器、刷新等待和错误状态码预期，最终 12 项结果来自完整成功轮次。旧失败截图归档在本机 `debug/`，不与最终结果混用。

## 4. 十二项硬性验收逐项证据

| 编号 | 验收项 | 已观察到的结果 |
| --- | --- | --- |
| 1 | 默认参数 | 界面默认常规发卡；无法判断默认仅记录；API 保存读回符合默认值 |
| 2 | 三态 | 缺字段和首次无基线为琥珀色 uncertain，默认无提及；切换策略后可提及。预演前后 runs、outbox、cooldowns、drafts、revisions 行数不变 |
| 3 | 静默模式 | 未命中时 deliveries 为空、Outbox 无入队，运行详情说明“静默模式：未产生最终提醒” |
| 4 | delta | increased/new_items 使用前一 completed+execute；中间插入高数值 preview 不污染基线；前端显示基线编号。另有单元测试覆盖 decreased/changed |
| 5 | 失败/超时/取消 | 失败与超时走系统摘要卡并同卡提及，假 CLI 接收；主动取消无投递。显式关注 cancelled 的后端用例通过 |
| 6 | 冷却 | 同 key 二次触发跳过；不同 key 和过期时间放行；预演不写冷却。过期通过仅修改夹具时间戳模拟，没有改真实数据或声称等待满 60 分钟 |
| 7 | 自然语言 | 异步生成确定条件和白话解释；候选应用到草稿后再保存；取消作业不覆盖旧规则；保存刷新读回；成员分页、权限失败后恢复均通过 |
| 8 | 有界语义 | 受控语义返回三态 JSON；非法输出和实际等待约 25 秒后的超时降为 uncertain，常规业务卡仍被假 CLI 接收；工具预算为 0、MCP 为空、资料受限 |
| 9 | 身份边界 | 分别验证换 Bot 和只换目标群：旧名单保留并阻止保存；重新校验或清空重选后才允许保存，app_id 随新目标绑定 |
| 10 | 渠道与模板 | 无 mention_var 模板前后端均拒绝；支持变量的模板同次只有一个 Outbox；Webhook/HTTP 页面灰置说明、后端 422 拒绝 |
| 11 | 不可变快照 | 保存新阈值后旧判定及卡片 JSON 深比较一致；历史入口可用旧结果预演新规则且得出不同结论；Skill-event 通用路径通过；原工作台回归全绿 |
| 12 | 安全与视觉 | 1440×900，无横向溢出、无页面异常；真实模型调用 0、真实飞书消息 0；生产服务、数据及远端操作 0 |

复现具体运行可使用 [关注结果 JSON](../.runtime/watch-remind-phase12/watch-evidence/result.json) 中的 `controlledRunIds`、`reviewTaskId` 和 `reviewSnapshotRun`。投递时间来自 `delivery_attempts` 的持久化成功时间，而非当前页面时钟。

## 5. 独立评审与修正

独立视觉评审：`/root/watch_visual_review`，只读规范和实际截图，不读实现代码；[原报告](../.runtime/watch-remind-phase12/visual-review.md)。独立 UX 走查：`/root/watch_ux_review`，从真实页面自主选择并完成配置、编译、预演、保存、重开路径；[原报告](../.runtime/watch-remind-phase12/ux-review.md)。UX 只保存自己的停用合成草稿，没有运行任务。

| 观察 | 已完成修正与复验 |
| --- | --- |
| 高级条件过低 | 展开态压缩上半区，条件字段/算子/值首屏完整可见；浏览器断言其位于滚动区可视范围内，更多人员设置仍可滚动到达 |
| 绑定风险重复提示 | 集中为一处琥珀色提示，列出失效人员并提供校验/清空操作，去掉重复红色说明 |
| 三个相同预演入口 | 快照页只保留顶栏主入口，浏览器断言数量为 1 |
| 标题层级偏弱 | 顶栏 22px、区块 16px，沿用既有紫白令牌与标题字重 |
| 蓝色单选点 | 使用紫色单选态；核对实际 16×16 尺寸和紫色圆点，保留键盘焦点 |
| 样例来源不清 | 显示任务、中文状态、标题与摘要；说明未保存新任务的同 Skill 样例范围、保存后的本任务范围及无历史状态 |

评审修正后由实施者复验，没有把静态视觉审查当作交互通过，也没有用 UX 自主走查替代完整功能断言。报告不声称代表真人成功率、已读情况或真实客户端送达。

## 6. 最终桌面截图

关注配置主视图：

![实现后的关注配置](assets/watch-remind-implemented-main.png)

规则编辑与高级条件：

![实现后的规则编辑](assets/watch-remind-implemented-rule-editor.png)

不可变运行快照：

![实现后的运行快照](assets/watch-remind-implemented-run-detail.png)

持久化回执时间与消息回执：

![投递回执](assets/watch-remind-implemented-receipt.png)

截图全部来自 8784 合成实例，不是飞书真实账户或真实业务结果。官方 CardKit 本地仅展示冻结变量负载；最终云端版式和真实提及需在另行批准的真实客户端验收中核对。

## 7. 复现方法

以下命令只用于隔离验收。选择一个新的、尚未初始化的夹具目录；不要把数据目录替换为真实目录。8784 如被占用，先核对归属，不停止未知进程。

```bash
.venv/bin/ruff check backend/src tests scripts/workbench_ui_fixture.py scripts/watch_fixture_agent.py
.venv/bin/pytest -q
npm --prefix frontend run build

# 终端 A：独立合成实例，保持运行
export WORKBENCH_FIXTURE_DIR="$PWD/.runtime/watch-remind-clean-fixture"
export WORKBENCH_FIXTURE_PORT=8784
.venv/bin/python scripts/workbench_ui_fixture.py

# 终端 B：两个脚本显式使用相同目录；没有真实模型或飞书发送
export WORKBENCH_FIXTURE_DIR="$PWD/.runtime/watch-remind-clean-fixture"
node scripts/notification_rules_browser_smoke.mjs
node scripts/workbench_browser_smoke.mjs
```

需要显式传同一夹具目录，是为了保留原工作台脚本原样，避免其默认目录与新夹具目录不同。原工作台导入验收会创建合成导入记录，整套重跑宜使用新夹具目录。浏览器使用宿主可用 Chromium；本机旧 Chromium 的 `Object.hasOwn` 兼容补丁只在测试上下文，不模拟产品响应。

## 8. 授权后的 8770 部署与待验证项

用户随后明确要求“你部署下吧 我试一试？”。2026-12-10 15:41（北京时间）完成部署及只读核验，试用地址为 <http://10.37.250.125:8770/>，实际构建标识为 `f49269a+watch-remind-540bb97f9a`。8770 后台以原数据、密钥路径及进程环境正常重启，独立 LAN 转发进程保持运行；部署目录保留数据库备份、旧静态资源及后端回退包。

- 本机和 LAN 的 live/ready 均为 HTTP 200；两种入口各 6 个前端构建文件的 SHA-256 均匹配；5 个关注接口已注册，原账号登录、实际构建标识和关注历史来源只读接口验证通过。
- 1440×900 实际站点浏览器 **7/7** 检查通过：原账号登录、部署版本核对、任务列表、关注配置入口、历史样例读取、无横向溢出、取消编辑不保存。页面异常为 0，未尝试业务写请求。
- 部署前后及浏览器检查后的原业务与配置表摘要一致：1 个任务、5 条运行、2 条通知。新关注表为空；任务、模型作业及通知发送尝试增量均为 0。账号与密钥保持原值，仅认证会话和审计记录正常新增。
- 首次部署核验误访问了产品明确关闭的 `/openapi.json`，触发自动回退；改为实际已认证接口及离线路由检查后重新部署成功。最终证据以成功部署目录为准。

本机证据：[部署结果](../.runtime/deployments/20261210T073527Z-watch-remind/result.json)、[实际页面检查](../.runtime/deployments/20261210T073527Z-watch-remind/browser-result.json)、[最终只读核验](../.runtime/deployments/20261210T073527Z-watch-remind/final-verification.json)。真实页面截图仅留在忽略的部署目录，不加入文档图片或源码。

8784 夹具已停止，合成数据与隔离证据保留，需要复现可按第 7 节启动。此次部署没有执行真实任务、真实模型验证或飞书消息发送；真实 OAuth、CLI 登录、模型额度、云端 CardKit 发布权限及真实群送达仍不计入通过结论。未提交、未推送远端。
