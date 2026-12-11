import { UiSelect } from "./ui";
import React, { useEffect, useState } from "react";
import { Check, Loader2, Plus, RefreshCw, Terminal } from "lucide-react";

type Obj = Record<string, any>;
type Request = (path: string, method?: string, body?: any) => Promise<any>;
export const engineNames: Obj = { codex: "Codex CLI", gemini: "Gemini CLI", trae: "Trae CLI 2.0", custom: "自定义 Agent" };
const binaries: Obj = { codex: "codex", gemini: "gemini", trae: "traecli", custom: "/path/to/agent-wrapper" };

export function EngineDiscovery({ request, onAdd }: { request: Request; onAdd: (value: Obj) => void }) {
  const [items, setItems] = useState<Obj[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    setBusy(true); setError("");
    try { setItems((await request("/runtimes")).items); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }
  useEffect(() => { refresh(); }, []);
  return <section className="engine-discovery" aria-label="运行引擎检测">
    <div className="section-title"><div><h2>运行引擎</h2><p>调用后台机器上的 Agent。选择已有登录的 CLI，或在下方配置 API Key 模型。</p></div><button type="button" disabled={busy} onClick={refresh}><RefreshCw size={16} className={busy ? "spin" : ""} />重新检测</button></div>
    <div className="engine-first-use"><strong>首次使用</strong><span>选择引擎与登录环境</span><span>→ 设置工作区</span><span>→ 选择 Skill 并预览任务</span></div>
    {busy && !items.length && <p role="status"><Loader2 size={16} className="spin" />正在检测 CLI 路径与非交互接口…</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="connection-list">{items.map((value) => <div className="connection-row" key={value.backend}>
      <span className="connection-icon"><Terminal size={22} /></span><div><strong>{value.name} <span className={"engine-status " + (value.compatible && value.logged_in === true ? "available" : "")}>{value.installed ? value.compatible ? value.logged_in === true ? "已检测到登录" : value.logged_in === false ? "需要登录" : "接口可用 · 登录待验证" : "接口不兼容" : "未找到程序"}</span></strong><p>{value.binary || `从后台 PATH 查找 ${binaries[value.backend]}`}{value.version ? ` · ${value.version}` : ""}</p><small>{value.message}</small></div>
      <button type="button" onClick={() => onAdd({ kind: "engine", config: { backend: value.backend, binary: value.binary || "" } })}><Plus size={15} />{value.installed ? "配置此引擎" : "指定路径"}</button>
    </div>)}</div>
    <p className="channel-hint">检测不调用模型，不消耗模型额度。程序已找到不代表登录、额度或任务执行已通过；请保存后预览任务验证。</p>
  </section>;
}

export function EngineFields({ config: c, onChange, request }: { config: Obj; onChange: (c: Obj) => void; request: Request }) {
  const backend = c.backend || "codex";
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState<Obj | null>(null);
  const [error, setError] = useState("");
  function set(key: string, value: any) { onChange({ ...c, [key]: value }); setChecked(null); setError(""); }
  return <div className="engine-fields">
    <label>Agent 类型<UiSelect value={backend} onChange={(e) => { onChange({ backend: e.target.value }); setChecked(null); setError(""); }}>{Object.entries(engineNames).map(([key, name]) => <option key={key} value={key}>{String(name)}</option>)}</UiSelect></label>
    <label>程序路径<input value={c.binary ?? c.codex_binary ?? ""} placeholder={binaries[backend]} required={backend === "custom"} onChange={(e) => set("binary", e.target.value)} /><small>填写后台机器上的可执行文件路径；留空从 PATH 查找。不要填写命令参数。</small></label>
    {backend !== "custom" && <label>配置目录（可选）<input value={c.config_home ?? c.codex_home ?? ""} placeholder={backend === "gemini" ? "/home/me（目录内应有 .gemini）" : backend === "trae" ? "~/.trae" : "~/.codex"} onChange={(e) => set("config_home", e.target.value)} /><small>{backend === "gemini" ? "对应 GEMINI_CLI_HOME，CLI 在该目录内读取 .gemini；不填写 Token。" : `对应 ${backend === "trae" ? "TRAE_HOME" : "CODEX_HOME"}；留空复用服务账号的 CLI 登录与配置。`}</small></label>}
    {["codex", "trae"].includes(backend) && <label>Profile（可选）<input value={c.profile ?? c.codex_profile ?? ""} onChange={(e) => set("profile", e.target.value)} /><small>使用该 CLI 已配置的命名 Profile。</small></label>}
    {backend === "trae" && <p className="callout">适配 Trae CLI 2.0 的 traecli exec。Trae IDE 启动器和开源 trae-agent 的 trae-cli run 使用不同接口，请使用自定义协议包装程序接入。</p>}
    {backend === "custom" && <p className="callout">程序从标准输入接收任务 JSON，并向标准输出返回 skill_result 与 execution。适合已有 Agent 的包装程序；普通交互式 CLI 不能仅填路径就接入。协议示例见“系统说明”。权限由包装程序自行落实。</p>}
    <div className="engine-check"><button type="button" disabled={busy} onClick={async () => { setBusy(true); setError(""); try { setChecked(await request("/runtimes/check", "POST", { name: "引擎检查", kind: "engine", config: c })); } catch (e: any) { setError(e.message); } finally { setBusy(false); } }}>{busy ? <Loader2 size={15} className="spin" /> : <Check size={15} />}检查路径与接口</button>{checked && <span role="status">{checked.message}</span>}</div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
