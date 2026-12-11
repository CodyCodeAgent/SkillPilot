# SkillPilot

**让 Agent 按 Skill 自动执行任务，把结果送到飞书。**

SkillPilot 是面向桌面 Web 的 Agent 自动化工作台。把已有的 CLI / API 引擎、工作目录和 Skill 组合成任务，按计划运行，查看报告，并用飞书卡片通知相关的人。

[快速开始](#快速开始) · [创建第一个任务](#创建第一个任务) · [关注与提醒](#关注与提醒) · [卡片设计](#卡片设计) · [文档](#文档)

![SkillPilot 任务工作台：任务启停、触发计划、最近运行与通知状态](docs/images/tasks.png)

> 本页截图来自本地演示实例，使用合成任务、数据和飞书连接，不包含真实业务资料。点击图片可查看原图。

## 可以做什么

| 能力 | 使用方式 |
| --- | --- |
| 自动化任务 | 手动运行、间隔、Cron 或 Webhook 触发；支持启停、复制、筛选和任务专属运行历史 |
| 多种执行引擎 | 配置 Codex、Gemini、Trae CLI、自定义 JSON 协议 Agent，或使用可选的 Cody SDK 接入 API 模型 |
| Skill 管理 | 在页面编辑，或扫描、导入和同步本地 Skill；发布后按版本绑定到任务 |
| 关注与提醒 | 根据运行状态、结果字段、前后变化、Skill 事件或自然语言条件，在原群卡片中 @ 关注人 |
| 飞书卡片 | 按 Skill 生成基础布局，用自然语言继续调整；支持原生卡片和 CardKit 已发布模板绑定 |
| 运行追踪 | 查看执行记录、工具轨迹、报告、提醒判定与投递回执；历史保留当时的配置和结果 |

适合把日报汇总、定期巡检、信息整理等已有 Skill 变成可持续运行的任务。业务取数和工具调用由 Agent 按 Skill 执行，平台管理调度、运行记录和结果投递。

## 快速开始

### 从源码安装最新版

准备 **Python 3.12+、Node.js 22.12+ 和 npm**。当前验收环境为 Linux x86_64 / Python 3.12；macOS、Windows 和 Docker 尚未完成运行验收。

在一个新的目录中安装：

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

打开 **<http://127.0.0.1:8770>**。用户名为 `admin`，初始密码文件的位置会由 `init` 输出；默认是 `~/.local/share/codyautomation/initial-password`。首次登录需要修改密码。

产品名是 SkillPilot；为兼容已有安装，Python 包、命令和默认数据目录仍沿用 `codyautomation`。`scripts/build_frontend.py` 将已构建的页面复制到 Python 服务的静态资源目录，是源码安装步骤的一部分。

核心安装可使用 CLI 引擎。若需要 **API 模型 / Cody SDK**，再安装可选扩展：

```sh
.venv/bin/python -m pip install -c constraints.txt -e '.[ai]'
```

CLI、工作区所需的业务工具及相应登录需要自行准备；模型额度由所选 CLI 或 API 账号提供。

<details>
<summary>使用发行包安装</summary>

发行包与 `main` 源码分别发布，版本可能不同。当前公开发行版是较早的 [`v0.1.0-preview.1`](https://github.com/CodyCodeAgent/SkillPilot/releases/tag/v0.1.0-preview.1)，不代表本页展示的最新主分支功能；体验最新版建议使用上面的源码安装方式。

若使用预览发行包，请下载 Release 附件中的 `codyautomation-0.1.0-linux-py312.tar.gz`，解压后进入包含 `install.sh` 和 `wheels/` 的目录，再执行：

```sh
bash install.sh
~/.local/share/codyautomation-app/venv/bin/codyautomation serve
```

该安装器要求 Linux / Python 3.12。发行包已包含前端，运行时不需要 Node；安装 Python 依赖仍需访问包源。直接克隆源码或下载 GitHub 自动生成的 Source code 压缩包时，请使用源码安装步骤。

</details>

## 创建第一个任务

1. **准备运行环境**：在「工作区与引擎」选择引擎类型，填写程序路径、配置目录或已有 Profile，并选择工作目录。CLI 在运行 SkillPilot 后端的机器上执行，使用该系统账号的登录与权限。
2. **选择 Skill**：从「Skill 库」选用内置 Skill，或导入本地 `SKILL.md` 及其辅助资源。业务工具、查询方法和处理步骤写在 Skill 中。
3. **配置任务**：点击「新建任务」，依次填写「任务与 Skill」「触发计划」「结果与通知」。可以先使用手动触发；若暂不需要外部通知，选择「仅保存报告」。
4. **运行并查看结果**：点击「运行一次」，核对确认框中的通知目标。执行完成后，从任务进入运行记录，查看报告、日志和通知回执。
5. **开启自动计划**：确认配置和结果后，设置间隔或 Cron 并启用任务。页面会解释计划并展示未来三次触发时间。

**「运行一次」会真实执行 Agent，并按任务保存的通知规则投递。** 关注规则的历史预演、卡片样式预览则使用已有结果，不重新执行业务任务；自然语言编译或调整会调用所选模型。

浏览器关闭后，后台服务仍可继续工作；服务进程必须保持运行，机器关机或休眠时无法执行任务。程序路径、CLI 登录、工具/MCP 权限和 API Key 的详细配置见 [引擎接入与首次配置](docs/engine-adapters.md)。

## 关注与提醒

在任务第三步进入「关注与提醒」，选择关注人，描述什么情况值得提醒。可以使用字段比较、结果变化、运行异常或自然语言条件，并用历史运行预演。

例如：某项指标超过阈值、出现新增异常，或者任务失败/超时时，在原群卡片顶部 @ 指定的人。默认每次照常发卡、命中时 @；也可以选择仅在命中时发卡，并设置冷却和去重规则。

判定分为 **触发 / 未触发 / 无法判断**。缺少字段、历史基线或模型判断失败时保留原因，默认不误 @。运行详情可以回看当时的规则、判定、卡片和回执。

### 连接飞书

在「通知渠道」配置发送机器人和目标群，再回到任务第三步选用该通知目标：

- **飞书应用**：可通过后端机器的 `lark-cli` 配置应用、选择 Profile 并授权；页面展示飞书登录身份、发送 Bot 和该 Bot 可访问的群。
- **群机器人 Webhook / HTTP**：从高级接入添加固定目标。群 Webhook 不需要个人扫码登录，但条件 @ 关注人需要使用飞书应用目标。

工作台管理员、飞书登录用户和发送 Bot 是不同的身份。个人扫码不会自动创建机器人或把它加入群；切换 Bot/群后，原关注人可能需要重新选择。通知回执表示平台接收情况，不代表接收人已读。

## 卡片设计

选择 Skill 与已有结果，点击「按 Skill 自动设计」生成基础布局，再通过主题、指标、分组、表格和图表调整呈现方式。右侧可复用已有 CLI / API 模型，用自然语言继续修改；候选先进入预览，显式保存后才生效。

从任务进入设计页时会保留任务草稿。使用「保存并用于当前任务」返回后，再保存任务修订即可绑定该卡片版本；也可保存为 Skill 的默认样式。历史已发送卡片不会随新样式变化。

![卡片设计：左侧调整属性，中央查看飞书卡片，右侧使用自然语言继续修改](docs/images/card-designer.png)

CardKit 模式支持绑定**已发布模板的 ID、版本与变量映射**。本地显示变量及发送负载预览，最终版式以飞书客户端为准。「测试通知」会真实发送，需要明确选择目标并确认。

详见 [通用卡片设计](docs/card-designer.md) 与 [关注与提醒设计](docs/watch-and-remind-design.md)。

## 运行原理

```mermaid
flowchart LR
    T[手动 / 定时 / Webhook] --> R[固定任务与 Skill 版本]
    R --> A[Agent 执行 Skill]
    E[CLI / API 引擎] --> A
    W[工作目录与工具环境] --> A
    A --> O[结果与报告]
    O --> C[关注规则判定]
    C --> N[Outbox 与通知投递]
    O --> H[运行历史]
    N --> H
```

后端为 Python / FastAPI / SQLite，前端为 React / TypeScript / Vite。单实例内运行调度、Agent 子进程与投递循环，不需要另起原 Cody 服务或 Redis。

## 部署与数据

| 默认项 | 位置或行为 |
| --- | --- |
| Web 地址 | `http://127.0.0.1:8770`，默认只监听本机 |
| 数据目录 | `~/.local/share/codyautomation` |
| 主密钥 | `~/.config/codyautomation/master.key` |
| 当前工作台账号 | 侧栏底部；飞书身份在「通知渠道」单独管理 |

可用 `--data-dir`、`--key-path` 或对应的 `CODYAUTOMATION_DATA_DIR`、`CODYAUTOMATION_KEY_PATH` 环境变量指定独立实例。每个实例使用自己的数据、密钥和账号，不让多个进程共享同一数据目录。

支持用户级 systemd 托管、安装检查和停服备份。备份时先停止实例，再执行 `codyautomation backup`，并单独安全保存匹配的主密钥。远程开发机可用 SSH 隧道访问；详细步骤见 [安装交付与验收](docs/DELIVERY_AND_ACCEPTANCE.md)。

当前面向可信管理员与可信 Skill。工作目录不是多租户安全沙箱，Agent 的实际能力受所选引擎、工具配置和宿主权限共同约束。

## 开发与验证

在独立开发目录安装开发依赖后执行：

```sh
.venv/bin/python -m pip install -c constraints.txt -e '.[dev]'
.venv/bin/ruff check backend/src tests scripts/workbench_ui_fixture.py
.venv/bin/python -m pytest -q
npm --prefix frontend run build
```

浏览器回归使用 `scripts/workbench_ui_fixture.py` 的 **8784 隔离实例**，配合工作台、关注提醒和桌面样式检查脚本。测试使用合成资料、受控 Agent 与假飞书 CLI；不能把模拟回执当作真实模型或飞书客户端验收。

Codex 有真实只读联调记录；Gemini、Trae 与自定义协议已有适配和受控测试，真实账号可用性需在自己的环境核对。完整验证范围见 [VALIDATION.md](VALIDATION.md)。

## 文档

| 文档 | 内容 |
| --- | --- |
| [引擎接入](docs/engine-adapters.md) | CLI 路径、配置目录、Profile、API 模型与飞书换号 |
| [任务管理](docs/workbench.md) | 启停、运行历史、版本、连接保护和旧任务导入 |
| [卡片设计](docs/card-designer.md) | 字段绑定、自然语言调整、保存和投递 |
| [系统架构](docs/ARCHITECTURE.md) | 组件职责、存储和执行关系 |
| [安装与维护](docs/DELIVERY_AND_ACCEPTANCE.md) | 交付、服务托管、备份和恢复 |
| [更多文档](docs/README.md) | 设计规范、协议与交接记录 |

发现问题可提交 [Issue](https://github.com/CodyCodeAgent/SkillPilot/issues)。代码采用 [MIT License](LICENSE)，复用部分的归属见 [NOTICE](NOTICE) 和 [LICENSES](LICENSES)。
