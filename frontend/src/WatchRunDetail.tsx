import React from 'react';
import { Bell, Lock } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { CardPreview } from './CardDesigner';
import { Obj } from './ui';
import { WatchVerdicts } from './WatchRulesPanel';
import { watchDate, watchReminderLabel } from './watch';

function FrozenCard({ snapshot }: any) {
  const card=snapshot.feishu_card, evaluation=snapshot.evaluation;
  if(!card)return <div className="watch-snapshot-empty">{snapshot.card_error?.message||'本次没有生成卡片快照。'}</div>;
  if(card.type==='template')return <div className="watch-template-snapshot"><h4>CardKit 官方模板快照</h4><p>模板 {card.data.template_id} · 版本 {card.data.template_version_name}</p><p>官方模板不能在本地精确渲染；以下为本次冻结的变量负载。</p><pre>{JSON.stringify(card.data.template_variable,null,2)}</pre></div>;
  const frozenNotice=(card.body?.elements||card.elements||[]).find((element:Obj)=>(element.content||'').startsWith('**关注提醒**'))?.content || '';
  const label=frozenNotice?frozenNotice.split('<at ')[0].replace(/\*\*/g,'').trim():watchReminderLabel(evaluation);
  return <div className="watch-frozen-card">{evaluation.mentions?.length>0&&<div className="watch-frozen-mentions"><Bell size={16}/><strong>{label}</strong>{evaluation.mentions.map((p:Obj)=><span key={p.open_id}>@{p.name}</span>)}</div>}{snapshot.card_view?<CardPreview view={snapshot.card_view}/>:<><div className="watch-system-card-heading"><h3>{card.header?.title?.content||'系统异常摘要'}</h3></div><div className="watch-system-card-body">{(card.body?.elements||card.elements||[]).filter((e:Obj)=>!(e.content||'').includes('**关注提醒**')).map((e:Obj,i:number)=><div key={i}>{e.tag==='markdown'?<ReactMarkdown>{e.content}</ReactMarkdown>:e.text?.content?<p>{e.text.content}</p>:null}</div>)}</div></>}</div>;
}

export function WatchRunDetail({ run, onPreview }: any) {
  const snapshots=Object.entries(run.context?.watch_snapshots||{}) as [string,Obj][];
  if(!snapshots.length)return <div className="watch-empty"><Lock size={25}/><p>这次运行没有关注规则快照。</p><small>历史记录不会按当前规则重新计算。可以基于此结果预演新规则。</small><button type="button" onClick={()=>onPreview(run)}>基于此结果预演规则</button></div>;
  return <div className="watch-run-snapshots">{snapshots.map(([actionId,snapshot])=>{
    const evaluation=snapshot.evaluation, delivery=run.deliveries.find((d:Obj)=>d.id===snapshot.delivery_id), target=snapshot.target;
    let receipt:Obj={};try{receipt=typeof delivery?.receipt==='string'?JSON.parse(delivery.receipt):delivery?.receipt||{};}catch{}
    const delivered=delivery?.status==='sent', deliveryLabels:Obj={pending:'待投递',sending:'投递中',sent:'平台已确认接收',failed:'投递失败',unknown:'送达待核实',cancelled:'投递已取消'};
    return <div className="watch-run-layout" key={actionId}>
      <div className="watch-run-evaluations"><section className="watch-surface"><div className="watch-section-heading"><h3>关注规则判定快照</h3><small><Lock size={13}/>版本 r{run.revision} · 后续修改不改变此记录</small></div><div className="watch-snapshot-summary"><span>{evaluation.summary.triggered} 条触发 · {evaluation.summary.not_triggered} 条未触发 · {evaluation.summary.uncertain} 条无法判断</span><span>快照 @ {evaluation.mentions.length} 人 · 冷却跳过 {evaluation.summary.cooldown_skipped} 项</span></div>{evaluation.baseline_run_id&&<p className="watch-source-note">正式基线：<code>{evaluation.baseline_run_id}</code></p>}<WatchVerdicts evaluation={evaluation}/></section>
        <section className="watch-surface"><div className="watch-section-heading"><h3>投递回执（Outbox）</h3><span className={'watch-status '+(delivered?'triggered':delivery?.status==='failed'?'failed':'not_triggered')}>{snapshot.preview?'旧版预览，未投递':delivery?deliveryLabels[delivery.status]||delivery.status:'未发群消息'}</span></div>
          {!snapshot.queued&&<p className="watch-suppressed">{snapshot.preview?'这是一条旧版预览记录，当时未发送平台通知。':evaluation.suppressed_reason==='only_on_hit_no_trigger'?'静默模式：未产生最终提醒，已跳过 Outbox。':evaluation.suppressed_reason==='cancelled_not_watched'?'用户取消默认不触发关注提醒。':'未满足通知条件，仅保留判定快照。'}</p>}
          <dl className="watch-receipt-grid"><dt>目标群</dt><dd>{target?.config.chat_name||target?.name||'快照未提供'}</dd><dt>发送机器人</dt><dd>{target?.config.bot_name||'快照未提供'}</dd><dt>通知模式</dt><dd>{evaluation.delivery_mode==='only_on_hit'?'仅命中时发卡片并 @':'常规发卡片 + 命中时 @'}</dd><dt>判定时间</dt><dd>{watchDate(snapshot.created_at)}</dd><dt>投递回执时间</dt><dd>{delivery?.sent_at?watchDate(delivery.sent_at):'尚无成功投递时间'}</dd><dt>消息回执 ID</dt><dd>{receipt.message_id?<code>{receipt.message_id}</code>:'尚无可信消息 ID'}</dd><dt>发送尝试</dt><dd>{delivery?.attempts||0} 次{delivery?.error?' · '+delivery.error:''}</dd></dl><small>关注名单与 API 接收回执不代表对方已读。投递状态来自本次 Outbox，不按当前渠道重算。</small>
        </section>
      </div>
      <section className="watch-surface watch-run-card"><div className="watch-section-heading"><h3>{delivered?'已确认接收的飞书卡片快照':snapshot.preview?'旧版预览卡片快照':'本次生成的飞书卡片快照'}</h3><small>{delivered?'同一张卡片，不额外发送 @ 消息':'实际送达以左侧投递回执为准'}</small></div><div className="watch-run-card-paper"><p className="watch-card-sender">{target?.config.bot_name||'应用机器人'} <span className="watch-mini-tag">应用机器人</span></p><FrozenCard snapshot={snapshot}/></div><details className="watch-card-json"><summary>查看不可变卡片 JSON</summary><pre>{JSON.stringify(snapshot.feishu_card,null,2)}</pre></details></section>
    </div>;
  })}</div>;
}
