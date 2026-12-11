# SkillPilot 后续优化交接

交接时间：2026-12-10，北京时间。Git、运行进程、前端文件哈希和健康状态于 **21:12** 只读复核。本次仅整理文档，没有重新运行测试、修改业务代码、访问真实数据库、重启服务或执行任务。

> **2026-12-11 源码发布补充：** 用户随后授权将完整源码提交并发布到 GitHub 的 `feat/standalone-core`，并明确无需上传图片。获取方式见 [完整源码同步说明](SOURCE_SYNC_2026-12-11.md)；以下 Git/部署表格保留 12 月 10 日交接快照，不是发布后的最新提交号。接手应拉取这次完整分支，不能只用旧 `main` 补文件。下文截图仅在原机本地保留，不随本次源码发布。

## 1. 接手时先明确这几件事

1. 项目是 **SkillPilot**，面向桌面 Web。Agent 自己按 Skill 调用工具完成工作；平台负责配置、调度、运行留痕、卡片和通知，不要做成业务数据平台或节点编排器。
2. **12 月 10 日交接时大量已部署代码尚未提交或跟踪；12 月 11 日的完整源码交付分支已把这些文件一起纳入。** 用 [同步说明](SOURCE_SYNC_2026-12-11.md) 获取完整分支；不要再用只有 `f49269a` 的旧 main 或部分迁移文件作为完整基线。
3. 用户最新纠正是：“试跑就是正常跑”。任务列表现在只有 **「运行一次」**，固定 `mode=execute`，按保存的通知规则正常执行。不要恢复「试跑（不发群）」或把正常运行改成 `preview`。
4. 「关注规则预演」「卡片样式预览」仍是只读设计能力，使用历史结果，不等同于运行任务。这两类预览必须保留。
5. 当前页面已部署到 8770；后续施工、验收使用 **8784 + 新私有夹具目录 + 受控 Agent/假飞书 CLI**。优化授权不等于可以触发真实任务或向真实群发测试消息。

## 2. 仓库、分支和现场

| 项目 | 本次核对结果 |
| --- | --- |
| 本机仓库 | `/data00/home/wuwei.starry/project/repos/CodyAutomation` |
| 分支 | `feat/standalone-core` |
| HEAD | `f49269ab75e0c14e52935d6823d9f223efa3d41d` |
| 本机 `main`、`origin/main` 跟踪引用 | 均指向 `f49269a`；本次没有 fetch，不能据此断言 GitHub 当前没有新提交 |
| 远端项目 | `https://github.com/CodyCodeAgent/SkillPilot` |
| 工作区 | 脏工作区：既有后端、前端、测试和文档修改，以及大量未跟踪文件；没有自动提交/推送 |
| 试用站点 | <http://10.37.250.125:8770/#tasks> |
| 后端进程 | PID `3233993`；21:12 复核仍存活，cwd 与上述仓库一致 |
| 后端构建标识 | `f49269a+desktop-ux-41d970a01c` |
| 最新前端 | 内容摘要 `4248fecdd130e9152bbc4766a3ad2faafafddf1a73ed53d66a12ef080c795961`，21:12 复核 6 个发布文件哈希均匹配 |
| 健康检查 | 本机及 LAN 的 `/api/v1/health/live`、`/api/v1/health/ready` 均为 200 |
| 最近一次发布 | 12 月 10 日 20:46，仅原子更新前端，保留旧哈希资源；没有重启后端 |
| 上轮隔离夹具 | 8784 专属夹具已停止；证据和合成数据保留，不要清理 |

20:46 发布前后及发布后只读浏览器检查的业务摘要相同：2 个任务、9 条 Run、5 条 Outbox，新增运行和投递尝试为 0。**这些数量是部署证据快照，不是 21:12 重新读取数据库所得，也不保证之后不随定时任务变化。**

## 3. 阅读顺序与文档新旧关系

优先读本文件，然后按下列顺序查看源码与截图：

