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
  FolderOpen,
  Loader2,
  LogOut,
  Play,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Square,
  Sparkles,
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
import { WorkspaceSidebar } from "./WorkspaceSidebar";
import { SkillLibrary, SkillEditor, LocalSkillImportModal } from "./SkillLibrary";
import "./workspace.css";
import "./studio.css";
import { ConfigurationCheck, SkillVersionNotice, TaskList } from "./TaskWorkbench";
import { RunHistory } from "./RunHistory";
import { LegacyImport } from "./LegacyImport";
import { Modal } from "./ui";
import { TaskEditor } from "./TaskEditor";
import { readTaskDraft } from "./taskDrafts";
const WatchRunDetail = React.lazy(() => import("./WatchRunDetail").then(module => ({ default: module.WatchRunDetail })));
import "./watch.css";
import "./workbench.css";

type Obj = Record<string, any>;
let csrf = "";
async function api(path: string, method = "GET", body?: any, extra: Obj = {}, signal?: AbortSignal) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(abort, method === "GET" ? 15000 : 60000);
  try {
  const r = await fetch("/api/v1" + path, {
    method,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(csrf ? { "X-CSRF-Token": csrf } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: controller.signal,
  });
  const data = await r.json().catch(() => { throw new Error("工作台返回了无效响应，请稍后重试"); });
  if (!r.ok) throw Object.assign(new Error(data.error?.message || "请求失败，请稍后重试"), { code: data.error?.code, status: r.status });
  return data;
  } catch (e: any) {
    if (signal?.aborted) throw e;
    if (e.name === "AbortError") throw new Error("工作台请求超时，当前显示的数据可能已过期");
    if (e instanceof TypeError) throw new Error("无法连接工作台，请检查网络或服务");
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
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

function App() {
  const [auth, setAuth] = useState<"loading" | "login" | "password" | "ready">(
    "loading",
  );
  const [page, setPage] = useState(pageFromHash);
  const [route, setRoute] = useState(window.location.hash);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => pageFromHash() === "cards");
  useEffect(() => {
    document.documentElement.style.setProperty("--watch-sidebar-width", sidebarCollapsed ? "64px" : "224px");
    return () => { document.documentElement.style.removeProperty("--watch-sidebar-width"); };
  }, [sidebarCollapsed]);
  const [username, setUsername] = useState("");
  const [skills, setSkills] = useState<Obj[]>([]);
  const [tasks, setTasks] = useState<Obj[]>([]);
  const [connections, setConnections] = useState<Obj[]>([]);
  const [runs, setRuns] = useState<Obj[]>([]);
  const [cardDesigns, setCardDesigns] = useState<Obj[]>([]);
  const [cardTemplates, setCardTemplates] = useState<Obj[]>([]);
  const [deliveries, setDeliveries] = useState<Obj[]>([]);
  const [settings, setSettings] = useState<Obj>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [taskEditor, setTaskEditor] = useState<Obj | null>(() => readTaskDraft(new URLSearchParams(window.location.hash.split("?")[1] || "").get("task_draft")));
  const editorExit = useRef<((destination: string) => void) | null>(null);
  const [watchPreviewSeed, setWatchPreviewSeed] = useState("");
  const [skillEditor, setSkillEditor] = useState<Obj | null>(null);
  const [localImportOpen, setLocalImportOpen] = useState(false);
  const [connectionEditor, setConnectionEditor] = useState<Obj | null>(null);
  const [selectedRun, setSelectedRun] = useState<string | null>(() =>
    runFromHash(),
  );
  const [confirmRun, setConfirmRun] = useState<Obj | null>(null);
  const [retry, setRetry] = useState<Obj | null>(null);
  const [confirmToggle, setConfirmToggle] = useState<Obj | null>(null);
  const [legacyImportOpen, setLegacyImportOpen] = useState(false);
  const [connectionState, setConnectionState] = useState("checking");
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [syncError, setSyncError] = useState("");
  const [taskSnapshotFresh, setTaskSnapshotFresh] = useState(false);
  const loadGeneration = useRef(0);
  const [busy, setBusy] = useState(false);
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
  function navigate(value: string, skipEditorGuard = false) {
    if (taskEditor && !skipEditorGuard && editorExit.current) { editorExit.current(value); return; }
    const next = value.split("?")[0];
    setPage(next);
    setSidebarCollapsed(next === "cards");
    setError("");
    window.location.hash = value;
    setRoute("#" + value);
    const run = new URLSearchParams(value.split("?")[1] || "").get("run");
    setSelectedRun(next === "runs" && run && /^run_[a-f0-9]{32}$/.test(run) ? run : null);
    window.scrollTo({ top: 0, behavior: "auto" });
  }
  useEffect(() => {
    const update = () => {
      const next = pageFromHash();
      setPage(next);
      setRoute(window.location.hash);
      const draft = readTaskDraft(new URLSearchParams(window.location.hash.split("?")[1] || "").get("task_draft"));
      if (next === "tasks" && draft) setTaskEditor(draft);
      setSidebarCollapsed(next === "cards");
      const run = runFromHash();
      setSelectedRun(run);
    };
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  async function load(signal?: AbortSignal, includeStyles = true) {
    const generation = ++loadGeneration.current;
    const jobs: Array<[string, (v: Obj) => void]> = [
      ["/skills", v => setSkills(v.items)], ["/automations", v => setTasks(v.items)],
      ["/connections", v => setConnections(v.items)], ["/settings", v => setSettings(v)],
    ];
    if (page === "system") jobs.push(["/runs", v => setRuns(v.items)]);
    if (page === "targets") jobs.push(["/deliveries", v => setDeliveries(v.items)]);
    if (includeStyles && ["tasks", "cards", "system"].includes(page)) jobs.push(
      ["/cards/designs", v => setCardDesigns(v.items)], ["/card-templates", v => setCardTemplates(v.items || [])]);
    const values = await Promise.allSettled(jobs.map(([url]) => api(url, "GET", undefined, {}, signal)));
    if (signal?.aborted || generation !== loadGeneration.current) return;
    const failed: string[] = [];
    values.forEach((result, i) => { if (jobs[i][0] === "/automations") setTaskSnapshotFresh(result.status === "fulfilled"); if (result.status === "fulfilled") jobs[i][1](result.value); else failed.push(result.reason?.message || "读取失败"); });
    if (failed.length) {
      setConnectionState(failed.length === jobs.length ? "offline" : "degraded");
      setSyncError(failed[0]);
    } else {
      setConnectionState("online"); setLastSyncedAt(Date.now()); setSyncError("");
    }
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
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (document.hidden || loading) return;
      loading = true;
      try { await load(controller.signal, false); } finally { loading = false; }
    };
    loading = true;
    load(controller.signal).finally(() => { loading = false; });
    const offline = () => { setConnectionState("offline"); setSyncError("浏览器网络已断开"); };
    const id = setInterval(refresh, 6000);
    window.addEventListener("offline", offline);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { controller.abort(); clearInterval(id); window.removeEventListener("offline", offline); window.removeEventListener("online", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [auth, page]);
  useEffect(() => { setError(""); }, [taskEditor]);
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
  async function run(task: Obj) {
    try {
      const v = await act(() =>
        api(
          "/automations/" + task.id + "/runs",
          "POST",
          { mode: "execute", event: {} },
          {
            "Idempotency-Key":
              "browser-" +
              Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
                x.toString(16).padStart(2, "0"),
              ).join(""),
          },
        ),
      );
      openRun(v.run_id, task.id);
      setConfirmRun(null);
    } catch { }
  }
  async function toggle(task: Obj) {
    try {
      await act(
        () =>
          api("/automations/" + task.id + "/enabled", "PATCH", {
            enabled: !task.enabled,
            expected_revision: task.current_revision,
          }),
        task.enabled ? "任务已停用" : "任务已启用",
      );
      setConfirmToggle(null);
    } catch (e: any) {
      if (e.code === "REVISION_CONFLICT") {
        await load(); setConfirmToggle(null);
        setNotice("任务已被更新，已刷新。请重新确认启停。");
      }
    }
  }
  function openRun(id: string, taskId?: string) {
    const params = new URLSearchParams(page === "runs" ? window.location.hash.split("?")[1] || "" : "");
    params.delete("source");
    if (taskId) params.set("task", taskId);
    params.set("run", id);
    navigate("runs?" + params.toString());
  }
  function closeRun() {
    const params = new URLSearchParams(window.location.hash.split("?")[1] || "");
    params.delete("run");
    navigate("runs" + (params.toString() ? "?" + params : ""));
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
    <div className={`app-shell page-${page}`} style={{ "--watch-sidebar-width": sidebarCollapsed ? "64px" : "224px" } as React.CSSProperties}>
      <WorkspaceSidebar page={page} username={username} settings={settings}
        connectionState={connectionState} lastSyncedAt={lastSyncedAt}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        onNavigate={navigate} onLogout={() => api("/auth/logout", "POST").then(() => {
          csrf = ""; setAuth("login");
        }).catch((e) => setError(e.message))} />
      <main className={`workspace-main page-${page}${taskEditor ? " task-editing" : ""}`}>
      {taskEditor && (
        <TaskEditor
          registerExit={editorExit} request={api} saveError={error} defaultWorkspace={settings.default_workspace} watchPreviewSeed={watchPreviewSeed}
          value={taskEditor}
          skills={skills}
          connections={connections}
          cardDesigns={cardDesigns}
          cardTemplates={cardTemplates}
          codex={settings.codex}
          onTargetCreated={targetCreated}
          saving={busy}
          onClose={(destination = "tasks") => { setTaskEditor(null); setWatchPreviewSeed(""); setError(""); navigate(destination, true); }}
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
              navigate("tasks", true);
              return true;
            } catch { return false; }
          }}
        />
      )}
      <div className="workspace-page-content" hidden={!!taskEditor}>
        {page !== "cards" && <header className="page-head">
          <div>
            <h1>{headings[page][0]}</h1>
            {!["tasks", "runs"].includes(page) && <p>{headings[page][1]}</p>}
          </div>
          <div className="head-actions">
            {page !== "runs" && <button
              className="icon-button"
              title="刷新"
              aria-label="刷新"
              onClick={() => load().catch((e) => setError(e.message))}
            >
              <RefreshCw size={18} />
            </button>}
            {page === "tasks" && <button onClick={() => setLegacyImportOpen(true)}><FolderOpen size={15} />从旧版导入</button>}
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
              <>
                <Button onClick={() => setLocalImportOpen(true)}>
                  <FolderOpen size={17} />
                  从本机导入
                </Button>
                <Button className="primary" onClick={() => setSkillEditor({})}>
                  <Plus size={17} />
                  新建 Skill
                </Button>
              </>
            )}
          </div>
        </header>}
        {connectionState !== "online" && <div className={"connection-banner " + connectionState} role="status">
          <span><strong>{connectionState === "checking" ? "正在连接工作台" : connectionState === "offline" ? "连接中断，数据已停止同步" : "部分数据未能同步"}</strong><small>{syncError}{lastSyncedAt ? ` · 最后完整同步 ${date(lastSyncedAt)}` : ""}</small></span>
          <button onClick={() => load()}>重新连接</button>
        </div>}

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
        {page === "system" && (
          <SystemGuide
            onNavigate={navigate}
            settings={settings}
            skills={skills}
            tasks={tasks}
            runs={runs}
            connections={connections}
            cardDesigns={cardDesigns}
            cardTemplates={cardTemplates}
          />
        )}
        {page === "cards" && (
          <CardDesigner
            request={api}
            skills={skills}
            targets={connections}
            tasks={tasks}
            onSaved={() => load().catch((e) => setError(e.message))}
          />
        )}
        {page === "tasks" && <TaskList
          tasks={tasks} skills={skills} connections={connections} busy={busy}
          connected={taskSnapshotFresh && connectionState !== "offline"}
          onEdit={(task: Obj) => setTaskEditor(task)}
          onCopy={(task: Obj) => setTaskEditor({ definition: { ...JSON.parse(JSON.stringify(task.definition)), name: task.definition.name + " · 副本", enabled: false } })}
          onHistory={(id: string) => navigate("runs?task=" + encodeURIComponent(id))}
          onOpenRun={openRun} onToggle={setConfirmToggle}
          onRun={setConfirmRun}
          onCreate={() => setTaskEditor({ definition: newDraft() })}
        />}

        {page === "skills" && (
          <SkillLibrary
            skills={skills}
            request={api}
            onCreateTask={(s) =>
              setTaskEditor({
                definition: {
                  ...newDraft(),
                  name: s.manifest.display_name,
                  skill_name: s.name,
                },
              })
            }
            onEditSkill={(v) => setSkillEditor(v)}
            onSynced={(msg) => {
              setNotice(msg);
              load().catch((e) => setError(e.message));
            }}
            onError={(msg) => setError(msg)}
          />
        )}
        {page === "runs" && <RunHistory request={api} tasks={tasks} route={route} onNavigate={navigate} onOpenRun={openRun} />}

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
                  配置和凭据保存在本机。运行任务会执行已保存的通知规则；Agent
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
                } catch { }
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
      </div></main>
      {error &&
        (skillEditor ||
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
            } catch { }
          }}
        />
      )}
      {localImportOpen && (
        <LocalSkillImportModal
          request={api}
          onClose={() => setLocalImportOpen(false)}
          onImported={(res) => {
            setLocalImportOpen(false);
            setNotice(`已从本机导入并发布「${res.manifest.display_name}」`);
            load().catch((e) => setError(e.message));
          }}
          onOpenEditor={(draft) => {
            setLocalImportOpen(false);
            setSkillEditor(draft);
          }}
        />
      )}
      {legacyImportOpen && <LegacyImport request={api} settings={settings} connections={connections} onClose={() => setLegacyImportOpen(false)} onImported={async (task: Obj) => { setLegacyImportOpen(false); await load(); setNotice(`已导入「${task.definition.name}」，保持停用；旧版历史 ${task.source?.history_count || 0} 次`); navigate("tasks"); }} />}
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
            } catch { }
          }}
        />
      )}
      {selectedRun && (
        <RunDetail
          id={selectedRun}
          onClose={closeRun}
          onEditTask={(taskId: string, sourceRunId = "") => {
            setWatchPreviewSeed(sourceRunId);
            closeRun();
            setTaskEditor(taskById[taskId]);
          }}
          onCancel={async () => {
            try {
              await act(
                () => api("/runs/" + selectedRun + "/cancel", "POST", {}),
                "已请求取消",
              );
            } catch { }
          }}
        />
      )}
      {confirmRun && (
        <Modal
          title="运行一次"
          onClose={() => setConfirmRun(null)}
          footer={
            <>
              <button onClick={() => setConfirmRun(null)}>取消</button>
              <Button
                className="primary"
                loading={busy}
                disabled={!taskSnapshotFresh || connectionState === "offline"}
                onClick={() => run(confirmRun)}
              >
                确认运行
              </Button>
            </>
          }
        >
          <p>
            运行「{confirmRun.definition.name}」，Agent 会按 Skill
            使用已授权工具，并按已保存的关注规则和通知配置交付结果。
          </p>
          {!confirmRun.enabled && <p className="version-notice">该任务已停用。本次仅手动运行一次，不会启用自动计划。</p>}
          <div className="callout">
            通知目标：
            {confirmRun.definition.actions
              .filter((a: Obj) => a.target_id)
              .map((a: Obj) =>
                destinationLabel(connections.find((c) => c.id === a.target_id)),
              )
              .join("、") || "仅保存报告"}
          </div>
          {error && <p className="form-error" role="alert">{error}</p>}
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
            } catch { }
          }}
        />
      )}
      {confirmToggle && <Modal title={confirmToggle.enabled ? "停用任务" : "启用任务"} onClose={() => { if (!busy) setConfirmToggle(null); }} footer={<><button disabled={busy} onClick={() => setConfirmToggle(null)}>取消</button><Button className="primary" loading={busy} disabled={!taskSnapshotFresh || connectionState === "offline"} onClick={() => toggle(confirmToggle)}>{confirmToggle.enabled ? "确认停用" : "确认启用"}</Button></>}><p>{confirmToggle.enabled ? `停用「${confirmToggle.definition.name}」后，不再接纳自动触发，并取消此任务的排队项。` : `启用「${confirmToggle.definition.name}」。`}</p><p>{confirmToggle.enabled ? "已经执行的运行继续进行；需要中止时，请进入运行详情单独取消。" : confirmToggle.definition.trigger.kind === "manual" ? "该任务只有手动触发，启用不会创建定时计划。" : "按保存的计划安排后续触发，不补跑停用期间的历史时段。"}</p>{error && <p className="form-error" role="alert">{error}</p>}</Modal>}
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
        <span className="workspace-brand-mark"><Sparkles size={19} /></span>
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
                <p>这是一条旧版预览记录，当时未发送平台通知。</p>
              ) : deliveries.length ? (
                deliveries.map((d: Obj) => {
                  let receipt: Obj = {};
                  try {
                    receipt =
                      typeof d.receipt === "string"
                        ? JSON.parse(d.receipt)
                        : d.receipt || {};
                  } catch { }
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
  const [detailTab, setDetailTab] = useState("summary");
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
    let alive = true, loading = false, finished = false, after = 0;
    const controller = new AbortController();
    setEvents([]); setR(null); setError("");
    const load = async () => {
      if (loading || finished || document.hidden) return;
      loading = true;
      try {
        const [v, first] = await Promise.all([
          api("/runs/" + id, "GET", undefined, {}, controller.signal),
          api("/runs/" + id + "/events?after=" + after, "GET", undefined, {}, controller.signal),
        ]);
        const incoming = [...first.items];
        let batch = first, count = 0;
        let nextAfter = first.next_after ?? incoming[incoming.length - 1]?.sequence ?? after;
        while (batch.has_more && count++ < 3 && alive) {
          batch = await api("/runs/" + id + "/events?after=" + nextAfter, "GET", undefined, {}, controller.signal);
          incoming.push(...batch.items);
          const next = batch.next_after ?? batch.items[batch.items.length - 1]?.sequence ?? nextAfter;
          if (next <= nextAfter) break;
          nextAfter = next;
        }
        if (alive) {
          after = nextAfter;
          setR(v); setError("");
          setEvents(previous => { const seen = new Set(previous.map(e => e.sequence)); return [...previous, ...incoming.filter(e => !seen.has(e.sequence))]; });
          finished = !batch.has_more && !["queued", "running", "cancelling"].includes(v.status) && (v.deliveries || []).every((d: Obj) => ["sent", "failed", "unknown", "cancelled"].includes(d.status));
        }
      } catch (e: any) { if (alive && !controller.signal.aborted) setError("执行信息暂未同步，已保留上次记录。" + e.message); }
      finally { loading = false; }
    };
    load();
    const timer = setInterval(load, 1500);
    document.addEventListener("visibilitychange", load);
    return () => { alive = false; controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [id]);
  return (
    <Modal
      wide
      className={detailTab === "watch" ? "watch-run-modal" : ""}
      overlayClassName={detailTab === "watch" ? "watch-run-overlay" : ""}
      title={detailTab === "watch" && r ? `${r.definition.name} · r${r.revision}（规则快照已锁定）` : "Agent 运行详情"}
      headerActions={detailTab === "watch" && r ? <><button type="button" onClick={onClose}>返回任务运行历史</button><button type="button" onClick={() => onEditTask(r.automation_id, r.id)}>基于此结果预演规则</button></> : null}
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
          <div className="watch-run-tabs" role="tablist" aria-label="运行详情视图"><button type="button" role="tab" aria-selected={detailTab === "summary"} className={detailTab === "summary" ? "selected" : ""} onClick={() => setDetailTab("summary")}>执行摘要与产物</button><button type="button" role="tab" aria-selected={detailTab === "watch"} className={detailTab === "watch" ? "selected" : ""} onClick={() => setDetailTab("watch")}>关注与提醒回看</button><button type="button" role="tab" aria-selected={detailTab === "logs"} className={detailTab === "logs" ? "selected" : ""} onClick={() => setDetailTab("logs")}>增量日志 ({events.length})</button></div>
          {detailTab === "watch" && <React.Suspense fallback={<p role="status">正在加载关注快照…</p>}><WatchRunDetail run={r} onPreview={(value: Obj) => onEditTask(value.automation_id, value.id)} /></React.Suspense>}
          <div hidden={detailTab !== "summary"}>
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
              {r.mode === "preview" ? "旧版预览 · 当时未发送" : "任务运行"}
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
          {["queued", "running", "cancelling"].includes(r.status) && <div className="run-activity" role="status"><strong>{r.status === "queued" ? "等待执行器" : r.status === "cancelling" ? "正在结束运行" : liveMessage}</strong><span>{events.length ? `最近活动 ${date(events[events.length - 1].created_at)} · 距今 ${Math.max(0, Math.floor((Date.now() - events[events.length - 1].created_at) / 1000))} 秒` : "尚未收到执行记录"}</span><small>当前显示 {events.length} 条记录，持续增量同步；未收到新活动不等同于运行失败。</small></div>}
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
                  : "下方保留已收到的执行记录。可调整任务后重新运行。"}
              </p>
            </div>
          )}
          </div>
          <div hidden={detailTab === "watch"}>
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
