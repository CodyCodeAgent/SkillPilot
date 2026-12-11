import React, { useEffect, useId, useRef, useState } from 'react';
import { Sparkles, Plus, X, Loader2, Info, Settings2 } from 'lucide-react';
import { UiSelect, UiCheckbox, Modal, Obj } from './ui';
import { WatchPeople } from './WatchPeople';
import { deltaOps, explainRule, newWatchId, ruleIssue, watchKinds, watchOps } from './watch';

export function WatchRuleModal({ rule, defaults, policy, target, revision, paths, eventTypes, skillName, sourceRun, previewRun, scopeInvalid, definition, connections, request, onApply, onClose }: any) {
  const initial: Obj = rule ? JSON.parse(JSON.stringify(rule)) : { id: newWatchId(), name: '', enabled: true, kind: 'semantic', nl_prompt: '', explanation: '', semantic_criteria: '', run_statuses: ['failed','timeout'], match: 'all', conditions: [], event_types: [], watcher_mode: 'inherit', watchers: [], cooldown_minutes: policy.default_cooldown_minutes, dedup_key_path: null };
  const [draft, setDraft] = useState<Obj>(initial), [error, setError] = useState(''), [advanced, setAdvanced] = useState(false), [discard, setDiscard] = useState(false);
  const [job, setJob] = useState<Obj | null>(null), [busy, setBusy] = useState(false), [provider, setProvider] = useState('task'), [warnings, setWarnings] = useState<string[]>([]);
  const [valueTypes, setValueTypes] = useState<Obj>({});
  const [providerOpen,setProviderOpen] = useState(false), [trial,setTrial] = useState<Obj | null>(null), [trialBusy,setTrialBusy] = useState(false);
  const advancedSection=useRef<HTMLElement>(null);
  useEffect(()=>{if(advanced){const frame=requestAnimationFrame(()=>advancedSection.current?.scrollIntoView({block:'start',behavior:'auto'}));return()=>cancelAnimationFrame(frame);}},[advanced]);
  const initialHash = useRef(JSON.stringify(initial)), current = useRef(''), compiledInput = useRef(''), retry = useRef<Obj | null>(null), fieldId = useId();
  current.current = JSON.stringify({ draft, provider, scope: `${target?.id}@${revision}` });
  const dirty = JSON.stringify(draft) !== initialHash.current;
  const active = busy || ['queued','running'].includes(job?.status);
  function set(key: string, value: any) { setDraft(old => ({ ...old, [key]: value, ...(['conditions','match','run_statuses','event_types','semantic_criteria'].includes(key) ? {explanation:''} : {}) })); setError(''); }
  function kind(value: string) {
    setDraft(old => ({ ...old, kind: value, explanation:'',
      conditions: value === 'structured' && !old.conditions.length ? [{ path: paths[0]?.path || '', op: 'gt', value: 0 }] : old.conditions,
      semantic_criteria: value === 'semantic' ? old.semantic_criteria || old.nl_prompt : old.semantic_criteria }));
  }
  async function cancelJob() { if (job && ['running','queued'].includes(job.status)) { try { await request(`/notifications/watch/drafts/${job.id}/cancel`, 'POST', {}); } catch (e: any) { setError(e.message); return false; } } return true; }
  async function finishClose() { if (await cancelJob()) onClose(); }
  function attemptClose() { if (dirty || active) setDiscard(true); else onClose(); }
  async function compile() {
    if (!draft.nl_prompt.trim()) { setError('请先用白话描述何时值得关注'); return; }
    const [type, id] = provider.split(':');
    const connection = connections.find((c: Obj) => c.id === id);
    const ref = connection ? { id: connection.id, revision: connection.revision } : null;
    const body = { skill_name: skillName, source_run_id: sourceRun || null, nl_prompt: draft.nl_prompt,
      current_rule: draft, engine_ref: type === 'engine' ? ref : provider === 'task' ? definition.engine_ref : null,
      model_ref: type === 'model' ? ref : provider === 'task' && !definition.engine_ref ? definition.model_ref : null };
    const fingerprint = JSON.stringify(body);
    if (!retry.current || retry.current.fingerprint !== fingerprint) retry.current = { fingerprint, key: newWatchId() };
    compiledInput.current = current.current; setBusy(true); setError(''); setWarnings([]);
    try { const accepted = await request('/notifications/watch/drafts', 'POST', body, { 'Idempotency-Key': retry.current.key }); setJob(accepted); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!job || !['queued','running'].includes(job.status)) return;
    let alive = true, reading = false;
    const read = async () => { if (reading) return; reading = true;
      try { const value = await request(`/notifications/watch/drafts/${job.id}`); if (!alive) return; setJob(value);
        if (value.status === 'completed') {
          retry.current = null;
          if (current.current !== compiledInput.current) { setError('规则内容或发送目标已变更，本次生成结果未覆盖当前草稿，请重新生成。'); return; }
          const result = value.result;
          setDraft(old => ({ ...old, ...result.rule, name: old.name.trim() || result.rule.name,
            id: old.id, nl_prompt: old.nl_prompt, watcher_mode: old.watcher_mode, watchers: old.watchers,
            cooldown_minutes: old.cooldown_minutes, dedup_key_path: old.dedup_key_path || result.rule.dedup_key_path }));
          setWarnings(result.warnings || []); setAdvanced(false);
        } else if (!['queued','running'].includes(value.status)) { retry.current = null; setError(value.error?.message || '编译已结束，当前规则草稿保留。'); }
      } catch (e: any) { if (alive) setError('编译状态暂未同步。' + e.message); }
      finally { reading = false; }
    };
    read(); const timer = setInterval(read, 700); return () => { alive = false; clearInterval(timer); };
  }, [job?.id, job?.status]);
  const trialInput=JSON.stringify({draft,source:previewRun||sourceRun,defaults,policy,scopeInvalid});
  useEffect(()=>{
    const controller=new AbortController(), candidate:Obj={...draft,semantic_criteria:draft.semantic_criteria||draft.nl_prompt};
    setTrial(null);setTrialBusy(false);
    if(!previewRun&&!sourceRun||scopeInvalid||ruleIssue(candidate)||candidate.watcher_mode==='inherit'&&!defaults.length)return;
    const timer=setTimeout(async()=>{
      setTrialBusy(true);
      try{const result=await request('/notifications/watch/preview','POST',{run_id:previewRun||sourceRun,watchers:defaults,watch_rules:[candidate],watch_policy:policy,delivery_mode:'always_mention_on_hit',run_semantic:false},{},controller.signal);if(!controller.signal.aborted)setTrial(result.rules[0]);}
      catch(error:any){if(!controller.signal.aborted)setTrial({verdict:'uncertain',reason:error.message});}
      finally{if(!controller.signal.aborted)setTrialBusy(false);}
    },350);
    return()=>{clearTimeout(timer);controller.abort();};
  },[trialInput]);
  function apply() { const value = { ...draft, semantic_criteria: draft.kind === 'semantic' ? draft.semantic_criteria || draft.nl_prompt : draft.semantic_criteria };
    const problem = ruleIssue(value); if (problem) { setError(problem); setAdvanced(true); return; } onApply(value);
  }
  return <><Modal portal title="编辑关注规则" className={"watch-rule-modal"+(advanced?" watch-expanded":"")} wide onClose={attemptClose} footer={<><span className="footer-note">应用后仍为任务草案，保存任务修订后生效。</span><button type="button" onClick={attemptClose}>取消</button><button type="button" className="primary" disabled={active} onClick={apply}>应用到当前草稿</button></>}>
    <div className="watch-rule-intro"><label>规则名称<input aria-label="关注规则名称" maxLength={80} value={draft.name} onChange={e => set('name',e.target.value)} placeholder="为这条关注规则起个名字"/></label><label>用白话描述何时值得关注<textarea aria-label="白话关注描述" rows={2} maxLength={2000} value={draft.nl_prompt} onChange={e => set('nl_prompt',e.target.value)} placeholder="例如：出现新增异常或重要变化时提醒关注人，没有变化时不打扰。"/></label></div>
    <div className="watch-compile-row"><button type="button" className="watch-compile-button" disabled={active} onClick={compile}>{active ? <Loader2 size={17} className="spin"/> : <Sparkles size={17}/>}结合当前 Skill 生成可执行规则</button><button type="button" aria-label="调整规则编译模型" aria-expanded={providerOpen} title="调整编译模型" onClick={()=>setProviderOpen(!providerOpen)}><Settings2 size={16}/></button><small>{provider==='task'?'沿用任务 CLI / API 配置':'已选择其他编译配置'}</small>{active && <button type="button" onClick={cancelJob}>取消编译</button>}</div>
    {providerOpen&&<label className="watch-provider-settings">规则编译模型<UiSelect aria-label="规则编译模型" value={provider} disabled={active} onChange={e=>setProvider(e.target.value)}><option value="task">沿用当前任务的 CLI / API 模型</option>{connections.filter((c:Obj)=>['engine','model'].includes(c.kind)).map((c:Obj)=><option key={c.id} value={`${c.kind}:${c.id}`}>{c.name}</option>)}</UiSelect></label>}
    {active && <p className="watch-progress" role="status">{job?.progress || '正在提交编译请求'} · 无工具模式，原规则尚未改变。</p>}
    {error && <p className="watch-error" role="alert">{error}</p>}
    <section className="watch-explanation"><div><h3>规则解释（生成后可核对）</h3><span className={'watch-status ' + (draft.kind === 'semantic' ? 'uncertain' : 'triggered')}>{draft.kind === 'semantic' ? '语义理解 · 运行时限时判断' : '确定可执行 · 无需运行时调用模型'}</span></div><dl><dt>触发逻辑</dt><dd>{draft.explanation || explainRule(draft)}</dd><dt>信息不足处理</dt><dd>缺字段、缺基线或语义判断异常时，标记为「无法判断」；按任务高级策略处理。</dd><dt>提醒对象</dt><dd>{draft.watcher_mode === 'inherit' ? `继承任务默认关注人（${defaults.map((p: Obj) => p.name).join('、') || '尚未选择'}）` : draft.watchers.map((p: Obj) => p.name).join('、') || '尚未选择此规则关注人'}</dd></dl>{warnings.map(w => <p key={w} className="watch-amber-text"><Info size={13}/>{w}</p>)}</section>
    <div className={'watch-rule-trial '+(trial?.verdict||'')} role="status"><div><strong>即时试算</strong><small>历史结果 · 只读 · 不调用模型</small>{trialBusy?<Loader2 size={14} className="spin"/>:trial&&<span className={'watch-status '+trial.verdict}>{({triggered:'触发',not_triggered:'未触发',uncertain:'无法判断'} as Obj)[trial.verdict]}</span>}</div><p>{trial?.reason||(!previewRun&&!sourceRun?'尚无历史结果，可先保存并运行任务取得样例。':scopeInvalid?'请先解决旧关注人的群绑定风险。':trialBusy?'正在核对本条规则…':'填写规则名称、条件与关注人后自动试算。')}{trial?.evidence?.[0]?.observed!==undefined&&<span> · 实际值 {JSON.stringify(trial.evidence[0].observed)}</span>}</p></div>
    <section className="watch-advanced" ref={advancedSection}><button type="button" className="watch-section-toggle" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? '▾' : '▸'} 高级条件、触发类型与人员覆盖</button><small className="watch-advanced-summary">{watchKinds[draft.kind]} · {draft.watcher_mode==='inherit'?'继承默认关注人':`单独指定 ${draft.watchers.length} 人`} · 冷却 {draft.cooldown_minutes} 分钟</small>{advanced && <>
      <div className="watch-kind-tabs">{Object.entries(watchKinds).map(([id,name]: any) => <button type="button" key={id} className={draft.kind === id ? 'selected' : ''} onClick={() => kind(id)}>{name}</button>)}</div>
      <datalist id={fieldId}>{paths.map((f: Obj) => <option key={f.path} value={f.path}>{f.type} · {f.example}</option>)}</datalist>
      {draft.kind === 'run_status' && <div className="watch-checks">{[['failed','执行失败'],['timeout','执行超时'],['cancelled','手动取消（默认不选）']].map(([id,name]) => <label key={id}><UiCheckbox checked={draft.run_statuses.includes(id)} onChange={e => set('run_statuses',e.target.checked ? [...draft.run_statuses,id] : draft.run_statuses.filter((s: string) => s !== id))}/>{name}</label>)}</div>}
      {draft.kind === 'structured' && <><div className="watch-match-row">匹配关系：<UiSelect aria-label="结构化条件组合" value={draft.match} onChange={e => set('match',e.target.value)}><option value="all">全部（ALL）条件满足</option><option value="any">任一（ANY）条件满足</option></UiSelect><span>已识别 {paths.length} 个结果字段</span></div>{draft.conditions.map((c: Obj,i: number) => {
        const update = (patch: Obj) => set('conditions',draft.conditions.map((x: Obj,n: number) => n === i ? { ...x,...patch } : x));
        const numeric = ['gt','gte','lt','lte'].includes(c.op), valueType = valueTypes[i] || (numeric ? 'number' : c.value === null ? 'string' : typeof c.value);
        return <div className="watch-condition-row" key={i}><input aria-label={`条件字段 ${i+1}`} value={c.path} list={fieldId} placeholder="选择或输入 data.* 字段" onChange={e => {const field=paths.find((f: Obj) => f.path === e.target.value);update({path:e.target.value,...(field?.type === 'string' ? {value:'',op:'eq'} : field?.type === 'boolean' ? {value:true,op:'eq'} : {})});}}/><UiSelect aria-label={`条件算子 ${i+1}`} value={c.op} onChange={e => update({op:e.target.value,value:deltaOps.includes(e.target.value) ? null : ['gt','gte','lt','lte'].includes(e.target.value) ? 0 : c.value})}>{Object.entries(watchOps).map(([op,label]:any) => <option key={op} value={op}>{label}{deltaOps.includes(op) ? ` (${op})` : ''}</option>)}</UiSelect>{deltaOps.includes(c.op) ? <input disabled value="自动对比正式基线" aria-label={`自动基线 ${i+1}`}/> : ['exists','not_exists'].includes(c.op) ? <span className="muted">缺字段会标记无法判断</span> : <div className="watch-condition-value"><UiSelect aria-label={`条件值类型 ${i+1}`} disabled={numeric} value={valueType} onChange={e => {setValueTypes(old => ({...old,[i]:e.target.value}));update({value:e.target.value === 'number' ? 0 : e.target.value === 'boolean' ? true : ''});}}><option value="number">数字</option><option value="string">文本</option><option value="boolean">布尔</option></UiSelect>{valueType === 'boolean' ? <UiSelect aria-label={`条件值 ${i+1}`} value={String(c.value)} onChange={e => update({value:e.target.value === 'true'})}><option value="true">true</option><option value="false">false</option></UiSelect> : <input aria-label={`条件值 ${i+1}`} type={numeric || valueType === 'number' ? 'number' : 'text'} value={c.value ?? ''} step="any" maxLength={2000} onChange={e => update({value:numeric || valueType === 'number' ? e.target.value === '' ? null : Number(e.target.value) : e.target.value})}/>}</div>}<button type="button" aria-label={`删除判断条件 ${i+1}`} onClick={() => set('conditions',draft.conditions.filter((_:Obj,n:number) => n!==i))}><X size={14}/></button></div>;
      })}<button type="button" className="text-button" disabled={draft.conditions.length>=8} onClick={() => set('conditions',[...draft.conditions,{path:paths[0]?.path||'',op:'gt',value:0}])}><Plus size={14}/>添加判断条件</button></>}
      {draft.kind === 'skill_event' && <label>匹配事件类型（每行一个）<textarea aria-label="Skill 事件类型" rows={3} value={draft.event_types.join('\n')} onChange={e => set('event_types',e.target.value.split('\n').map(s=>s.trim()).filter(Boolean))}/><small>历史已出现：{eventTypes.join('、') || '尚无事件样例'}</small></label>}
      {draft.kind === 'semantic' && <label>语义判断描述<textarea aria-label="语义判断描述" rows={3} maxLength={2000} value={draft.semantic_criteria || draft.nl_prompt} onChange={e => set('semantic_criteria',e.target.value)}/><small>只分析已提供结果，25 秒限时，无工具；异常降级为「无法判断」。</small></label>}
      <div className="watch-rule-bottom"><section><h4>关注人来源</h4><div className="watch-checks"><label><input type="radio" name="watcher-mode" checked={draft.watcher_mode === 'inherit'} onChange={() => set('watcher_mode','inherit')}/>继承默认关注人</label><label><input type="radio" name="watcher-mode" checked={draft.watcher_mode === 'override'} onChange={() => set('watcher_mode','override')}/>仅此规则单独指定</label></div>{draft.watcher_mode === 'override' && <WatchPeople key={`${target?.id}@${revision}`} people={draft.watchers} onChange={(p:Obj[])=>set('watchers',p)} request={request} target={target} revision={revision}/>}</section><section><h4>去重与防打扰冷却</h4><label>冷却时长（分钟）<input aria-label="规则冷却分钟" type="number" min={0} max={10080} value={draft.cooldown_minutes} onChange={e => set('cooldown_minutes',Number(e.target.value))}/></label><label>可选去重标识字段<input aria-label="去重标识字段" list={fieldId} placeholder="留空按整条规则冷却" value={draft.dedup_key_path || ''} onChange={e=>set('dedup_key_path',e.target.value||null)}/></label>{!draft.dedup_key_path && <small>当前按整条规则冷却；按事项去重需补充唯一标识字段。</small>}</section></div>
    </>}</section>
  </Modal>{discard && <Modal portal title="放弃关注规则草稿？" onClose={()=>setDiscard(false)} footer={<><button type="button" onClick={finishClose}>放弃修改并关闭</button><button type="button" className="primary" onClick={()=>setDiscard(false)}>继续编辑</button></>}><p>规则尚未应用到任务草稿，正在编译的作业也会取消。</p></Modal>}</>;
}
