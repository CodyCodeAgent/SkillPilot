import React, { useEffect, useState, useRef, useId } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  ArrowRight,
  Bell,
  BookOpen,
  Bot,
  Check,
  ChevronRight,
  Clock,
  Code2,
  FileText,
  Folder,
  Loader2,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Square,
  Terminal,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import { SystemGuide } from "./SystemGuide";
import { CardDesigner, CardPreview } from "./CardDesigner";
import "./cards.css";
import {
  NotificationChannels,
  FeishuDestinationPicker,
  destinationLabel,
} from "./FeishuChannel";
import { EngineDiscovery, EngineFields, engineNames } from "./EngineSetup";
import "./style.css";

type Obj = Record<string, any>;
let csrf = "";
async function api(path: string, method = "GET", body?: any, extra: Obj = {}) {
  const r = await fetch("/api/v1" + path, {
    method,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(csrf ? { "X-CSRF-Token": csrf } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error?.message || "请求失败，请稍后重试");
  return data;
}
const labels: Obj = {
  queued: "排队中",
  running: "Agent 执行中",
  cancelling: "正在取消",
  completed: "Agent 已结束",
  failed: "失败",
  cancelled: "已取消",
  interrupted: "执行中断",
  pending: "待投递",
  sending: "发送中",
  sent: "已确认接收",
  unknown: "待核实",
};
const kinds: Obj = {
  model: "模型服务",
  environment: "工作区",
  engine: "Agent 运行引擎",
  feishu_webhook: "飞书群机器人",
  feishu_app: "飞书应用机器人",
  http: "结果 Webhook",
};
const toolNames: Obj = {
  read_file: "读取文件",
  list_directory: "查看目录",
  glob: "查找文件",
  grep: "搜索内容",
  exec_command: "执行 CLI / 脚本",
  read_skill: "加载 Skill",
  list_skills: "查看 Skill",
  webfetch: "访问网页",
  mcp_call: "调用 MCP",
  mcp_list_tools: "查看 MCP 工具",
};
const date = (n?: number, zone = "Asia/Shanghai") =>
  n
    ? new Date(n).toLocaleString("zh-CN", { hour12: false, timeZone: zone })
    : "—";
const short = (s: string) => s.slice(0, 8);
const pages = new Set([
  "tasks",
  "skills",
  "runs",
  "targets",
  "settings",
  "system",
  "cards",
]);
function pageFromHash() {
  const value = window.location.hash.slice(1).split("?")[0];
  return pages.has(value) ? value : "tasks";
}
function runFromHash() {
  const id = new URLSearchParams(window.location.hash.split("?")[1] || "").get(
    "run",
  );
  return pageFromHash() === "runs" && id && /^run_[a-f0-9]{32}$/.test(id)
    ? id
    : null;
}
const blankTask = (executor = "cody"): Obj => ({
  name: "",
  skill_name: "",
  skill_version: "latest",
  executor,
  codex_sandbox: "read-only",
  task_prompt: "请按该 Skill 完成本次任务，并给出有依据的结果。",
  inputs: {},
  model_ref: null,
  engine_ref: null,
  environment_ref: null,
  trigger: {
    kind: "manual",
    interval_seconds: 3600,
    cron: "0 9 * * *",
    timezone: "Asia/Shanghai",
  },
  actions: [{ id: "report", kind: "artifact", when: "always" }],
  timeout_seconds: 120,
  enabled: false,
});

function Badge({ status }: { status: string }) {
  return (
    <span className={"badge " + status}>
      <i />
      {labels[status] || status}
    </span>
  );
}
function Button({ children, loading = false, ...props }: any) {
  return (
    <button {...props} disabled={props.disabled || loading}>
      {loading ? <Loader2 size={16} className="spin" /> : null}
      {children}
    </button>
  );
}
function Field({ label, hint, children }: any) {
  const id = useId();
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {React.isValidElement(children)
        ? React.cloneElement(children as React.ReactElement<any>, {
            id,
            "aria-describedby": hint ? id + "-hint" : undefined,
          })
        : children}
      {hint && <small id={id + "-hint"}>{hint}</small>}
    </div>
  );
}
function Empty({ icon: Icon = Bot, title, children, action }: any) {
  return (
    <div className="empty">
      <span className="empty-icon">
        <Icon size={27} />
      </span>
      <h2>{title}</h2>
      <p>{children}</p>
      {action}
    </div>
  );
}
function Modal({ title, children, onClose, wide = false, footer }: any) {
  const root = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const f = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
      if (e.key === "Tab" && root.current) {
        const nodes = Array.from(
          root.current.querySelectorAll<HTMLElement>(
            "button:not(:disabled),input:not(:disabled),select,textarea,a[href],summary",
          ),
        ).filter((x) => x.offsetParent !== null);
        const first = nodes[0],
          last = nodes[nodes.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener("keydown", f);
    if (!root.current?.contains(document.activeElement))
      root.current?.querySelector<HTMLElement>("input,button")?.focus();
    return () => {
      document.removeEventListener("keydown", f);
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        ref={root}
        className={"modal " + (wide ? "wide" : "")}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2>{title}</h2>
          <button className="icon-button" aria-label="关闭" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </section>
    </div>
  );
}

function App() {
  const navigation = useRef<HTMLElement>(null);
  const [auth, setAuth] = useState<"loading" | "login" | "password" | "ready">(
    "loading",
  );
  const [page, setPage] = useState(pageFromHash);
  const [username, setUsername] = useState("");
  const [skills, setSkills] = useState<Obj[]>([]);
  const [tasks, setTasks] = useState<Obj[]>([]);
  const [connections, setConnections] = useState<Obj[]>([]);
  const [runs, setRuns] = useState<Obj[]>([]);
  const [cardDesigns, setCardDesigns] = useState<Obj[]>([]);
  const [deliveries, setDeliveries] = useState<Obj[]>([]);
  const [settings, setSettings] = useState<Obj>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [taskEditor, setTaskEditor] = useState<Obj | null>(null);
  const [skillEditor, setSkillEditor] = useState<Obj | null>(null);
  const [connectionEditor, setConnectionEditor] = useState<Obj | null>(null);
  const [selectedRun, setSelectedRun] = useState<string | null>(() =>
    runFromHash(),
  );
  const [confirmRun, setConfirmRun] = useState<Obj | null>(null);
  const [retry, setRetry] = useState<Obj | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState("");
  function newDraft() {
    const engine = connections.find((c) => c.kind === "engine");
    const draft = blankTask(
      engine?.config.backend || (settings.codex?.installed ? "codex" : "cody"),
    );
    return {
      ...draft,
      engine_ref: engine ? { id: engine.id, revision: engine.revision } : null,
    };
  }
  function targetCreated(value: Obj) {
    setConnections((existing) => [
      ...existing.filter((c) => c.id !== value.id),
      value,
    ]);
  }
  useEffect(() => {
    navigation.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: "auto",
      });
  }, [page, auth]);
  function navigate(value: string) {
    setPage(value.split("?")[0]);
    setError("");
    window.location.hash = value;
    window.scrollTo({ top: 0, behavior: "auto" });
  }
  useEffect(() => {
    const update = () => {
      setPage(pageFromHash());
      const run = runFromHash();
      if (run) setSelectedRun(run);
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  async function load() {
    const [s, t, c, r, d, meta, cards] = await Promise.all([
      api("/skills"),
      api("/automations"),
      api("/connections"),
      api("/runs"),
      api("/deliveries"),
      api("/settings"),
      api("/cards/designs"),
    ]);
    setSkills(s.items);
    setTasks(t.items);
    setConnections(c.items);
    setRuns(r.items);
    setDeliveries(d.items);
    setSettings(meta);
    setCardDesigns(cards.items);
  }
  useEffect(() => {
    api("/auth/session")
      .then((v) => {
        csrf = v.csrf_token;
        setUsername(v.username || "");
        setAuth(v.must_change_password ? "password" : "ready");
      })
      .catch(() => setAuth("login"));
  }, []);
  useEffect(() => {
    if (auth !== "ready") return;
    load().catch((e) => setError(e.message));
    const id = setInterval(() => load().catch(() => {}), 4000);
    return () => clearInterval(id);
  }, [auth]);
  useEffect(() => {
    if (notice) {
      const id = setTimeout(() => setNotice(""), 4500);
      return () => clearTimeout(id);
    }
  }, [notice]);
  async function act(fn: () => Promise<any>, message?: string) {
    setError("");
    setBusy(true);
    try {
      const v = await fn();
      if (message) setNotice(message);
      await load();
      return v;
    } catch (e: any) {
      setError(e.message);
      throw e;
    } finally {
      setBusy(false);
    }
  }
  async function run(task: Obj, mode = "preview") {
    try {
      const v = await act(() =>
        api(
          "/automations/" + task.id + "/runs",
          "POST",
          { mode, event: {} },
          {
            "Idempotency-Key":
              "browser-" +
              Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
                x.toString(16).padStart(2, "0"),
              ).join(""),
          },
        ),
      );
      setSelectedRun(v.run_id);
      setConfirmRun(null);
    } catch {}
  }
  async function toggle(task: Obj) {
    try {
      await act(
        () =>
          api("/automations/" + task.id, "PUT", {
            ...task.definition,
            enabled: !task.enabled,
            expected_revision: task.current_revision,
          }),
        task.enabled ? "任务已停用" : "任务已启用",
      );
    } catch {}
  }
  const taskById = Object.fromEntries(tasks.map((t) => [t.id, t]));
  const skillByName = Object.fromEntries(skills.map((s) => [s.name, s]));
  if (auth === "loading")
    return (
      <div className="center">
        <Loader2 className="spin" /> 正在读取工作台
      </div>
    );
  if (auth === "login" || auth === "password")
    return (
      <LoginView
        change={auth === "password"}
        onDone={() => setAuth("ready")}
        onLogin={(v: any) => {
          csrf = v.csrf_token;
          setUsername(v.username || "");
          setAuth(v.must_change_password ? "password" : "ready");
        }}
      />
    );
  const headings: Obj = {
    tasks: ["自动化任务", "按计划唤醒 Agent，由 Skill 完成工作。"],
    skills: ["Skill 库", "把取数方法、业务判断和处理策略写进 Skill。"],
    runs: ["运行记录", "查看每次 Agent 执行的结果、工具记录和投递状态。"],
    settings: ["工作区与运行引擎", "选择工作目录、Agent 引擎和可用工具。"],
    targets: ["通知渠道", "确认登录身份、发送机器人和目标群，再接入任务。"],
    cards: [
      "卡片设计",
      "按 Skill 与真实结果设计通知卡片，预览、调整并保存样式。",
    ],
    system: ["系统说明", "了解核心配置、运行原理和当前支持范围。"],
  };
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">
            <Bot size={23} />
          </span>
          <div>
            SkillPilot<span>Agent 技能自动化</span>
            <small className="mobile-platform-account">
              工作台账号：{username || "—"}
            </small>
          </div>
        </div>
        <select
          className="mobile-page-select"
          aria-label="工作台页面"
          value={page}
          onChange={(e) => navigate(e.target.value)}
        >
          {Object.entries(headings).map(([id, value]) => (
            <option key={id} value={id}>
              {id === "settings" ? "工作区与引擎" : value[0]}
            </option>
          ))}
        </select>
        <span className="nav-caption">工作台</span>
        <nav
          ref={navigation}
          className="desktop-navigation"
          aria-label="工作台导航"
        >
          {[
            ["tasks", Activity, "自动化任务"],
            ["skills", BookOpen, "Skill 库"],
            ["runs", FileText, "运行记录"],
            ["targets", Bell, "通知渠道"],
            ["cards", Code2, "卡片设计"],
            ["settings", Settings, "工作区与引擎"],
            ["system", BookOpen, "系统说明"],
          ].map(([id, Icon, title]: any) => (
            <button
              key={id}
              className={page === id ? "active" : ""}
              aria-current={page === id ? "page" : undefined}
              onClick={() => navigate(id)}
            >
              <Icon size={18} />
              {title}
              {id === "tasks" && <small>{tasks.length}</small>}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span
            className={"service-dot " + (settings.runtime?.ready ? "on" : "")}
          />
          {settings.runtime?.ready ? "服务运行中" : "正在检查服务"}
          <small>v{settings.version || "0.1.0"}</small>
          <div className="platform-account">
            <ShieldCheck size={15} />
            <span>
              工作台账号：<strong>{username || "—"}</strong>
            </span>
          </div>
          <button
            className="text-button"
            onClick={() =>
              api("/auth/logout", "POST").then(() => {
                csrf = "";
                setAuth("login");
              })
            }
          >
            <LogOut size={14} />
            退出登录
          </button>
        </div>
      </aside>
      <main>
        <header className="page-head">
          <div>
            <h1>{headings[page][0]}</h1>
            <p>{headings[page][1]}</p>
          </div>
          <div className="head-actions">
            <button
              className="icon-button"
              title="刷新"
              aria-label="刷新"
              onClick={() => load().catch((e) => setError(e.message))}
            >
              <RefreshCw size={18} />
            </button>
            {page === "tasks" && (
              <Button
                className="primary"
                onClick={() =>
                  setTaskEditor({
                    definition: newDraft(),
                  })
                }
              >
                <Plus size={17} />
                新建任务
              </Button>
            )}
            {page === "skills" && (
              <Button className="primary" onClick={() => setSkillEditor({})}>
                <Plus size={17} />
                新建 Skill
              </Button>
            )}
          </div>
        </header>
        {error && (
          <div className="banner error" role="alert">
            {error}
            <button onClick={() => setError("")} aria-label="关闭错误">
              <X size={16} />
            </button>
          </div>
        )}
        {notice && (
          <div className="toast" role="status">
            <Check size={17} />
            {notice}
          </div>
        )}
        {page === "system" && <SystemGuide onNavigate={navigate} />}
        {page === "cards" && (
          <CardDesigner
            request={api}
            skills={skills}
            targets={connections}
            onSaved={() => load().catch((e) => setError(e.message))}
          />
        )}
        {page === "tasks" && (
          <>
            {!connections.some((c) => ["model", "engine"].includes(c.kind)) &&
              !settings.codex?.logged_in && (
                <div className="setup-strip">
                  <Bot size={24} />
                  <div>
                    <strong>先选择运行引擎，或连接模型 API</strong>
                    <p>
                      Codex、Gemini、Trae 可以复用各自 CLI 登录，也可填写 API
                      Key；先配置引擎与工作区，再选择 Skill。
                    </p>
                  </div>
                  <Button onClick={() => navigate("settings")}>
                    开始配置
                    <ArrowRight size={16} />
                  </Button>
                </div>
              )}
            <div className="section-bar">
              <div className="tabs">
                <button className="selected" onClick={() => setFilter("")}>
                  全部任务 <span>{tasks.length}</span>
                </button>
              </div>
              <input
                className="search"
                placeholder="搜索任务名称"
                aria-label="搜索任务"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
            {tasks.length === 0 ? (
              <Empty
                title="让一个 Skill 开始替你工作"
                action={
                  <Button
                    className="primary"
                    onClick={() =>
                      setTaskEditor({
                        definition: newDraft(),
                      })
                    }
                  >
                    <Plus size={16} />
                    创建第一个任务
                  </Button>
                }
              >
                选择
                Skill，描述本次要做的事，再设置时间和通知目标。取数与业务处理由
                Agent 按 Skill 完成。
              </Empty>
            ) : (
              <div className="table-wrap task-table">
                <table>
                  <thead>
                    <tr>
                      <th>任务 / Skill</th>
                      <th>触发计划</th>
                      <th>下一次运行</th>
                      <th>状态</th>
                      <th className="right">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tasks
                      .filter((t) => t.definition.name.includes(filter))
                      .map((t) => (
                        <tr key={t.id}>
                          <td>
                            <button
                              className="name-button"
                              onClick={() => setTaskEditor(t)}
                            >
                              {t.definition.name}
                            </button>
                            <small>
                              {skillByName[t.definition.skill_name]?.manifest
                                .display_name || t.definition.skill_name}{" "}
                              · {short(t.definition.skill_version)}
                            </small>
                            <small className="task-destination">
                              {destinationLabel(
                                connections.find(
                                  (c) =>
                                    c.id ===
                                    t.definition.actions.find(
                                      (a: Obj) => a.target_id,
                                    )?.target_id,
                                ),
                              )}
                            </small>
                          </td>
                          <td data-label="触发计划">
                            {scheduleLabel(t.definition.trigger)}
                          </td>
                          <td className="muted" data-label="下一次运行">
                            {date(t.next_due_ms, t.definition.trigger.timezone)}
                          </td>
                          <td>
                            <span
                              className={
                                "badge " +
                                (t.enabled ? "completed" : "cancelled")
                              }
                            >
                              <i />
                              {t.definition.trigger.kind === "manual"
                                ? "手动任务"
                                : t.enabled
                                  ? "计划已启用"
                                  : "计划未启用"}
                            </span>
                            {t.active_run_id && (
                              <button
                                className="text-button"
                                onClick={() => setSelectedRun(t.active_run_id)}
                              >
                                查看当前运行
                              </button>
                            )}
                          </td>
                          <td>
                            <div className="row-actions">
                              <button
                                onClick={() => run(t)}
                                disabled={busy || !!t.active_run_id}
                                title="预览：执行 Agent，不发送平台通知"
                              >
                                <Play size={15} />
                                预览
                              </button>
                              <button
                                onClick={() => setConfirmRun(t)}
                                disabled={busy || !!t.active_run_id}
                              >
                                正式运行
                              </button>
                              {t.definition.trigger.kind !== "manual" && (
                                <button
                                  onClick={() => toggle(t)}
                                  disabled={busy}
                                >
                                  {t.enabled ? "停用" : "启用"}
                                </button>
                              )}
                              <button onClick={() => setTaskEditor(t)}>
                                编辑
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
                {tasks.filter((t) => t.definition.name.includes(filter))
                  .length === 0 && (
                  <p className="inline-empty">没有匹配的任务</p>
                )}
              </div>
            )}
            <div className="flow-note">
              <span>
                <Clock size={16} />
                计划触发
              </span>
              <ChevronRight size={14} />
              <span>
                <Bot size={16} />
                Agent 加载 Skill
              </span>
              <ChevronRight size={14} />
              <span>
                <Terminal size={16} />按 Skill 调用工具
              </span>
              <ChevronRight size={14} />
              <span>
                <FileText size={16} />
                结果与通知
              </span>
            </div>
          </>
        )}
        {page === "skills" && (
          <div className="skill-grid">
            {skills.map((s) => (
              <article className="skill-card" key={s.name}>
                <span className="skill-icon">
                  <BookOpen size={23} />
                </span>
                <div>
                  <h2>{s.manifest.display_name}</h2>
                  <p>{s.manifest.description}</p>
                  <div className="skill-meta">
                    {s.name}
                    <span>版本 {short(s.version)}</span>
                  </div>
                  <div className="tool-pills">
                    {s.manifest.allowed_tools.slice(0, 4).map((t: string) => (
                      <span key={t}>{toolNames[t] || t}</span>
                    ))}
                  </div>
                  <div className="card-actions">
                    <Button
                      onClick={() =>
                        setTaskEditor({
                          definition: {
                            ...newDraft(),
                            name: s.manifest.display_name,
                            skill_name: s.name,
                          },
                        })
                      }
                    >
                      用此 Skill 创建任务
                      <ArrowRight size={14} />
                    </Button>
                    <button
                      className="text-button"
                      onClick={async () => {
                        try {
                          const v = await api(
                            "/skills/" + s.name + "/versions/" + s.version,
                          );
                          setSkillEditor(v);
                        } catch (e: any) {
                          setError(e.message);
                        }
                      }}
                    >
                      查看 / 编辑
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
        {page === "runs" &&
          (runs.length ? (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>任务</th>
                    <th>执行方式</th>
                    <th>开始时间</th>
                    <th>结果</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <strong>
                          {taskById[r.automation_id]?.definition.name ||
                            r.automation_id}
                        </strong>
                        <small>{short(r.id.replace("run_", ""))}</small>
                      </td>
                      <td>{r.mode === "preview" ? "预览" : "正式运行"}</td>
                      <td>{date(r.created_at)}</td>
                      <td>
                        <Badge status={r.status} />
                      </td>
                      <td>
                        <button
                          className="text-button"
                          onClick={() => setSelectedRun(r.id)}
                        >
                          查看结果
                          <ArrowRight size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <Empty icon={FileText} title="运行记录会保存在这里">
              创建任务并预览后，可以查看 Agent 的结果与工具调用记录。
            </Empty>
          ))}
        {page === "settings" && (
          <>
            <EngineDiscovery request={api} onAdd={setConnectionEditor} />
            <div className="section-title">
              <div>
                <h2>已保存的引擎</h2>
                <p>
                  保存 Codex、Gemini、Trae 或自定义 Agent
                  的路径与配置，任务按需选用。
                </p>
              </div>
              <Button onClick={() => setConnectionEditor({ kind: "engine" })}>
                <Plus size={16} />
                添加运行引擎
              </Button>
            </div>
            <ConnectionList
              values={connections.filter((c) => c.kind === "engine")}
              onEdit={setConnectionEditor}
              empty="可使用默认 CLI，或从上方选择并保存引擎配置。"
              onCheck={async (c: Obj) => {
                try {
                  const v = await api(
                    "/connections/" + c.id + "/test",
                    "POST",
                    {},
                  );
                  setNotice(v.engine.message);
                  return v.engine;
                } catch (e: any) {
                  setError(e.message);
                }
              }}
            />
            <div className="section-title">
              <div>
                <h2>模型 API</h2>
                <p>
                  填写兼容服务的 API Key、模型名和地址；使用 CLI
                  已有登录的任务不需要配置这一项。
                </p>
              </div>
              <Button onClick={() => setConnectionEditor({ kind: "model" })}>
                <Plus size={16} />
                添加模型
              </Button>
            </div>
            <ConnectionList
              values={connections.filter((c) => c.kind === "model")}
              onEdit={setConnectionEditor}
              empty="尚未配置模型。添加兼容服务的 API Key、模型名和地址。"
            />
            <div className="section-title">
              <div>
                <h2>工作区</h2>
                <p>指定工作目录与工具环境；可被不同任务和运行引擎复用。</p>
              </div>
              <Button
                onClick={() => setConnectionEditor({ kind: "environment" })}
              >
                <Plus size={16} />
                添加工作区
              </Button>
            </div>
            <div className="default-environment">
              <Folder size={23} />
              <div>
                <strong>本机默认工作区</strong>
                <p>{settings.default_workspace}</p>
                <small>
                  使用服务账号已有的 CLI 和登录状态；业务取数方法由 Skill 定义。
                </small>
              </div>
              <span className="badge completed">默认</span>
            </div>
            <ConnectionList
              values={connections.filter((c) => c.kind === "environment")}
              onEdit={setConnectionEditor}
              empty=""
            />
            <div className="system-panel">
              <ShieldCheck size={18} />
              <div>
                <strong>运行状态</strong>
                <p>
                  Cody SDK（可选）：
                  {settings.runtime?.agent_installed
                    ? "已安装 " + settings.agent_version
                    : "尚未安装 ai 扩展"}{" "}
                  · 后台循环：{settings.runtime?.ready ? "正常" : "未就绪"}
                </p>
                <small>
                  配置和凭据保存在本机。预览不会发送平台通知或提交业务状态；Agent
                  工具仍按所选环境权限执行。
                </small>
              </div>
            </div>
          </>
        )}
        {page === "targets" && (
          <>
            <NotificationChannels
              request={api}
              connections={connections}
              onCreated={targetCreated}
              onAdvanced={(kind) => setConnectionEditor({ kind })}
              onEdit={setConnectionEditor}
              onTest={async (c: Obj) => {
                try {
                  const v = await act(() =>
                    api("/connections/" + c.id + "/test", "POST", {
                      send: true,
                    }),
                  );
                  setNotice(
                    v.status === "sent"
                      ? "测试卡片已确认接收"
                      : v.message || "请核实发送结果",
                  );
                } catch {}
              }}
            />
            <div className="section-title">
              <div>
                <h2>最近投递</h2>
                <p>运行完成与消息接收分别记录，失败时可以单独处理投递。</p>
              </div>
            </div>
            {deliveries.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>目标</th>
                      <th>时间</th>
                      <th>状态</th>
                      <th>尝试次数</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {deliveries.map((d) => (
                      <tr key={d.id}>
                        <td>
                          {connections.find((c) => c.id === d.target_id)
                            ?.name || d.target_id}
                        </td>
                        <td>{date(d.created_at)}</td>
                        <td>
                          <Badge status={d.status} />
                          {d.error && <small>{d.error}</small>}
                        </td>
                        <td>{d.attempts}</td>
                        <td>
                          {["failed", "unknown"].includes(d.status) && (
                            <button onClick={() => setRetry(d)}>
                              处理重试
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="inline-empty">尚无投递记录</p>
            )}
          </>
        )}
      </main>
      {error &&
        (taskEditor ||
          skillEditor ||
          connectionEditor ||
          confirmRun ||
          retry) && (
          <div className="dialog-error" role="alert">
            {error}
            <button aria-label="关闭错误" onClick={() => setError("")}>
              <X size={16} />
            </button>
          </div>
        )}
      {taskEditor && (
        <TaskEditor
          value={taskEditor}
          skills={skills}
          connections={connections}
          cardDesigns={cardDesigns}
          codex={settings.codex}
          onTargetCreated={targetCreated}
          saving={busy}
          onClose={() => setTaskEditor(null)}
          onSave={async (v: any) => {
            const path =
              "/automations" + (taskEditor.id ? "/" + taskEditor.id : "");
            try {
              await act(
                () =>
                  api(path, taskEditor.id ? "PUT" : "POST", {
                    ...v,
                    ...(taskEditor.id
                      ? { expected_revision: taskEditor.current_revision }
                      : {}),
                  }),
                "任务已保存",
              );
              setTaskEditor(null);
              navigate("tasks");
            } catch {}
          }}
        />
      )}
      {skillEditor && (
        <SkillEditor
          value={skillEditor}
          saving={busy}
          onClose={() => setSkillEditor(null)}
          onSave={async (v: any) => {
            try {
              await act(
                () =>
                  api("/skills/" + v.manifest.name + "/versions", "POST", v),
                "Skill 新版本已发布",
              );
              setSkillEditor(null);
            } catch {}
          }}
        />
      )}
      {connectionEditor && (
        <ConnectionEditor
          value={connectionEditor}
          settings={settings}
          saving={busy}
          onClose={() => setConnectionEditor(null)}
          onSave={async (v: any) => {
            try {
              await act(
                () =>
                  api(
                    "/connections" +
                      (connectionEditor.id ? "/" + connectionEditor.id : ""),
                    connectionEditor.id ? "PUT" : "POST",
                    {
                      ...v,
                      ...(connectionEditor.id
                        ? { expected_revision: connectionEditor.revision }
                        : {}),
                    },
                  ),
                "连接已保存",
              );
              setConnectionEditor(null);
            } catch {}
          }}
        />
      )}
      {selectedRun && (
        <RunDetail
          id={selectedRun}
          onClose={() => setSelectedRun(null)}
          onEditTask={(taskId: string) => {
            setSelectedRun(null);
            setTaskEditor(taskById[taskId]);
          }}
          onCancel={async () => {
            try {
              await act(
                () => api("/runs/" + selectedRun + "/cancel", "POST", {}),
                "已请求取消",
              );
            } catch {}
          }}
        />
      )}
      {confirmRun && (
        <Modal
          title="正式运行任务"
          onClose={() => setConfirmRun(null)}
          footer={
            <>
              <button onClick={() => setConfirmRun(null)}>取消</button>
              <Button
                className="primary"
                loading={busy}
                onClick={() => run(confirmRun, "execute")}
              >
                启动 Agent 并执行
              </Button>
            </>
          }
        >
          <p>
            运行「{confirmRun.definition.name}」，Agent 会按 Skill
            使用已授权工具，成功后提交业务状态并执行配置的结果通知。
          </p>
          <div className="callout">
            通知目标：
            {confirmRun.definition.actions
              .filter((a: Obj) => a.target_id)
              .map((a: Obj) =>
                destinationLabel(connections.find((c) => c.id === a.target_id)),
              )
              .join("、") || "仅保存报告"}
          </div>
        </Modal>
      )}
      {retry && (
        <RetryDialog
          value={retry}
          onClose={() => setRetry(null)}
          onSave={async (v: any) => {
            try {
              await act(
                () => api("/deliveries/" + retry.id + "/retry", "POST", v),
                "已重新排队投递",
              );
              setRetry(null);
            } catch {}
          }}
        />
      )}
    </div>
  );
}

function scheduleLabel(t: Obj) {
  if (t.kind === "manual") return "手动运行";
  if (t.kind === "webhook") return "外部事件触发";
  if (t.kind === "interval")
    return "每 " + Math.round(t.interval_seconds / 60) + " 分钟";
  return t.cron === "0 9 * * *" ? "每天 09:00" : t.cron;
}
function LoginView({ change, onDone, onLogin }: any) {
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="login">
      <div className="login-brand">
        <Bot size={27} />
        <strong>SkillPilot</strong>
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setError("");
          if (change && password !== again) {
            setError("两次密码不一致");
            return;
          }
          setBusy(true);
          try {
            if (change) {
              await api("/auth/password", "POST", { password });
              onDone();
            } else
              onLogin(await api("/auth/login", "POST", { username, password }));
          } catch (e: any) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <span className="eyebrow">SKILL AUTOMATION</span>
        <h1>{change ? "设置你的管理员密码" : "登录自动化工作台"}</h1>
        <p>
          {change
            ? "首次登录后，请设置至少 12 位的新密码。"
            : "Agent 按 Skill 工作，平台负责按时唤醒和记录结果。"}
        </p>
        {!change && (
          <Field label="用户名">
            <input
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </Field>
        )}
        <Field label={change ? "新密码" : "密码"}>
          <input
            type="password"
            autoComplete={change ? "new-password" : "current-password"}
            value={password}
            minLength={change ? 12 : 1}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </Field>
        {change && (
          <Field label="再次输入新密码">
            <input
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(e) => setAgain(e.target.value)}
              required
            />
          </Field>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <Button className="primary full" loading={busy}>
          {change ? "保存密码并进入" : "登录"}
          <ArrowRight size={16} />
        </Button>
        {!change && (
          <small className="login-hint">
            初始密码由安装命令生成，保存在服务数据目录的 initial-password
            文件中。
          </small>
        )}
      </form>
    </div>
  );
}

function TaskEditor({
  value,
  skills,
  connections,
  codex,
  cardDesigns = [],
  saving,
  onSave,
  onClose,
  onTargetCreated,
}: any) {
  const [v, setV] = useState<Obj>(JSON.parse(JSON.stringify(value.definition)));
  const [tab, setTab] = useState(0);
  const [chooseGroup, setChooseGroup] = useState(false);
  const [target, setTarget] = useState(
    v.actions.find((a: Obj) => a.target_id)?.target_id || "",
  );
  const [when, setWhen] = useState(
    v.actions.find((a: Obj) => a.target_id)?.when || "always",
  );
  const [template, setTemplate] = useState(
    v.actions.find((a: Obj) => a.target_id)?.template ||
      "{{title}}\n\n{{body}}",
  );
  const [cardMode, setCardMode] = useState(
    v.actions.find((a: Obj) => a.target_id)?.card_mode || "auto",
  );
  const [cardId, setCardId] = useState(
    v.actions.find((a: Obj) => a.target_id)?.card_design_ref?.id || "",
  );
  const [cardRevision, setCardRevision] = useState<number | undefined>(
    v.actions.find((a: Obj) => a.target_id)?.card_design_ref?.revision,
  );
  const skill = skills.find((s: Obj) => s.name === v.skill_name);
  const set = (k: string, x: any) => setV({ ...v, [k]: x });
  const models = connections.filter((c: Obj) => c.kind === "model");
  const environments = connections.filter((c: Obj) => c.kind === "environment");
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    if (!form.checkValidity()) {
      const invalid = form.querySelector<HTMLElement>(":invalid");
      const step = invalid?.closest<HTMLElement>("[data-step]");
      setTab(Number(step?.dataset.step || 0));
      setTimeout(
        () =>
          invalid &&
          "reportValidity" in invalid &&
          (invalid as HTMLInputElement).reportValidity(),
        0,
      );
      return;
    }
    const c = connections.find((c: Obj) => c.id === target);
    const actions = [
      { id: "report", kind: "artifact", when: "always" },
      ...(c
        ? [
            {
              id:
                value.definition.actions.find((a: Obj) => a.target_id)?.id ||
                "notify",
              kind: c.kind,
              target_id: c.id,
              target_revision: c.revision,
              card_mode: cardMode,
              card_design_ref:
                cardMode === "design"
                  ? {
                      id: cardId,
                      revision: cardRevision,
                    }
                  : null,
              when,
              template,
            },
          ]
        : []),
    ];
    onSave({ ...v, actions });
  }
  return (
    <Modal
      wide
      title={value.id ? "编辑任务" : "新建自动化任务"}
      onClose={onClose}
      footer={
        <>
          <span className="footer-note wizard-note">
            保存后可先预览，核对 Agent 的结果。
          </span>
          <button onClick={onClose}>取消</button>
          {tab > 0 && <button onClick={() => setTab(tab - 1)}>上一步</button>}
          {tab < 2 ? (
            <button className="primary" onClick={() => setTab(tab + 1)}>
              下一步 <ArrowRight size={15} />
            </button>
          ) : (
            <Button
              className="primary"
              loading={saving}
              form="task-form"
              type="submit"
            >
              保存任务
            </Button>
          )}
        </>
      }
    >
      <div className="step-tabs">
        {["任务与 Skill", "触发计划", "结果与通知"].map((x, i) => (
          <button
            key={x}
            className={tab === i ? "current" : ""}
            onClick={() => setTab(i)}
          >
            <span>{i + 1}</span>
            {x}
          </button>
        ))}
      </div>
      <form id="task-form" onSubmit={submit} noValidate>
        <div data-step="0" hidden={tab !== 0}>
          <Field label="任务名称">
            <input
              autoFocus
              value={v.name}
              onChange={(e) => set("name", e.target.value)}
              required
              placeholder="例如：每天整理工作简报"
            />
          </Field>
          <Field
            label="使用哪个 Skill"
            hint="Skill 定义取数方式、判断规则与处理方法；Agent 会按说明调用工具。"
          >
            <select
              value={v.skill_name}
              required
              onChange={(e) => {
                const s = skills.find((s: Obj) => s.name === e.target.value);
                setV({
                  ...v,
                  skill_name: e.target.value,
                  skill_version: "latest",
                  inputs: {},
                  name: v.name || s.manifest.display_name,
                });
              }}
            >
              <option value="">选择 Skill</option>
              {skills.map((s: Obj) => (
                <option key={s.name} value={s.name}>
                  {s.manifest.display_name}
                </option>
              ))}
            </select>
          </Field>
          {skill && (
            <div className="selected-skill">
              <BookOpen size={18} />
              <div>
                <strong>{skill.manifest.display_name}</strong>
                <p>{skill.manifest.description}</p>
                <small>
                  版本：
                  {v.skill_version === "latest"
                    ? "保存时绑定最新版本"
                    : short(v.skill_version)}
                </small>
                {v.executor === "cody" && (
                  <small>
                    Cody SDK 工具范围：
                    {(skill.manifest.allowed_tools || []).length
                      ? skill.manifest.allowed_tools
                          .map((name: string) => toolNames[name] || name)
                          .join("、")
                      : "使用运行环境授权的工具"}
                  </small>
                )}
                {value.id && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => set("skill_version", "latest")}
                  >
                    升级到最新版本
                  </button>
                )}
              </div>
            </div>
          )}
          <Field label="这次希望 Agent 做什么">
            <textarea
              rows={4}
              value={v.task_prompt}
              onChange={(e) => set("task_prompt", e.target.value)}
              required
              placeholder="例如：使用这个 Skill，整理昨天的业务情况，重点关注需要处理的事项。"
            />
          </Field>
          {skill &&
            Object.entries(skill.manifest.input_schema || {}).map(
              ([key, p]: any) => (
                <Field key={key} label={p.label || key} hint={p.description}>
                  {p.type === "boolean" ? (
                    <input
                      type="checkbox"
                      checked={v.inputs[key] ?? p.default ?? false}
                      onChange={(e) =>
                        set("inputs", { ...v.inputs, [key]: e.target.checked })
                      }
                    />
                  ) : (
                    <input
                      type={
                        ["integer", "number"].includes(p.type)
                          ? "number"
                          : "text"
                      }
                      min={p.min}
                      max={p.max}
                      required={p.required}
                      value={v.inputs[key] ?? p.default ?? ""}
                      onChange={(e) =>
                        set("inputs", {
                          ...v.inputs,
                          [key]: ["integer", "number"].includes(p.type)
                            ? Number(e.target.value)
                            : e.target.value,
                        })
                      }
                    />
                  )}
                </Field>
              ),
            )}
          <Field
            label="运行引擎"
            hint="Skill 定义做事方法；引擎与工作区可以分别选择。"
          >
            <select
              value={
                v.engine_ref
                  ? "engine:" + v.engine_ref.id
                  : v.executor || "cody"
              }
              onChange={(e) => {
                const engine = connections.find(
                  (c: Obj) => "engine:" + c.id === e.target.value,
                );
                setV({
                  ...v,
                  executor: engine
                    ? engine.config.backend || "codex"
                    : e.target.value,
                  engine_ref: engine
                    ? { id: engine.id, revision: engine.revision }
                    : null,
                  model_ref: e.target.value === "cody" ? v.model_ref : null,
                });
              }}
            >
              <option value="codex">本机 Codex CLI · 默认登录</option>
              <option value="gemini">本机 Gemini CLI · 默认配置</option>
              <option value="trae">本机 Trae CLI 2.0 · 默认配置</option>
              {connections
                .filter((c: Obj) => c.kind === "engine")
                .map((c: Obj) => (
                  <option key={c.id} value={"engine:" + c.id}>
                    {c.name} · {engineNames[c.config.backend || "codex"]}
                  </option>
                ))}
              <option value="cody">模型 API · 使用 API Key</option>
            </select>
          </Field>
          {v.executor !== "cody" && (
            <>
              <div className="callout">
                使用 {engineNames[v.executor] || "Agent"}{" "}
                的登录与工具配置；在后台机器完成登录后，通过预览验证。
                {v.executor === "gemini" &&
                  "只读使用 Plan 模式，可写使用 auto_edit；需要审批的工具不会自动放行，不等同于 Codex 文件沙箱。"}
                {v.executor === "custom" &&
                  "自定义程序需实现系统说明中的 JSON 协议，并自行落实任务权限。"}
              </div>
              <Field
                label="Agent 执行权限"
                hint="后台不弹交互确认；超出所选权限的操作会失败，不会自动扩大权限。"
              >
                <select
                  value={v.codex_sandbox || "read-only"}
                  onChange={(e) => set("codex_sandbox", e.target.value)}
                >
                  <option value="read-only">只读 · 阅读、检查与生成报告</option>
                  <option value="workspace-write">
                    工作目录可写 · 允许修改该目录中的文件
                  </option>
                </select>
              </Field>
            </>
          )}
          <div className="form-grid">
            {v.executor === "cody" && (
              <Field
                label="模型服务"
                hint={
                  models.length
                    ? ""
                    : "先在“工作区与引擎”添加模型，也可先保存停用的任务。"
                }
              >
                <select
                  value={v.model_ref?.id || ""}
                  onChange={(e) => {
                    const c = models.find((c: Obj) => c.id === e.target.value);
                    set(
                      "model_ref",
                      c ? { id: c.id, revision: c.revision } : null,
                    );
                  }}
                >
                  <option value="">尚未选择模型</option>
                  {models.map((c: Obj) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            <Field
              label="工作区"
              hint={
                v.executor !== "cody"
                  ? "使用所选工作目录；工具与 MCP 由该 Agent 自身配置管理，SDK 工具勾选不适用于 CLI。"
                  : "工具同时受 Skill 和环境限制；在环境中勾选工具，不会扩大 Skill 的工具范围。"
              }
            >
              <select
                value={v.environment_ref?.id || ""}
                onChange={(e) => {
                  const c = environments.find(
                    (c: Obj) => c.id === e.target.value,
                  );
                  set(
                    "environment_ref",
                    c ? { id: c.id, revision: c.revision } : null,
                  );
                }}
              >
                <option value="">本机默认工作区</option>
                {environments.map((c: Obj) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </div>
        <div data-step="1" hidden={tab !== 1}>
          <Field label="何时唤醒 Agent">
            <select
              value={v.trigger.kind}
              onChange={(e) =>
                set("trigger", { ...v.trigger, kind: e.target.value })
              }
            >
              <option value="manual">手动运行</option>
              <option value="cron">定时计划</option>
              <option value="interval">固定间隔</option>
              <option value="webhook">外部 Webhook 事件</option>
            </select>
          </Field>
          {v.trigger.kind === "cron" && (
            <>
              <Field label="运行时间">
                <select
                  value={
                    ["0 9 * * *", "0 9 * * 1", "0 18 * * 1-5"].includes(
                      v.trigger.cron,
                    )
                      ? v.trigger.cron
                      : "custom"
                  }
                  onChange={(e) =>
                    set("trigger", {
                      ...v.trigger,
                      cron:
                        e.target.value === "custom"
                          ? "0 10 * * *"
                          : e.target.value,
                    })
                  }
                >
                  <option value="0 9 * * *">每天 09:00</option>
                  <option value="0 9 * * 1">每周一 09:00</option>
                  <option value="0 18 * * 1-5">工作日 18:00</option>
                  <option value="custom">自定义 Cron</option>
                </select>
              </Field>
              <Field
                label="Cron 表达式"
                hint="五字段：分、时、日、月、周。例如 0 9 * * * 为每天 09:00。"
              >
                <input
                  value={v.trigger.cron}
                  onChange={(e) =>
                    set("trigger", { ...v.trigger, cron: e.target.value })
                  }
                />
              </Field>
            </>
          )}
          {v.trigger.kind === "interval" && (
            <Field label="间隔（分钟）">
              <input
                type="number"
                min="1"
                max="525600"
                value={v.trigger.interval_seconds / 60}
                onChange={(e) =>
                  set("trigger", {
                    ...v.trigger,
                    interval_seconds: Number(e.target.value) * 60,
                  })
                }
              />
            </Field>
          )}
          {["cron", "interval"].includes(v.trigger.kind) && (
            <Field label="时区">
              <input
                value={v.trigger.timezone}
                onChange={(e) =>
                  set("trigger", { ...v.trigger, timezone: e.target.value })
                }
              />
            </Field>
          )}
          {v.trigger.kind === "webhook" && (
            <div className="callout">
              保存任务后，通过管理 API
              生成独立的入站令牌。每次上游事件需提供固定的幂等键，网络重试复用同一个键。
            </div>
          )}
          <Field
            label="单次运行最长时间（秒）"
            hint="达到上限会停止本次 Agent，保留失败记录。"
          >
            <input
              type="number"
              min="1"
              max="3600"
              value={v.timeout_seconds}
              onChange={(e) => set("timeout_seconds", Number(e.target.value))}
            />
          </Field>
        </div>
        <div data-step="2" hidden={tab !== 2}>
          <div className="callout">
            <FileText size={19} />
            Agent 结果和运行记录会保存在本机，报告可下载。
          </div>
          <Field label="将结果通知到">
            <select value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">仅保存报告 · 不发送通知</option>
              {connections
                .filter(
                  (c: Obj) =>
                    !["model", "environment", "engine"].includes(c.kind),
                )
                .map((c: Obj) => (
                  <option key={c.id} value={c.id}>
                    {destinationLabel(c)}
                  </option>
                ))}
            </select>
          </Field>
          {target &&
            ["feishu_app", "feishu_webhook"].includes(
              connections.find((c: Obj) => c.id === target)?.kind,
            ) && (
              <div className="task-card-style">
                <Field label="飞书卡片样式">
                  <select
                    value={cardMode}
                    onChange={(e) => setCardMode(e.target.value)}
                  >
                    <option value="auto">
                      自动 · 使用 Skill 默认样式或按结果生成
                    </option>
                    <option value="design">选择已保存的样式</option>
                    <option value="text">简版文本 · 兼容原正文模板</option>
                  </select>
                </Field>
                {cardMode === "design" && (
                  <Field label="选择卡片样式">
                    <select
                      value={cardId ? `${cardId}@${cardRevision}` : ""}
                      required
                      onChange={(e) => {
                        const [id, revision] = e.target.value.split("@");
                        setCardId(id);
                        setCardRevision(
                          revision ? Number(revision) : undefined,
                        );
                      }}
                    >
                      <option value="">请选择</option>
                      {cardId &&
                        cardRevision &&
                        cardDesigns.some(
                          (d: Obj) =>
                            d.id === cardId &&
                            d.skill_name === v.skill_name &&
                            d.revision !== cardRevision,
                        ) && (
                          <option value={`${cardId}@${cardRevision}`}>
                            保留当前固定样式 · 修订 {cardRevision}
                          </option>
                        )}
                      {cardDesigns
                        .filter((d: Obj) => d.skill_name === v.skill_name)
                        .map((d: Obj) => (
                          <option key={d.id} value={`${d.id}@${d.revision}`}>
                            {d.name} · 修订 {d.revision}
                          </option>
                        ))}
                    </select>
                  </Field>
                )}
                <p>卡片绑定本次实际结果，接纳运行时固定样式版本。</p>
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    window.open(
                      "/#cards?skill=" + encodeURIComponent(v.skill_name),
                      "_blank",
                    )
                  }
                >
                  预览与设计此 Skill 的卡片
                  <ArrowRight size={14} />
                </button>
              </div>
            )}

          <div
            className={
              "task-notification-summary " +
              (target ? "configured" : "unconfigured")
            }
          >
            <Bell size={19} />
            <div>
              <strong>
                {destinationLabel(
                  connections.find((c: Obj) => c.id === target),
                )}
              </strong>
              <p>
                {target
                  ? "正式运行满足通知条件后发送到此目标。预览不会发送平台通知。"
                  : "当前任务不会通知到飞书。请在下方选择机器人与目标群，或从已有目标中选择。"}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="notification-picker-toggle"
            onClick={() => setChooseGroup(!chooseGroup)}
          >
            {chooseGroup ? <X size={16} /> : <Plus size={16} />}
            {chooseGroup ? "收起飞书群选择" : "选择或添加飞书通知群"}
          </button>
          {chooseGroup && (
            <FeishuDestinationPicker
              request={api}
              showIdentity
              onCreated={(value) => {
                onTargetCreated(value);
                setTarget(value.id);
                setChooseGroup(false);
              }}
            />
          )}
          {target && (
            <>
              <Field label="什么时候通知">
                <select value={when} onChange={(e) => setWhen(e.target.value)}>
                  <option value="always">每次成功运行</option>
                  <option value="on_event">Skill 产生新业务事件时</option>
                </select>
              </Field>
              {(cardMode === "text" ||
                !["feishu_app", "feishu_webhook"].includes(
                  connections.find((c: Obj) => c.id === target)?.kind,
                )) && (
                <Field
                  label="消息模板"
                  hint="支持 {{title}}、{{body}}、{{run_id}}；取数与业务策略仍在 Skill 中定义。"
                >
                  <textarea
                    className="code"
                    rows={4}
                    value={template}
                    onChange={(e) => setTemplate(e.target.value)}
                  />
                </Field>
              )}
            </>
          )}
          <label className="check-row">
            <input
              type="checkbox"
              checked={v.enabled}
              onChange={(e) => set("enabled", e.target.checked)}
            />
            保存后启用自动触发
          </label>
          <small>建议先保持停用，预览结果后再启用。</small>
        </div>
      </form>
    </Modal>
  );
}

function SkillEditor({ value, saving, onSave, onClose }: any) {
  const m = value.manifest || {};
  const [name, setName] = useState(m.name || "");
  const [display, setDisplay] = useState(m.display_name || "");
  const [description, setDescription] = useState(m.description || "");
  const [instructions, setInstructions] = useState(
    value.instructions ||
      "## 适用场景\n说明这个 Skill 要解决什么问题。\n\n## 执行方法\n说明 Agent 应使用哪些 CLI、脚本或 MCP 工具获取资料，以及如何判断和处理。\n\n## 输出要求\n用中文给出结果、依据与需要关注的事项。取数失败时明确说明，不能编造。",
  );
  const [files, setFiles] = useState<Obj[]>(
    Object.entries(value.files || {}).map(([name, content]) => ({
      name,
      content,
    })),
  );
  const [tools, setTools] = useState<string[]>(m.allowed_tools || []);
  const [error, setError] = useState("");
  return (
    <Modal
      wide
      title={m.name ? "编辑 Skill · 发布新版本" : "新建 Skill"}
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">
            已有任务继续使用原版本，升级需显式选择。
          </span>
          <button onClick={onClose}>取消</button>
          <Button className="primary" loading={saving} form="skill-form">
            校验并发布
          </Button>
        </>
      }
    >
      <form
        id="skill-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (
            files.some((f) => !f.name.trim()) ||
            new Set(files.map((f) => f.name)).size !== files.length
          ) {
            setError("附加文件名需要非空且唯一");
            return;
          }
          onSave({
            manifest: {
              ...m,
              name,
              display_name: display,
              description,
              allowed_tools: tools,
            },
            instructions,
            files: Object.fromEntries(files.map((f) => [f.name, f.content])),
          });
        }}
      >
        <div className="form-grid">
          <Field label="Skill 名称（英文 ID）">
            <input
              value={name}
              disabled={!!m.name}
              pattern="[a-z][a-z0-9-]{1,63}"
              placeholder="例如 daily-brief"
              onChange={(e) => setName(e.target.value)}
              required
            />
          </Field>
          <Field label="中文名称">
            <input
              value={display}
              onChange={(e) => setDisplay(e.target.value)}
              required
            />
          </Field>
        </div>
        <Field label="用途说明">
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            required
          />
        </Field>
        <Field
          label="SKILL.md · 给 Agent 的执行说明"
          hint="将取数方法、判断规则和处理步骤写在这里；支持引用包内 scripts/、references/ 等文件。"
        >
          <textarea
            className="code skill-text"
            rows={15}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            required
          />
        </Field>
        <details>
          <summary>Cody SDK 工具范围与附加文件</summary>
          <p className="muted">
            不勾选时使用运行环境授予的工具；勾选后进一步缩小范围。
          </p>
          <div className="tool-checks">
            {Object.entries(toolNames).map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  checked={tools.includes(key)}
                  onChange={(e) =>
                    setTools(
                      e.target.checked
                        ? [...tools, key]
                        : tools.filter((t) => t !== key),
                    )
                  }
                />
                {label}
              </label>
            ))}
          </div>
          {files.map((f, i) => (
            <div className="file-editor" key={i}>
              <div>
                <input
                  aria-label="附加文件路径"
                  value={f.name}
                  placeholder="scripts/collect.py"
                  onChange={(e) =>
                    setFiles(
                      files.map((x, j) =>
                        j === i ? { ...x, name: e.target.value } : x,
                      ),
                    )
                  }
                />
                <button
                  type="button"
                  aria-label="移除附加文件"
                  onClick={() => setFiles(files.filter((_, j) => j !== i))}
                >
                  <X size={15} />
                </button>
              </div>
              <textarea
                className="code"
                rows={8}
                aria-label="附加文件内容"
                value={f.content}
                onChange={(e) =>
                  setFiles(
                    files.map((x, j) =>
                      j === i ? { ...x, content: e.target.value } : x,
                    ),
                  )
                }
              />
            </div>
          ))}
          <button
            type="button"
            onClick={() => setFiles([...files, { name: "", content: "" }])}
          >
            <Plus size={15} />
            添加脚本或参考文件
          </button>
        </details>
        {error && <p className="form-error">{error}</p>}
      </form>
    </Modal>
  );
}

function ConnectionList({ values, onEdit, empty, onTest, onCheck }: any) {
  const [checks, setChecks] = useState<Obj>({});
  const [checking, setChecking] = useState("");
  return (
    <div className="connection-list">
      {values.map((c: Obj) => (
        <div className="connection-row" key={c.id}>
          <span className="connection-icon">
            {c.kind === "model" ? (
              <Bot size={22} />
            ) : ["environment", "engine"].includes(c.kind) ? (
              <Terminal size={22} />
            ) : (
              <Bell size={22} />
            )}
          </span>
          <div>
            <strong>{c.name}</strong>
            <p>
              {c.kind === "engine"
                ? engineNames[c.config.backend || "codex"]
                : kinds[c.kind]}
              {c.kind === "engine"
                ? " · " +
                  (c.config.binary || c.config.codex_binary || "默认路径")
                : ""}
              {c.config.model ? " · " + c.config.model : ""}
              {c.config.chat_id ? " · " + c.config.chat_id : ""}
            </p>
            {onCheck && (
              <p className="saved-engine-check" role="status">
                {checks[c.id]?.message ||
                  "此配置尚未检查；上方检测仅针对默认路径。"}
              </p>
            )}
            <small>
              修订 {c.revision} ·{" "}
              {c.kind === "engine"
                ? "登录与工具配置由 Agent 管理"
                : `凭据已配置 ${c.configured_fields.length} 项`}
            </small>
          </div>
          <div className="row-actions">
            {onCheck && (
              <button
                disabled={checking === c.id}
                onClick={async () => {
                  setChecking(c.id);
                  try {
                    const value = await onCheck(c);
                    if (value) setChecks((old) => ({ ...old, [c.id]: value }));
                  } finally {
                    setChecking("");
                  }
                }}
              >
                {checking === c.id ? "正在检查…" : "检查引擎"}
              </button>
            )}
            {onTest && ["feishu_app", "feishu_webhook"].includes(c.kind) && (
              <button onClick={() => onTest(c)}>发送测试卡片</button>
            )}
            <button onClick={() => onEdit(c)}>编辑配置</button>
          </div>
        </div>
      ))}
      {!values.length && empty && <div className="inline-empty">{empty}</div>}
    </div>
  );
}
function ConnectionEditor({ value, settings, saving, onClose, onSave }: any) {
  const [kind, setKind] = useState(value.kind || "model");
  const [name, setName] = useState(value.name || "");
  const [c, setC] = useState<Obj>(value.config || {});
  const [envText, setEnvText] = useState("");
  const [mcpText, setMcpText] = useState("");
  const [error, setError] = useState("");
  const set = (key: string, v: any) => setC({ ...c, [key]: v });
  return (
    <Modal
      title={value.id ? "编辑连接" : "添加" + (kinds[kind] || "连接")}
      wide={kind === "environment"}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>取消</button>
          <Button className="primary" loading={saving} form="connection-form">
            保存连接
          </Button>
        </>
      }
    >
      <form
        id="connection-form"
        onSubmit={(e) => {
          e.preventDefault();
          try {
            const config = { ...c };
            if (kind === "environment") {
              if (envText) config.env = JSON.parse(envText);
              if (mcpText) config.mcp_servers = JSON.parse(mcpText);
            }
            onSave({ name, kind, config });
          } catch {
            setError("环境变量或 MCP 配置需要有效 JSON");
          }
        }}
      >
        <Field label="名称">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={
              kind === "model"
                ? "我的模型服务"
                : kind === "environment"
                  ? "本机业务工具环境"
                  : kind === "engine"
                    ? "我的运行引擎"
                    : "飞书测试群"
            }
            required
          />
        </Field>
        <Field label="连接类型">
          <select
            disabled={!!value.id}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              setC({});
            }}
          >
            {Object.entries(kinds).map(([k, v]: any) => (
              <option value={k} key={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        {kind === "model" && (
          <>
            <Field label="模型名称" hint="填写服务提供方支持的模型标识。">
              <input
                value={c.model || ""}
                onChange={(e) => set("model", e.target.value)}
                required
              />
            </Field>
            <Field
              label="API 地址（Base URL）"
              hint="使用兼容接口的服务地址，通常以 /v1 结尾。留空采用 SDK 默认服务地址。"
            >
              <input
                type="url"
                value={c.base_url || ""}
                placeholder="https://api.example.com/v1"
                onChange={(e) => set("base_url", e.target.value)}
              />
            </Field>
            <Field
              label="API Key"
              hint={
                value.id
                  ? "留空保留原密钥；保存后不会回显。"
                  : "仅在本机加密保存，不写入 Skill。"
              }
            >
              <input
                type="password"
                autoComplete="new-password"
                required={!value.id}
                value={c.api_key || ""}
                onChange={(e) => set("api_key", e.target.value)}
              />
            </Field>
          </>
        )}
        {kind === "engine" && (
          <EngineFields config={c} onChange={setC} request={api} />
        )}
        {["feishu_webhook", "http"].includes(kind) && (
          <Field
            label={
              kind === "feishu_webhook"
                ? "飞书群机器人 Webhook 地址"
                : "结果接口地址"
            }
            hint={
              value.id && kind === "feishu_webhook"
                ? "地址作为凭据保存，留空保留原值。"
                : "消息会通过这个地址交付。"
            }
          >
            <input
              type={kind === "feishu_webhook" ? "password" : "url"}
              autoComplete="off"
              required={!value.id}
              value={c.url || ""}
              onChange={(e) => set("url", e.target.value)}
            />
          </Field>
        )}
        {kind === "feishu_webhook" && (
          <Field label="签名密钥（可选）">
            <input
              type="password"
              autoComplete="new-password"
              value={c.signing_secret || ""}
              onChange={(e) => set("signing_secret", e.target.value)}
            />
          </Field>
        )}
        {kind === "feishu_app" && (
          <>
            <Field label="App ID">
              <input
                required
                value={c.app_id || ""}
                onChange={(e) => set("app_id", e.target.value)}
              />
            </Field>
            <Field label="App Secret" hint="编辑时留空保留原值。">
              <input
                type="password"
                autoComplete="new-password"
                required={!value.id}
                value={c.app_secret || ""}
                onChange={(e) => set("app_secret", e.target.value)}
              />
            </Field>
            <Field label="目标群 chat_id">
              <input
                required
                value={c.chat_id || ""}
                onChange={(e) => set("chat_id", e.target.value)}
              />
            </Field>
          </>
        )}
        {kind === "environment" && (
          <>
            <Field
              label="Agent 工作目录"
              hint="Agent 从这里开始工作；取数方法由 Skill 和工具决定。"
            >
              <input
                required
                value={c.workdir || ""}
                placeholder={settings.default_workspace}
                onChange={(e) => set("workdir", e.target.value)}
              />
            </Field>
            <Field
              label="附加可访问目录（Cody SDK，每行一个）"
              hint="Codex 的文件访问规则由 CLI 自身配置与所选沙箱管理。"
            >
              <textarea
                rows={3}
                value={(c.allowed_roots || []).join("\n")}
                onChange={(e) =>
                  set(
                    "allowed_roots",
                    e.target.value.split("\n").filter(Boolean),
                  )
                }
              />
            </Field>
            <span className="field-label">Cody SDK 允许的工具</span>
            <div className="tool-checks">
              {Object.entries(toolNames).map(([key, label]) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={(
                      c.allowed_tools ||
                      settings.default_tools ||
                      []
                    ).includes(key)}
                    onChange={(e) =>
                      set(
                        "allowed_tools",
                        e.target.checked
                          ? [
                              ...(c.allowed_tools ||
                                settings.default_tools ||
                                []),
                              key,
                            ]
                          : (
                              c.allowed_tools ||
                              settings.default_tools ||
                              []
                            ).filter((t: string) => t !== key),
                      )
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
            <details>
              <summary>CLI 环境变量与 MCP</summary>
              <Field
                label="附加环境变量（JSON 对象）"
                hint="可配置工具需要的环境变量；已保存的值不回显，留空保留。"
              >
                <textarea
                  className="code"
                  rows={4}
                  value={envText}
                  placeholder={'{"MY_CLI_CONFIG": "/path/to/config"}'}
                  onChange={(e) => setEnvText(e.target.value)}
                />
              </Field>
              <Field label="MCP 服务（SDK 配置 JSON 数组）">
                <textarea
                  className="code"
                  rows={5}
                  value={mcpText}
                  placeholder="[]"
                  onChange={(e) => setMcpText(e.target.value)}
                />
              </Field>
            </details>
          </>
        )}
        {error && <p className="form-error">{error}</p>}
      </form>
    </Modal>
  );
}

function RunNotificationSummary({ run }: { run: Obj }) {
  const targets = run.notification_targets || [];
  return (
    <section className="run-notification" aria-label="本次通知">
      <h3>
        <Bell size={17} />
        本次通知
      </h3>
      {!targets.length ? (
        <p>仅保存报告 · 未配置外部通知</p>
      ) : (
        targets.map((target: Obj) => {
          const deliveries = run.deliveries.filter(
            (d: Obj) => d.target_id === target.id,
          );
          return (
            <div className="run-notification-target" key={target.id}>
              <strong>{destinationLabel(target)}</strong>
              {run.mode === "preview" ? (
                <p>本次为预览，不发送平台通知。</p>
              ) : deliveries.length ? (
                deliveries.map((d: Obj) => {
                  let receipt: Obj = {};
                  try {
                    receipt =
                      typeof d.receipt === "string"
                        ? JSON.parse(d.receipt)
                        : d.receipt || {};
                  } catch {}
                  return (
                    <div key={d.id}>
                      <div className="notification-receipt-state">
                        <Badge status={d.status} />
                        <span>发送尝试 {d.attempts} 次</span>
                        {d.error && <span>{d.error}</span>}
                      </div>
                      {d.receipt && (
                        <details>
                          <summary>查看消息回执</summary>
                          {receipt.message_id ? (
                            <p>消息 ID：{receipt.message_id}</p>
                          ) : (
                            <pre>{JSON.stringify(receipt, null, 2)}</pre>
                          )}
                        </details>
                      )}
                    </div>
                  );
                })
              ) : (
                <p>
                  {run.status === "completed"
                    ? "本次没有符合通知条件的新事件，未发送通知。"
                    : ["queued", "running", "cancelling"].includes(run.status)
                      ? "等待 Agent 结果，满足通知条件后发送。"
                      : "本次未生成可投递结果，未发送平台通知。"}
                </p>
              )}
            </div>
          );
        })
      )}
    </section>
  );
}

function RunDetail({ id, onClose, onCancel, onEditTask }: any) {
  const [r, setR] = useState<Obj | null>(null);
  const [events, setEvents] = useState<Obj[]>([]);
  const [error, setError] = useState("");
  const notificationCards = (r?.definition?.actions || [])
    .filter((action: Obj) =>
      ["feishu_app", "feishu_webhook"].includes(action.kind),
    )
    .map((action: Obj) => r?.context?.card_previews?.[action.id]);
  const cardSnapshot =
    notificationCards.find((value: Obj) => value?.view) ||
    (!notificationCards.length
      ? (Object.values(r?.context?.card_previews || {}).find(
          (value: any) => value.view,
        ) as Obj)
      : null);
  const latest = [...events]
    .reverse()
    .find((e) => ["agent.progress", "agent.tool"].includes(e.event_type));
  const liveMessage =
    latest?.event_type === "agent.tool"
      ? "工具已返回，Agent 继续处理"
      : latest?.payload?.message || "Agent 正在按 Skill 工作";
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const [v, e] = await Promise.all([
          api("/runs/" + id),
          api("/runs/" + id + "/events"),
        ]);
        if (alive) {
          setR(v);
          setEvents(e.items);
        }
      } catch (e: any) {
        if (alive) setError(e.message);
      }
    };
    load();
    const timer = setInterval(load, 1500);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [id]);
  return (
    <Modal
      wide
      title="Agent 运行详情"
      onClose={onClose}
      footer={
        <>
          <span className="footer-note">{id}</span>
          {r && ["queued", "running"].includes(r.status) && (
            <button onClick={onCancel}>
              <Square size={14} />
              取消运行
            </button>
          )}
          {r && !["queued", "running", "cancelling"].includes(r.status) && (
            <button onClick={() => onEditTask(r.automation_id)}>
              调整任务
            </button>
          )}
          <button onClick={onClose}>关闭</button>
        </>
      }
    >
      {error && <p className="form-error">{error}</p>}
      {!r ? (
        <div className="inline-empty">
          <Loader2 className="spin" /> 正在读取
        </div>
      ) : (
        <>
          <div className="run-context">
            <strong>{r.definition.name}</strong>
            <p>
              <Terminal size={15} />
              {engineNames[r.definition.executor] || "模型 API"} · 工作区：
              <span>
                {events.find((event) => event.event_type === "agent.started")
                  ?.payload.workdir || "等待 Agent 启动后显示实际目录"}
              </span>
            </p>
          </div>
          <div className="run-meta">
            <Badge status={r.status} />
            <span>
              {r.mode === "preview" ? "预览 · 不发送平台通知" : "正式运行"}
            </span>
            <span>{date(r.created_at)}</span>
          </div>
          {r.status === "completed" && (
            <p className="result-note">
              Agent
              流程已结束；取数是否完整、业务是否达成，请查看下方报告与提示。
            </p>
          )}
          <div className="run-summary">
            <span>
              <BookOpen size={16} />
              {r.definition.skill_name}
            </span>
            <span>版本 {short(r.skill_version)}</span>
            <span>
              <Clock size={15} />
              {r.finished_at && r.started_at
                ? ((r.finished_at - r.started_at) / 1000).toFixed(1) + " 秒"
                : r.started_at
                  ? "已运行 " +
                    Math.max(
                      0,
                      Math.floor((Date.now() - r.started_at) / 1000),
                    ) +
                    " 秒 / 上限 " +
                    r.definition.timeout_seconds +
                    " 秒"
                  : "等待执行"}
            </span>
          </div>
          <RunNotificationSummary run={r} />
          {cardSnapshot && (
            <details className="run-card-preview">
              <summary>查看本次卡片样式</summary>
              <p>此处保留本次运行使用的样式与数据快照。</p>
              <CardPreview view={cardSnapshot.view} compact />
            </details>
          )}

          {r.error && (
            <div className="banner error">
              {r.error.message}
              <small>{r.error.code}</small>
            </div>
          )}
          {r.result ? (
            <>
              <div className="report-heading">
                <h2>{r.result.title}</h2>
                {r.artifacts.map((a: Obj) => (
                  <a
                    className="button-link"
                    key={a.id}
                    href={
                      "/api/v1/runs/" + id + "/artifacts/" + a.id + "/download"
                    }
                  >
                    下载报告
                  </a>
                ))}
              </div>
              {r.result.warnings?.length > 0 && (
                <div className="banner warning">
                  {r.result.warnings.map((w: string, i: number) => (
                    <p key={i}>{w}</p>
                  ))}
                </div>
              )}
              <article className="markdown">
                <ReactMarkdown>{r.result.body}</ReactMarkdown>
              </article>
              <details>
                <summary>结构化结果</summary>
                <pre>{JSON.stringify(r.result.data, null, 2)}</pre>
              </details>
            </>
          ) : (
            <div className="agent-progress">
              <Bot size={30} />
              <h3>
                {["queued", "running", "cancelling"].includes(r.status)
                  ? r.status === "queued"
                    ? "等待执行器接纳"
                    : r.status === "cancelling"
                      ? "正在停止 Agent"
                      : liveMessage
                  : "本次未生成成功结果"}
              </h3>
              <p>
                {["queued", "running", "cancelling"].includes(r.status)
                  ? "下方会持续更新会话状态和实际工具记录，报告生成后可下载。"
                  : "下方保留已收到的执行记录。调整任务后，可先预览核对结果。"}
              </p>
            </div>
          )}
          <h3 className="detail-heading">执行记录</h3>
          <div className="timeline">
            {events.map((e: Obj) => (
              <div key={e.sequence}>
                <span className="timeline-dot" />
                <time>
                  {new Date(e.created_at).toLocaleTimeString("zh-CN", {
                    hour12: false,
                  })}
                </time>
                <div>
                  <strong>
                    {(
                      {
                        queued: "进入队列",
                        running: "开始运行",
                        "agent.started": "准备启动 Agent",
                        "agent.progress": "执行进度",
                        "agent.tool": "工具调用",
                        completed: "Agent 流程结束",
                        failed: "执行失败",
                        cancelled: "已取消",
                        interrupted: "执行中断",
                      } as Obj
                    )[e.event_type] || e.event_type}
                  </strong>
                  {e.event_type === "agent.tool" ? (
                    <details>
                      <summary>
                        {(
                          {
                            "codex.command_execution": "Codex 执行命令",
                            "codex.mcp_tool_call": "Codex 调用 MCP",
                            "codex.web_search": "Codex 检索资料",
                            "codex.file_change": "Codex 处理文件",
                          } as Obj
                        )[e.payload.tool] ||
                          toolNames[e.payload.tool] ||
                          e.payload.tool}
                      </summary>
                      <pre>{JSON.stringify(e.payload, null, 2)}</pre>
                    </details>
                  ) : (
                    <>
                      {e.payload.message && <p>{e.payload.message}</p>}
                      {e.payload.command && (
                        <details>
                          <summary>查看命令</summary>
                          <pre>{e.payload.command}</pre>
                        </details>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}
function RetryDialog({ value, onClose, onSave }: any) {
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <Modal
      title="重试这一条投递"
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose}>取消</button>
          <button
            className="primary"
            disabled={
              value.status === "unknown" && (!confirmed || !reason.trim())
            }
            onClick={() =>
              onSave({ confirmed_not_received: confirmed, reason })
            }
          >
            重新投递
          </button>
        </>
      }
    >
      <p>仅重试原投递，复用原幂等标识，Agent 不会重新执行。</p>
      {value.status === "unknown" && (
        <>
          <div className="callout">
            原请求可能已经被目标接收。请先查看目标群或接收方记录。
          </div>
          <label className="check-row">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            我已核实目标没有收到
          </label>
          <Field label="核查说明">
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            />
          </Field>
        </>
      )}
    </Modal>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
