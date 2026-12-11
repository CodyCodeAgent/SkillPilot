import React, { useRef, useState } from 'react';
import { Plus, RefreshCw, X, Loader2 } from 'lucide-react';
import { UiCheckbox, Obj } from './ui';
export function WatchPeople({ people, onChange, target, revision, request, label = '从当前群选择关注人' }: any) {
  const [open, setOpen] = useState(false), [items, setItems] = useState<Obj[]>([]), [cursor, setCursor] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [search, setSearch] = useState(''), [limited, setLimited] = useState(false);
  const scope = `${target?.id}@${revision || target?.revision}`, current = useRef(scope); current.current = scope;
  async function load(next = '') {
    const key = scope; setBusy(true); setError('');
    try { const v = await request(`/notifications/feishu/targets/${encodeURIComponent(target.id)}/members?revision=${revision || target.revision}&cursor=${encodeURIComponent(next)}`);
      if (current.current !== key) return;
      setItems(old => [...new Map<string, Obj>([...(next ? old : []), ...v.items.map((p: Obj) => ({ ...p, app_id: v.app_id }))].map((p: Obj) => [p.open_id, p])).values()]); setCursor(v.next_cursor || ''); setLimited(!!v.limited);
    } catch (e: any) { if (current.current === key) setError(e.message); }
    finally { if (current.current === key) setBusy(false); }
  }
  return <div className="watch-people" onKeyDown={e=>{if(e.key==='Enter')e.preventDefault();}}>
    <div className="watch-person-chips">{people.map((p: Obj) => <span className="watch-person-chip" key={p.open_id} title={p.open_id}><i>{p.name.slice(0,1)}</i>{p.name}<button type="button" aria-label={`移除关注人 ${p.name}`} onClick={() => onChange(people.filter((x: Obj) => x.open_id !== p.open_id))}><X size={13}/></button></span>)}<button type="button" className="watch-add-person" disabled={!target || target.kind !== 'feishu_app'} onClick={() => { setOpen(!open); if (!open) load(); }}><Plus size={14}/>{label}</button></div>
    {open && <div className="watch-member-popover"><div className="watch-member-search"><input aria-label="搜索已加载群成员" placeholder="搜索已加载群成员" value={search} onChange={e => setSearch(e.target.value)}/><button type="button" aria-label="刷新群成员" disabled={busy} onClick={() => load()}><RefreshCw size={15}/></button><button type="button" aria-label="收起群成员" onClick={() => setOpen(false)}><X size={15}/></button></div>{error && <p className="form-error" role="alert">{error}</p>}<div className="watch-member-results">{items.filter(p => `${p.name} ${p.open_id}`.toLowerCase().includes(search.toLowerCase())).map(p => <label key={p.open_id}><UiCheckbox checked={people.some((x: Obj) => x.open_id === p.open_id)} disabled={!people.some((x: Obj) => x.open_id === p.open_id) && people.length >= 20} onChange={e => onChange(e.target.checked ? [...people, p] : people.filter((x: Obj) => x.open_id !== p.open_id))}/><span>{p.name}<small>{p.open_id}</small></span></label>)}{!items.length && !busy && !error && <p>当前没有可见成员。</p>}</div>{busy && <p><Loader2 size={14} className="spin"/>读取群成员…</p>}{cursor && <button type="button" disabled={busy} onClick={() => load(cursor)}>加载更多成员</button>}{limited && <p className="watch-amber-text">飞书安全配置限制了可见名单，未加载的成员不能视为不在群内。</p>}<small>仅显示当前 Bot 可读取的群成员；关注人绑定当前应用账号。</small></div>}
  </div>;
}
