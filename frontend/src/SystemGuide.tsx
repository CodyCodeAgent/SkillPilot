import React, { useRef, useState } from "react";
import {
  ArrowRight,
  Bell,
  BookOpen,
  Bot,
  Check,
  ChevronRight,
  Clock,
  Code2,
  Folder,
  KeyRound,
  Plug,
  Terminal,
} from "lucide-react";

const sections = [
  ["concepts", "核心配置"],
  ["execution", "一次任务怎样运行"],
  ["tools", "工具从哪里来"],
  ["accounts", "飞书与账号授权"],
  ["cards", "通知卡片设计"],
  ["start", "第一次使用"],
  ["scope", "当前支持范围"],
  ["questions", "常见问题"],
] as const;

const concepts = [
  {
    name: "运行引擎",
    icon: Bot,
    role: "谁来执行",
    description:
      "Codex、Gemini、Trae CLI 复用各自登录；自定义 Agent 使用 JSON 协议；Cody SDK 连接模型 API。",
    status: "四类 CLI 接入 / 模型 API",
    page: "settings",
    action: "工作区与引擎",
  },
  {
    name: "工作区",
    icon: Folder,
    role: "在哪里工作",
    description:
      "指定后端机器上的工作目录、可用资料和工具环境。不同任务可以复用同一工作区。",
    status: "已支持",
    page: "settings",
    action: "工作区与引擎",
  },
  {
    name: "Skill",
    icon: BookOpen,
    role: "怎样完成工作",
    description:
      "用 SKILL.md 描述取数方法、判断规则和输出要求，可附带脚本与参考资料；发布后保存内容版本。",
    status: "编辑与发布已支持",
    page: "skills",
    action: "Skill 库",
  },
  {
    name: "工具",
    icon: Plug,
    role: "用什么完成",
    description:
      "文件、CLI、脚本、API 或 MCP 提供实际能力。工具由执行引擎接入；工作区目录不是全部工具的存放位置。",
    status: "按引擎配置，尚未统一管理",
    page: "settings",
    action: "工作区与引擎",
  },
  {
    name: "账号与连接",
    icon: KeyRound,
    role: "以什么身份访问",
    description:
      "工作台账号、飞书登录用户和发送 Bot 分别展示。支持指定飞书 CLI 路径与配置档、扫码授权、退出和换号；数据库等业务访问使用工具已有的授权。",
    status: "身份、扫码、退出与换号已支持",
    page: "targets",
    action: "通知渠道",
  },
  {
    name: "任务与触发",
    icon: Clock,
    role: "何时做什么",
    description:
      "选择 Skill、引擎和工作区，填写本次目标与参数，再设置手动、间隔、Cron 或外部 Webhook。",
    status: "已支持",
    page: "tasks",
    action: "自动化任务",
  },
  {
    name: "渠道与目标",
    icon: Bell,
    role: "结果交给谁",
    description:
      "报告保存到运行记录；需要对外发送时，选择飞书应用机器人、群 Webhook 或 HTTP 接收地址。",
    status: "已支持",
    page: "targets",
    action: "通知渠道",
  },
];

const flow = [
  ["触发任务", "手动点击、到达计划时间，或收到外部 Webhook。"],
  ["创建运行", "排队并保存本次 Skill、任务和连接配置快照，准备运行上下文。"],
  [
    "Agent 按 Skill 工作",
    "加载 Skill，自行调用工具取数、分析并核对结果；需要时继续调用工具。",
  ],
  [
    "保存结果",
    "校验报告与业务事件。正式运行提交业务状态与待投递记录；预览不提交这些变更。",
  ],
  [
    "投递与回执",
    "平台按任务配置发送结果，独立记录接收回执、失败或待核实状态。",
  ],
];

