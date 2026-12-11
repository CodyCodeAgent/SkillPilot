# SkillPilot

独立的 Agent / Skill 自动化工作台。配置 Skill、任务要求、运行时间和通知目标，由 Agent 按 Skill 自行调用工具、取数和完成工作。

```mermaid
flowchart LR
    T[定时 / 手动 / Webhook] --> R[创建持久化运行]
    R --> A[Agent 加载 SKILL.md]
    W[工作区：目录与工具环境] --> A
    E[运行引擎：Codex CLI / Cody SDK] --> A
    A --> U[Agent 自行调用 CLI / 脚本 / 文件 / MCP]
    U --> A
    A --> O[结果与报告]
    O --> N[通知 Outbox 与投递回执]
```

平台负责调度、运行记录、版本、业务状态和结果投递；取数方式、判断规则及业务动作写在 Skill 里。没有数据源中心、预取数据层或业务步骤编辑器。工作区、运行引擎和 Skill 分别配置：可直接调用本机已登录的 Codex CLI，也可通过 Cody 的公开 SDK 使用 API 模型，不需要启动原 Cody 服务。

当前为首版开发版本。实际验证与待验收项目见 [VALIDATION.md](VALIDATION.md)，中文业务、技术、运行和部署架构见 [docs](docs/README.md)。

产品现名 SkillPilot；Python 包、维护命令与已有数据目录继续沿用 codyautomation，已有安装可以直接升级。Cody SDK 是可选运行引擎之一。

## 安装并启动

首版验证环境为 Linux x86_64、Python 3.12。建议安装到当前开发机，沿用该账号已有的 CLI 与业务登录；服务默认只监听本机。

发行包已包含前端，不需要 Node。解压发行包后运行：

```sh
bash install.sh
~/.local/share/codyautomation-app/venv/bin/codyautomation serve
```

默认安装控制层，可使用已安装的 Codex、Gemini 或 Trae CLI 2.0；也支持自定义 JSON 协议 Agent。先在运行后台的机器、同一系统账号下执行 `codex login`，再用 `codex login status` 检查。当前实际验证的版本为 Codex CLI 0.170.0。程序不在 PATH 时，可以在工作台选择 Agent 类型，指定程序路径、配置目录与已有 Profile；检测只核对本机接口，任务预览才会调用模型。想安装 Cody SDK 扩展时，运行 `CODY_INSTALL_SDK=1 bash install.sh`。

打开 <http://127.0.0.1:8770>。账号为 `admin`，初始密码在 `~/.local/share/codyautomation/initial-password`，首次登录必须修改。安装器只在项目专用虚拟环境安装依赖；安装需要能访问 Python 包源，发行包不是完整离线包。

登录后可从顶部“系统说明”查看七个核心配置对象、Agent 执行流程、工具来源、飞书身份与首次使用步骤；直接入口为 <http://127.0.0.1:8770/#system>。当前工作台账号显示在右上角，飞书授权身份在通知渠道内单独管理。

开发环境从源码构建（需要 Node 22、Python 3.12）：

```sh
git clone https://github.com/CodyCodeAgent/SkillPilot.git
cd SkillPilot
python3.12 -m venv .venv
.venv/bin/python -m pip install -c constraints.txt -e .
npm --prefix frontend ci
npm --prefix frontend run build
.venv/bin/python scripts/build_frontend.py
.venv/bin/codyautomation init
.venv/bin/codyautomation serve
```

每个安装实例使用自己的管理员密码、工作区、CLI 登录和飞书应用；仓库不包含开发者的运行数据库、凭据或业务资料。

`constraints.txt` 是当前测试环境的解析版本快照，不会主动安装其中所有包。Codex CLI 模式不安装 Cody SDK 或 tiktoken；选择 SDK 时另装 `.[ai]`。老 Linux 缺少合适的 tiktoken 二进制包时可能需要 Rust 编译，本机发行包附带仅适用 CPython 3.12 / Linux x86_64 的 wheel。Docker、macOS 和 Windows 尚未运行验收。

## 第一次使用

1. **工作区与引擎**：检测本机 CLI，或添加指定程序路径、配置目录和已有 Profile 的 Codex / Gemini / Trae 引擎；使用 Cody SDK 时另添加模型名称、Base URL 和 API Key。
2. **Skill 库**：选择内置 Skill，或编写自己的 `SKILL.md`，按需添加 `scripts/`、`references/` 等文本资源与工具范围。发布后产生不可变版本。
3. **新建任务**：选择 Skill，说明这次要做什么，分别选择运行引擎与工作区。CLI 复用自己的登录与模型配置，不填写平台模型 Key；Cody SDK 需要绑定模型服务。业务参数只有 Skill 需要时才填写。
4. **预览**：查看 Agent 的实际工具调用与报告。预览不提交业务状态、不发送平台结果通知；工具仍按所选环境权限执行。
5. **设置触发和通知**：支持手动、间隔、Cron 与独立鉴权的 Webhook；通知可选飞书应用、飞书群机器人或 HTTP 目标。先保存和预览，再启用计划。

