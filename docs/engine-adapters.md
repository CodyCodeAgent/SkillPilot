# 引擎接入与首次配置

SkillPilot 在后台机器运行 Agent。浏览器负责配置和查看结果；不能直接执行访问者电脑上的 CLI。每个独立安装使用自己的程序、工作区和账号。

## 首次安装

1. 按 README 安装并启动，在桌面浏览器打开工作台、设置管理员密码。
2. 打开“工作区与引擎”，检测 CLI，或添加引擎并填写程序的绝对路径。路径包含空格可以直接填写，不加引号、不加启动参数。
3. 选择对应类型。Codex、Gemini、Trae 的参数和事件格式分别适配；程序找到、接口检查、登录检测和真实执行是不同状态。
4. 在后台机器的同一系统账号完成 CLI 登录；也可指定已有的独立配置目录。模型服务模式需安装可选 SDK：源码安装运行 `.venv/bin/python -m pip install -c constraints.txt -e '.[ai]'`；使用已解压的发行包时运行 `CODY_INSTALL_SDK=1 bash install.sh`。然后填写兼容 API 地址、模型名与 Key。
5. 设置工作区，选择 Skill，新建手动任务，核对通知目标后点击「运行一次」。该操作会实际执行 Agent，并遵循保存的通知规则；检查报告和工具记录后再启用自动计划。

## 配置与兼容

| 引擎类型 | 默认程序 | 配置目录含义 | 命名 Profile | 执行接口 |
| --- | --- | --- | --- | --- |
| Codex | codex | CODEX_HOME，通常为 ~/.codex | 支持 | exec JSONL + 输出 schema |
| Gemini | gemini | GEMINI_CLI_HOME；这个目录内应有 .gemini | 不支持；用不同配置目录 | headless stream-json |
| Trae CLI 2.0 | traecli | TRAE_HOME | 支持 | exec JSONL + 输出 schema |
| 自定义 Agent | 手动填写 | 在工作区配置工具环境 | 不支持 | JSON 标准输入输出 |
| Cody SDK | Python 可选扩展 | 平台模型连接 | 不适用 | 模型 API + SDK 工具循环 |

旧的 Codex `codex_binary`、`codex_home`、`codex_profile` 配置仍可读取；新配置使用通用的 `backend`、`binary`、`config_home`、`profile`。任务保存时固定引擎修订，不随之后的引擎编辑改变历史运行。

Trae IDE 启动器、开源 trae-agent 的 `trae-cli run` 和 Trae CLI 2.0 不是同一个接口。原生适配对象为官方 `traecli exec`；其他版本可使用自定义包装程序，不能通过更改路径冒充已兼容。

检查路径只运行版本、帮助及有支持时的登录状态命令，不调用模型，不自动安装 CLI 或发起登录。Gemini 没有接入独立的无模型登录验证，因此显示“登录待验证”。最终可用性以在自己环境中的实际任务执行为准。

## 权限与执行

Codex、Trae 使用所选只读或工作目录可写沙箱，并关闭交互式审批，不自动绕过沙箱。Gemini 只读映射为 `plan`，可写映射为 `auto_edit`：这是 Gemini 的工具审批模式，不是 Codex 的文件沙箱；需要确认的 shell/MCP 等调用不会自动放行。平台不启用 yolo。

运行上下文包含 Skill 版本、任务目标、输入、触发事件与业务状态。CLI 使用自己的工具、MCP、登录和权限配置；SDK 的工具复选框不限制 CLI。任务列表的「运行一次」使用真实执行链路；卡片样式预览和关注规则的历史预演不重新执行业务任务，主动启用的自然语言编译/语义判断仍会调用模型。

所有适配器都经过独立子进程执行，受同一任务时限、输出上限、取消和进程组清理约束。报告按统一 Skill 协议校验，失败不会提交成功结果；stdout 事件和最终结果经过平台脱敏后保存。

## 自定义 Agent 协议

可执行包装程序无附加启动参数，从 stdin 读取一个 JSON 对象，包含：