export function SystemGuide({
  onNavigate,
}: {
  onNavigate: (page: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<string>("concepts");

  function jump(id: string) {
    setSection(id);
    const element = root.current?.querySelector<HTMLElement>("#guide-" + id);
    element?.scrollIntoView({ behavior: "auto", block: "start" });
    element?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }

  return (
    <div className="system-guide" ref={root}>
      <nav className="guide-toc" aria-label="说明目录">
        <span>阅读导航</span>
        {sections.map(([id, title]) => (
          <button
            key={id}
            className={section === id ? "selected" : ""}
            onClick={() => jump(id)}
          >
            {title}
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        ))}
      </nav>

      <div className="guide-content">
        <section
          id="guide-concepts"
          className="guide-section"
          aria-labelledby="guide-concepts-title"
        >
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-concepts-title" tabIndex={-1}>
                先认识这七个配置对象
              </h2>
              <p>
                平台负责按时唤醒和记录，Agent 根据 Skill 取数、判断并完成工作。
              </p>
            </div>
          </div>
          <dl className="guide-concepts">
            {concepts.map(
              ({
                name,
                icon: Icon,
                role,
                description,
                status,
                page,
                action,
              }) => (
                <div key={name}>
                  <dt>
                    <Icon size={19} aria-hidden="true" />
                    <span>
                      {name}
                      <small>{role}</small>
                    </span>
                  </dt>
                  <dd>
                    <p>{description}</p>
                    <small>{status}</small>
                  </dd>
                  <dd className="guide-concept-action">
                    <button
                      className="text-button"
                      onClick={() => onNavigate(page)}
                      aria-label={name + "：前往" + action}
                    >
                      去配置
                      <ArrowRight size={14} aria-hidden="true" />
                    </button>
                  </dd>
                </div>
              ),
            )}
          </dl>
          <p className="guide-note">
            <strong>模型、引擎和凭据：</strong>LLM 是推理模型；Codex CLI 这类
            Agent CLI 负责运行 Agent；API Key 是访问模型的一种凭据。下文的“业务
            CLI”则是 Agent 调用的工具。选择已经登录的 Codex，不必再配置模型 API
            Key。
          </p>
        </section>

        <section
          id="guide-execution"
          className="guide-section"
          aria-labelledby="guide-execution-title"
        >
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-execution-title" tabIndex={-1}>
                一次任务怎样运行
              </h2>
              <p>
                业务方法写在 Skill 里。平台不会提前查询业务数据再交给 Agent。
              </p>
            </div>
          </div>
          <ol className="guide-flow" aria-label="一次任务的运行流程">
            {flow.map(([title, body], index) => (
              <li key={title} className={index === 2 ? "agent-step" : ""}>
                <span>{index + 1}</span>
                <h3>{title}</h3>
                <p>{body}</p>
              </li>
            ))}
          </ol>
          <div className="guide-split">
            <div>
              <h3>
                <Terminal size={18} aria-hidden="true" />
                Codex CLI 模式
              </h3>
              <p>
                后台启动你指定的 Codex 程序，传入工作目录、Skill
                和本次上下文。模型、登录态和 MCP 沿用该 CLI
                的配置；平台收集实际工具事件与最终报告。
              </p>
            </div>
            <div>
              <h3>
                <Code2 size={18} aria-hidden="true" />
                Cody SDK 模式
              </h3>
              <p>
                后台通过 SDK 连接你配置的模型服务，向 Agent 提供工作区工具与
                MCP。Agent 在模型与工具之间循环，直至返回结果或达到运行限制。
              </p>
            </div>
          </div>
          <p className="guide-note">
            <strong>运行结束与业务成功分别判断。</strong>
            报告可能指出数据不可用或业务异常；消息也可能尚未投递。请同时查看报告、工具记录和通知回执。
          </p>
          <button className="text-button" onClick={() => onNavigate("runs")}>
            查看运行记录
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </section>

        <section
          id="guide-tools"
          className="guide-section"
          aria-labelledby="guide-tools-title"
        >
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-tools-title" tabIndex={-1}>
                工具从哪里来
              </h2>
              <p>工作区关联资源，执行引擎提供工具，账号决定访问权限。</p>
            </div>
          </div>
          <div className="guide-tool-sources">
            <div>
              <h3>业务 CLI</h3>
              <p>
                这是 Agent 调用的业务命令，与运行 Agent
                的引擎分开。在后端机器安装，通过 PATH
                或脚本中的路径使用；登录态由该业务程序管理。
              </p>
            </div>
            <div>
              <h3>Skill 脚本</h3>
              <p>
                随 Skill 发布辅助脚本，Agent
                读取指令后决定何时运行。脚本可以查询数据库或处理文件。
              </p>
            </div>
            <div>
              <h3>业务 API</h3>
              <p>
                通过已有 CLI、脚本或 MCP 请求业务接口。服务可以部署在其他机器。
              </p>
            </div>
            <div>
              <h3>MCP 服务</h3>
              <p>
                由引擎连接本机或远端 MCP，获得其公开的工具；使用相应服务的授权。
              </p>
            </div>
          </div>
          <div className="guide-example">
            <strong>例如：查询数据库</strong>
            <p>
              接入只读查询脚本、数据库 CLI 或 MCP → 配置工具自己的连接凭据 →
              Agent 按 Skill 查询 → 根据实际返回生成报告。Skill
              中写了“查询数据库”，并不会自动安装工具或获得权限。
            </p>
          </div>
          <p className="guide-note">
            <strong>当前两种引擎的配置范围不同：</strong>工作区的工具勾选和 MCP
            列表用于 Cody SDK；Codex 沿用 CLI 自身的工具、MCP
            和沙箱策略，这些勾选项不能限制 Codex
            的全部能力。工作目录本身不是系统级安全沙箱。
          </p>
        </section>

        <section
          id="guide-accounts"
          className="guide-section"
          aria-labelledby="guide-accounts-title"
        >
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-accounts-title" tabIndex={-1}>
                飞书与账号授权
              </h2>
              <p>通知渠道、应用机器人和个人账号是不同的配置。</p>
            </div>
          </div>
          <dl className="guide-identities">
            <div>
              <dt>
                固定群通知<span>已支持</span>
              </dt>
              <dd>
                在目标群添加自定义机器人，将 Webhook
                配到“通知渠道”。这种方式不需要个人 OAuth，地址对应一个固定群。
              </dd>
            </div>
            <div>
              <dt>
                应用机器人<span>已支持</span>
              </dt>
              <dd>
                默认读取本机飞书 CLI 的当前
                Bot，并按群名选择机器人已加入的群；目标保存
                Bot、应用配置档和群标识。其他应用可从高级接入填写自己的应用凭据和群
                ID。
              </dd>
            </div>
            <div>
              <dt>
                个人扫码授权<span>通过飞书 CLI 支持</span>
              </dt>
              <dd>
                在通知渠道查看当前飞书用户，点击扫码授权并在完成后校验登录。本次申请读取群信息；访问个人文档、日历等资源还需要相应授权。定时通知以
                Bot 身份发送。
              </dd>
            </div>
          </dl>
          <p className="guide-note">
            绑定个人账号不会让应用机器人自动加入全部群，也不会自动获得所有资源权限。通过业务
            CLI 使用的既有个人登录态，由该 CLI 自行管理。
          </p>
          <button className="text-button" onClick={() => onNavigate("targets")}>
            查看通知渠道
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        </section>

        <section
          id="guide-cards"
          className="guide-section"
          aria-labelledby="guide-cards-title"
        >
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-cards-title" tabIndex={-1}>
                通知卡片设计
              </h2>
              <p>从 Skill 和运行结果生成布局，字段绑定每次实际结果。</p>
            </div>
            <button onClick={() => onNavigate("cards")}>
              打开卡片设计
              <ArrowRight size={16} />
            </button>
          </div>
          <ol className="guide-flow" aria-label="卡片设计流程">
            <li>
              <span>1</span>
              <h3>选择数据</h3>
              <p>
                选择 Skill 和已完成的运行结果；也可以粘贴样例 JSON，仅用于预览。
              </p>
            </li>
            <li>
              <span>2</span>
              <h3>自动设计并调整</h3>
              <p>
                优先使用 Agent 或 Skill
                的展示建议，再按实际字段生成布局。调整主题、指标、表格、图表和信息分组。也可选择已有
                CLI 或 API 模型，用自然语言继续调整并预览。
              </p>
            </li>
            <li>
              <span>3</span>
              <h3>保存样式</h3>
              <p>
                保存为 Skill
                默认样式，或在任务“结果与通知”中选择固定修订。已有运行和通知不随样式更新。
              </p>
            </li>
            <li>
              <span>4</span>
              <h3>发送与核对</h3>
              <p>
                卡片转换为飞书原生组件。预览不会发送；测试发送需选择目标并确认，回执与
                Agent 结果分别记录。
              </p>
            </li>
          </ol>
          <p className="guide-note">
            没有数据的字段显示“未提供”，不会填成
            0；趋势图需要真实历史序列，漏斗需要同一口径和有效阶段关系。按 Skill
            生成初稿不额外调用模型；自然语言调整会使用所选模型的额度，只生成待保存的布局候选。页面近似呈现组件，字体和间距以飞书客户端为准。
          </p>
        </section>

        <section
          id="guide-start"
          className="guide-section"
          aria-labelledby="guide-start-title"
        >
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-start-title" tabIndex={-1}>
                第一次使用
              </h2>
              <p>先验证一次手动预览，再接通通知和定时计划。</p>
            </div>
          </div>
          <ol className="guide-start-steps">
            <li>
              <span>1</span>
              <div>
                <h3>选引擎，选工作区</h3>
                <p>
                  在“工作区与引擎”检测
                  Codex、Gemini、Trae，或指定程序路径与配置目录。在后台机器登录
                  CLI；API 模式填写地址、模型与 Key。工作区填写你自己的目录。
                </p>
                <button
                  className="text-button"
                  onClick={() => onNavigate("settings")}
                >
                  前往工作区与引擎
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </li>
            <li>
              <span>2</span>
              <div>
                <h3>选择或编写一个 Skill</h3>
                <p>
                  在 Skill
                  库编辑指令、参数、参考资料或脚本并发布。先把取数方法、需要的工具和输出要求写清楚。
                </p>
                <button
                  className="text-button"
                  onClick={() => onNavigate("skills")}
                >
                  前往 Skill 库<ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </li>
            <li>
              <span>3</span>
              <div>
                <h3>创建任务，先做预览</h3>
                <p>
                  选择
                  Skill、引擎和工作区，填入任务目标、参数与合适时限。先使用只读权限，查看
                  Agent 的实际工具记录和报告。
                </p>
                <button
                  className="text-button"
                  onClick={() => onNavigate("tasks")}
                >
                  前往自动化任务
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </li>
            <li>
              <span>4</span>
              <div>
                <h3>配置通知，再启用计划</h3>
                <p>
                  报告符合预期后添加通知渠道，在任务里选择发送目标和执行时间。正式执行后分别核对报告和投递回执。
                </p>
                <button
                  className="text-button"
                  onClick={() => onNavigate("targets")}
                >
                  前往通知渠道
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
              </div>
            </li>
          </ol>
          <div className="guide-example">
            <strong>现成例子：预审监控简报</strong>
            <p>
              选用 pre-review-monitor，填写自己的监控 SQLite 快照路径。Agent 按
              Skill
              调用只读脚本、核对数据新鲜度并生成报告；平台在配置了正式通知后才负责投递。原监控系统仍负责采集。
            </p>
          </div>
          <p className="guide-note">
            <strong>预览的范围：</strong>
            预览不会发送平台配置的通知，也不提交业务状态；工具仍按实际授权执行，所以预览并不自动阻止工具自身的写操作。
          </p>
        </section>

        <section
          id="guide-scope"
          className="guide-section"
          aria-labelledby="guide-scope-title"
        >
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-scope-title" tabIndex={-1}>
                当前支持范围
              </h2>
            </div>
          </div>
          <div className="guide-split guide-scope">
            <div>
              <h3>
                <Check size={18} aria-hidden="true" />
                现在可以使用
              </h3>
              <ul>
                <li>
                  Codex、Gemini、Trae CLI 与自定义 JSON 协议；另可使用 Cody SDK
                  模型 API。
                </li>
                <li>Skill 编辑、发布、内容版本及任务参数。</li>
                <li>手动、间隔、Cron 和外部 Webhook 触发。</li>
                <li>运行记录、报告下载、取消、超时与进程清理。</li>
                <li>飞书应用、群 Webhook、HTTP 目标和独立投递回执。</li>
              </ul>
            </div>
            <div>
              <h3>尚未实现</h3>
              <ul>
                <li>Gemini 与 Trae 的真实账号验收：当前仅通过受控协议测试。</li>
                <li>跨引擎统一工具目录、发现与授权管理。</li>
                <li>
                  平台自管的多账号 OAuth 与跨用户身份隔离；当前个人登录由飞书
                  CLI 的配置档管理。
                </li>
                <li>多用户权限、远程 Worker 和多机高可用。</li>
              </ul>
            </div>
          </div>
          <p className="guide-note">
            当前适合可信管理员使用的单机部署。连接凭据加密保存在服务端；CLI
            登录态仍由 CLI 管理。不要把私有密钥、Webhook
            地址或个人机器路径写进公开 Skill。
          </p>
        </section>

        <section
          id="guide-questions"
          className="guide-section"
          aria-labelledby="guide-questions-title"
        >
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-questions-title" tabIndex={-1}>
                常见问题
              </h2>
              <p>安装、执行和结果核对时最常遇到的几个问题。</p>
            </div>
          </div>
          <div className="guide-faq">
            <details>
              <summary>别人下载仓库后，会用到我的 CLI 或账号吗？</summary>
              <p>
                不会。每个部署使用自己的后端机器、程序路径和登录态。“本机”指运行后端服务的机器，不是打开网页的电脑。服务器部署目前不能自动调用你电脑上的
                CLI。
              </p>
            </details>
            <details>
              <summary>可以把 Codex 程序路径改成 Gemini 吗？</summary>
              <p>
                请先选择对应 Agent 类型，再配置程序路径。Codex、Gemini 与 Trae
                CLI 2.0
                各有适配器；路径只负责找到程序，不会把交互式程序自动变成可调度的
                Agent。其他 Agent 可通过 JSON 标准输入输出协议接入。
              </p>
            </details>
            <details>
              <summary>怎样退出飞书并换一个账号？</summary>
              <p>
                到“通知渠道”查看当前用户与
                Bot，点击“切换账号”，确认退出后用另一个飞书账号扫码，再点击“我已扫码，校验登录”。退出会清除后台机器当前
                CLI 配置档的个人登录，同档的其他工具也会受影响；Bot
                和原通知群保留。选择另一个应用与 Bot，可展开“飞书 CLI
                路径与配置档”指定已配置的
                Profile。工作台退出与飞书退出分别操作。
              </p>
            </details>
            <details>
              <summary>自定义 Agent 怎样接入？</summary>
              <p>
                准备可执行包装程序，选择“自定义 Agent”并填程序路径。程序从 stdin
                读取 JSON，字段包含 context、instructions、manifest、skill_path
                和 environment；按 Skill 运行后在 stdout 输出一个 JSON 对象：
              </p>
              <pre>
                <code>
                  {JSON.stringify(
                    {
                      skill_result: {
                        title: "报告标题",
                        body: "Markdown 报告",
                        data: {},
                        state: null,
                        events: [],
                        warnings: [],
                      },
                      execution: { adapter: "my-agent", tools: [], usage: {} },
                    },
                    null,
                    2,
                  )}
                </code>
              </pre>
              <p>
                退出码必须为 0；诊断写入 stderr，stdout
                不混入普通日志。任务时限、输出上限和取消由平台控制；程序必须自行落实权限与工具授权。可选进度协议见仓库
                docs/engine-adapters.md。
              </p>
            </details>
            <details>
              <summary>为什么显示 RUN_TIMEOUT？</summary>
              <p>
                本次运行超过任务配置的整体时限，平台已回收执行进程。先在运行记录查看最后收到的工具事件，检查模型响应、命令与服务连接，再根据任务实际耗时调整时限并预览；延长时限不一定能解决工具或授权问题。
              </p>
            </details>
            <details>
              <summary>Agent 已结束，为什么没有收到飞书消息？</summary>
              <p>
                Agent
                结果和平台投递分别记录。先确认本次是正式运行、任务选择了目标且满足通知条件，再到通知渠道查看回执。接收状态为“待核实”时，应先核对目标群，避免盲目重复发送。
              </p>
            </details>
            <details>
              <summary>工作区就是 Agent 的全部上下文吗？</summary>
              <p>
                不是。一次运行还会加入所选
                Skill、任务目标、输入参数、触发事件和此前保存的业务状态；执行过程中继续加入工具返回。当前没有跨任务的统一会话记忆管理。
              </p>
            </details>
            <details>
              <summary>开发者：底层模块与存储是什么？</summary>
              <p>
                React 与 TypeScript 提供工作台；Python / FastAPI 提供
                API、调度与执行管理；SQLite 保存配置修订、任务、运行、业务状态和
                Outbox。Agent
                在独立子进程中运行。报告、业务状态和待投递意图在正式完成时一并提交，投递器再独立发送与记录回执。单机进程锁防止同一数据目录重复启动。
              </p>
            </details>
          </div>
        </section>
      </div>
    </div>
  );
}
