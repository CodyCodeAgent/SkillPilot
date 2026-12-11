import React, { useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  Bell,
  Bot,
  Check,
  ChevronRight,
  CircleAlert,
  Code2,
  FolderOpen,
  Layers,
  Settings,
} from "lucide-react";

type Obj = Record<string, any>;

const sections = [
  ["overview", "环境体检与概览"],
  ["architecture", "全链路工作原理"],
  ["roles", "四大核心角色"],
  ["start", "四步快速上手"],
  ["scope", "当前支持范围"],
  ["questions", "常见问题"],
] as const;

export function SystemGuide({
  onNavigate,
  settings = {},
  skills = [],
  tasks = [],
  runs = [],
  connections = [],
  cardDesigns = [],
  cardTemplates = [],
}: {
  onNavigate: (page: string) => void;
  settings?: Obj;
  skills?: Obj[];
  tasks?: Obj[];
  runs?: Obj[];
  connections?: Obj[];
  cardDesigns?: Obj[];
  cardTemplates?: Obj[];
}) {
  const root = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState<string>("overview");

  function jump(id: string) {
    setSection(id);
    const element = root.current?.querySelector<HTMLElement>("#guide-" + id);
    element?.scrollIntoView({ behavior: "auto", block: "start" });
    element?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
  }

  const engineCount = connections.filter((c) => ["engine", "model"].includes(c.kind)).length;
  const engineReady = !!settings.codex?.logged_in || engineCount > 0;
  const localSkillCount = skills.filter((s) => !!s.source_path).length;
  const targetCount = connections.filter((c) =>
    ["feishu_app", "feishu_webhook", "http"].includes(c.kind),
  ).length;
  const enabledTasks = tasks.filter((t) => t.enabled).length;
  const latestRun = runs[0];
  const cardAssetCount = cardDesigns.length + cardTemplates.length;

  const steps = [
    {
      num: 1,
      title: "确认运行引擎",
      done: engineReady,
      desc: "复用本机已登录的 Codex / Gemini / Trae CLI，或添加模型 API。",
      page: "settings",
      action: "工作区与引擎",
    },
    {
      num: 2,
      title: "导入或新建 Skill",
      done: skills.length > 0,
      desc: "从后台本机 ~/.agents/skills 一键导入，或在线编写 SKILL.md 与脚本。",
      page: "skills",
      action: "Skill 库",
    },
    {
      num: 3,
      title: "配置飞书群与卡片",
      done: targetCount > 0 || cardAssetCount > 0,
      desc: "确认飞书 Bot 与目标群；按需设计本地原生卡片或绑定 CardKit 模板。",
      page: "targets",
      action: "通知渠道",
    },
    {
      num: 4,
      title: "创建任务先预览再启用",
      done: tasks.length > 0 && runs.length > 0,
      desc: "先点一次「预览」核对工具调用与报告，再开启 Cron / 间隔定时自动跑。",
      page: "tasks",
      action: "自动化任务",
    },
  ];

  return (
    <div className="system-guide" ref={root}>
      <div className="guide-content">
        <section id="guide-overview" className="guide-section" aria-labelledby="guide-overview-title">
          <div className="guide-hero">
            <div>
              <span className="guide-eyebrow">SkillPilot 工作原理 · 一句话看懂</span>
              <h2 id="guide-overview-title" tabIndex={-1}>
                把业务 SOP 写进 Skill，平台按时唤醒 Agent 自己取数、分析并发飞书卡片
              </h2>
              <p>
                不用在平台里拖拽繁琐的数据源或 DAG 流程。工具和取数口径留在 Skill 与后台机器上，平台专注负责定时调度、执行隔离、结果留档与可靠的飞书通知投递。
              </p>
            </div>
            <div className="guide-hero-actions">
              <button className="primary" onClick={() => onNavigate("skills")}>
                <FolderOpen size={15} />
                导入或管理 Skill
              </button>
              <button onClick={() => onNavigate("tasks")}>
                <Activity size={15} />
                去建自动化任务
              </button>
            </div>
          </div>

          <div className="guide-health-grid" aria-label="当前环境实时状态">
            <button type="button" className="guide-health-card" onClick={() => onNavigate("settings")}>
              <div className="guide-health-top">
                <Bot size={18} />
                <span>运行引擎</span>
                <i className={"guide-dot " + (engineReady ? "ok" : "warn")} />
              </div>
              <strong>{engineReady ? "已就绪" : "待配置"}</strong>
              <small>
                {settings.codex?.logged_in ? "本机 Codex 已登录" : "Codex 未登录"} · {engineCount} 个已保存连接
              </small>
            </button>

            <button type="button" className="guide-health-card" onClick={() => onNavigate("skills")}>
              <div className="guide-health-top">
                <Layers size={18} />
                <span>Skill 资产</span>
                <i className={"guide-dot " + (skills.length > 0 ? "ok" : "warn")} />
              </div>
              <strong>{skills.length} 个 Skill</strong>
              <small>
                {localSkillCount > 0 ? `其中 ${localSkillCount} 个绑定本机目录` : "支持从 ~/.agents/skills 导入"}
              </small>
            </button>

            <button type="button" className="guide-health-card" onClick={() => onNavigate("targets")}>
              <div className="guide-health-top">
                <Bell size={18} />
                <span>通知渠道与卡片</span>
                <i className={"guide-dot " + (targetCount > 0 ? "ok" : "warn")} />
              </div>
              <strong>{targetCount} 个通知目标</strong>
              <small>
                {cardDesigns.length} 个原生卡片 · {cardTemplates.length} 个 CardKit 模板
              </small>
            </button>

            <button type="button" className="guide-health-card" onClick={() => onNavigate("runs")}>
              <div className="guide-health-top">
                <Code2 size={18} />
                <span>任务与运行</span>
                <i className={"guide-dot " + (tasks.length > 0 ? "ok" : "warn")} />
              </div>
              <strong>
                {enabledTasks} / {tasks.length} 启用中
              </strong>
              <small>
                {latestRun
                  ? `最近运行：${latestRun.status === "completed" ? "已结束" : latestRun.status}`
                  : "暂无运行记录"}
              </small>
            </button>
          </div>
        </section>

        <section id="guide-architecture" className="guide-section" aria-labelledby="guide-architecture-title">
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-architecture-title" tabIndex={-1}>
                全链路工作原理图
              </h2>
              <p>平台按计划唤醒独立 Agent 进程；Agent 读 Skill 后自行调工具取数，平台再固化卡片快照与发送回执。</p>
            </div>
          </div>

          <div className="guide-diagram-box">
            <svg
              viewBox="0 0 920 268"
              className="guide-svg"
              role="img"
              aria-label="SkillPilot 全链路架构图：触发装填、Agent 自主调工具取数、卡片构建与 Outbox 飞书投递"
            >
              <defs>
                <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)" />
                </marker>
                <marker id="arrow-teal" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#169378" />
                </marker>
              </defs>

              {/* Stage 1: Trigger & Context */}
              <rect x="12" y="18" width="218" height="232" rx="12" fill="var(--surface)" stroke="var(--accent-border)" />
              <text x="28" y="42" fontSize="12" fontWeight="700" fill="var(--muted)">1. 触发与装填快照</text>
              <rect x="28" y="58" width="186" height="44" rx="8" fill="#ffffff" stroke="var(--accent-border)" />
              <text x="121" y="77" textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--text-secondary)">手动 / Cron / Webhook</text>
              <text x="121" y="94" textAnchor="middle" fontSize="11" fill="var(--muted)">到点接纳并防止同任务并发</text>

              <rect x="28" y="116" width="186" height="58" rx="8" fill="#ffffff" stroke="var(--accent-border)" />
              <text x="121" y="136" textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--text-secondary)">固定本次执行修订</text>
              <text x="121" y="153" textAnchor="middle" fontSize="10.5" fill="var(--muted)">Skill 版本 + 引擎 + 工作区</text>
              <text x="121" y="167" textAnchor="middle" fontSize="10.5" fill="var(--muted)">+ 卡片 / CardKit 模板修订</text>

              <rect x="28" y="188" width="186" height="46" rx="8" fill="var(--surface)" stroke="var(--accent-border)" />
              <text x="121" y="208" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="var(--accent)">持久化 Run &amp; 进程边界</text>
              <text x="121" y="224" textAnchor="middle" fontSize="10.5" fill="var(--accent)">独立子进程 · 超时强杀与取消</text>

              <line x1="230" y1="134" x2="268" y2="134" stroke="var(--accent)" strokeWidth="2" markerEnd="url(#arrow)" />

              {/* Stage 2: Agent Autonomous Execution */}
              <rect x="272" y="18" width="320" height="232" rx="12" fill="var(--surface)" stroke="var(--accent-border)" strokeWidth="1.5" strokeDasharray="5 3" />
              <text x="290" y="42" fontSize="12" fontWeight="700" fill="var(--accent)">2. Agent 自主工作（核心循环）</text>

              <rect x="292" y="58" width="280" height="56" rx="9" fill="var(--accent)" />
              <text x="432" y="82" textAnchor="middle" fontSize="13" fontWeight="700" fill="#ffffff">Agent 运行引擎</text>
              <text x="432" y="100" textAnchor="middle" fontSize="11" fill="var(--surface)">Codex / Gemini / Trae / 自定义 JSON / Cody SDK</text>

              <line x1="365" y1="114" x2="365" y2="146" stroke="var(--accent)" strokeWidth="1.8" markerEnd="url(#arrow)" />
              <line x1="499" y1="146" x2="499" y2="114" stroke="var(--accent)" strokeWidth="1.8" markerEnd="url(#arrow)" />
              <text x="432" y="135" textAnchor="middle" fontSize="10.5" fill="var(--accent)">读 SKILL.md · 调工具 · 收真实数据</text>

              <rect x="292" y="150" width="134" height="84" rx="8" fill="#ffffff" stroke="var(--accent-border)" />
              <text x="359" y="172" textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--text-secondary)">Skill 指导书</text>
              <text x="359" y="191" textAnchor="middle" fontSize="10.5" fill="var(--muted)">SKILL.md 口径</text>
              <text x="359" y="207" textAnchor="middle" fontSize="10.5" fill="var(--muted)">scripts/ · references/</text>
              <text x="359" y="223" textAnchor="middle" fontSize="10.5" fill="var(--accent)">支持本机目录导入</text>

              <rect x="438" y="150" width="134" height="84" rx="8" fill="#ffffff" stroke="var(--accent-border)" />
              <text x="505" y="172" textAnchor="middle" fontSize="12" fontWeight="600" fill="var(--text-secondary)">后台机器工具</text>
              <text x="505" y="191" textAnchor="middle" fontSize="10.5" fill="var(--muted)">CLI / 数据库脚本</text>
              <text x="505" y="207" textAnchor="middle" fontSize="10.5" fill="var(--muted)">工作区文件 / MCP</text>
              <text x="505" y="223" textAnchor="middle" fontSize="10.5" fill="var(--muted)">沿用后台已有授权</text>

              <line x1="592" y1="134" x2="630" y2="134" stroke="var(--accent)" strokeWidth="2" markerEnd="url(#arrow)" />

              {/* Stage 3: Card & Outbox */}
              <rect x="634" y="18" width="274" height="232" rx="12" fill="var(--surface)" stroke="var(--accent-border)" />
              <text x="650" y="42" fontSize="12" fontWeight="700" fill="var(--muted)">3. 卡片编译与可靠投递</text>

              <rect x="650" y="56" width="242" height="44" rx="8" fill="#ffffff" stroke="var(--accent-border)" />
              <text x="771" y="75" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="var(--text-secondary)">本地原生卡片 (CardSpec)</text>
              <text x="771" y="91" textAnchor="middle" fontSize="10.5" fill="var(--muted)">自动布局 + AI 自然语言微调 → JSON 2.0</text>

              <rect x="650" y="108" width="242" height="44" rx="8" fill="#ffffff" stroke="var(--accent-border)" />
              <text x="771" y="127" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="var(--text-secondary)">CardKit 官方模板</text>
              <text x="771" y="143" textAnchor="middle" fontSize="10.5" fill="var(--muted)">固定 template_id + 版本 + 变量绑定</text>

              <rect x="650" y="164" width="242" height="34" rx="8" fill="#eaf7f4" stroke="#b5e0d4" />
              <text x="771" y="185" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="#13755f">Outbox 持久化快照 · 幂等重试</text>

              <line x1="771" y1="198" x2="771" y2="213" stroke="#169378" strokeWidth="2" markerEnd="url(#arrow-teal)" />

              <rect x="650" y="216" width="242" height="26" rx="7" fill="#169378" />
              <text x="771" y="233" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="#ffffff">飞书 Bot / 群 Webhook / HTTP 回执</text>
            </svg>
          </div>

          <div className="guide-quick-links">
            <button onClick={() => onNavigate("settings")}>
              <Settings size={14} />配置引擎与工作区
            </button>
            <button onClick={() => onNavigate("skills")}>
              <FolderOpen size={14} />从本机导入 Skill
            </button>
            <button onClick={() => onNavigate("cards")}>
              <Code2 size={14} />设计卡片 / CardKit 模板
            </button>
            <button onClick={() => onNavigate("targets")}>
              <Bell size={14} />校验飞书 Bot 与通知群
            </button>
          </div>

          <p className="guide-note">
            <strong>运行任务与预演规则：</strong>
            点「运行一次」会执行 Agent 和 Skill，并按已保存的通知配置交付结果。「关注与提醒」中的历史预演只使用已有结果，不重跑任务、不发送消息。
          </p>
        </section>

        <section id="guide-roles" className="guide-section" aria-labelledby="guide-roles-title">
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-roles-title" tabIndex={-1}>
                四大核心角色图解
              </h2>
              <p>最容易混淆的边界都在这四张卡里，配之前扫一眼就能避开 90% 的坑。</p>
            </div>
          </div>

          <div className="guide-visual-grid">
            <article className="guide-visual-card">
              <div className="guide-visual-head">
                <strong>1. 谁来干活：浏览器电脑 ≠ 后台运行机</strong>
                <span>引擎 + 工作区 + 工具</span>
              </div>
              <svg viewBox="0 0 380 112" className="guide-mini-svg" aria-hidden="true">
                <rect x="8" y="16" width="136" height="80" rx="9" fill="var(--surface)" stroke="var(--accent-border)" />
                <text x="76" y="42" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="var(--text-secondary)">你的浏览器电脑</text>
                <text x="76" y="61" textAnchor="middle" fontSize="10" fill="var(--muted)">只用来打开工作台</text>
                <text x="76" y="77" textAnchor="middle" fontSize="10" fill="var(--muted)">不直接跑远程 CLI</text>
                <line x1="146" y1="56" x2="184" y2="56" stroke="var(--accent-border)" strokeWidth="1.6" strokeDasharray="3 3" />
                <text x="165" y="47" textAnchor="middle" fontSize="9.5" fill="var(--accent)">Web</text>
                <rect x="186" y="10" width="186" height="92" rx="9" fill="var(--surface)" stroke="var(--accent-border)" />
                <text x="279" y="33" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="var(--accent)">后台运行机（真正干活）</text>
                <text x="279" y="53" textAnchor="middle" fontSize="10.5" fill="var(--text-secondary)">Codex / Gemini / Trae CLI 登录态</text>
                <text x="279" y="70" textAnchor="middle" fontSize="10.5" fill="var(--text-secondary)">工作目录 + 数据库脚本 + MCP</text>
                <text x="279" y="88" textAnchor="middle" fontSize="10" fill="#169378">✓ 权限和工具均以这台机器为准</text>
              </svg>
              <p>
                选工作区只是告诉 Agent 在哪个目录工作，不会凭空变出数据库权限或装好 CLI。用 CLI 引擎时无需另填模型 API Key。
              </p>
            </article>

            <article className="guide-visual-card">
              <div className="guide-visual-head">
                <strong>2. 怎么干活：Skill 包 = 指导书 + 脚本</strong>
                <span>支持本机导入与版本快照</span>
              </div>
              <svg viewBox="0 0 380 112" className="guide-mini-svg" aria-hidden="true">
                <rect x="8" y="14" width="154" height="84" rx="9" fill="var(--surface)" stroke="var(--accent-border)" />
                <text x="22" y="36" fontSize="11" fontWeight="600" fill="var(--accent)">~/.agents/skills/xxx</text>
                <text x="26" y="55" fontSize="10.5" fill="var(--text-secondary)">├─ SKILL.md（取数与规则）</text>
                <text x="26" y="71" fontSize="10.5" fill="var(--muted)">├─ scripts/（查询脚本）</text>
                <text x="26" y="87" fontSize="10.5" fill="var(--muted)">└─ references/（口径资料）</text>
                <line x1="164" y1="56" x2="204" y2="56" stroke="var(--accent)" strokeWidth="2" />
                <polygon points="202,51 212,56 202,61" fill="var(--accent)" />
                <rect x="214" y="14" width="158" height="84" rx="9" fill="var(--surface)" stroke="var(--accent-border)" />
                <text x="293" y="42" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="var(--accent)">平台不可变版本快照</text>
                <text x="293" y="61" textAnchor="middle" fontSize="10.5" fill="var(--text-secondary)">旧任务固定跑原版本</text>
                <text x="293" y="79" textAnchor="middle" fontSize="10.5" fill="#169378">本地改完可点「从本机同步」</text>
              </svg>
              <p>
                业务取数与判断逻辑全写在 Skill 中，不建死板的平台预取层。支持从后台本机目录一键导入，或上传本地文件夹。
              </p>
            </article>

            <article className="guide-visual-card">
              <div className="guide-visual-head">
                <strong>3. 身份怎么分：四者独立，别混为一谈</strong>
                <span>工作台 · 扫码用户 · Bot · 群</span>
              </div>
              <svg viewBox="0 0 380 112" className="guide-mini-svg" aria-hidden="true">
                <rect x="8" y="14" width="84" height="84" rx="8" fill="var(--surface)" stroke="var(--accent-border)" />
                <text x="50" y="46" textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--text-secondary)">工作台账号</text>
                <text x="50" y="65" textAnchor="middle" fontSize="9.5" fill="var(--muted)">仅登录本网站</text>
                <text x="50" y="80" textAnchor="middle" fontSize="9.5" fill="var(--muted)">不等于飞书</text>

                <rect x="102" y="14" width="86" height="84" rx="8" fill="var(--surface)" stroke="var(--accent-border)" />
                <text x="145" y="44" textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--accent)">飞书个人扫码</text>
                <text x="145" y="63" textAnchor="middle" fontSize="9.5" fill="var(--muted)">存在后台 CLI</text>
                <text x="145" y="79" textAnchor="middle" fontSize="9.5" fill="var(--muted)">换号影响同档</text>

                <rect x="198" y="14" width="84" height="84" rx="8" fill="#eef9f6" stroke="#b5e0d4" />
                <text x="240" y="44" textAnchor="middle" fontSize="11" fontWeight="600" fill="#13755f">应用 Bot</text>
                <text x="240" y="63" textAnchor="middle" fontSize="9.5" fill="#466960">实际发消息者</text>
                <text x="240" y="79" textAnchor="middle" fontSize="9.5" fill="#466960">须有模板权限</text>

                <rect x="292" y="14" width="80" height="84" rx="8" fill="#169378" />
                <text x="332" y="49" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="#ffffff">目标群</text>
                <text x="332" y="69" textAnchor="middle" fontSize="9.5" fill="#dff5ee">Bot 须在群内</text>
              </svg>
              <p>
                个人扫码只决定“你是谁”，群消息由所选应用 Bot 发出。如果只需向固定群推送，直接配群自定义机器人 Webhook 最省事。
              </p>
            </article>

            <article className="guide-visual-card">
              <div className="guide-visual-head">
                <strong>4. 结果怎么发：两种飞书卡片模式</strong>
                <span>数据与展示严格分离</span>
              </div>
              <svg viewBox="0 0 380 112" className="guide-mini-svg" aria-hidden="true">
                <rect x="8" y="14" width="174" height="84" rx="9" fill="var(--surface)" stroke="var(--accent-border)" />
                <text x="95" y="37" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="var(--accent)">本地原生卡片 (CardSpec)</text>
                <text x="95" y="56" textAnchor="middle" fontSize="10" fill="var(--text-secondary)">• 按字段自动生成初稿</text>
                <text x="95" y="72" textAnchor="middle" fontSize="10" fill="var(--text-secondary)">• 自然语言微调 · 实时预览</text>
                <text x="95" y="88" textAnchor="middle" fontSize="10" fill="var(--muted)">编译为飞书 JSON 2.0 发送</text>

                <rect x="198" y="14" width="174" height="84" rx="9" fill="#eaf7f4" stroke="#b5e0d4" />
                <text x="285" y="37" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="#13755f">CardKit 官方模板</text>
                <text x="285" y="56" textAnchor="middle" fontSize="10" fill="var(--text-secondary)">• 飞书官方工具精细排版</text>
                <text x="285" y="72" textAnchor="middle" fontSize="10" fill="var(--text-secondary)">• 平台固定版本号 + 变量映射</text>
                <text x="285" y="88" textAnchor="middle" fontSize="10" fill="var(--muted)">保留完整业务报告防丢失</text>
              </svg>
              <p>
                无论哪种模式，AI 都不会伪造指标值；任务接纳时固定样式版本，投递重试永远复用当时的 Outbox 快照。
              </p>
            </article>
          </div>
        </section>

        <section id="guide-start" className="guide-section" aria-labelledby="guide-start-title">
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-start-title" tabIndex={-1}>
                四步快速上手
              </h2>
              <p>按顺序走完下面 4 步即可跑通一条真实自动化任务，已完成项会自动亮绿勾。</p>
            </div>
          </div>

          <div className="guide-roadmap">
            {steps.map((s) => (
              <div className={"guide-step-card " + (s.done ? "done" : "")} key={s.num}>
                <div className="guide-step-badge">
                  {s.done ? <Check size={15} /> : s.num}
                </div>
                <h3>{s.title}</h3>
                <p>{s.desc}</p>
                <button type="button" className="text-button" onClick={() => onNavigate(s.page)}>
                  前往{s.action}
                  <ArrowRight size={14} />
                </button>
              </div>
            ))}
          </div>
        </section>

        <section id="guide-scope" className="guide-section" aria-labelledby="guide-scope-title">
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
                <li>Codex、Gemini、Trae CLI 与自定义 JSON 协议；另可使用 Cody SDK 模型 API。</li>
                <li>Skill 在线编辑、不可变版本发布，以及从后台本机目录一键导入与同步。</li>
                <li>手动、间隔、Cron 和外部 Webhook 触发，带运行记录、超时强杀与取消。</li>
                <li>本地原生卡片（自动布局 + 自然语言微调）与 CardKit 官方模板变量绑定。</li>
                <li>飞书应用 Bot、群 Webhook、HTTP 目标，支持独立 Outbox 重试与回执核对。</li>
              </ul>
            </div>
            <div>
              <h3>
                <CircleAlert size={18} aria-hidden="true" />
                当前边界与待补验项
              </h3>
              <ul>
                <li>Gemini CLI 与 Trae CLI 2.0 仅完成受控协议测试，尚待真实账号实跑验收。</li>
                <li>CardKit 模板已支持变量绑定与快照发送，仍需在指定测试群完成真群实发核对。</li>
                <li>当前适合可信管理员单机部署；个人飞书扫码态由后台机器 CLI 配置档共享管理。</li>
                <li>暂不提供跨引擎统一 MCP 发现面板、多租户隔离与多机高可用调度。</li>
              </ul>
            </div>
          </div>
        </section>

        <section id="guide-questions" className="guide-section" aria-labelledby="guide-questions-title">
          <div className="guide-section-heading">
            <div>
              <h2 id="guide-questions-title" tabIndex={-1}>
                常见问题
              </h2>
              <p>首次安装、飞书登录和任务排查时最常遇到的几个问题。</p>
            </div>
          </div>
          <div className="guide-faq">
            <details>
              <summary>手动任务也能启停吗？停用会停止正在执行的任务吗？</summary>
              <p>任务列表提供所有任务的启停开关。手动任务启用后仍只按需运行，不会自动创建定时计划。停用会阻止自动触发并取消排队项；已经执行的运行继续进行，需要在运行详情中单独取消。手动运行一次不会恢复自动计划。</p>
            </details>
            <details>
              <summary>旧版 Cody 仍有任务，为什么当前实例看不到？</summary>
              <p>不同实例使用独立数据目录。可从任务页的「从旧版导入」只读预览旧数据库，选择同名 Skill、执行环境和通知目标。导入任务默认停用，旧库不会被改写；旧版历史作为快照保留，不重新执行或发送通知。启用新计划前请先核对旧计划已经停用。</p>
            </details>
            <details>
              <summary>页面显示连接中断，任务是不是失败了？</summary>
              <p>连接状态描述浏览器与后台能否同步，不能据此判断任务终态。页面会保留上次数据并标记最后同步时间，恢复连接后重新获取状态；不会自动重跑任务或重发通知。</p>
            </details>
            <details open>
              <summary>在终端或网页登录了飞书，为什么平台刷新还是看不到身份？</summary>
              <p>
                常见有四个原因：① <strong>页面扫码后没有点「我已扫码，校验登录」</strong>——手机确认后需要点击按钮把设备码换取为本地凭证，直接刷新页面不会生效；② <strong>后台服务 PATH 与终端不同</strong>——可在「通知渠道 → 飞书 CLI 路径与配置档」填写 <code>which lark-cli</code> 的完整路径；③ <strong>配置档（profile）不一致</strong>——若你在终端登录的是特定 profile，需在页面填入同名配置档；④ <strong>登录的是访问者自己的电脑而非后端机器</strong>——部署在远端服务器时，后台不会读取你当前浏览器的本地 CLI 登录态。
              </p>
            </details>
            <details>
              <summary>别人下载仓库后，会用到我的 CLI 或账号吗？</summary>
              <p>
                不会。每个部署使用自己的后端机器、程序路径和登录态。“本机”指运行后端服务的机器，不是打开网页的电脑。
              </p>
            </details>
            <details>
              <summary>为什么工作区目录选好了，Agent 还是提示没有某个 CLI 或权限？</summary>
              <p>
                工作区只提供代码/资料目录与环境变量，不负责安装工具。请确认运行后台服务的机器本身已安装对应 CLI（如 <code>bytedcli</code>、数据库脚本）且当前系统账号已完成授权。
              </p>
            </details>
            <details>
              <summary>自定义 Agent 怎样接入？</summary>
              <p>
                准备可执行包装程序，选择“自定义 Agent”并填路径。程序从 stdin 读取 JSON（含 <code>context</code>、<code>instructions</code>、<code>manifest</code>、<code>skill_path</code>），在 stdout 输出标准 <code>skill_result</code> JSON 对象，退出码为 0，日志写到 stderr。协议详情见仓库 <code>docs/engine-adapters.md</code>。
              </p>
            </details>
            <details>
              <summary>Agent 已结束，为什么飞书群没有收到消息？</summary>
              <p>
                Agent 执行与平台投递分别记录。先确认本次不是「预览」模式且满足通知条件，再到「通知渠道」或运行详情查看投递状态；若显示「待核实」，先核对目标群后再决定是否人工重试；若使用 CardKit 模板，还需确认该应用/Bot 已在 CardKit 后台获得模板使用授权。
              </p>
            </details>
          </div>
        </section>
      </div>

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
    </div>
  );
}
