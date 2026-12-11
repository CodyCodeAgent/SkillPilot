import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Bell, BookOpen, ChevronDown, FileText, Loader2, Plus, Settings, X } from "lucide-react";
import { UiSelect, UiCheckbox, Button, Field, Modal, Obj, short, toolNames } from "./ui";
import { FeishuDestinationPicker, destinationLabel } from "./FeishuChannel";
import { engineNames } from "./EngineSetup";
import { ConfigurationCheck, SkillVersionNotice } from "./TaskWorkbench";
import { SchedulePreview } from "./SchedulePreview";
import { clearTaskDraft, rememberTaskDraft } from "./taskDrafts";
import { watchFromAction, watchIssue } from "./watch";
import "./task-editor.css";
const WatchRulesPanel = React.lazy(() => import("./WatchRulesPanel").then(module => ({ default: module.WatchRulesPanel })));

export function TaskEditor({
  value,
  skills,
  connections,
  codex,
  cardDesigns = [],
  cardTemplates = [],
  saving,
  onSave,
  onClose,
  onTargetCreated,
  request,
  saveError = "",
  defaultWorkspace,
  watchPreviewSeed = "",
  registerExit,
}: any) {
  const [v, setV] = useState<Obj>(JSON.parse(JSON.stringify(value.definition)));
  const sandboxLabel = v.codex_sandbox === "danger-full-access" ? "关闭沙箱"
    : v.codex_sandbox === "workspace-write" ? "工作目录可写" : "只读";
  const [tab, setTab] = useState(watchPreviewSeed ? 2 : value._step ?? 0);
  const [environmentOpen, setEnvironmentOpen] = useState(false);
  const draftId = useRef(value._draftKey || "draft_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
  const exitTo = useRef("tasks");
  const [notificationTab, setNotificationTab] = useState(watchPreviewSeed ? "watch" : "channels");
  const [chooseGroup, setChooseGroup] = useState(false);
  const [target, setTarget] = useState(
    v.actions.find((a: Obj) => a.target_id)?.target_id || "",
  );
  const [when, setWhen] = useState(
    v.actions.find((a: Obj) => a.target_id)?.when || "always",
  );
  const [watch, setWatch] = useState<Obj>(() => watchFromAction(v.actions.find((a: Obj) => a.target_id)));
  const originalWatch = useRef(JSON.parse(JSON.stringify(watch)));
  const [watchError, setWatchError] = useState("");
  const [scopeValid, setScopeValid] = useState(value._watchScopeValid !== false);
  const [targetRevision, setTargetRevision] = useState<number | undefined>(v.actions.find((a: Obj) => a.target_id)?.target_revision);
  const targetConnection = connections.find((c: Obj) => c.id === target);
  const targetScope = `${target}@${targetRevision || targetConnection?.revision}`;
  const previousScope = useRef(targetScope);
  useEffect(() => {
    if (previousScope.current !== targetScope) {
      previousScope.current = targetScope;
      if (watch.watchers.length || watch.watch_rules.some((r: Obj) => r.watchers?.length)) setScopeValid(false);
      setWatchError("");
    }
  }, [targetScope]);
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
  const [templateId, setTemplateId] = useState(
    v.actions.find((a: Obj) => a.target_id)?.card_template_ref?.id || "",
  );
  const [templateRevision, setTemplateRevision] = useState<number | undefined>(
    v.actions.find((a: Obj) => a.target_id)?.card_template_ref?.revision,
  );
  const [templateWatchSupported, setTemplateWatchSupported] = useState(false);
  useEffect(() => {
    let alive = true; setTemplateWatchSupported(false);
    if (cardMode === "template" && templateId) request(`/card-templates/${templateId}?revision=${templateRevision || ""}`).then((v: Obj) => { if (alive) setTemplateWatchSupported(!!v.spec?.mention_var); }).catch(() => {});
    return () => { alive = false; };
  }, [cardMode, templateId, templateRevision]);
  const [discard, setDiscard] = useState(false);
  const draftKey = JSON.stringify({ v, target, when, template, cardMode, cardId, cardRevision, templateId, templateRevision, watch, scopeValid, targetRevision });
  const initialDraft = useRef(draftKey);
  const dirty = !!value._appliedCard || !!value._draftDirty || initialDraft.current !== draftKey;
  function finishClose() { clearTaskDraft(draftId.current); onClose(exitTo.current); }
  function attemptClose() { if (saving) return; dirty ? setDiscard(true) : finishClose(); }
  useEffect(() => { if (registerExit) registerExit.current = (destination: string) => { exitTo.current = destination; attemptClose(); }; return () => { if (registerExit) registerExit.current = null; }; });
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape" && !document.querySelector('[role="dialog"]')) attemptClose(); };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [dirty, saving]);
  function goStep(next: number) {
    if (!value.id && next > tab) {
      const fields = Array.from(document.querySelectorAll<HTMLInputElement>(`#task-form [data-step="${tab}"] input, #task-form [data-step="${tab}"] select, #task-form [data-step="${tab}"] textarea`));
      const invalid = fields.find(node => !node.checkValidity());
      if (invalid) { invalid.reportValidity(); return; }
    }
    setTab(next);
  }
  const skill = skills.find((s: Obj) => s.name === v.skill_name);
  const set = (k: string, x: any) => setV({ ...v, [k]: x });
  const models = connections.filter((c: Obj) => c.kind === "model");
  const environments = connections.filter((c: Obj) => c.kind === "environment");
  const engine = connections.find((c: Obj) => c.id === v.engine_ref?.id);
  const workspace = environments.find((c: Obj) => c.id === v.environment_ref?.id);
  const activeWatch = watch.watch_rules.some((rule: Obj) => rule.enabled);
  function designCard() {
    try {
      rememberTaskDraft(draftId.current, { ...value, definition: buildDefinition(), _watchScopeValid: scopeValid, _draftDirty: dirty }, 2);
      const query = new URLSearchParams({ skill: v.skill_name, task_draft: draftId.current, from_task_id: value.id || "new" });
      if (cardMode === "template") query.set("mode", "template");
      window.open("/#cards?" + query, "_blank");
    } catch { setWatchError("浏览器未能保留任务草稿，请允许当前站点使用会话存储后重试。"); }
  }
  function buildDefinition() {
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
            target_revision: targetRevision || c.revision,
            card_mode: cardMode,
            card_design_ref:
              cardMode === "design"
                ? {
                  id: cardId,
                  revision: cardRevision,
                }
                : null,
            card_template_ref:
              cardMode === "template"
                ? {
                  id: templateId,
                  revision: templateRevision,
                }
                : null,
            when: activeWatch ? "always" : when,
            template,
            mention_rules: [],
            ...watch,
          },
        ]
        : []),
    ];
    return { ...v, actions };
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (target && (watch.watch_rules.length || watch.watchers.length)) {
      const problem = !scopeValid ? "请先重新校验或清空旧关注人，再保存任务修订。" : targetConnection?.kind !== "feishu_app" && watch.watch_rules.length ? "关注规则首期仅支持飞书应用群，请调整渠道或移除关注规则。" : cardMode === "template" && watch.watch_rules.length && !templateWatchSupported ? "当前 CardKit 模板未声明 mention_var，请切换支持同卡片提及的模板或原生卡片。" : watchIssue(watch);
      if (problem) { setWatchError(problem); setTab(2); setNotificationTab("watch"); return; }
    }
    setWatchError("");
    const form = e.currentTarget as HTMLFormElement;
    if (!form.checkValidity()) {
      const invalid = form.querySelector<HTMLElement>(":invalid");
      const step = invalid?.closest<HTMLElement>("[data-step]");
      setTab(Number(step?.dataset.step || 0));
      if (invalid?.closest("[data-environment-fields]")) setEnvironmentOpen(true);
      if (step?.dataset.step === "2") setNotificationTab("channels");
      setTimeout(
        () =>
          invalid &&
          "reportValidity" in invalid &&
          (invalid as HTMLInputElement).reportValidity(),
        0,
      );
      return;
    }
    Promise.resolve(onSave(buildDefinition())).then(saved => { if (saved) clearTaskDraft(draftId.current); });
  }
  return (
    <>
    <section className="task-editor-page" aria-label={value.id ? "编辑任务" : "新建任务"}>
      <header className="task-editor-header"><div className="task-editor-topbar">
        <div className="task-editor-title"><button type="button" onClick={attemptClose}><ArrowLeft size={14} />任务列表</button><h1 title={v.name}>{v.name || "新建自动化任务"}</h1>{value.id && <small className="ui-mono" title="当前任务修订">r{value.current_revision}</small>}</div>
      <nav className="step-tabs" aria-label="任务编辑步骤">
        {["任务与 Skill", "触发计划", "结果与通知"].map((x, i) => (
          <button
            key={x}
            type="button"
            disabled={!value.id && i > tab}
            aria-current={tab === i ? "step" : undefined}
            className={tab === i ? "current" : ""}
            onClick={() => goStep(i)}
          >
            <span>{i + 1}</span>
            {x}
          </button>
        ))}
      </nav>
      <div className="task-editor-save"><label className="check-row"><UiCheckbox aria-label="保存后启用任务" checked={v.enabled} onChange={e => set("enabled", e.target.checked)} />保存后启用任务</label><div><button type="button" disabled={saving} onClick={attemptClose}>取消</button><Button className="primary" loading={saving} disabled={!value.id && tab !== 2} form="task-form" type="submit" aria-label="保存任务">{value.id ? "保存修订" : "创建任务"}</Button></div></div>
      </div></header>
      <div className="task-editor-content">
      {saveError && <div className="banner error" role="alert">{saveError}</div>}
      <form id="task-form" onSubmit={submit} noValidate>
        <div data-step="0" className="task-step-narrow task-form-surface" hidden={tab !== 0}>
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
            <UiSelect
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
            </UiSelect>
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

              </div>
            </div>
          )}
          <SkillVersionNotice skill={skill} version={v.skill_version} request={request} onUse={(version: string) => set("skill_version", version)} />
          {skill &&
            Object.entries(skill.manifest.input_schema || {}).map(
              ([key, p]: any) => (
                <Field key={key} label={p.label || key} hint={p.description}>
                  {p.type === "boolean" ? (
                    <UiCheckbox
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
          <Field label="补充指令">
            <textarea
              rows={4}
              value={v.task_prompt}
              onChange={(e) => set("task_prompt", e.target.value)}
              required
              placeholder="例如：使用这个 Skill，整理昨天的业务情况，重点关注需要处理的事项。"
            />
          </Field>
          <section className="task-environment"><div className="task-environment-summary"><div><Settings size={16} /><strong>{engine?.name || engineNames[v.executor] || "模型 API"} · {sandboxLabel} · {workspace?.name || "默认工作区"}</strong></div><button type="button" aria-expanded={environmentOpen} onClick={() => setEnvironmentOpen(!environmentOpen)}>修改运行环境<ChevronDown size={14} /></button></div>
          <div className="task-environment-fields" data-environment-fields hidden={!environmentOpen}>
          <Field
            label="运行引擎"
            hint="Skill 定义做事方法；引擎与工作区可以分别选择。"
          >
            <UiSelect
              value={
                v.engine_ref
                  ? "engine:" + v.engine_ref.id
                  : v.executor || "cody"
              }
              onChange={(e) => {
                const engine = connections.find(
                  (c: Obj) => "engine:" + c.id === e.target.value,
                );
                const executor = engine ? engine.config.backend || "codex" : e.target.value;
                setV({
                  ...v,
                  executor,
                  codex_sandbox: executor !== "codex" && v.codex_sandbox === "danger-full-access"
                    ? "read-only" : v.codex_sandbox,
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
            </UiSelect>
          </Field>
          {v.executor !== "cody" && (
            <>
              <div className="callout">
                使用 {engineNames[v.executor] || "Agent"}{" "}
                的登录与工具配置；在后台机器完成登录后，通过运行任务验证。
                {v.executor === "gemini" &&
                  "只读使用 Plan 模式，可写使用 auto_edit；需要审批的工具不会自动放行，不等同于 Codex 文件沙箱。"}
                {v.executor === "custom" &&
                  "自定义程序需实现系统说明中的 JSON 协议，并自行落实任务权限。"}
              </div>
              <Field
                label="Agent 执行权限"
                hint="后台不弹交互确认；超出所选权限的操作会失败，不会自动扩大权限。"
              >
                <UiSelect
                  value={v.codex_sandbox || "read-only"}
                  onChange={(e) => set("codex_sandbox", e.target.value)}
                >
                  <option value="read-only">只读 · 阅读、检查与生成报告</option>
                  <option value="workspace-write">
                    工作目录可写 · 允许修改该目录中的文件
                  </option>
                  {v.executor === "codex" && (
                    <option value="danger-full-access">关闭沙箱 · 以服务账号权限执行</option>
                  )}
                </UiSelect>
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
                <UiSelect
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
                </UiSelect>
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
              <UiSelect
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
              </UiSelect>
            </Field>
          </div>
          </div></section>
        </div>
        <div data-step="1" className="task-step-narrow task-form-surface" hidden={tab !== 1}>
          <Field label="何时唤醒 Agent">
            <UiSelect
              value={v.trigger.kind}
              onChange={(e) =>
                set("trigger", { ...v.trigger, kind: e.target.value })
              }
            >
              <option value="manual">手动运行</option>
              <option value="cron">定时计划</option>
              <option value="interval">固定间隔</option>
              <option value="webhook">外部 Webhook 事件</option>
            </UiSelect>
          </Field>
          {v.trigger.kind === "cron" && (
            <>
              <Field label="运行时间">
                <UiSelect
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
                </UiSelect>
              </Field>
              <Field
                label="Cron 表达式"
                hint="五字段：分、时、日、月、周。例如 0 9 * * * 为每天 09:00。"
              >
                <input
                  className="ui-mono"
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
          <SchedulePreview trigger={v.trigger} request={request} />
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
          <div className="watch-notification-tabs" role="tablist" aria-label="结果与通知设置">{[["channels", "通知渠道与卡片样式"], ["watch", `关注与提醒 (${watch.watch_rules.length})`], ["archive", "产物与归档"]].map(([id, label]) => <button type="button" key={id} role="tab" aria-selected={notificationTab === id} className={notificationTab === id ? "selected" : ""} onClick={() => setNotificationTab(id)}>{label}</button>)}<small>未保存的修改不影响运行与历史记录</small></div>
          {watchError && scopeValid && <p className="watch-error" role="alert">{watchError}</p>}
          <div className="watch-channel-settings notification-settings-grid" hidden={notificationTab !== "channels"}>
          <section className="watch-channel-form task-form-surface">
          <h2>通知渠道与卡片样式</h2>
          <Field label="将结果通知到">
            <UiSelect value={target} onChange={(e) => { setTarget(e.target.value); setTargetRevision(connections.find((c: Obj) => c.id === e.target.value)?.revision); }}>
              <option value="">仅保存报告 · 不发送通知</option>
              {connections
                .filter(
                  (c: Obj) =>
                    !["model", "environment", "engine", "feishu_bot"].includes(c.kind),
                )
                .map((c: Obj) => (
                  <option key={c.id} value={c.id}>
                    {destinationLabel(c)}
                  </option>
                ))}
            </UiSelect>
          </Field>
          {target &&
            ["feishu_app", "feishu_webhook"].includes(
              connections.find((c: Obj) => c.id === target)?.kind,
            ) && (
              <div className="task-card-style">
                <Field label="飞书卡片样式">
                  <UiSelect
                    value={cardMode}
                    onChange={(e) => setCardMode(e.target.value)}
                  >
                    <option value="auto">
                      自动 · 使用 Skill 默认样式或按结果生成
                    </option>
                    <option value="design">选择已保存的样式</option>
                    <option value="template">CardKit 官方模板 · 绑定变量</option>
                    <option value="text">简版文本 · 兼容原正文模板</option>
                  </UiSelect>
                </Field>
                {cardMode === "design" && (
                  <Field label="选择卡片样式">
                    <UiSelect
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
                    </UiSelect>
                  </Field>
                )}
                {cardMode === "template" && (
                  <Field label="选择 CardKit 官方模板">
                    <UiSelect
                      value={templateId ? `${templateId}@${templateRevision}` : ""}
                      required
                      onChange={(e) => {
                        const [id, revision] = e.target.value.split("@");
                        setTemplateId(id);
                        setTemplateRevision(
                          revision ? Number(revision) : undefined,
                        );
                      }}
                    >
                      <option value="">请选择</option>
                      {templateId &&
                        templateRevision &&
                        cardTemplates.some(
                          (d: Obj) =>
                            d.id === templateId &&
                            d.skill_name === v.skill_name &&
                            d.revision !== templateRevision,
                        ) && (
                          <option value={`${templateId}@${templateRevision}`}>
                            保留当前固定模板 · 修订 {templateRevision}
                          </option>
                        )}
                      {cardTemplates
                        .filter((d: Obj) => d.skill_name === v.skill_name)
                        .map((d: Obj) => (
                          <option key={d.id} value={`${d.id}@${d.revision}`}>
                            {d.name} · 修订 {d.revision}
                          </option>
                        ))}
                    </UiSelect>
                  </Field>
                )}
                <p>{value._appliedCard ? `已带回「${value._appliedCard}」，保存任务后生效。` : "每次运行使用本次结果填充固定版本的卡片。"}</p>
                <button
                  type="button"
                  className="text-button"
                  onClick={designCard}
                >
                  预览与设计此 Skill 的卡片
                  <ArrowRight size={14} />
                </button>
              </div>
            )}

          <button type="button" className="notification-picker-toggle" onClick={() => setChooseGroup(true)}><Plus size={15} />切换飞书群 / 机器人</button>
          {chooseGroup && <Modal portal className="task-target-picker" wide title="选择发送机器人与目标群" onClose={() => setChooseGroup(false)} footer={<button type="button" onClick={() => setChooseGroup(false)}>返回任务配置</button>}><FeishuDestinationPicker request={request} showIdentity onCreated={(target: Obj) => { onTargetCreated(target); setTarget(target.id); setTargetRevision(target.revision); setChooseGroup(false); }} /></Modal>}
          {target && (
            <>
              {activeWatch ? <div className="notification-timing-owned" role="note"><strong>通知时机由「关注与提醒」管理</strong><p>{watch.delivery_mode === "only_on_hit" ? "仅产生最终提醒时发卡片并 @；未命中或全部冷却时不发群。" : "每次运行发卡片，关注规则命中时在卡片顶部 @。"}</p><button type="button" className="text-button" onClick={() => setNotificationTab("watch")}>调整关注与提醒<ArrowRight size={14} /></button></div> : <Field label="什么时候通知"><UiSelect value={when} onChange={e => setWhen(e.target.value)}><option value="always">每次成功运行</option><option value="on_event">Skill 产生新业务事件时</option></UiSelect></Field>}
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
          </section><aside className="task-config-aside"><ConfigurationCheck compact request={request} definition={buildDefinition()} connections={connections} defaultWorkspace={defaultWorkspace} /><div className="task-archive-note"><FileText size={17} /><p>报告和运行记录始终保存，通知按当前配置投递。</p></div></aside>
          </div>
          {notificationTab === "watch" && <React.Suspense fallback={<p role="status">正在加载关注配置…</p>}><WatchRulesPanel value={watch} onChange={(next: Obj) => { setWatch(next); setWatchError(""); }} scopeInvalid={!scopeValid} onScopeValidity={setScopeValid} target={targetConnection} revision={targetRevision} definition={buildDefinition()} taskId={value.id} skillName={v.skill_name} connections={connections} request={request} initialRules={originalWatch.current.watch_rules} previewSeed={watchPreviewSeed} templateSupported={cardMode !== "template" || templateWatchSupported} /></React.Suspense>}
          {notificationTab === "archive" && <div className="watch-surface watch-archive"><h3>产物与归档</h3><p>报告、工具记录与通知快照随运行保存。可在运行详情下载报告，历史结果不随规则修订重算或重发。</p></div>}
        </div>
      </form>
      {!value.id && <footer className="task-editor-wizard"><span>步骤 {tab + 1} / 3 · 保存后可运行任务。</span><div>{tab > 0 && <button type="button" disabled={saving} onClick={() => goStep(tab - 1)}>上一步</button>}{tab < 2 && <button type="button" className="primary" disabled={saving} onClick={() => goStep(tab + 1)}>下一步<ArrowRight size={14} /></button>}{tab === 2 && <Button type="submit" form="task-form" className="primary" loading={saving} aria-label="创建当前任务">创建任务<Plus size={14} /></Button>}</div></footer>}
      </div>
    </section>
    {discard && <Modal title="放弃未保存的修改？" onClose={() => setDiscard(false)} footer={<><button onClick={finishClose}>放弃修改</button><button className="primary" onClick={() => setDiscard(false)}>继续编辑</button></>}><p>当前任务的修改尚未保存，关闭后将丢失。</p></Modal>}
    </>
  );
}
