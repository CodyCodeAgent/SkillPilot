import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Bell, Bot, Check, Loader2, LogOut, QrCode, RefreshCw, UserRound, X } from "lucide-react";

type Obj = Record<string, any>;
type Request = (path: string, method?: string, body?: any) => Promise<any>;

export function destinationLabel(value?: Obj) {
  if (!value) return "仅保存报告 · 未配置外部通知";
  const c = value.config || {};
  if (value.kind === "feishu_app")
    return `飞书 · ${c.bot_name || "应用机器人"} → ${c.chat_name || value.name}`;
  if (value.kind === "feishu_webhook") return `飞书 · 群自定义机器人 → ${c.chat_name || value.name}`;
  return `HTTP → ${value.name}`;
}

export function FeishuIdentity({ request, onStatus, compact = false }: { request: Request; onStatus?: (value: Obj) => void; compact?: boolean }) {
  const [status, setStatus] = useState<Obj | null>(null);
  const [login, setLogin] = useState<Obj | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [connection, setConnection] = useState<Obj>({ binary: "lark-cli", profile: "" });
  const [exitMode, setExitMode] = useState("");
  const pending = useRef<string | null>(null);
  const mounted = useRef(true);
  async function refresh() {
    setBusy("refresh"); setError("");
    try { const value = await request("/notifications/feishu/status?refresh=true"); if (mounted.current) { setStatus(value); setConnection(value.connection || { binary: "lark-cli", profile: "" }); onStatus?.(value); } }
    catch (e: any) { if (mounted.current) setError(e.message); }
    finally { if (mounted.current) setBusy(""); }
  }
  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => { mounted.current = false; if (pending.current) request("/notifications/feishu/login/" + pending.current, "DELETE").catch(() => {}); };
  }, []);
  async function cancel() {
    const id = pending.current;
    if (id) await request("/notifications/feishu/login/" + id, "DELETE").catch(() => {});
    pending.current = null; setLogin(null);
  }
  async function authorize() {
    setBusy("login"); setError("");
    try { const value = await request("/notifications/feishu/login", "POST", {}); pending.current = value.id; setLogin(value); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(""); }
  }
  async function complete() {
    setBusy("complete"); setError("");
    try {
      const value = await request("/notifications/feishu/login/" + login?.id + "/complete", "POST", {});
      pending.current = null; setLogin(null); setStatus(value); onStatus?.(value);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(""); }
  }
  async function disconnect() {
    const switchAccount = exitMode === "switch";
    setBusy("logout"); setError("");
    try {
      const value = await request("/notifications/feishu/logout", "POST", { expected_profile: status?.profile, expected_user: status?.user.open_id });
      pending.current = null; setLogin(null); setStatus(value); onStatus?.(value); setExitMode("");
      if (switchAccount) {
        const session = await request("/notifications/feishu/login", "POST", {});
        pending.current = session.id; setLogin(session);
      }
    } catch (e: any) { setError(e.message); }
    finally { setBusy(""); }
  }
  async function saveConnection() {
    setBusy("connection"); setError("");
    try {
      const value = await request("/notifications/feishu/connection", "PUT", connection);
      pending.current = null; setLogin(null); setStatus(value); setExitMode(""); onStatus?.(value);
    } catch (e: any) { setError(e.message); }
    finally { setBusy(""); }
  }
  return (
    <section className={"feishu-channel " + (compact ? "compact" : "")} aria-label="飞书渠道与身份">
      <div className="feishu-channel-head"><div><span className="channel-symbol"><Bell size={23} /></span><div><h2>飞书</h2><p>个人身份用于授权与查询，通知由应用机器人发送。</p></div></div><button type="button" className="text-button" disabled={!!busy} onClick={refresh}><RefreshCw size={15} className={busy === "refresh" ? "spin" : ""} />刷新身份</button></div>
      {!status ? <p className="channel-loading"><Loader2 size={17} className="spin" />正在读取飞书身份</p> : <>
        <div className="channel-identities">
          <div><UserRound size={21} /><div><small>飞书登录用户</small><strong>{status.user.name || "尚未登录飞书"}</strong><span className={status.user.verified ? "identity-verified" : "identity-pending"}>{status.user.verified ? "已授权 · 身份校验通过" : "未授权或需要重新登录"}</span></div>{!login && <button type="button" className={status.user.verified ? "text-button" : undefined} disabled={!!busy || !status.configured} onClick={authorize}><QrCode size={16} />{busy === "login" ? "生成二维码…" : status.user.verified ? "重新授权" : "扫码登录飞书"}</button>}</div>
          <div><Bot size={23} /><div><small>发送机器人</small><strong>{status.bot.name || "尚未连接机器人"}</strong><span className={status.bot.verified ? "identity-verified" : "identity-pending"}>{status.bot.verified ? "应用机器人 · 身份校验通过" : "需要配置应用或检查权限"}</span>{status.app_id && <small className="identity-id">App ID：{status.app_id}</small>}</div></div>
        </div>
        {!compact && <div className="feishu-account-actions"><small>当前飞书配置档：{status.profile || connection.profile || "默认配置"}</small>{status.user.open_id && <><button type="button" className="text-button" disabled={!!busy || !!login} onClick={() => setExitMode("switch")}>切换账号</button><button type="button" className="text-button" disabled={!!busy || !!login} onClick={() => setExitMode("logout")}><LogOut size={15} />退出飞书</button></>}</div>}
        {exitMode && <div className="feishu-logout-confirm" role="group" aria-label="退出飞书确认"><strong>{exitMode === "switch" ? "退出当前飞书用户并扫码换号" : "退出当前飞书用户"}</strong><p>将退出 {status.user.name || "当前用户"}，清除后台机器当前配置档的个人登录，使用同一配置档的其他工具也会受影响。Bot 身份与已有通知群保留；这不会撤销飞书服务端授权。</p><div className="channel-actions"><button type="button" disabled={!!busy} onClick={() => setExitMode("")}>取消</button><button type="button" disabled={!!busy} onClick={disconnect}>{busy === "logout" ? "正在退出…" : exitMode === "switch" ? "确认退出并扫码" : "确认退出飞书"}</button></div></div>}
        {!compact && <details className="channel-advanced"><summary>飞书 CLI 路径与配置档</summary><p>在后台机器配置自己的应用后，选择相应配置档。切换配置档会重新读取用户、Bot 和群；已有任务仍保留原通知目标。</p><p className="channel-hint">当前解析到的 CLI：{status.binary_path || "未检测到（请填写 which lark-cli 完整路径）"}</p><div className="feishu-connection-form"><label>飞书 CLI 程序路径<input value={connection.binary} onChange={(e) => setConnection({ ...connection, binary: e.target.value })} placeholder="lark-cli" /></label><label>飞书配置档（可选）<input value={connection.profile || ""} onChange={(e) => setConnection({ ...connection, profile: e.target.value })} placeholder="默认配置" /></label><button type="button" disabled={!!busy || !connection.binary} onClick={saveConnection}>{busy === "connection" ? "正在读取…" : "保存并读取身份"}</button></div></details>}
        {!status.configured && <div className="channel-setup"><strong>{status.installed ? "先配置自己的飞书应用" : "尚未安装飞书 CLI"}</strong><p>在后端所在机器安装 lark-cli，并运行 <code>lark-cli config init</code> 配置应用后刷新。也可以使用下方高级接入配置应用凭据或群 Webhook。</p></div>}
        {status.message && <p className="channel-hint">{status.message}</p>}
        {!compact && status.installed && (!status.configured || !status.user.verified) && (
          <details className="channel-advanced">
            <summary>登录了飞书但刷新仍看不到身份？快速排查</summary>
            <p>1. 若刚扫码，需点击二维码旁的「我已扫码，校验登录」完成授权确认，直接刷新网页不会落盘。</p>
            <p>2. 若在后台终端刚运行过 <code>lark-cli auth login</code>，请展开上方「飞书 CLI 路径与配置档」，核对配置档（profile）与程序路径是否与终端 <code>which lark-cli</code> 一致。</p>
            <p>3. 平台仅读取<strong>运行后台服务的机器</strong>上的 <code>lark-cli</code> 登录态，不会读取你打开浏览器电脑上的本地登录。</p>
          </details>
        )}
        {login && <div className="feishu-login" aria-label="飞书扫码授权"><img src={login.qr_data_url} alt="飞书登录授权二维码" width="208" height="208" /><div><h3>用飞书扫码授权</h3><p>本次申请读取群信息。手机点击确认后，<strong>务必点击下方“我已扫码，校验登录”完成换取，直接刷新页面不会生效。</strong></p><a href={login.verification_url} target="_blank" rel="noreferrer">在浏览器打开授权页面</a><p className="channel-hint">二维码约 {Math.ceil(login.expires_in / 60)} 分钟内有效；过期后请取消并重新生成。</p><div className="channel-actions"><button type="button" className="primary" disabled={!!busy} onClick={complete}>{busy === "complete" ? <Loader2 size={15} className="spin" /> : <Check size={15} />}我已扫码，校验登录</button><button type="button" disabled={!!busy} onClick={cancel}>取消本次扫码</button></div></div></div>}
      </>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}

export function FeishuDestinationPicker({ request, onCreated, status: supplied, showIdentity = false }: { request: Request; onCreated: (value: Obj) => void; status?: Obj | null; showIdentity?: boolean }) {
  const [status, setStatus] = useState<Obj | null>(supplied || null);
  const [groups, setGroups] = useState<Obj[]>([]);
  const [cursor, setCursor] = useState("");
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { if (supplied) setStatus(supplied); }, [supplied]);
  async function load(page = "") {
    setBusy(true); setError(""); setSelected("");
    try { const value = await request("/notifications/feishu/groups?identity=bot&cursor=" + encodeURIComponent(page)); setGroups(value.items); setNext(value.next_cursor); setCursor(page); setLoaded(true); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setError("");
    try { const value = await request("/notifications/feishu/targets", "POST", { chat_id: selected, cursor }); onCreated(value); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }
  return <div className="feishu-destination-picker">
    {showIdentity && <FeishuIdentity request={request} compact onStatus={setStatus} />}
    <div className="destination-picker-head"><div><h3>选择通知群</h3><p>{status?.bot.name ? `发送机器人：${status.bot.name}。` : "使用当前飞书应用机器人。"}只列出机器人已加入的群。</p></div><button type="button" onClick={() => load()} disabled={busy || (status != null && !status.bot.verified)}><RefreshCw size={15} />{loaded ? "刷新群列表" : "读取可通知的群"}</button></div>
    {loaded && <><label className="destination-search">筛选当前页群名<input aria-label="筛选群名" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="输入群名，例如测试群" /></label><label className="destination-group">目标群<select aria-label="目标群" value={selected} onChange={(e) => setSelected(e.target.value)}><option value="">请选择一个群</option>{groups.filter((g) => g.name.toLowerCase().includes(query.toLowerCase())).map((g) => <option key={g.chat_id} value={g.chat_id}>{g.name}</option>)}</select></label><p className="channel-hint">当前页共 {groups.length} 个群。找不到目标群时，先把机器人加入群，再刷新列表。</p><div className="channel-actions">{cursor && <button type="button" onClick={() => load()} disabled={busy}>回到首页</button>}{next && <button type="button" onClick={() => load(next)} disabled={busy}>下一页</button>}<button type="button" className="primary" disabled={!selected || busy} onClick={save}>{busy ? <Loader2 size={15} className="spin" /> : <Check size={15} />}使用这个通知群</button></div></>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}

export function NotificationChannels({ request, connections, onCreated, onEdit, onAdvanced, onTest }: { request: Request; connections: Obj[]; onCreated: (value: Obj) => void; onEdit: (value: Obj) => void; onAdvanced: (kind: string) => void; onTest: (value: Obj) => void }) {
  const [status, setStatus] = useState<Obj | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const [test, setTest] = useState<Obj | null>(null);
  const targets = connections.filter((c) => ["feishu_app", "feishu_webhook", "http"].includes(c.kind));
  return <div className="notification-channels">
    <FeishuIdentity request={request} onStatus={setStatus} />
    <div className="section-title"><div><h2>通知到哪里</h2><p>飞书通知以卡片发送，包含任务、状态、报告摘要和运行编号。保存群后，在任务的“结果与通知”中选择它。</p></div><button className="primary" type="button" onClick={() => setAdding(!adding)}>{adding ? <X size={16} /> : <ArrowRight size={16} />}{adding ? "收起群选择" : "选择飞书通知群"}</button></div>
    {adding && <FeishuDestinationPicker request={request} status={status} onCreated={(value) => { onCreated(value); setNotice("已添加：" + destinationLabel(value)); setAdding(false); }} />}
    {notice && <p className="channel-success" role="status"><Check size={16} />{notice}</p>}
    <div className="channel-target-list">{targets.map((target) => <div className="channel-target" key={target.id}><Bell size={21} /><div><strong>{target.config.chat_name || target.name}</strong><p>{destinationLabel(target)}</p><small>{target.config.transport === "lark_cli" ? "机器人与目标群已通过查询确认" : target.kind === "feishu_webhook" ? "群 Webhook · 目的地由地址所属群决定" : "使用手动配置的目标"}</small></div><div className="row-actions"><button type="button" onClick={() => setTest(target)}>发送测试通知</button>{target.config.transport !== "lark_cli" && <button type="button" onClick={() => onEdit(target)}>编辑</button>}</div></div>)}{!targets.length && <div className="channel-empty"><Bell size={25} /><strong>还没有选择通知群</strong><p>先确认上方身份和 Bot，再选择目标群。任务仅保存报告时，不会产生外部通知。</p></div>}</div>
    {test && <div className="channel-test-confirm" role="group" aria-label="确认发送测试通知"><strong>确认发送一条测试通知</strong><p>{destinationLabel(test)}</p><p>点击发送后会立即向这个目标发出一条测试通知，与任务计划无关。</p><div className="channel-actions"><button type="button" onClick={() => setTest(null)}>取消</button><button type="button" className="primary" onClick={() => { onTest(test); setTest(null); }}>确认发送测试通知</button></div></div>}
    <details className="channel-advanced"><summary>高级接入：其他应用、固定群 Webhook 或 HTTP</summary><p>需要使用其他 Bot 时可配置应用凭据和群 ID；固定群 Webhook 不需要个人登录，群名需要手动标注。</p><div className="channel-actions"><button type="button" onClick={() => onAdvanced("feishu_app")}>接入其他应用机器人</button><button type="button" onClick={() => onAdvanced("feishu_webhook")}>接入群 Webhook</button><button type="button" onClick={() => onAdvanced("http")}>添加 HTTP 目标</button></div></details>
  </div>;
}
