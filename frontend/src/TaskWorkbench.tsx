import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Bell, Check, Clock3, Copy, FileText, Loader2, MoreHorizontal, Play, Search, X } from "lucide-react";
import { UiSelect, Modal, Obj } from "./ui";
import { destinationLabel } from "./FeishuChannel";

export const runLabels: Obj = { queued: "排队中", running: "执行中", cancelling: "取消中", completed: "已结束", failed: "失败", cancelled: "已取消", interrupted: "已中断", unknown: "待核实" };
export const displayDate = (value?: number, zone = "Asia/Shanghai") => value ? new Date(value).toLocaleString("zh-CN", { hour12: false, timeZone: zone }) : "—";
export function RunBadge({ status }: { status: string }) {
  return <span className={"badge " + status}><i />{runLabels[status] || status}</span>;
}
export function triggerLabel(trigger: Obj) {
  if (trigger.kind === "manual") return "手动运行";
  if (trigger.kind === "webhook") return "Webhook 事件";
  if (trigger.kind === "interval") return `每 ${Math.round(trigger.interval_seconds / 60)} 分钟`;
  const [minute,hour,day,month,week] = trigger.cron.split(" ");
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && day === "*" && month === "*" && ["*","1-5"].includes(week)) return `${week === "*" ? "每天" : "工作日"} ${hour.padStart(2,"0")}:${minute.padStart(2,"0")}`;
  return ({ "0 9 * * 1": "每周一 09:00" } as Obj)[trigger.cron] || trigger.cron;
}
export function RunNotificationBadge({ run }: { run: Obj }) {
  const value=run.notification_summary, counts=value?.counts||{};
  let text="暂无通知摘要", tone="neutral";
  if(run.mode==="preview")text="旧版预览 · 未发送";
  else if(counts.failed){text="投递失败";tone="failed";}
  else if(counts.unknown){text="送达待核实";tone="uncertain";}
  else if(counts.sent){text=value?.uncertain?`已发群 · ${value.uncertain} 条无法判断`:`已发群 · @${value?.mentions||0}人`;tone=value?.uncertain?"uncertain":"sent";}
  else if(counts.pending||counts.sending)text="通知投递中";
  else if(value?.suppressed_reasons?.includes("only_on_hit_no_trigger")){text="静默未发";if(value.uncertain){text+=` · ${value.uncertain} 条无法判断`;tone="uncertain";}}
  else if(["queued","running","cancelling"].includes(run.status))text="等待运行结果";
  else if(value&&!value.has_targets)text="仅保存报告";
  else if(value)text="本次未发群";
  if(run.mode!=="preview"&&value?.uncertain&&!text.includes("无法判断")){
    text+=` · ${value.uncertain} 条无法判断`;
    if(tone!=="failed")tone="uncertain";
  }
  return <span className={"run-notification-badge "+tone} title="本次运行的判定与投递摘要，以运行快照为准">{text}</span>;
}
function notificationText(summary?: Obj) {
  if (!summary) return "暂无通知记录";
  if (!summary.has_targets) return "仅保存报告";
  const c = summary.counts || {};
  if (c.unknown) return "有通知待核实";
  if (c.failed) return "通知投递失败";
  if (c.pending || c.sending) return "等待投递完成";
  if (c.sent) return `已确认接收 ${c.sent} 条`;
  return ["running", "queued", "cancelling"].includes(summary.run_status) ? "等待本次结果" : "本次未产生通知";
}