Skill 使用 `bytedcli`、`lark-cli`、其他命令或 MCP 时，需要在工作区工具环境安装相应工具并登录。模型访问和业务系统认证分别配置。首版面向可信管理员和可信 Skill，不是多租户代码沙箱。

| 配置对象 | 回答的问题 | 本机示例 |
| --- | --- | --- |
| 工作区 | 在哪工作，使用哪些工具环境 | 自己机器上的项目目录 |
| 运行引擎 | 由哪个 Agent 执行 | 从 PATH 查找 Codex，或指定可执行文件、CODEX_HOME 和已有 Profile |
| Skill | 按什么方法做事 | SKILL.md 与可选 scripts/references |
| 自动化任务 | 做什么、何时做、结果发哪 | 工作区 + 引擎 + Skill + 要求 + 时间 + 通知 |

Codex 默认只读，可显式选择工作目录可写，后台以非交互方式运行，权限不足时失败，不自动扩大权限。文件访问、MCP 和已有规则由 Codex 自身配置管理；界面中的 Cody SDK 工具范围不对 Codex 生效。工作区目录本身不是强隔离边界。

其他人安装后填写自己的目录与引擎位置，默认使用他们的服务账号和 CLI 登录。全局可用 `CODYAUTOMATION_CODEX_BIN` 指定 Codex 程序，任务也可选已保存的专用引擎。平台不读取或保存 CLI 登录 Token，不把登录文件和个人配置打进 Git 仓库。

**Skill 在“Skill 库”编写；自动化任务配置何时、以什么要求运行它。** 同一 Skill 可供多个不同时间、参数、模型和通知目标的任务复用。修改 Skill 会新增版本，已保存任务仍使用绑定版本，需要编辑任务显式选用新版。

内置示例：工作目录简报、条件变化通知、预审监控简报。监控查询位于该 Skill 的辅助脚本中，由 Agent 调用；平台调度器不读取监控数据库。

## 配置飞书通知

任务列表支持手动与定时任务的启停、按任务查看运行记录、筛选和历史翻页；任务配置可核对实际引擎、工作区与 Skill 版本。旧 Cody 任务可只读预览并导入为停用任务，旧运行历史单独展示。规则见 [任务管理与运行追踪](docs/workbench.md)。