| 材料 | 用途 |
| --- | --- |
| [`../DESIGN.md`](../DESIGN.md) | 当前紫白桌面设计基线、页面结构、字号和运行语义 |
| [`GEMINI_UI_REFRESH_2026-12-10.md`](GEMINI_UI_REFRESH_2026-12-10.md) | 最新 Gemini Skill 界面更新、截图、验收与发布记录 |
| [`DESKTOP_UX_REFACTOR_2026-12-10.md`](DESKTOP_UX_REFACTOR_2026-12-10.md) | 上一轮三步全页编辑、关注预演、列表与卡片往返；文末有后续部署记录 |
| [`watch-and-remind-design.md`](watch-and-remind-design.md) | 关注与提醒领域模型、三态、变化条件、快照与安全约束 |
| [`WATCH_AND_REMIND_ACCEPTANCE_2026-12-10.md`](WATCH_AND_REMIND_ACCEPTANCE_2026-12-10.md) | Phase 1 + Phase 2 已实现能力和隔离验收 |
| [`workbench.md`](workbench.md) | 已有任务启停、任务历史、分页日志、旧版导入与连接保护 |
| [`../VALIDATION.md`](../VALIDATION.md) | 按时间积累的验证与发布记录，最新记录在文末 |

`GEMINI_HANDOFF_2026-12-10.md` 是**较早的设计阶段交接**，其中“尚无自然语言规则/运行时语义”“提醒未发布”等描述已被后续施工取代。更早的 `GEMINI_HANDOFF.md` 中“CardKit 仅待探索”“当前只接受 auto/design/text”等实现状态也已过时；其探索问题仍可参考，不能当成当前功能缺失的证据。

用户指定的设计 Skill 已安装：