export function TaskList({ tasks, skills, connections, busy, connected, onEdit, onCopy, onHistory, onOpenRun, onToggle, onRun, onCreate }: any) {
  const [search, setSearch] = useState("");
  const [state, setState] = useState("all");
  const [trigger, setTrigger] = useState("all");
  const [skillFilter, setSkillFilter] = useState("all");
  const [targetFilter, setTargetFilter] = useState("all");
  const matches = (task: Obj, filter: string) => filter === "all" || (filter === "enabled" ? task.enabled : filter === "disabled" ? !task.enabled : filter === "running" ? !!task.active_run_id : ["failed", "interrupted"].includes(task.latest_run?.status));
  const filtered = !!search.trim() || state !== "all" || trigger !== "all" || skillFilter !== "all" || targetFilter !== "all";
  const visible = tasks.filter((task: Obj) => {
    const definition = task.definition;
    const destinations = definition.actions.map((action: Obj) => destinationLabel(connections.find((connection: Obj) => connection.id === action.target_id)));
    return matches(task, state)
      && (trigger === "all" || definition.trigger.kind === trigger)
      && (skillFilter === "all" || definition.skill_name === skillFilter)
      && (targetFilter === "all" || (targetFilter === "none" ? !definition.actions.some((action: Obj) => action.target_id) : definition.actions.some((action: Obj) => action.target_id === targetFilter)))
      && `${definition.name} ${definition.skill_name} ${destinations.join(" ")}`.toLowerCase().includes(search.trim().toLowerCase());
  });
  function clearFilters() { setSearch(""); setState("all"); setTrigger("all"); setSkillFilter("all"); setTargetFilter("all"); }
  function compactDate(stamp: number, zone = "Asia/Shanghai") {
    return new Date(stamp).toLocaleString("zh-CN", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return <>
    <section className="task-board" aria-label="任务列表">
      <div className="workbench-toolbar">
        <div className="task-filter-heading">
          <div className="tabs task-filters" aria-label="筛选任务">
            {[["all", "全部任务"], ["enabled", "已启用"], ["disabled", "已停用"], ["running", "运行中"], ["failed", "最近失败"]].map(([id, label]) => (
              <button key={id} className={state === id ? "selected" : ""} onClick={() => setState(id)} aria-pressed={state === id}>
                {label}<span>{tasks.filter((task: Obj) => matches(task, id)).length}</span>
              </button>
            ))}
          </div>
          {filtered && <span className="task-filter-result" role="status">找到 {visible.length} 个任务</span>}
        </div>
        <div className="workbench-search">
          <div className="search-control"><Search size={16} aria-hidden="true" /><input aria-label="搜索任务" placeholder="搜索任务名称、Skill 或通知目标" value={search} onChange={event => setSearch(event.target.value)} />{search && <button aria-label="清空搜索" onClick={() => setSearch("")}><X size={14} /></button>}</div>
          <label className="task-filter-control"><span>Skill</span><UiSelect aria-label="任务 Skill 筛选" value={skillFilter} onChange={event => setSkillFilter(event.target.value)}><option value="all">全部</option>{skills.map((skill: Obj) => <option key={skill.name} value={skill.name}>{skill.manifest.display_name}</option>)}</UiSelect></label>
          <label className="task-filter-control"><span>通知目标</span><UiSelect aria-label="任务目标群筛选" value={targetFilter} onChange={event => setTargetFilter(event.target.value)}><option value="all">全部</option><option value="none">仅保存报告</option>{connections.filter((connection: Obj) => ["feishu_app", "feishu_webhook", "http"].includes(connection.kind)).map((target: Obj) => <option key={target.id} value={target.id}>{destinationLabel(target)}</option>)}</UiSelect></label>
          <label className="task-filter-control"><span>触发</span><UiSelect aria-label="触发方式筛选" value={trigger} onChange={event => setTrigger(event.target.value)}><option value="all">全部</option><option value="manual">手动</option><option value="cron">定时</option><option value="interval">间隔</option><option value="webhook">Webhook</option></UiSelect></label>
          {filtered && <button className="task-clear-filters" onClick={clearFilters}>重置</button>}
        </div>
      </div>
      {!tasks.length ? <div className="empty"><FileText size={28} /><h2>创建第一个自动化任务</h2><p>选好 Skill、运行环境与通知目标，就可以开始工作。</p><button className="primary" onClick={onCreate}>新建任务</button></div> : <div className="table-wrap task-workbench-table"><table>
        <colgroup><col style={{ width: "30%" }} /><col style={{ width: "18%" }} /><col style={{ width: "10%" }} /><col style={{ width: "21%" }} /><col style={{ width: "21%" }} /></colgroup>
        <thead><tr><th>任务与通知目标</th><th>触发计划</th><th>启停状态</th><th>最近执行与通知</th><th>操作</th></tr></thead>
        <tbody>{visible.map((task: Obj) => {
          const definition = task.definition;
          const skill = skills.find((item: Obj) => item.name === definition.skill_name);
          const latest = task.latest_run;
          const target = connections.find((connection: Obj) => connection.id === definition.actions.find((action: Obj) => action.target_id)?.target_id);
          const notification = task.notification_summary;
          return <tr key={task.id}>
            <td>
              <button className="name-button task-name-link" data-task-name={definition.name} aria-label={`${definition.name}，查看运行记录`} onClick={() => onHistory(task.id)} title="查看此任务的运行记录"><span>{definition.name}</span><ArrowRight size={14} /></button>
              <div className="task-skill-line"><span>{skill?.manifest.display_name || definition.skill_name}</span><span className="task-version" title={definition.skill_version}>{definition.skill_version.slice(0, 8)}</span>{skill && definition.skill_version !== skill.version && <span className="task-update-note">有新版本</span>}</div>
              <div className="task-destination" title={destinationLabel(target)}><Bell size={13} aria-hidden="true" /><span>{destinationLabel(target)}</span></div>
              {task.source?.kind === "cody_legacy" && <small className="task-source-note">旧版导入 · {task.source.history_count} 条历史</small>}
            </td>
            <td>
              <strong className="schedule-text"><Clock3 size={14} aria-hidden="true" />{triggerLabel(definition.trigger)}</strong>
              <small>{definition.trigger.kind === "manual" ? "按需手动执行" : !task.enabled ? "自动触发已暂停" : definition.trigger.kind === "webhook" ? "等待外部事件" : `下次 ${task.next_due_ms ? compactDate(task.next_due_ms, definition.trigger.timezone) : "尚未安排"}`}</small>
              {["cron", "interval"].includes(definition.trigger.kind) && <small className="task-timezone">{definition.trigger.timezone}</small>}
            </td>
            <td><button type="button" role="switch" aria-checked={task.enabled} aria-label={`${task.enabled ? "停用" : "启用"}任务 ${definition.name}`} className={"task-switch " + (task.enabled ? "on" : "off")} disabled={busy || !connected} onClick={() => onToggle(task)}><span className="switch-track" aria-hidden="true"><span /></span>{task.enabled ? "已启用" : "已停用"}</button>{!task.enabled && definition.trigger.kind === "manual" && <small>仍可手动运行</small>}</td>
            <td>
              {latest ? <button className="run-summary-link" onClick={() => onOpenRun(latest.id, task.id)}><RunBadge status={latest.status} /><time title={displayDate(latest.created_at)}>{compactDate(latest.created_at)}</time>{latest.mode === "preview" && <small>旧版预览</small>}</button> : <span className="muted">尚未运行</span>}
              <div className="task-notification-line"><span>通知</span><button disabled={!notification} className={"notification-summary " + (notification?.counts?.failed ? "failed" : notification?.counts?.unknown ? "attention" : "")} onClick={() => notification && onOpenRun(notification.run_id, task.id)} title="查看上次正常运行的实际通知回执">{notificationText(notification)}</button></div>
            </td>
            <td><div className="task-row-actions">
              <button className="task-action-run" disabled={busy || !connected || !!task.active_run_id} onClick={() => onRun(task)} title="执行当前任务，并按保存的通知规则投递"><Play size={14} />运行一次</button>
              <button className="task-action-edit" onClick={() => onEdit(task)}>编辑</button>
              <details className="task-more-actions"><summary aria-label={`更多操作 ${definition.name}`} title="更多操作"><MoreHorizontal size={18} /></summary><div><button disabled={!connected} onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); onCopy(task); }}><Copy size={14} />复制任务</button><button onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); onHistory(task.id); }}><FileText size={14} />运行记录</button></div></details>
            </div></td>
          </tr>;
        })}{!visible.length && <tr><td colSpan={5}><div className="search-empty"><strong>没有匹配的任务</strong><p>换个关键词，或清空当前筛选。</p><button onClick={clearFilters}>清空筛选</button></div></td></tr>}</tbody>
      </table></div>}
    </section>
    <p className="workbench-footnote">停用只影响后续自动触发和排队项。手动运行一次不会改变自动计划，正在运行的任务可在详情里取消。</p>
  </>;
}

