import { UiSelect } from "./ui";
import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Bell, Bot, Check, Loader2, LogOut, Plus, QrCode, RefreshCw, UserRound, X } from "lucide-react";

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

export function FeishuIdentity({
  request,
  onStatus,
  onBotsChanged,
  compact = false,
}: {
  request: Request;
  onStatus?: (value: Obj) => void;
  onBotsChanged?: () => void;
  compact?: boolean;
}) {
  const [status, setStatus] = useState<Obj | null>(null);
  const [bots, setBots] = useState<Obj[]>([]);
  const [botPanel, setBotPanel] = useState(false);
  const [botName, setBotName] = useState("");
  const [botAppId, setBotAppId] = useState("");
  const [botAppSecret, setBotAppSecret] = useState("");
  const [login, setLogin] = useState<Obj | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [botNotice, setBotNotice] = useState("");
  const [connection, setConnection] = useState<Obj>({ binary: "lark-cli", profile: "" });
  const [exitMode, setExitMode] = useState("");
  const pending = useRef<string | null>(null);
  const mounted = useRef(true);

  async function refresh() {
    setBusy("refresh");
    setError("");
    try {
      const [value, botRes] = await Promise.all([
        request("/notifications/feishu/status?refresh=true"),
        request("/notifications/feishu/bots").catch(() => ({ items: [] })),
      ]);
      if (mounted.current) {
        setStatus(value);
        setBots(botRes.items || []);
        setConnection(value.connection || { binary: "lark-cli", profile: "" });
        onStatus?.(value);
      }
    } catch (e: any) {
      if (mounted.current) setError(e.message);
    } finally {
      if (mounted.current) setBusy("");
    }
  }

  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => {
      mounted.current = false;
      if (pending.current) request("/notifications/feishu/login/" + pending.current, "DELETE").catch(() => {});
    };
  }, []);

  async function cancel() {
    const id = pending.current;
    if (id) await request("/notifications/feishu/login/" + id, "DELETE").catch(() => {});
    pending.current = null;
    setLogin(null);
  }
  async function authorize() {
    setBusy("login");
    setError("");
    try {
      const value = await request("/notifications/feishu/login", "POST", {});
      pending.current = value.id;
      setLogin(value);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }
  async function complete() {
    setBusy("complete");
    setError("");
    try {
      const value = await request("/notifications/feishu/login/" + login?.id + "/complete", "POST", {});
      pending.current = null;
      setLogin(null);
      setStatus(value);
      onStatus?.(value);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }
  async function disconnect() {
    const switchAccount = exitMode === "switch";
    setBusy("logout");
    setError("");
    try {
      const value = await request("/notifications/feishu/logout", "POST", {
        expected_profile: status?.profile,
        expected_user: status?.user.open_id,
      });
      pending.current = null;
      setLogin(null);
      setStatus(value);
      onStatus?.(value);
      setExitMode("");
      if (switchAccount) {
        const session = await request("/notifications/feishu/login", "POST", {});
        pending.current = session.id;
        setLogin(session);
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }
  async function saveConnection() {
    setBusy("connection");
    setError("");
    try {
      const value = await request("/notifications/feishu/connection", "PUT", connection);
      pending.current = null;
      setLogin(null);
      setStatus(value);
      setExitMode("");
      onStatus?.(value);
      const botRes = await request("/notifications/feishu/bots").catch(() => ({ items: [] }));
      setBots(botRes.items || []);
      onBotsChanged?.();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }
  async function addBot(e: React.FormEvent) {
    e.preventDefault();
    setBusy("bot");
    setError("");
    setBotNotice("");
    try {
      const saved = await request("/notifications/feishu/bots", "POST", {
        name: botName.trim(),
        app_id: botAppId.trim(),
        app_secret: botAppSecret.trim(),
      });
      const botRes = await request("/notifications/feishu/bots").catch(() => ({ items: [] }));
      setBots(botRes.items || []);
      setBotName("");
      setBotAppId("");
      setBotAppSecret("");
      setBotNotice(`已校验并保存机器人「${saved.bot_name}」，现在可在下方群选择中直接切换到它。`);
      onBotsChanged?.();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy("");
    }
  }

  return (
    <section className={"feishu-channel " + (compact ? "compact" : "")} aria-label="飞书渠道与身份">
      <div className="feishu-channel-head">
        <div>
          <span className="channel-symbol"><Bell size={23} /></span>
          <div>
            <h2>飞书</h2>
            <p>个人身份用于授权与查询，通知由选定的应用机器人发送。</p>
          </div>
        </div>
        <button type="button" className="text-button" disabled={!!busy} onClick={refresh}>
          <RefreshCw size={15} className={busy === "refresh" ? "spin" : ""} />刷新身份
        </button>
      </div>
      {!status ? (
        <p className="channel-loading"><Loader2 size={17} className="spin" />正在读取飞书身份</p>
      ) : (
        <>
          <div className="channel-identities">
            <div>
              <UserRound size={21} />
              <div>
                <small>飞书登录用户</small>
                <strong>{status.user.name || "尚未登录飞书"}</strong>
                <span className={status.user.verified ? "identity-verified" : "identity-pending"}>
                  {status.user.verified ? "已授权 · 身份校验通过" : "未授权或需要重新登录"}
                </span>
              </div>
              {!login && (
                <button
                  type="button"
                  className={status.user.verified ? "text-button" : undefined}
                  disabled={!!busy || !status.configured}
                  onClick={authorize}
                >
                  <QrCode size={16} />
                  {busy === "login" ? "生成二维码…" : status.user.verified ? "重新授权" : "扫码登录飞书"}
                </button>
              )}
            </div>
            <div>
              <Bot size={23} />
              <div>
                <small>发送机器人（共 {bots.length} 个可用）</small>
                <strong>{status.bot.name || "尚未连接默认机器人"}</strong>
                <span className={status.bot.verified ? "identity-verified" : "identity-pending"}>
                  {status.bot.verified ? "默认应用机器人 · 身份校验通过" : "可添加自建应用机器人或检查 lark-cli"}
                </span>
                {status.app_id && <small className="identity-id">App ID：{status.app_id}</small>}
              </div>
              {!compact && (
                <button
                  type="button"
                  className="text-button"
                  disabled={!!busy}
                  onClick={() => setBotPanel((v) => !v)}
                >
                  <Plus size={15} />
                  {botPanel ? "收起机器人管理" : "切换 / 新增机器人"}
                </button>
              )}
            </div>
          </div>

          {!compact && botPanel && (
            <div className="feishu-bot-manager" role="region" aria-label="飞书机器人管理">
              <div className="feishu-bot-list">
                <strong>已接入的发送机器人</strong>
                {bots.length === 0 ? (
                  <p className="channel-hint">暂无已验证机器人，可在右侧填写任意飞书自建应用的 App ID 与 App Secret 接入。</p>
                ) : (
                  bots.map((b) => (
                    <div className="feishu-bot-item" key={b.id}>
                      <div>
                        <strong>{b.bot_name || b.name}</strong>
                        <small>{b.app_id}</small>
                      </div>
                      <span>{b.source === "lark_cli" ? `CLI (${b.profile || "默认"})` : "自建应用直连"}</span>
                    </div>
                  ))
                )}
              </div>
              <form className="feishu-bot-form" onSubmit={addBot}>
                <strong>新增飞书自建应用机器人</strong>
                <p className="channel-hint">无需切换后台 lark-cli 配置档，可直接添加多个自建应用并在选择群时自由切换。</p>
                <label>
                  机器人备注名称
                  <input value={botName} onChange={(e) => setBotName(e.target.value)} placeholder="例如：运营日报 Bot" />
                </label>
                <label>
                  App ID
                  <input value={botAppId} onChange={(e) => setBotAppId(e.target.value)} placeholder="cli_xxx" required />
                </label>
                <label>
                  App Secret
                  <input type="password" value={botAppSecret} onChange={(e) => setBotAppSecret(e.target.value)} placeholder="应用密钥（加密保存）" required />
                </label>
                <button type="submit" className="primary" disabled={!!busy}>
                  {busy === "bot" ? "正在校验凭据…" : "校验并保存机器人"}
                </button>
              </form>
            </div>
          )}

          {botNotice && <p className="channel-success" role="status"><Check size={16} />{botNotice}</p>}

          {!compact && (
            <div className="feishu-account-actions">
              <small>当前飞书配置档：{status.profile || connection.profile || "默认配置"}</small>
              {status.user.open_id && (
                <>
                  <button type="button" className="text-button" disabled={!!busy || !!login} onClick={() => setExitMode("switch")}>
                    切换账号
                  </button>
                  <button type="button" className="text-button" disabled={!!busy || !!login} onClick={() => setExitMode("logout")}>
                    <LogOut size={15} />退出飞书
                  </button>
                </>
              )}
            </div>
          )}
          {exitMode && (
            <div className="feishu-logout-confirm" role="group" aria-label="退出飞书确认">
              <strong>{exitMode === "switch" ? "退出当前飞书用户并扫码换号" : "退出当前飞书用户"}</strong>
              <p>
                将退出 {status.user.name || "当前用户"}，清除后台机器当前配置档的个人登录，使用同一配置档的其他工具也会受影响。Bot 身份与已有通知群保留；这不会撤销飞书服务端授权。
              </p>
              <div className="channel-actions">
                <button type="button" disabled={!!busy} onClick={() => setExitMode("")}>取消</button>
                <button type="button" disabled={!!busy} onClick={disconnect}>
                  {busy === "logout" ? "正在退出…" : exitMode === "switch" ? "确认退出并扫码" : "确认退出飞书"}
                </button>
              </div>
            </div>
          )}
          {!compact && (
            <details className="channel-advanced">
              <summary>飞书 CLI 路径与配置档</summary>
              <p>在后台机器配置自己的应用后，选择相应配置档。切换配置档会重新读取用户、Bot 和群；已有任务仍保留原通知目标。</p>
              <p className="channel-hint">当前解析到的 CLI：{status.binary_path || "未检测到（请填写 which lark-cli 完整路径）"}</p>
              <div className="feishu-connection-form">
                <label>
                  飞书 CLI 程序路径
                  <input value={connection.binary} onChange={(e) => setConnection({ ...connection, binary: e.target.value })} placeholder="lark-cli" />
                </label>
                <label>
                  飞书配置档（可选）
                  <input value={connection.profile || ""} onChange={(e) => setConnection({ ...connection, profile: e.target.value })} placeholder="默认配置" />
                </label>
                <button type="button" disabled={!!busy || !connection.binary} onClick={saveConnection}>
                  {busy === "connection" ? "正在读取…" : "保存并读取身份"}
                </button>
              </div>
            </details>
          )}
          {!status.configured && !bots.length && (
            <div className="channel-setup">
              <strong>{status.installed ? "先配置自己的飞书应用" : "尚未安装飞书 CLI"}</strong>
              <p>
                可在后台机器运行 <code>lark-cli config init</code> 后刷新，或直接点击上方「切换 / 新增机器人」添加飞书自建应用凭据。
              </p>
            </div>
          )}
          {status.message && <p className="channel-hint">{status.message}</p>}
          {!compact && status.installed && (!status.configured || !status.user.verified) && (
            <details className="channel-advanced">
              <summary>登录了飞书但刷新仍看不到身份？快速排查</summary>
              <p>1. 若刚扫码，需点击二维码旁的「我已扫码，校验登录」完成授权确认，直接刷新网页不会落盘。</p>
              <p>2. 若在后台终端刚运行过 <code>lark-cli auth login</code>，请展开上方「飞书 CLI 路径与配置档」，核对配置档（profile）与程序路径是否与终端 <code>which lark-cli</code> 一致。</p>
              <p>3. 平台仅读取<strong>运行后台服务的机器</strong>上的 <code>lark-cli</code> 登录态，不会读取你打开浏览器电脑上的本地登录。</p>
            </details>
          )}
          {login && (
            <div className="feishu-login" aria-label="飞书扫码授权">
              <img src={login.qr_data_url} alt="飞书登录授权二维码" width="208" height="208" />
              <div>
                <h3>用飞书扫码授权</h3>
                <p>
                  本次申请读取群信息。手机点击确认后，
                  <strong>务必点击下方“我已扫码，校验登录”完成换取，直接刷新页面不会生效。</strong>
                </p>
                <a href={login.verification_url} target="_blank" rel="noreferrer">在浏览器打开授权页面</a>
                <p className="channel-hint">二维码约 {Math.ceil(login.expires_in / 60)} 分钟内有效；过期后请取消并重新生成。</p>
                <div className="channel-actions">
                  <button type="button" className="primary" disabled={!!busy} onClick={complete}>
                    {busy === "complete" ? <Loader2 size={15} className="spin" /> : <Check size={15} />}我已扫码，校验登录
                  </button>
                  <button type="button" disabled={!!busy} onClick={cancel}>取消本次扫码</button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}

export function FeishuDestinationPicker({
  request,
  onCreated,
  status: supplied,
  showIdentity = false,
  botsVersion = 0,
}: {
  request: Request;
  onCreated: (value: Obj) => void;
  status?: Obj | null;
  showIdentity?: boolean;
  botsVersion?: number;
}) {
  const [status, setStatus] = useState<Obj | null>(supplied || null);
  const [bots, setBots] = useState<Obj[]>([]);
  const [botId, setBotId] = useState("lark_cli");
  const [groups, setGroups] = useState<Obj[]>([]);
  const [cursor, setCursor] = useState("");
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (supplied) setStatus(supplied);
  }, [supplied]);

  useEffect(() => {
    request("/notifications/feishu/bots")
      .then((res) => {
        const list = res.items || [];
        setBots(list);
        if (list.length > 0 && !list.some((b: Obj) => b.id === botId)) {
          setBotId(list[0].id);
        }
      })
      .catch(() => {});
  }, [botsVersion]);

  async function load(page = "") {
    setBusy(true);
    setError("");
    setSelected("");
    try {
      const value = await request(
        `/notifications/feishu/groups?identity=bot&bot_id=${encodeURIComponent(botId)}&cursor=${encodeURIComponent(page)}`,
      );
      setGroups(value.items);
      setNext(value.next_cursor);
      setCursor(page);
      setLoaded(true);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    setError("");
    try {
      const value = await request("/notifications/feishu/targets", "POST", {
        chat_id: selected,
        cursor,
        bot_id: botId,
      });
      onCreated(value);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const activeBot = bots.find((b) => b.id === botId);
  const canLoad =
    botId !== "lark_cli"
      ? true
      : status == null || !!status.bot?.verified;

  return (
    <div className="feishu-destination-picker">
      {showIdentity && <FeishuIdentity request={request} compact onStatus={setStatus} />}
      <div className="destination-picker-head">
        <div>
          <h3>选择通知群</h3>
          <p>
            {activeBot
              ? `发送机器人：${activeBot.bot_name || activeBot.name}（${activeBot.app_id}）。`
              : status?.bot.name
                ? `发送机器人：${status.bot.name}。`
                : "选择发送机器人并读取它已加入的群。"}
            只列出该机器人已加入的群。
          </p>
        </div>
        <button type="button" onClick={() => load()} disabled={busy || !canLoad}>
          <RefreshCw size={15} />
          {loaded ? "刷新群列表" : "读取可通知的群"}
        </button>
      </div>
      {bots.length > 0 && (
        <label className="destination-group destination-bot-select">
          选择发送机器人
          <UiSelect
            aria-label="选择发送机器人"
            value={botId}
            onChange={(e) => {
              setBotId(e.target.value);
              setLoaded(false);
              setGroups([]);
              setSelected("");
            }}
          >
            {bots.map((b) => (
              <option key={b.id} value={b.id}>
                {b.bot_name || b.name} · {b.app_id} ({b.source === "lark_cli" ? "CLI" : "自建应用"})
              </option>
            ))}
          </UiSelect>
        </label>
      )}
      {loaded && (
        <>
          {groups.length > 0 ? (
            <>
              <label className="destination-search">
                筛选当前页群名
                <input
                  aria-label="筛选群名"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="输入群名，例如测试群"
                />
              </label>
              <label className="destination-group">
                目标群
                <UiSelect aria-label="目标群" value={selected} onChange={(e) => setSelected(e.target.value)}>
                  <option value="">请选择一个群</option>
                  {groups
                    .filter((g) => g.name.toLowerCase().includes(query.toLowerCase()))
                    .map((g) => (
                      <option key={g.chat_id} value={g.chat_id}>{g.name}</option>
                    ))}
                </UiSelect>
              </label>
              <p className="channel-hint">当前页共 {groups.length} 个群。找不到目标群时，先把所选机器人加入群，再刷新列表。</p>
            </>
          ) : !error && (
            <p className="channel-hint" role="status">当前页暂无可通知的群。把所选机器人加入目标群后，可刷新列表。</p>
          )}
          {(cursor || next || groups.length > 0) && (
            <div className="channel-actions">
              {cursor && <button type="button" onClick={() => load()} disabled={busy}>回到首页</button>}
              {next && <button type="button" onClick={() => load(next)} disabled={busy}>下一页</button>}
              {groups.length > 0 && (
                <button type="button" className="primary" disabled={!selected || busy} onClick={save}>
                  {busy ? <Loader2 size={15} className="spin" /> : <Check size={15} />}使用这个通知群
                </button>
              )}
            </div>
          )}
        </>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}

export function NotificationChannels({
  request,
  connections,
  onCreated,
  onEdit,
  onAdvanced,
  onTest,
}: {
  request: Request;
  connections: Obj[];
  onCreated: (value: Obj) => void;
  onEdit: (value: Obj) => void;
  onAdvanced: (kind: string) => void;
  onTest: (value: Obj) => void;
}) {
  const [status, setStatus] = useState<Obj | null>(null);
  const [botsVersion, setBotsVersion] = useState(0);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const [test, setTest] = useState<Obj | null>(null);
  const targets = connections.filter((c) => ["feishu_app", "feishu_webhook", "http"].includes(c.kind));
  return (
    <div className="notification-channels">
      <FeishuIdentity
        request={request}
        onStatus={setStatus}
        onBotsChanged={() => setBotsVersion((v) => v + 1)}
      />
      <div className="section-title">
        <div>
          <h2>通知到哪里</h2>
          <p>飞书通知以卡片发送，包含任务、状态、报告摘要和运行编号。保存群后，在任务的“结果与通知”中选择它。</p>
        </div>
        <button className="primary" type="button" onClick={() => setAdding(!adding)}>
          {adding ? <X size={16} /> : <ArrowRight size={16} />}
          {adding ? "收起群选择" : "选择飞书通知群"}
        </button>
      </div>
      {adding && (
        <FeishuDestinationPicker
          request={request}
          status={status}
          botsVersion={botsVersion}
          onCreated={(value) => {
            onCreated(value);
            setNotice("已添加：" + destinationLabel(value));
            setAdding(false);
          }}
        />
      )}
      {notice && <p className="channel-success" role="status"><Check size={16} />{notice}</p>}
      <div className="channel-target-list">
        {targets.map((target) => (
          <div className="channel-target" key={target.id}>
            <Bell size={21} />
            <div>
              <strong>{target.config.chat_name || target.name}</strong>
              <p>{destinationLabel(target)}</p>
              <small>
                {target.config.transport === "lark_cli"
                  ? "机器人与目标群已通过 CLI 校验"
                  : target.config.transport === "open_api"
                    ? "自建应用机器人直连 · 目标群已校验"
                    : target.kind === "feishu_webhook"
                      ? "群 Webhook · 目的地由地址所属群决定"
                      : "使用手动配置的目标"}
              </small>
            </div>
            <div className="row-actions">
              <button type="button" onClick={() => setTest(target)}>发送测试通知</button>
              {target.config.transport !== "lark_cli" && (
                <button type="button" onClick={() => onEdit(target)}>编辑</button>
              )}
            </div>
          </div>
        ))}
        {!targets.length && (
          <div className="channel-empty">
            <Bell size={25} />
            <strong>还没有选择通知群</strong>
            <p>先确认上方身份和 Bot，再选择目标群。任务仅保存报告时，不会产生外部通知。</p>
          </div>
        )}
      </div>
      {test && (
        <div className="channel-test-confirm" role="group" aria-label="确认发送测试通知">
          <strong>确认发送一条测试通知</strong>
          <p>{destinationLabel(test)}</p>
          <p>点击发送后会立即向这个目标发出一条测试通知，与任务计划无关。</p>
          <div className="channel-actions">
            <button type="button" onClick={() => setTest(null)}>取消</button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                onTest(test);
                setTest(null);
              }}
            >
              确认发送测试通知
            </button>
          </div>
        </div>
      )}
      <details className="channel-advanced">
        <summary>高级接入：其他应用、固定群 Webhook 或 HTTP</summary>
        <p>需要使用其他 Bot 时可配置应用凭据和群 ID；固定群 Webhook 不需要个人登录，群名需要手动标注。</p>
        <div className="channel-actions">
          <button type="button" onClick={() => onAdvanced("feishu_app")}>接入其他应用机器人</button>
          <button type="button" onClick={() => onAdvanced("feishu_webhook")}>接入群 Webhook</button>
          <button type="button" onClick={() => onAdvanced("http")}>添加 HTTP 目标</button>
        </div>
      </details>
    </div>
  );
}