- 来源：[google-gemini/demolab / gemini-frontend-design](https://github.com/google-gemini/demolab/tree/main/skills/gemini-frontend-design)。
- 本机：`/data00/home/wuwei.starry/.codex/skills/gemini-frontend-design/SKILL.md`；接手后先读取实际文件。
- 上一轮使用了该 Skill 的设计方法，**未调用 Gemini 模型**。不要把安装技能与实际模型调用混为一谈。

## 4. 已经完成的产品能力

### 任务与运行

- 手动/定时任务均可启停，停用阻止自动触发并取消排队项；运行中的任务单独取消。手动运行一次不恢复自动计划。
- 任务搜索、Skill/通知目标/触发方式筛选、任务专属运行历史、复制任务；副本默认停用。
- 三步编辑统一为全页工作台，主区最大 1180px，前两步表单最大 760px。已有任务可自由切步并随时保存；新建保留上一步/下一步，末步顶部和底部均可创建。
- 运行环境默认摘要收起；计划实时解释并展示未来 3 次时间；未保存提醒、Skill 版本核对、断网/陈旧状态保护保留。
- 运行记录含通知/提醒微标、分页和增量日志；旧版导入源库只读，导入后停用，历史不可重放或补发。

### 关注与提醒

- 任务默认关注人、多规则继承或单独指定；名称用「关注人」，不写死为复核/审批/处理角色。
- 自然语言编译规则，支持 `run_status`、`structured`、`skill_event`、`semantic`；结构化变化含 `increased/decreased/changed/new_items`。
- 三态 `triggered/not_triggered/uncertain`；缺字段、缺基线、模型异常严格为 `uncertain`，默认不误 @。取消默认不触发系统异常提醒。
- 默认常规发卡、命中时 @；可选 `only_on_hit` 静默门控。冷却去重、Outbox 与冷却原子写入、同一运行避免重复通知。
- 打开关注页自动对最近历史结果做确定性预演，不跑 Agent/模型、不写冷却/Outbox；可主动选择语义模型试算。
- 规则弹窗默认收起高级设置，解释下方可立即试算单条规则。切换 Bot/群时保留但标记旧关注人失效并阻止保存，必须按新 App 重新选择。
- 运行详情冻结实际规则、判定、关注人、Bot、群、卡片和投递回执，历史不随新设置重算。顶部 @ 附命中规则名，仍保留人数与字节上限。

### 卡片与身份

- 按 Skill 自动设计、自然语言持续调整、复用已有 CLI/API、候选预览、撤回与显式保存；模型只提出布局/配置候选，指标来自实际结果。
- 原生卡片工作室与 CardKit 官方模板模式均已有实现；模板 ID/版本、变量映射、能力校验及发送快照要保留。
- CardKit 顶部下拉选择模板，避免四栏挤压；从任务跳转保留草稿并可返回；指定 Skill 的模板模式直达链接已修复。
- 飞书个人授权、发送 Bot、目标群与平台登录账号是不同身份；现有多 Bot 切换及群/成员查询不可退化。

## 5. 最新一轮界面改了什么

保留紫白品牌与系统字体，正文 13/14px、组标题 16px，页标题 28px、品牌 21px；侧栏 216px。任务表格合并为五列：任务与目标、触发计划、启停、最近执行与通知、操作。筛选与列表共用一个面板，操作「运行一次 / 编辑 / 更多」同排，长列表列头吸顶。账号和服务就绪状态使用真实数据，减少无意义灰标签和重复说明。

修正了 CardKit 输入框错位、直达链接误选第一个 Skill、运行历史重复刷新，以及新建向导末步没有底部创建按钮。没有引入新组件库或装饰图片，没有新增手机端工作。

相同 15 条合成任务、1440×900 下，首屏完整任务由 4 条变为 5 条，平均行高 145→120px，首屏最小正文 11→13px。这是布局测量，不是用户效率统计。截图入口：

- [任务列表](assets/gemini-ui-tasks.png) / [改造前](assets/gemini-ui-before-tasks.png)
- [任务 Step 1](assets/gemini-ui-step-1.png) / [Step 2](assets/gemini-ui-step-2.png) / [Step 3](assets/gemini-ui-step-3.png)
- [关注主屏](assets/gemini-ui-watch.png) / [规则弹窗](assets/gemini-ui-rule.png)
- [运行记录](assets/gemini-ui-history.png) / [CardKit 模板](assets/gemini-ui-cardkit.png)

## 6. 代码入口

| 文件/模块 | 职责与优化注意点 |
| --- | --- |
| `frontend/src/main.tsx` | 全局页面、正常执行请求、运行确认、连接编辑及部分旧详情；任务编辑已拆出，不要重新塞回去 |
| `TaskWorkbench.tsx`、`workbench.css` | 五列任务表、筛选、启停、运行/编辑/复制/历史入口 |
| `TaskEditor.tsx`、`task-editor.css`、`taskDrafts.tsx` | 三步全页编辑、保存、校验、草稿与卡片往返 |
| `SchedulePreview.tsx` | 与后端调度口径一致的计划解释与后续时间 |
| `WatchRulesPanel.tsx`、`WatchRuleModal.tsx`、`WatchPeople.tsx`、`watch.ts`、`watch.css` | 关注人、编译/预演、单条试算、人员失效保护与规则表单 |
| `WatchRunDetail.tsx`、`RunHistory.tsx` | 冻结回看、Outbox 回执、运行列表提醒微标；业务风险与系统错误分色 |
| `CardDesigner.tsx`、`CardTemplateStudio.tsx`、`studio.css` | 原生/模板卡片、自然语言调整、预览保存与 Skill 上下文 |
| `WorkspaceSidebar.tsx`、`workspace.css`、`style.css`、`ui.tsx` | 导航、账号/连接状态、全局令牌、焦点和基础控件 |
| `SkillLibrary.tsx`、`SystemGuide.tsx`、`LegacyImport.tsx` | Skill 导入/创建、系统说明与旧历史导入；保留已有行为 |
| `backend/src/codyautomation/domain.py`、`store.py` | 关注模型、兼容旧草稿、冷却/编译表、版本与存储 |
| `notification_rules.py` | 三态/变化条件、通知门控、去重与卡片 @ 注入 |
| `watch_drafts.py`、`watch_cli_policy.py` | 自然语言编译、Tool-Free 模型作业和限时语义判断 |
| `automations.py`、`delivery.py` | 运行完成/失败、正式基线、单次 Outbox、投递与不可变快照 |
| `api.py`、`workbench.py` | 既有工作台和 watch API；不要删除前五个 `/workbench/*` API 的行为 |

上表前端文件均在 `frontend/src/`。不少文件仍未跟踪；先同时检查 `git status -sb`、`git diff --stat` 和未跟踪文件。最新一轮是前端改造，29 个后端模块、`LegacyImport.tsx` 与原 `test_workbench.py` 相对那轮开始基线未变；不能把相对 HEAD 的全部差异视为该轮新增。

## 7. 待核实与建议继续优化

下表是交接建议，不是已承诺交付的下一轮范围。先用当前界面复现并区分缺陷与偏好，再实施有依据的修改。

| 优先级 | 事项 | 接手建议/完成证据 |
| --- | --- | --- |
| 高 | 语义规则无法判断时，用户不知道为什么没 @ | 用户此前确实遇到过该情况；最新前端轮没有修复或真实验收 CLI 判断。追查模型作业原因与运行冻结结果，区分超时、不可用、输出无效；显示可理解的原因和下一步。不要把 `uncertain` 改成假命中来“修复” |
| 高 | 简单白话条件应优先编译成确定规则 | 编译已有优先确定规则的要求；核对真实字段映射和边界。截图数值为 1、规则“大于 1”，即使通道正常也不应保证会 @。分别验证 `>1`、`>=1`、缺字段，不擅改用户阈值 |
| 中 | 新用户闭环与高级选项密度 | 以“选择 Skill → 配置环境和群 → 保存 → 运行一次 → 看结果和通知”为完整路径检查；保持通用，不把预审日报字段写进平台 |
| 中 | 关注结果与通知摘要更易理解 | 优先优化命中/未命中/无法判断、静默、冷却跳过、平台已接收的解释；保留事实来源，不把 API 接收当对方已读 |
| 中 | 表单、弹窗、长内容与键盘 | 在真实组件中核对长任务名、长群名、多个规则、空状态、加载/报错和断网。1440×900 不横溢，普通规则弹窗一屏，高级展开底部按钮仍可达 |
| 探索 | CardKit 更深联动及真实客户端效果 | 当前模板绑定已实现；官方编辑/发布自动化、官方完整渲染等须重新核对官方能力。不要把变量/协议预览伪装成官方客户端渲染 |
| 待真实验收 | 不同 CLI/API、真实飞书卡片及 @、报告下载 | 上轮主验收是受控引擎+假 CLI；真实模型和飞书客户端没有新增验收。旧 Chromium 下载事件未确认，不等于已证实产品故障。授权后逐项建立证据，避免向业务群试发 |

建议设计继续遵循 `DESIGN.md`：不用宣传区、无意义总数或大幅装饰；琥珀表示无法判断/业务关注，红色表示系统/投递失败；常用操作清楚，低频设置收起。用户只使用桌面 Web，不增加手机端工作。

## 8. 验收现状与复现

最近完成的结果：Ruff 通过，pytest **198 passed in 57.77s**，TypeScript/Vite 构建通过；工作台浏览器 **11 组**、关注提醒 **14 组**通过，含 `execute` 正常运行和假飞书投递。1440×900、2560×1440 渲染复核通过。最新 CardKit 直达链接修正后补做针对性布局与链接检查，关注回归也通过；不要声称最后每个局部修正后均重跑了全部检查。

独立视觉与 UX 走查发现的问题已修正。独立 UX 对合成报告业务内容质量、下载事件的验收不完整，不应把路径走通说成真实业务效果已验收。本轮真实模型、真实任务和飞书测试消息均为 0。

仓库根目录的检查命令：

```sh
.venv/bin/ruff check backend/src tests scripts/workbench_ui_fixture.py
.venv/bin/pytest -q
npm --prefix frontend run build
git diff --check
```

仅写文档无需重跑全量测试。改产品代码后运行相应检查和必要的浏览器回归。`npm run build` 输出到 `frontend/dist`；**8784 夹具直接服务该目录，8770 则正在服务 `backend/src/codyautomation/static`，不要自动复制覆盖后者。**

需要复现浏览器验收时，先确认 8784 未被别人使用，为自己选一个从未使用的新目录。下面的 `agent-next-001` 是示例，两个终端要使用同一个目录，不要复用历史夹具重跑首次导入：

```sh
# 终端一：仓库根目录，保持前台运行
PYTHONPATH=backend/src WORKBENCH_FIXTURE_PORT=8784 WORKBENCH_FIXTURE_DIR="$PWD/.runtime/agent-next-001" .venv/bin/python scripts/workbench_ui_fixture.py
```

```sh
# 终端二：仓库根目录，依次运行
WORKBENCH_BASE_URL=http://127.0.0.1:8784 WORKBENCH_FIXTURE_DIR="$PWD/.runtime/agent-next-001" WORKBENCH_EVIDENCE_DIR="$PWD/.runtime/agent-next-001-workbench" node scripts/workbench_browser_smoke.mjs
WORKBENCH_FIXTURE_DIR="$PWD/.runtime/agent-next-001" WATCH_EVIDENCE_DIR="$PWD/.runtime/agent-next-001-watch" node scripts/notification_rules_browser_smoke.mjs
```

夹具内由脚本生成隔离账号、密钥、Agent 和飞书 CLI，不复用真实凭据；关注脚本固定 localhost:8784。结束后只停止自己启动的夹具，保留证据，不使用宽泛的 `pkill`。宿主系统 `python3` 可能过旧，应使用 `.venv/bin/python`；浏览器可通过 `CHROME_PATH` 指定。沙箱内访问 localhost 失败不能直接推断宿主服务宕机。

## 9. 证据位置和安全边界

| 私有本机证据 | 内容 |
| --- | --- |
| `.runtime/gemini-redesign-20261210/baseline.json`、`before/` | 最近前端轮开始时的源码/发布资源基线，核对是否覆盖了既有改动 |
| 同目录 `ruff.log`、`pytest.log`、`build-final.log` | 检查日志 |
| 同目录 `final-workbench/result.json`、`final-watch/result.json` | 11/14 组受控验收 |
| 同目录 `final-visual/` | 合成截图和最终桌面测量 |
| 同目录 `independent-visual/review.md`、`independent-ux/report.md` | 独立观察及范围限制 |
| 同目录 `final-cleanup.json` | 自己的 8784 夹具已停止，8770 未重启 |
| `.runtime/deployments/20261210T124623Z-gemini-frontend/` | 最近前端发布、旧资源备份、构建哈希、前后只读摘要和真实站点只读四项检查 |
| `.runtime/gemini-frontend-deployment-result.json` | 最近前端发布汇总 |

私有部署证据可能包含真实任务截图与配置摘要，不复制进公开文档或远端；`docs/assets/gemini-ui-*.png` 是合成夹具截图，可用于设计交接。

保留 `.runtime/data/`、密钥、账号、任务修订和调度，不改真实配置，不触发真实业务或发送真实飞书消息。保留已部署的任务启停、历史、日志、导入、连接保护，以及关注提醒全部后端能力与测试。不要执行 `git checkout/restore/reset/clean` 丢弃现场；也不要因为未跟踪就当临时文件删除。

12 月 10 日写本次交接时没有提交、推送或再次部署；12 月 11 日用户单独授权了完整源码发布，见 [同步说明](SOURCE_SYNC_2026-12-11.md)。后续先在隔离环境完成可 review 的修改、测试和截图；再次发布、真实系统验证与远端提交按用户后续明确范围执行。

## 10. 可直接转给下一位 Agent 的任务说明

> 请接手 SkillPilot 优化。先按 `docs/SOURCE_SYNC_2026-12-11.md` 获取完整的 `feat/standalone-core` 分支，再读本交接、`DESIGN.md`、最新 UI 验收文档与指定设计 Skill，核对实际源码和桌面截图。旧 `f49269a` 不包含完整的关注工作流；不要用它覆盖新接线，并保留接手时已有的本地修改。正常运行入口统一「运行一次」，提交 `mode=execute` 并遵循保存的通知规则；关注规则和卡片的只读预演继续保留。先复现主要动线，给出有依据的优化项，区分真实缺陷、待真实验收和审美建议；按本次用户确认的范围施工。产品修改在 8784 新夹具、受控 Agent/假飞书下验收，并交付桌面截图和验证证据。不要触碰真实数据、替换/重启旧机 8770、触发真实任务、发送真实消息或再次提交/推送，除非用户另行明确授权。