export function ConfigurationCheck({ request, definition, connections, defaultWorkspace, compact = false }: any) {
  const [result, setResult] = useState<Obj | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const fingerprint = JSON.stringify(definition), current = useRef(fingerprint);
  current.current = fingerprint;
  useEffect(() => { setResult(null); setError(""); }, [fingerprint]);
  const engine = connections.find((c: Obj) => c.id === definition.engine_ref?.id);
  const workspace = connections.find((c: Obj) => c.id === definition.environment_ref?.id);
  const checked = (name: string) => result?.checks.find((c: Obj) => c.name === name);
  const mark = (name: string) => checked(name) ? <span className={checked(name).ok ? "check-ok" : "form-error"}>{checked(name).ok ? "✓" : "!"}</span> : null;
  const engineName = engine?.name || ({ codex: "默认 Codex CLI", gemini: "默认 Gemini CLI", trae: "默认 Trae CLI", cody: "模型 API", custom: "自定义 Agent" } as Obj)[definition.executor];
  return <section className="configuration-summary" aria-label="本次任务配置摘要">
    <div className="summary-heading"><strong>本次使用的配置</strong><button type="button" disabled={busy} onClick={async () => {
      const requested = fingerprint; setBusy(true); setError("");
      try { const value = await request("/workbench/check", "POST", definition); if (current.current === requested) setResult(value); }
      catch (e: any) { if (current.current === requested) setError(e.message); }
      finally { setBusy(false); }
    }}>{busy ? <Loader2 size={14} className="spin" /> : <Check size={14} />}核对配置</button></div>
    <dl><div><dt>{mark("运行引擎")}{compact ? "运行引擎" : "执行引擎 · " + engineName}</dt><dd>{checked("运行引擎")?.detail || engineName}</dd></div><div><dt>{mark("工作区")}工作区</dt><dd>{compact ? workspace?.name || "本机默认工作区" : checked("工作区")?.detail || workspace?.config.workdir || defaultWorkspace || "本机默认工作区"}{compact&&<details className="configuration-path"><summary>查看工作目录</summary><code>{checked("工作区")?.detail || workspace?.config.workdir || defaultWorkspace}</code></details>}</dd></div><div><dt>{mark("Skill 版本")}Skill 版本</dt><dd>{definition.skill_version === "latest" ? "保存时绑定最新版" : definition.skill_version?.slice(0, 8)}</dd></div><div><dt>执行时限</dt><dd>{definition.timeout_seconds} 秒</dd></div></dl>
    {error && <p className="form-error" role="alert">{error}</p>}
    {result && <div className="configuration-check-result" role="status"><p>{result.ready ? "配置引用与本机路径已核对" : "有配置未通过核对，请检查标记项"}{checked("结果通知") ? " · 通知：" + checked("结果通知").detail : ""}</p>{result.warnings.map((w: string) => <p className="version-notice" key={w}>{w}</p>)}{!!result.next_occurrences.length && <p>后续时间：{result.next_occurrences.map((n: number) => displayDate(n, definition.trigger.timezone)).join("；")}</p>}<small>登录、额度及业务权限需在运行时核对；本次未执行任务或发送通知。</small></div>}
  </section>;
}

