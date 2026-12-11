import React, { useState } from "react";
import { ArrowRight, Loader2 } from "lucide-react";
import { UiSelect, Modal, Field, Obj } from "./ui";
import { triggerLabel } from "./TaskWorkbench";
import { destinationLabel } from "./FeishuChannel";

export function LegacyImport({ request, settings, connections, onImported, onClose }: any) {
  const [path, setPath] = useState(settings.legacy_sources?.[0] || ""), [preview, setPreview] = useState<Obj | null>(null), [selected, setSelected] = useState("");
  const [engine, setEngine] = useState(""), [workspace, setWorkspace] = useState(""), [target, setTarget] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState("");
  const task = preview?.items.find((i: Obj) => i.legacy_id === selected);
  const targets = connections.filter((c: Obj) => ["feishu_app", "feishu_webhook", "http"].includes(c.kind));
  async function inspect() {
    setBusy("preview"); setError(""); setSelected(""); setPreview(null);
    try { setPreview(await request("/workbench/legacy/preview", "POST", { path })); }
    catch (e: any) { setError(e.message); } finally { setBusy(""); }
  }
  return <Modal title="从旧版 Cody 导入任务" wide onClose={busy === "import" ? () => {} : onClose} footer={<><span className="footer-note">只读旧库；导入后保持停用，不执行任务、不发送通知。</span><button disabled={!!busy} onClick={onClose}>取消</button><button className="primary" disabled={!!busy || !task || !!task.problem || !!task.imported_task_id} onClick={async () => { setBusy("import"); setError(""); const ref = (id: string) => { const c = connections.find((v: Obj) => v.id === id); return c ? { id: c.id, revision: c.revision } : null; }; try { const value = await request("/workbench/legacy/import", "POST", { path: preview!.source_path, legacy_id: selected, engine_ref: ref(engine), environment_ref: ref(workspace), target_id: target || null }); await onImported(value.task); } catch (e: any) { setError(e.message); } finally { setBusy(""); } }}>{busy === "import" && <Loader2 size={14} className="spin" />}导入并保持停用</button></>}>
    <p>将旧任务的计划、参数和最近 500 次历史带入当前实例。机器人凭据不复制，通知群在这里重新选择。</p>
    <Field label="旧版自动化数据库路径" hint="填写后台机器上的 automations.sqlite3 路径，不是浏览器所在电脑的路径。"><input value={path} placeholder="~/.local/state/cody-previews/automation/automations/automations.sqlite3" onChange={e => { setPath(e.target.value); setPreview(null); setSelected(""); }} /></Field>
    <button disabled={!!busy || !path.trim()} onClick={inspect}>{busy === "preview" ? <Loader2 size={14} className="spin" /> : <ArrowRight size={14} />}只读预览</button>
    {error && <p className="form-error" role="alert">{error}</p>}
    {preview && <><div className="legacy-task-list">{preview.items.length ? preview.items.map((i: Obj) => <label className={selected === i.legacy_id ? "selected" : ""} key={i.legacy_id}><input type="radio" name="legacy-task" checked={selected === i.legacy_id} disabled={!!i.problem || !!i.imported_task_id} onChange={() => setSelected(i.legacy_id)} /><span><strong>{i.name}</strong><small>{i.trigger ? triggerLabel(i.trigger) : "无法读取计划"} · 原任务{ i.was_enabled ? "仍启用" : "已停用"} · {i.history_count || 0} 次历史</small>{(i.problem || i.imported_task_id) && <small>{i.problem || "已经导入，无需重复操作"}</small>}</span></label>) : <p className="inline-empty">旧库中没有可导入的任务。</p>}</div>
      {task && <section className="configuration-summary"><h3>新平台执行配置</h3>{task.was_enabled && <p className="banner warning">旧任务仍启用。导入不会停用旧任务；启用新计划前，请先在旧平台停用，避免重复通知。</p>}<Field label="运行引擎"><UiSelect value={engine} onChange={e => setEngine(e.target.value)}><option value="">默认 Codex CLI</option>{connections.filter((c: Obj) => c.kind === "engine").map((c: Obj) => <option key={c.id} value={c.id}>{c.name}</option>)}</UiSelect></Field><Field label="工作区"><UiSelect value={workspace} onChange={e => setWorkspace(e.target.value)}><option value="">本机默认工作区</option>{connections.filter((c: Obj) => c.kind === "environment").map((c: Obj) => <option key={c.id} value={c.id}>{c.name}</option>)}</UiSelect></Field><Field label="结果通知"><UiSelect value={target} onChange={e => setTarget(e.target.value)}><option value="">仅保存报告</option>{targets.map((c: Obj) => <option key={c.id} value={c.id}>{destinationLabel(c)}</option>)}</UiSelect></Field>{task.has_notifications && !target && <p className="version-notice">旧任务配置过通知；当前尚未选择新目标，导入后只保存报告。</p>}<p className="muted">{preview.note}</p></section>}
    </>}
  </Modal>;
}