打开“通知渠道”，分别查看工作台账号、飞书登录用户和发送 Bot。使用 [lark-cli](https://github.com/larksuite/cli) 方式时，需在后端机器安装 CLI，并通过 `lark-cli config init` 配置自己的飞书应用；可以复用已有授权，也可以在页面扫码授权并显式校验。当前是服务账号使用的 CLI 身份，不提供多用户账号隔离。

点击“选择飞书通知群”，读取机器人已加入的群，按群名选择并保存；然后在任务第 3 步“结果与通知”选用该目标。任务列表、正式运行确认和运行详情都会显示“飞书 · Bot → 群名”。仅保存报告、预览、消息待核实和已确认接收分别显示；保存通知目标不会自动修改或启用已有任务。

目标固定应用、CLI Profile、Bot 与群标识，发送前再次校验机器人身份；身份变化时拒绝发送，未取得可信回执时不当作成功或盲目重发。扫码凭据由 CLI 管理，短期授权会话绑定工作台会话；浏览器不接收 Token 或 device_code。可用 `CODYAUTOMATION_LARK_BIN` 和 `CODYAUTOMATION_LARK_PROFILE` 指定 CLI 程序和配置档。

没有飞书 CLI 时，可从“高级接入”配置应用凭据与群 ID、固定群 Webhook 或 HTTP 目标。群 Webhook 不需要个人登录，群名只是手动标注。个人扫码不会自动创建机器人、加入群或获得其他资源权限。

## 设计飞书卡片

打开“卡片设计”，选择 Skill 和已完成的运行结果，点击“按 Skill 自动设计”。也可粘贴样例结果，只用于设计预览，不会执行 Agent 或发送通知。

卡片页采用工作室布局：左侧是内容大纲与数据/样式选择，点击大纲进入主题、指标和内容属性；中央保持真实卡片预览，右侧常驻自然语言设计。支持指标卡、信息分组、原生表格、条形图、趋势图、漏斗和折叠说明；高级 JSON 可调整列定义、图表字段和链接。没有时间序列时不编造趋势，缺失字段显示“未提供”。

保存为 Skill 默认样式后，该 Skill 后续使用“自动”卡片的任务会采用它；任务第 3 步也可固定选择某个样式修订，或使用原简版文本。已接纳的运行固定样式版本，已生成的通知保持原样。页面可导出飞书 JSON；从画布下方“测试通知”选择目标，再明确确认发送测试卡片，会实际发送。

“按 Skill 自动设计”优先读取 Agent 的展示建议，再读取 Skill 的 `presentation`，最后从真实结果字段生成基础布局；此步骤不额外调用模型。随后可点击“自然语言调整”，选择已有 CLI 或 API 模型，描述希望改变的主题、指标顺序、分组或折叠方式。生成结果先进入预览，可继续修改、撤回上次调整或从最近记录恢复；只有点击保存才更新样式。自然语言调整会调用所选模型并使用其额度，平台不重跑业务任务、不创建通知，也不重算业务指标。具体协议、组件和版本规则见 [通用卡片设计](docs/card-designer.md)。

## 部署与维护

后端 Python 3.12 / FastAPI / SQLite，前端 React / TypeScript / Vite。前端随 wheel 发布；单进程内运行调度、Agent 子进程和通知工作循环，不依赖 Redis。任务、运行、状态与 Outbox 在本地数据库持久化；成功结果与通知意图同事务提交。

```sh
codyautomation doctor
codyautomation service install
codyautomation service start
codyautomation service status
```

用户级 systemd 可用时可托管进程；退出登录和宿主重启后的持续运行取决于宿主 user service / linger 设置。浏览器关闭后服务继续运行，开发机关机或休眠后无法执行。

默认目录：数据 `~/.local/share/codyautomation`，主密钥 `~/.config/codyautomation/master.key`。可用 `--data-dir`、`--key-path` 指定，或配置 `CODYAUTOMATION_DATA_DIR`、`CODYAUTOMATION_KEY_PATH`；端口默认 8770。不要让两个进程共享同一数据目录。

远程开发机优先通过 SSH 隧道访问，例如 `ssh -L 8770:127.0.0.1:8770 your-devbox`。对外入口需受控 HTTPS，并设置 `CODYAUTOMATION_COOKIE_SECURE=1`。模型与 CLI 网络能力由环境提供；平台通知默认限制公网 HTTPS，内网接收方需管理员显式配置允许的主机。

备份前停服：

```sh
codyautomation service stop
codyautomation backup /safe/path/codyautomation-backup.tar.gz
```

另行安全备份匹配的主密钥；备份同时包含报告、业务结果和引用中的 Skill。丢失主密钥后不能解密原连接。首版不是高可用集群：重启将不确定 Agent 运行标记中断、正在发送的通知标记未知，不自动重跑有副作用的 Skill。投递未知时先核对目标，再单独重试投递。

## 开发与验证

```sh
.venv/bin/python -m pytest -q
.venv/bin/ruff check backend tests scripts
npm --prefix frontend run build
.venv/bin/python scripts/build_frontend.py
.venv/bin/python -m build --wheel
```

完整测试环境先安装 `.[ai,dev]`。Codex CLI 集成测试使用受控本地可执行程序，不消耗真实账号额度；另有单列的真实本机 CLI 只读联调记录。

浏览器验证：SDK 使用隔离实例 `scripts/ui_fixture.py` 与 `scripts/browser_smoke.mjs`；Codex 使用 `scripts/codex_ui_fixture.py` 与 `scripts/codex_browser_smoke.mjs`。它们只包含受控模型/CLI 和合成资料，不能充当真实模型或飞书验收。

## 代码布局

| 目录 | 职责 |
| --- | --- |
| `backend/src/codyautomation` | API、调度、Agent 适配、状态、通知与本机管理 |
| `backend/src/codyautomation/builtin_skills` | 内置 Skill 指令及业务辅助资源 |
| `frontend` | Skill、任务、运行记录、通知、模型与环境工作台 |
| `tests` | 事务、执行、工具、API、恢复与投递验证 |
| `docs` | 中文架构、模块、详细设计、流程、时序与验收 |

MIT License；复用部分的归属与许可见 [NOTICE](NOTICE) 和 [LICENSES/Cody.txt](LICENSES/Cody.txt)。

多引擎、飞书 CLI 路径与账号切换的详细说明见 [引擎接入与首次配置](docs/engine-adapters.md)。Gemini 和 Trae 已通过受控协议测试，尚未在真实账号下验收。