export function SkillVersionNotice({ skill, version, request, onUse }: any) {
  const [open, setOpen] = useState(false), [old, setOld] = useState<Obj | null>(null), [latest, setLatest] = useState<Obj | null>(null), [error, setError] = useState("");
  if (!skill || version === "latest" || version === skill.version) return null;
  return <><div className="skill-update-notice"><span>当前绑定 {version.slice(0, 8)}，库中已有 {skill.version.slice(0, 8)}</span><button type="button" onClick={async () => { setOpen(true); setOld(null); setLatest(null); setError(""); try { const [a, b] = await Promise.all([request(`/skills/${skill.name}/versions/${version}`), request(`/skills/${skill.name}/versions/${skill.version}`)]); setOld(a); setLatest(b); } catch (e: any) { setError(e.message); } }}>查看变化并升级 <ArrowRight size={13} /></button></div>
    {open && <Modal title="核对 Skill 版本变化" wide onClose={() => setOpen(false)} footer={<><button type="button" onClick={() => setOpen(false)}>暂不升级</button><button type="button" className="primary" disabled={!latest || !old} onClick={() => { onUse(latest!.version_id); setOpen(false); }}>使用此版本</button></>}>
      <p>升级仅在保存任务后生效，已有运行保留其原版本。</p>{error && <p className="form-error">{error}</p>}
      {!old || !latest ? <p className="inline-empty"><Loader2 size={16} className="spin" />正在读取版本</p> : <><div className="version-comparison">{[["当前任务", old], ["准备使用", latest]].map(([label, item]: any) => <section key={label}><h3>{label} · {item.version_id.slice(0, 8)}</h3><p>参数：{Object.keys(item.manifest.input_schema || {}).join("、") || "无"}</p><p>工具：{item.manifest.allowed_tools?.join("、") || "由引擎管理"}</p><pre>{item.instructions}</pre></section>)}</div><p className="muted">保存后，新的运行会使用所选版本；已有记录不受影响。</p></>}
    </Modal>}
  </>;
}
