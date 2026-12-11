# SkillPilot 中文设计基线

更新：2026-12-04。状态：首版施工中，按用户纠正后的 Agent / Skill 执行模型实现。

产品定义：配置一个 Skill、一段任务要求、工作区、运行引擎、触发时间和通知目标，由 Agent 按 Skill 自行调用工具完成工作。

用户明确的边界是：“根据 skill 去运行，agent 本身去运行 skill，然后取数。” 因此业务取数、判断和处理属于 Skill 与 Agent；平台不建设数据源中心，不预取业务数据，不提供业务步骤编辑器。

| 文档 | 内容 |
| --- | --- |
| [完整源码同步（2026-12-11）](SOURCE_SYNC_2026-12-11.md) | 从 GitHub 获取包含完整关注工作流的 feat/standalone-core 分支；本次不传图片，含安装与隔离预览说明 |
| [最新 Agent 优化交接（2026-12-10）](AGENT_HANDOFF_2026-12-10.md) | 已部署版本、代码入口、后续优化建议、隔离复现与安全边界；含 12 月 11 日完整源码发布补充 |
| [Gemini Skill 桌面界面更新（2026-12-10）](GEMINI_UI_REFRESH_2026-12-10.md) | 正常运行入口、五列表格、字号与表单优化，已更新 8770 前端，含合成截图与隔离证据 |
| [桌面交互与排版重构验收（2026-12-10）](DESKTOP_UX_REFACTOR_2026-12-10.md) | 三步全页编辑、自动关注预演、列表提醒微标、CardKit 减栏及 8784 隔离证据；文末含后续部署记录 |
| [Gemini 早期设计交接（2026-12-10）](GEMINI_HANDOFF_2026-12-10.md) | 设计阶段历史背景；实现与部署状态以后续验收和最新 Agent 交接为准 |
| [任务管理与运行追踪](workbench.md) | 任务启停、运行筛选分页、连接状态、旧任务导入与样式影响范围 |
| [Gemini 交接与评审](GEMINI_HANDOFF.md) | 当前实现与验收、启动复验，以及待探索的 CardKit 模板联动方案 |
| [整体架构](ARCHITECTURE.md) | 业务、技术、运行与部署架构；语言选型 |
| [模块与详细设计](DETAILED_DESIGN.md) | Skill、任务、Agent 适配、工具权限、数据模型和接口 |
| [流程与时序](FLOWS_AND_SEQUENCES.md) | 从触发到 Agent 调用工具、结果提交与通知的流程 |
| [安装交付与验收](DELIVERY_AND_ACCEPTANCE.md) | 安装、配置、测试、部署与验收 |
| [通用卡片设计](card-designer.md) | Skill/Agent 展示建议、预览编辑、样式修订与原生卡片投递 |
| [校验与实现状态](DESIGN_CHECKS.md) | 文档和功能证据的边界 |

首版使用 Python 3.12、FastAPI、React/TypeScript 和 SQLite。Codex CLI 复用本机登录，Cody SDK 适配 API 模型，两者提供可选择的 Agent 执行能力，新项目独立拥有调度、任务、运行和通知数据。项目面向 CodyCodeAgent 组织下的公开源码交付，运行数据与凭据不随仓库分发。

启动页面、编写 Skill 和保存停用任务不需要模型 Key；实际 Agent 运行可选择已登录的 Codex CLI，或配置 API 模型的 Cody SDK。业务系统权限由所用 CLI、脚本或 MCP 的运行环境提供，模型 Key 不代替这些权限。

早期设计中的“平台预取数据源快照”和生成稿中的“数据步骤编辑器”已撤回。实际实现与本基线同步修订；原设计保留在本地 Git 初始提交中。

运行引擎与飞书账号操作已补充 [引擎接入与首次配置](engine-adapters.md)，包括 Codex / Gemini / Trae / 自定义 JSON 协议、路径选择及飞书退出换号。


- [关注与提醒 Phase 1 + Phase 2：交付、截图与隔离验收报告](WATCH_AND_REMIND_ACCEPTANCE_2026-12-10.md)