- `context`：task_prompt、inputs、event、state、mode 等本次任务上下文。
- `instructions`、`manifest`、`skill_path`：固定版本的 Skill 指令、元数据与目录。
- `environment`：本次工作目录、选定权限、工具环境等。包装程序负责落实权限。
- `backend`：custom。

程序必须读取并使用 Skill，通过自己的 Agent 完成工作。成功时退出码为 0，stdout 返回：

```json
{"skill_result":{"title":"报告标题","body":"Markdown 报告","data":{},"state":null,"events":[],"warnings":[]},"execution":{"tools":[],"usage":{}}}
```

可选流式进度与最终帧：

```json
{"type":"automation.progress","event_type":"agent.progress","payload":{"phase":"running","message":"正在读取资料"}}
{"type":"automation.progress","event_type":"agent.tool","payload":{"id":"tool-1","tool":"my-agent.read","arguments":{},"status":"completed","result_excerpt":"实际结果摘要"}}
{"type":"automation.result","result":{"skill_result":{"title":"报告","body":"结果","data":{}},"execution":{"tools_streamed":true,"tools":[]}}}
```

每行一个 JSON；普通日志写 stderr，不混入 stdout。直接输出一次最终对象也可以。每次最多 500 帧进度，整体 stdout 最多 4 MiB；最终报告也受平台结果大小约束。不要把凭据写入工具轨迹。协议是接入标准，不是任意 CLI 自动兼容的声明。

## 卡片展示建议

所有引擎共用 CardSpec 展示协议。SDK/自定义 Agent 可在 skill_result.presentation 中返回字段绑定对象，CLI 结构化输出可用 presentation_json 字符串。样式只绑定实际 data 字段，不携带编造的数值；无效建议回退基础布局。已有报告可在“卡片设计”中生成、调整并保存，不额外调用模型，详见 [通用卡片设计](card-designer.md)。

## 飞书退出、换号与配置档

首次先在后台机器安装并配置自己的 `lark-cli` 应用；页面“通知渠道 → 飞书 CLI 路径与配置档”可持久化指定程序与已有 Profile。保存后立即读取该档的用户与 Bot；页面可扫码授权、退出个人登录，或确认退出后换一个飞书账号扫码。

个人登录、应用 Bot 和群目标分开管理。退出清除当前后台配置档的个人登录，不注销 Bot，不删除通知群，不撤销飞书服务端授权；使用同档的其他工具会受影响。个人换号不自动更换 Bot。切换应用需选择另一个已配置的 CLI Profile，或从高级接入配置其他应用凭据。

旧通知目标固定原 Profile、应用、Bot 与群。默认配置变化不会静默替换发送人；发送前重新校验，身份漂移时停止该次投递。当前仍是可信管理员单机模式，不提供跨用户 OAuth 凭据隔离或平台自管账号列表。

## 验证范围与官方接口

Codex 保留原有真实只读预览验收。新增 Gemini、Trae 和自定义协议已由受控可执行程序验证实际上下文、报告、事件、错误、取消与进程清理；本机未安装 Gemini/Trae，尚未使用它们的真实账号验收。飞书退出、换号与扫码流程使用隔离模拟测试，不自动更改当前真实登录或发送消息。

- [Gemini headless](https://geminicli.com/docs/cli/headless/)
- [Gemini 配置目录](https://geminicli.com/docs/reference/configuration/)
- [Trae CLI 2.0 参数](https://docs.trae.cn/cli_command-line-parameters)
- [Trae CLI 环境变量](https://docs.trae.cn/cli_environment-variables)


自然语言卡片调整复用相同引擎连接、路径、配置目录与 Profile。标准输入可带 purpose=card_refinement，此时 context.design_request 包含当前布局、自然语言要求与已有字段；自定义 Agent 应仅返回 skill_result.presentation 的完整 CardSpec，不执行原业务流程。API 模型使用既有连接且不开放工具，设计请求与平台业务 Run/通知独立，详见 [卡片设计](card-designer.md)。
