import React, { useEffect, useRef, useState } from 'react';
import { AtSign, Bell, Check, Info, Loader2, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { UiBadge, UiSelect, UiCheckbox, UiSwitch, Obj } from './ui';
import { WatchPeople } from './WatchPeople';
const WatchRuleModal = React.lazy(() => import('./WatchRuleModal').then(module => ({ default: module.WatchRuleModal })));
import { explainRule, watchDate, watchIssue, watchKinds, watchReminderLabel } from './watch';

const runLabels: Obj = {completed:'已完成',failed:'失败',cancelled:'已取消',interrupted:'已中断'};
const verdicts: Obj = { triggered: '触发', not_triggered: '未触发', uncertain: '无法判断' };
export function WatchVerdicts({ evaluation, compact = false }: any) {
  return <div className={'watch-verdicts ' + (compact ? 'compact' : '')}>{evaluation.rules.map((r: Obj) => <article key={r.id} className={'watch-verdict-card ' + r.verdict}>
    <div className="watch-verdict-heading"><strong>{r.name}</strong><span className={'watch-status '+r.verdict}>{r.enabled === false ? '已停用' : verdicts[r.verdict] || '无法判断'}</span></div>
    <p>{r.reason}</p>{r.evidence?.length > 0 && <details><summary>查看判断依据{evaluation.baseline_run_id ? '与基线对比' : ''}</summary>{r.evidence.map((e: any, i: number) => <p key={i}>{typeof e === 'string' ? e : <><code>{e.path || '结果文本'}</code>{e.op && <span> · {e.op}</span>} · 实际 {JSON.stringify(e.observed)}{e.baseline !== undefined && <span> · 基线 {JSON.stringify(e.baseline)}</span>}{e.reason && <span> · {e.reason}</span>}</>}</p>)}</details>}
    {!compact && <p><b>提醒对象：</b>{r.resolved_watchers?.map((p: Obj)=>p.name).join('、') || '未配置'}{r.watcher_mode === 'inherit' ? '（继承任务默认关注人）' : '（此规则单独指定）'}</p>}
    {r.cooldown_skipped_keys?.length > 0 && <p className="watch-amber-text">冷却中，跳过 {r.cooldown_skipped_keys.length} 个提醒事项。</p>}{r.cooldown_note && <small>{r.cooldown_note}</small>}
  </article>)}</div>;
}

export function WatchRulesPanel({ value, onChange, scopeInvalid, onScopeValidity, target, revision, definition, taskId, skillName, connections, request, initialRules, previewSeed, templateSupported = true }: any) {
  const [sources, setSources] = useState<Obj[]>([]), [paths, setPaths] = useState<Obj[]>([]), [eventTypes, setEventTypes] = useState<string[]>([]), [source, setSource] = useState('');
  const [preview, setPreview] = useState<Obj | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(false), [sourceError,setSourceError] = useState(''), [sourcesLoading,setSourcesLoading] = useState(false);
  const [semantic,setSemantic] = useState(false), [editing,setEditing] = useState<Obj | null | undefined>(undefined), [advanced,setAdvanced] = useState(false), [checking,setChecking] = useState(false), [bindingError,setBindingError] = useState('');
  const fingerprint = JSON.stringify({value,source,scope: `${target?.id}@${revision}`,skillName,taskId}), current = useRef(fingerprint); current.current = fingerprint;
  const generation = useRef(0), [previewSemantic,setPreviewSemantic] = useState(false);
  const savedHashes = useRef(new Map((initialRules || []).map((r:Obj)=>[r.id,JSON.stringify(r)])));
  function set(key:string,next:any) { onChange({...value,[key]:next});setError(''); }
  async function loadSources(signal?:AbortSignal) {
    setSourcesLoading(true);setSourceError('');
    try {const data=await request(`/notifications/watch/sources?skill_name=${encodeURIComponent(skillName)}${taskId ? '&automation_id='+encodeURIComponent(taskId) : ''}`,'GET',undefined,{},signal);
      if(signal?.aborted)return;
      setSources(data.runs);setPaths(data.paths);setEventTypes(data.event_types);setSource(old=>data.runs.some((r:Obj)=>r.id===old) ? old : data.runs.some((r:Obj)=>r.id===previewSeed) ? previewSeed : data.runs[0]?.id||'');
    } catch(e:any){if(!signal?.aborted)setSourceError(e.message);} finally{if(!signal?.aborted)setSourcesLoading(false);}
  }
  useEffect(()=>{const controller=new AbortController();loadSources(controller.signal);return()=>controller.abort();},[skillName,taskId]);
  const supported=target?.kind==='feishu_app' && templateSupported;
  const sourceInfo=sources.find(r=>r.id===source);
  async function simulate(runSemantic=false,signal?:AbortSignal){const problem=watchIssue(value);if(problem){setError(problem);return;}if(scopeInvalid){setError('请先解决旧关注人的群绑定风险');return;}
    setBusy(true);setPreview(null);setError('');const key=fingerprint, ticket=++generation.current;
    try{const evaluation=await request('/notifications/watch/preview','POST',{...value,action_id:definition.actions.find((a:Obj)=>a.target_id===target?.id)?.id||'notify',run_id:source,skill_name:skillName,automation_id:taskId||null,run_semantic:runSemantic,engine_ref:definition.engine_ref,model_ref:definition.model_ref},{},signal);if(!signal?.aborted&&current.current===key&&ticket===generation.current){setPreview(evaluation);setPreviewSemantic(runSemantic);}}
    catch(e:any){if(!signal?.aborted&&current.current===key&&ticket===generation.current)setError(e.message);}finally{if(ticket===generation.current)setBusy(false);}
  }
  useEffect(()=>{
    setPreview(null);setError('');const controller=new AbortController();
    const timer=setTimeout(()=>{if(source&&supported&&!scopeInvalid)simulate(false,controller.signal);},250);
    return()=>{clearTimeout(timer);controller.abort();};
  },[fingerprint,supported,scopeInvalid]);
  const overrides=value.watch_rules.filter((rule:Obj)=>rule.watcher_mode==='override'&&rule.watchers?.length);
  const overridePeople=new Set(overrides.flatMap((rule:Obj)=>rule.watchers.map((person:Obj)=>person.open_id))).size;
  async function revalidate(){setChecking(true);setBindingError('');
    try {let cursor='',page=0,appid='',limited=false;const members=new Map<string,Obj>();
      do{const data=await request(`/notifications/feishu/targets/${encodeURIComponent(target.id)}/members?revision=${revision||target.revision}&cursor=${encodeURIComponent(cursor)}`);appid=data.app_id;for(const p of data.items)members.set(p.open_id,{...p,app_id:appid});cursor=data.next_cursor||'';limited=limited||data.limited;page++;}while(cursor&&page<20);
      const selected=[...value.watchers,...value.watch_rules.flatMap((r:Obj)=>r.watchers||[])];
      if(selected.some((p:Obj)=>!members.has(p.open_id))){setBindingError(limited||cursor ? '名单不完整，无法完成校验；请清空旧关注人并从当前群重新选择。' : '部分旧关注人不在当前群可见名单中：'+selected.filter((p:Obj)=>!members.has(p.open_id)).map((p:Obj)=>p.name).join('、')+'。请清空后重新选择。');return;}
      onChange({...value,watchers:value.watchers.map((p:Obj)=>members.get(p.open_id)),watch_rules:value.watch_rules.map((r:Obj)=>({...r,watchers:(r.watchers||[]).map((p:Obj)=>members.get(p.open_id))}))});onScopeValidity(true);
    }catch(e:any){setBindingError(e.message);}finally{setChecking(false);}
  }
  function clearOld(){onChange({...value,watchers:[],watch_rules:value.watch_rules.map((r:Obj)=>({...r,watchers:[]}))});setBindingError('');onScopeValidity(true);}
  return <div className="watch-layout" data-watch-panel>
    <div className="watch-config-column">
      <section className="watch-surface watch-destination" aria-label="通知渠道摘要"><dl>
        <div><dt>发送机器人</dt><dd>{target?.config.bot_name || target?.name || '尚未配置'}</dd></div>
        <div><dt>目标飞书群</dt><dd>{target?.config.chat_name || target?.name || '请在通知渠道页签选择'}</dd></div>
        <div><dt>卡片呈现模式</dt><dd>{definition.actions.find((a: Obj) => a.target_id)?.card_mode === 'template' ? 'CardKit 官方模板' : '原生交互卡片'}{supported && ' · 支持顶部 @'}</dd></div>
      </dl></section>
      {!supported && <div className="watch-warning" role="alert">关注规则首期支持飞书应用群。官方模板需声明 mention_var；Webhook/HTTP 暂不支持。请返回「通知渠道与卡片样式」调整。{value.watch_rules.length>0&&<button type="button" onClick={()=>onChange({...value,watch_rules:[],watchers:[]})}>移除当前关注配置</button>}</div>}
      <section className="watch-surface"><div className="watch-section-heading"><h3>默认关注人</h3><small>命中时在原群卡片顶部 @，单条规则可覆盖</small></div>
        {scopeInvalid && <div className="watch-warning" role="alert"><strong>发送 Bot 或目标群已变更，旧关注人绑定可能失效</strong><p>不同应用的 open_id 不互通；完成校验或清空旧名单前不能保存。</p>{bindingError&&<p className="watch-binding-error" role="status">{bindingError}</p>}<div><button type="button" disabled={checking||!supported} onClick={revalidate}>{checking&&<Loader2 size={13} className="spin"/>}从新目标群重新校验</button><button type="button" onClick={clearOld}>清空旧关注人</button></div></div>}
        {bindingError&&!scopeInvalid&&<p className="watch-error" role="alert">{bindingError}</p>}
        <WatchPeople key={`${target?.id}@${revision}`} people={value.watchers} onChange={(people:Obj[])=>set('watchers',people)} target={target} revision={revision} request={request}/>
        {!value.watchers.length&&overrides.length>0&&<p className="watch-default-summary" role="status">未设默认关注人；当前有 {overrides.length} 条规则已单独指定共 {overridePeople} 位关注人。</p>}
      </section>
      <section className="watch-surface"><div className="watch-section-heading"><h3>通知方式</h3><small>不改变原群发卡渠道</small></div><div className="watch-mode-options">{[['always_mention_on_hit','常规发卡片 + 命中时 @','每次运行均发卡片；命中关注规则时，在卡片顶部 @ 关注人。','默认推荐'],['only_on_hit','仅命中时发卡片并 @','没有最终提醒或全部冷却跳过时不发群消息，仅保留运行快照。','静默模式']].map(([id,name,description,badge])=><label key={id} className={value.delivery_mode===id?'selected':''}><input type="radio" name="watch-delivery-mode" value={id} checked={value.delivery_mode===id} onChange={()=>set('delivery_mode',id)}/><div><strong>{name}</strong><span className="watch-mini-tag">{badge}</span><p>{description}</p></div></label>)}</div></section>
      <section className="watch-surface watch-rule-list"><div className="watch-section-heading"><h3>关注规则 ({value.watch_rules.length})</h3><button type="button" className="primary" disabled={!supported||value.watch_rules.length>=12} onClick={()=>setEditing(null)}><Plus size={14}/>新建关注规则</button></div><small className="watch-supported-types">支持自然语言 · 字段与变化 · Skill 事件 · 运行异常</small>
        {!value.watch_rules.length&&<div className="watch-empty"><Bell size={23}/><p>添加值得关注的场景，先预演，再保存生效。</p></div>}
        {!!value.watch_rules.length && <table className="watch-rules-table" aria-label="关注规则">
          <thead><tr><th scope="col">启用</th><th scope="col">规则名称与白话说明</th><th scope="col">执行逻辑与冷却</th><th scope="col">操作</th></tr></thead>
          <tbody>{value.watch_rules.map((rule: Obj) => {
            const saved = savedHashes.current.get(rule.id) === JSON.stringify(rule);
            const names = rule.watcher_mode === 'inherit' ? value.watchers : rule.watchers;
            return <tr key={rule.id} className="watch-rule-card">
              <td><UiSwitch checked={rule.enabled} label={`关注规则 ${rule.name} ${rule.enabled ? '停用' : '启用'}`}
                onChange={enabled => set('watch_rules', value.watch_rules.map((item: Obj) => item.id === rule.id ? { ...item, enabled } : item))} /></td>
              <td><div className="watch-rule-label"><strong>{rule.name}</strong><UiBadge>{watchKinds[rule.kind]}</UiBadge>
                <UiBadge tone={saved ? 'success' : 'attention'}>{saved ? '已保存' : '草案未保存'}</UiBadge></div>
                {rule.nl_prompt && <small>“{rule.nl_prompt}”</small>}</td>
              <td><span>{rule.explanation || explainRule(rule)}</span>
                <small>{rule.watcher_mode === 'inherit' && '继承：'}{names?.map((person: Obj) => person.name).join('、') || '尚未选择'} · 冷却 <span className="ui-mono">{rule.cooldown_minutes}</span> 分钟</small></td>
              <td><div className="watch-rule-actions"><button type="button" onClick={() => setEditing(rule)}>编辑</button>
                <button type="button" aria-label={`删除关注规则 ${rule.name}`}
                  onClick={() => set('watch_rules', value.watch_rules.filter((item: Obj) => item.id !== rule.id))}>删除</button></div></td>
            </tr>;
          })}</tbody>
        </table>}
      </section>
      <section className="watch-surface watch-policy"><button type="button" className="watch-section-toggle" aria-expanded={advanced} onClick={()=>setAdvanced(!advanced)}>{advanced?'▾':'▸'} 高级提醒策略</button><span>信息不足时{value.watch_policy.on_uncertain==='record_only'?'仅记录标黄，不误 @':'提醒关注人并标黄'} · 默认冷却 {value.watch_policy.default_cooldown_minutes} 分钟</span>{advanced&&<div className="watch-policy-fields"><label>无法判断时<UiSelect aria-label="无法判断处理策略" value={value.watch_policy.on_uncertain} onChange={e=>set('watch_policy',{...value.watch_policy,on_uncertain:e.target.value})}><option value="record_only">仅记录并标黄提示（默认）</option><option value="mention_watchers">仍提醒关注人，并标明无法判断</option></UiSelect></label><label>新规则默认冷却（分钟）<input aria-label="默认冷却分钟" type="number" min={0} max={10080} value={value.watch_policy.default_cooldown_minutes} onChange={e=>set('watch_policy',{...value.watch_policy,default_cooldown_minutes:Number(e.target.value)})}/></label></div>}</section>
    </div>
    <aside className="watch-preview-column watch-surface"><div className="watch-section-heading"><h3>历史结果预演</h3><span className="watch-mini-tag">不重跑业务任务 · 不发消息</span></div><div className="watch-preview-source"><UiSelect aria-label="关注预演历史运行" title={sources.find(r=>r.id===source)?.task_name || "历史运行"} value={source} onChange={e=>setSource(e.target.value)}><option value="">{sourcesLoading?'正在读取历史':'暂无可用历史结果'}</option>{sources.map(r=><option key={r.id} value={r.id}>{watchDate(r.created_at)} · {r.mode==='execute'?'运行':'旧版预览'} · {runLabels[r.status]||r.status} · {r.task_name}</option>)}</UiSelect><button type="button" className="primary" disabled={!source||busy||!supported||scopeInvalid} onClick={()=>simulate(semantic)}>{busy?<Loader2 size={14} className="spin"/>:null}运行预演</button></div>
      {!taskId&&<p className="watch-source-note">当前任务尚未保存；此处使用同一 Skill 的历史样例，基线属于样例原任务。</p>}
      {taskId&&!sourcesLoading&&!sources.length&&!sourceError&&<p className="watch-source-note">此任务尚无运行记录，暂不能历史预演。任务运行后会出现在这里，不会沿用其他任务的基线。</p>}
      {sourceInfo&&<div className="watch-source-context"><strong>来源任务：{sourceInfo.task_name}</strong>{sourceInfo.result_title&&<p>{sourceInfo.result_title}</p>}{sourceInfo.result_excerpt&&<small>{sourceInfo.result_excerpt}</small>}</div>}
      {sourceInfo&&<p className="watch-source-note">当前结果 #{sourceInfo.id.slice(-8)} · 对比基线 {sourceInfo.baseline_run_id?<code title={sourceInfo.baseline_run_id}>#{sourceInfo.baseline_run_id.slice(-8)}</code>:'尚无此前正式结果'}</p>}
      {value.watch_rules.some((r:Obj)=>r.enabled&&r.kind==='semantic')&&<label className="watch-semantic-option"><UiCheckbox checked={semantic} onChange={e=>setSemantic(e.target.checked)}/>预演时使用语义模型（限时 25 秒）</label>}
      {sourceError&&<p className="watch-error" role="alert">{sourceError}<button type="button" onClick={()=>loadSources()}>重新读取</button></p>}{error&&<p className="watch-error" role="alert">{error}</p>}
      {preview?<><div className="watch-preview-summary" role="status">{preview.should_send_card?`预演结果：将向原群发送卡片${preview.mentions.length?'，并 @ '+preview.mentions.length+' 人':'，不 @ 关注人'}`:'预演结果：不发群消息，仅保留运行快照'}</div><WatchVerdicts evaluation={preview} compact/><div className="watch-card-mention-preview"><h4>卡片顶部 @ 预览</h4>{preview.mentions.length?<div><Bell size={15}/><b>{watchReminderLabel(preview)}</b>{preview.mentions.map((p:Obj)=><span key={p.open_id}>@{p.name}</span>)}</div>:<p>{preview.summary.uncertain?'存在无法判断项，按当前策略保留记录。':'本次不添加关注提醒。'}</p>}<small>{previewSemantic?"本次已使用语义模型进行预演。":"已自动完成确定性预演，未调用模型。"} 使用当前规则与冷却状态；历史实际结果请查看运行快照。</small></div></>:<div className="watch-preview-placeholder"><ShieldCheck size={26}/><p>用历史结果核对：为什么触发、会提醒谁、是否发卡片。</p><small>预演不写入 Outbox 或冷却记录。</small></div>}
    </aside>
    {editing!==undefined&&<React.Suspense fallback={<p role="status">正在加载关注规则编辑器…</p>}><WatchRuleModal rule={editing} defaults={value.watchers} policy={value.watch_policy} target={target} revision={revision} paths={paths} eventTypes={eventTypes} skillName={skillName} sourceRun={sourceInfo?.status==='completed'?source:sources.find(r=>r.status==='completed')?.id} previewRun={source} scopeInvalid={scopeInvalid} definition={definition} connections={connections} request={request} onClose={()=>setEditing(undefined)} onApply={(rule:Obj)=>{set('watch_rules',editing?value.watch_rules.map((r:Obj)=>r.id===rule.id?rule:r):[...value.watch_rules,rule]);setEditing(undefined);}}/></React.Suspense>}
  </div>;
}
