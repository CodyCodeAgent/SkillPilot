# CodyAutomation 整体架构

更新：2026-12-03。以 Agent 加载并执行 Skill 为核心。

## 1. 业务架构

用户编写可复用 Skill，使用者为每个任务选择 Skill、描述目标、分别选择工作区和运行引擎、配置时间和通知。Agent 按 Skill 选择工具、获取证据、处理问题并形成结果。

取数方法、查询口径、业务判断、异常处理与业务动作写在 Skill；平台处理何时唤醒、允许用什么工具、怎样保留记录和发送配置的结果通知。

```mermaid
flowchart LR
    U["使用者"] --> T["任务：Skill、要求、环境、计划、通知"]
    S["Skill 维护者"] --> K["SKILL.md 与可选脚本、参考资料"]
    K --> T
    T --> A["被触发的 Agent"]
    A --> TOOL["CLI / 脚本 / 文件 / HTTP / MCP"]
    TOOL --> B["实际业务系统"]
    B --> TOOL
    TOOL --> A
    A --> R["报告、业务事件、状态"]
    R --> N["平台保存与结果通知"]
    N --> U
```

日报、数据收集、条件处理、资料汇总是不同 Skill，均走相同执行机制。业务系统与数据接口按具体 Skill 使用，平台不要求它们接入一个统一数据层。

## 2. 技术架构与语言

| 层次 | 选择 | 原因与边界 |
| --- | --- | --- |
| 后端 | Python 3.12、FastAPI、Pydantic 2 | 直接适配 Python Agent SDK，校验管理与执行协议 |
| 前端 | React 18、TypeScript、Vite | Skill、任务、环境、报告与通知管理 |
| 本地存储 | SQLite WAL、短事务、专用数据库线程 | 首版单实例，无外部数据库要求 |
| Agent | 本机 Codex CLI / 公开 Cody SDK | Codex 复用 CLI 登录；SDK 通过 API 模型和工具循环执行 |
| 执行隔离 | 每 Run 独立子进程、进程组、整体时间上限 | 可取消与清理；可信管理员代码，不承诺强多租户沙箱 |
| 工具接入 | Agent 原生工具、宿主 CLI、Skill 脚本、可选 MCP | Agent 在运行中按需调用；平台不预取业务数据 |
| 凭据 | 服务端加密连接配置、独立主密钥 | 模型、环境与通知凭据不写入 Skill 或普通日志 |
| 交付 | wheel 内含已构建前端；可选容器 | 日常运行不需要 Node 开发服务器 |

Python 的主要收益是 Agent SDK 和脚本的集成路径较短。控制层与 Agent 执行器通过明确协议隔离，未来可以在保持 Skill 兼容的前提下另行评估其他控制层语言。

## 3. 应用模块

```mermaid
flowchart TB
    UI["工作台 / 管理 API"] --> CAT["Skill 与不可变版本"]
    UI --> TASK["任务与计划"]
    UI --> ENV["工作区、运行引擎、模型与通知目标"]
    TASK --> ADMIT["触发接纳：幂等、互斥与容量"]
    CLOCK["定时扫描 / Webhook"] --> ADMIT
    ADMIT --> Q["持久化 Run"]
    Q --> WORK["执行工作器"]
    CAT --> WORK
    ENV --> WORK
    WORK --> AGENT["Agent 执行适配器"]
    AGENT --> TOOLS["运行中调用工具"]
    WORK --> COMMIT["结果事务"]
    COMMIT --> REPORT["报告、状态、事件消费"]
    COMMIT --> OUTBOX["待投递动作"]
    OUTBOX --> SEND["独立通知工作器"]
```

Agent 是业务执行主体；调度器不决定“先取数、再分析”等业务步骤。界面不暴露业务流程编排节点，只展示配置与实际执行轨迹。

## 4. 运行架构

一个 ASGI 进程提供 API 和静态页面，并托管独立的调度、执行和投递循环。每次 Agent 运行是独立子进程，工具在其授权环境中执行。运行上限覆盖 SDK、工具调用和结果解析。

```mermaid
flowchart TB
    subgraph SERVICE["单实例后台服务"]
        API["API / 静态页面"]
        S["调度循环"]
        E["有限并发执行循环"]
        D["投递循环"]
        DB["SQLite：任务、Run、报告与 Outbox"]
        API --> DB
        S --> DB
        E --> DB
        D --> DB
    end
    E --> CHILD["每 Run 的 Agent 子进程"]
    CHILD --> MODEL["Codex 本机登录 / API 模型服务"]
    CHILD --> TOOLS["CLI、脚本、文件或 MCP"]
    D --> TARGET["飞书或结果 Webhook"]
```

初始配置为执行并发 4、投递并发 2、排队上限 100，均为待压测的默认参数。网络与模型等待不占数据库写事务。同一任务同时最多一个活动 Run。

## 5. 部署架构

```mermaid
flowchart LR
    B["浏览器"] --> ACCESS["本机入口 / SSH 隧道 / HTTPS"]
    ACCESS --> APP["Python 后台：前端静态资源、API 与后台循环"]
    APP --> DATA["持久化数据与不可变 Skill"]
    KEY["独立主密钥"] --> APP
    APP --> CHILD["本机 Agent 执行进程"]
    CHILD --> M["CLI 已有登录 / 模型 API"]
    CHILD --> LOCAL["已安装工具与已有业务认证"]
    APP --> F["结果通知目标"]
```

当前开发机优先原生安装。服务默认监听 127.0.0.1:8770；关闭浏览器不停止后台任务。宿主关机、休眠或断网会影响运行，恢复后按合并策略接纳错过的计划。

可选容器使用相同业务代码和持久化卷；容器中的 CLI、网络与业务认证需要单独准备，不能默认继承宿主全部能力。业务任务不要求本机 GPU，推理由所配置模型服务完成。

## 6. 权责边界

- Skill：业务规则、取数方式、处理策略及失败时如何报告。
- Agent：理解 Skill、选择获准工具、实际执行并整理结果。
- 平台：触发、配置版本、工具授权、超时取消、运行记录、结果提交与通知。
- 工具环境：CLI/MCP 的安装、网络、账号和业务权限。
- 通知接收方：消息平台接收与用户阅读，或业务接口的实际处理。

首版不建设数据平台、多租户、分布式高可用、可视化业务 DAG 或任意第三方插件市场。
