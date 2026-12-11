import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, FileText, Loader2, RefreshCw, X } from "lucide-react";
import ReactMarkdown from "react-markdown";
import { UiSelect, Modal, Obj } from "./ui";
import { displayDate, RunBadge, RunNotificationBadge, runLabels } from "./TaskWorkbench";

export function RunHistory({ request, tasks, route, onNavigate, onOpenRun }: any) {
  const params = new URLSearchParams(route.split("?")[1] || "");
  const taskId = params.get("task") || "", status = params.get("status") || "", mode = params.get("mode") || "";
  const origin = params.get("source") === "legacy" ? "legacy" : "current";
  const task = tasks.find((t: Obj) => t.id === taskId);
  const [rows, setRows] = useState<Obj[]>([]), [cursor, setCursor] = useState(0), [back, setBack] = useState<number[]>([]), [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [refresh, setRefresh] = useState(0), [legacy, setLegacy] = useState<Obj | null>(null);
  const snapshot = useRef<number | null>(null);
  useEffect(() => { setCursor(0); setBack([]); snapshot.current = null; }, [taskId, status, mode, origin]);
  useEffect(() => {
    let active = true, inFlight = false;
    const controller = new AbortController();
    async function load() {
      if (inFlight || document.hidden) return;
      inFlight = true; setBusy(true);
      const query = new URLSearchParams({ limit: "25", cursor: String(cursor) });
      if (taskId) query.set("task_id", taskId);
      if (status) query.set("status", status);
      if (mode) query.set("mode", mode);
      if (cursor && snapshot.current !== null && origin === "current") query.set("before_ms", String(snapshot.current));
      try {
        const url = origin === "legacy" && taskId ? `/automations/${encodeURIComponent(taskId)}/legacy-runs` : "/runs";
        const data = await request(url + "?" + query, "GET", undefined, {}, controller.signal);
        if (active) { setRows(data.items); setNext(data.next_cursor); setError(""); if (!cursor) snapshot.current = data.snapshot_before_ms ?? null; }
      } catch (e: any) { if (active && !controller.signal.aborted) setError("记录暂未同步，当前内容可能不是最新。" + e.message); }
      finally { inFlight = false; if (active) setBusy(false); }
    }
    load();
    const timer = setInterval(load, 6000);
    document.addEventListener("visibilitychange", load);
    return () => { active = false; controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [taskId, status, mode, origin, cursor, refresh]);
  function filter(key: string, value: string) {
    const next = new URLSearchParams(window.location.hash.split("?")[1] || "");
    next.delete("run");
    value ? next.set(key, value) : next.delete(key);
    if (key === "task" || key === "source") { next.delete("status"); next.delete("mode"); }
    if (key === "task" && !value) next.delete("source");
    onNavigate("runs" + (next.toString() ? "?" + next.toString() : ""));
  }
  return <>
    <div className="run-history-heading"><div><strong>{task ? task.definition.name : "全部任务"}</strong><span className="muted">{origin === "legacy" ? "旧版历史快照 · 未在新平台重跑" : "当前平台运行记录"}</span></div>{taskId && <button className="text-button" onClick={() => onNavigate("runs")}><X size={13} />清除任务筛选</button>}</div>
    <div className="history-filters">
      <label>任务<UiSelect aria-label="筛选运行任务" value={taskId} onChange={e => filter("task", e.target.value)}><option value="">全部任务</option>{tasks.map((t: Obj) => <option value={t.id} key={t.id}>{t.definition.name}</option>)}</UiSelect></label>
      <label>结果<UiSelect aria-label="筛选运行状态" value={status} onChange={e => filter("status", e.target.value)}><option value="">全部状态</option>{Object.entries(runLabels).filter(([id]) => origin === "legacy" || id !== "unknown").map(([id, label]) => <option value={id} key={id}>{String(label)}</option>)}</UiSelect></label>
      <label>执行方式<UiSelect aria-label="筛选执行方式" value={mode} onChange={e => filter("mode", e.target.value)}><option value="">全部方式</option><option value="preview">旧版预览</option><option value="execute">任务运行</option></UiSelect></label>
      <button disabled={busy} onClick={() => setRefresh(v => v + 1)}>{busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}刷新记录</button>
    </div>
    {task?.source?.kind === "cody_legacy" && <div className="tabs history-source"><button className={origin === "current" ? "selected" : ""} onClick={() => filter("source", "")}>当前平台</button><button className={origin === "legacy" ? "selected" : ""} onClick={() => filter("source", "legacy")}>旧版历史 <span>{task.source.history_count}</span></button></div>}
    {error && <div className="banner warning" role="alert">{error}</div>}
    <div className="table-wrap run-history-table"><table><thead><tr><th>任务 / 运行编号</th><th>方式</th><th>开始时间</th><th>耗时</th><th>结果</th><th>通知与提醒</th><th>操作</th></tr></thead><tbody>
      {rows.map(r => <tr key={r.id} data-run-id={r.id}><td><strong>{tasks.find((t: Obj) => t.id === r.automation_id)?.definition.name || task?.definition.name || "历史任务"}</strong><small>{r.id.slice(4, 12)}{origin === "legacy" ? " · 旧版" : ""}</small></td><td>{r.mode === "preview" ? "旧版预览" : "任务运行"}</td><td>{displayDate(r.created_at)}</td><td>{r.finished_at && r.started_at ? `${((r.finished_at - r.started_at) / 1000).toFixed(1)} 秒` : ["queued", "running", "cancelling"].includes(r.status) ? "进行中" : "—"}</td><td><RunBadge status={r.status} />{r.error && <small className={"run-error-summary" + (r.status === "cancelled" ? " neutral" : "")}>{typeof r.error === "string" ? (() => { try { return JSON.parse(r.error).message; } catch { return r.error; } })() : r.error.message}</small>}</td><td>{origin === "legacy" ? <span className="run-notification-badge neutral">旧版投递快照</span> : <RunNotificationBadge run={r} />}</td><td><button className="text-button" onClick={() => origin === "legacy" ? setLegacy(r) : onOpenRun(r.id, r.automation_id)}>查看结果 <ArrowRight size={13} /></button></td></tr>)}
      {!rows.length && <tr><td colSpan={7}><div className="search-empty"><FileText size={23} /><strong>{busy ? "正在读取记录" : "没有符合条件的运行记录"}</strong><p>{task ? "此处只展示该任务的记录，可调整状态或执行方式。" : "选择任务或调整筛选条件。"}</p>{(status || mode) && <button onClick={() => onNavigate("runs" + (taskId ? "?task=" + encodeURIComponent(taskId) : ""))}>清空结果筛选</button>}</div></td></tr>}
    </tbody></table></div>
    <div className="history-pagination"><span>{rows.length ? `当前显示第 ${cursor + 1}–${cursor + rows.length} 条` : "暂无记录"}{cursor > 0 && origin === "current" ? " · 当前翻页范围已固定，可返回首页查看新运行" : ""}</span><div><button disabled={busy || !back.length} onClick={() => { setCursor(back[back.length - 1]); setBack(v => v.slice(0, -1)); }}><ArrowLeft size={14} />上一页</button><button disabled={busy || next === null} onClick={() => { setBack(v => [...v, cursor]); setCursor(next!); }}>下一页<ArrowRight size={14} /></button></div></div>
    {legacy && <Modal title="旧版运行记录" wide onClose={() => setLegacy(null)} footer={<button onClick={() => setLegacy(null)}>关闭</button>}><div className="run-meta"><RunBadge status={legacy.status} /><span>{displayDate(legacy.created_at)}</span><span>旧 Cody 历史快照</span></div><p className="muted">这条记录从旧库导入，未在 SkillPilot 重新执行，也不会重新投递通知。</p><h2>{legacy.title}</h2>{legacy.body ? <article className="markdown"><ReactMarkdown>{legacy.body}</ReactMarkdown></article> : <p>旧版没有可导入的报告正文，保留运行时间、状态和已有投递记录。</p>}<h3>旧版通知记录</h3>{legacy.deliveries.map((d: Obj, i: number) => <p key={i}>{d.status === "sent" ? "旧版记录为已发送" : d.status}<small className="legacy-receipt">{d.receipt}</small></p>)}<small>{legacy.id}</small></Modal>}
  </>;
}
