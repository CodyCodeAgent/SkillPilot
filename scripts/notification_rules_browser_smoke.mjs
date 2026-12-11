// Watch & Remind Phase 1+2 acceptance. Only synthetic data on localhost:8784.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const root = process.cwd(), base = 'http://127.0.0.1:8784';
const fixture = path.resolve(process.env.WORKBENCH_FIXTURE_DIR || '.runtime/gemini-design-fixture');
const evidence = path.resolve(process.env.WATCH_EVIDENCE_DIR || '.runtime/watch-remind-phase12/watch-evidence');
assert(fixture.startsWith(path.join(root, '.runtime/')) && !fixture.includes('/data/'));
await fs.mkdir(evidence, { recursive: true });
const { chromium } = await import(pathToFileURL(path.join(root, 'frontend/node_modules/playwright/index.mjs')));
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || path.join(os.homedir(), '.cache/ms-playwright/chromium-857950/chrome-linux/chrome'), args: ['--no-sandbox'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => { if (!Object.hasOwn) Object.defineProperty(Object, 'hasOwn', { value: (v,k) => Object.prototype.hasOwnProperty.call(v,k) }); });
let password; try { password = (await fs.readFile(path.join(fixture, 'data/initial-password'), 'utf8')).trim(); } catch { password = 'Workbench-Fixture-2026'; }
const login = await context.request.post(base + '/api/v1/auth/login', { data: { username: 'admin', password } });
assert.equal(login.status(), 200);
const auth = await login.json();
const headers = { 'X-CSRF-Token': auth.csrf_token };
if (auth.must_change_password) assert.equal((await context.request.post(base + '/api/v1/auth/password', { data: { password: 'Workbench-Fixture-2026' }, headers })).status(), 200);
const page = await context.newPage(), errors = [], checks = [], screenshots = [], runIds = [];
let denyMembers = false;
page.on('pageerror', e => errors.push(e.message));
page.on('request', request => { assert.equal(new URL(request.url()).origin, base, 'No external browser requests'); });
await page.route('**/members?*', route => denyMembers ? route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: { code: 'MEMBERS_DENIED', message: '隔离测试：群成员权限不足' } }) }) : route.continue());
async function api(route, method='GET', data, expected=200) {
  const response = await context.request.fetch(base + '/api/v1' + route, { method, data, headers: {...headers, 'Idempotency-Key': 'watch-browser-' + Date.now() + '-' + Math.random().toString(36).slice(2)} });
  const value = await response.json();
  assert.equal(response.status(), expected, route + ': ' + JSON.stringify(value)); return value;
}
async function wait(fn, arg, timeout=30000) { await page.waitForFunction(fn, arg, { timeout }); }
async function click(selector, text) {
  await page.evaluate(({selector,text}) => { const node=[...document.querySelectorAll(selector)].find(n=>!n.disabled && n.getClientRects().length && (!text || n.textContent.trim()===text || n.getAttribute('aria-label')===text || n.textContent.includes(text)));
    if(!node) throw new Error('Unavailable control: '+selector+'/'+text);node.click(); },{selector,text});
  await page.waitForTimeout(120);
}
async function fill(selector,value) { await page.evaluate(({selector,value})=>{const node=document.querySelector(selector);if(!node)throw new Error('Input missing '+selector);const proto=node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));},{selector,value}); }
async function select(selector,value) { await page.evaluate(({selector,value})=>{const node=document.querySelector(selector);if(!node || ![...node.options].some(o=>o.value===value))throw new Error('Option missing '+selector+'/'+value);node.value=value;node.dispatchEvent(new Event('change',{bubbles:true}));},{selector,value});await page.waitForTimeout(100); }
async function shot(name) { assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'Desktop horizontal overflow');await page.screenshot({path:path.join(evidence,name+'.png')});screenshots.push(name+'.png'); }
async function mark(id, name, observed={}) { checks.push({id,name,status:'passed',observed});console.log('passed='+id+' '+name); }
async function editor(task, tab='watch') { await page.goto(base+'/#tasks');await page.reload();await wait(name=>[...document.querySelectorAll('.task-name-link')].some(n=>n.dataset.taskName===name),task.definition.name);await page.evaluate(name=>{const row=[...document.querySelectorAll('.task-workbench-table tr')].find(r=>r.querySelector('.task-name-link')?.dataset.taskName===name);if(!row)throw new Error('Task missing '+name);[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='编辑').click();},task.definition.name);await click('.step-tabs button','结果与通知');if(tab==='watch'){await click('.watch-notification-tabs button','关注与提醒');await wait(()=>!!document.querySelector('[data-watch-panel]'));} }
async function discardEditor(){await click('.task-editor-header button','取消');if(await page.evaluate(()=>[...document.querySelectorAll('[role=dialog]')].some(dialog=>dialog.textContent.includes('放弃未保存的修改'))))await click('[role=dialog] button','放弃修改');await wait(()=>!document.querySelector('[role=dialog]')&&!document.querySelector('#task-form'));}
async function runView(run){await page.goto(base+'/#runs?task='+run.automation_id+'&run='+run.id);await page.reload();await wait(()=>!!document.querySelector('.watch-run-tabs'));await click('.watch-run-tabs button','关注与提醒回看');await wait(()=>!!document.querySelector('.watch-run-layout'));assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.watch-run-modal button')].filter(b=>b.textContent.trim()==='基于此结果预演规则').length),1);}
async function simulate(){await click('.watch-preview-source button','运行预演');await wait(()=>!!document.querySelector('.watch-preview-summary')&&!document.querySelector('.watch-preview-source button').disabled);}
// This probe may read or expire only this private fixture database, never a live database.
async function dbProbe(op,task='') {
  const code=`import json,sqlite3,sys\nfrom pathlib import Path\np=Path(sys.argv[1]).resolve();assert '.runtime' in p.parts and p.name=='platform.sqlite3'\nwith sqlite3.connect(p) as db:\n if sys.argv[2]=='expire':db.execute('UPDATE watch_cooldowns SET last_notified_at=0 WHERE automation_id=?',(sys.argv[3],))\n print(json.dumps({t:db.execute('SELECT count(*) FROM '+t).fetchone()[0] for t in ['runs','outbox','watch_cooldowns','watch_rule_drafts','automation_revisions']}))`;
  const r=await promisify(execFile)(path.join(root,'.venv/bin/python'),['-c',code,path.join(fixture,'data/platform.sqlite3'),op,task]);return JSON.parse(r.stdout);
}
const rule=(extra={})=>({id:'watch_risk',name:'需要关注的记录',kind:'structured',enabled:true,conditions:[{path:'data.attention',op:'gt',value:0}],watcher_mode:'inherit',watchers:[],cooldown_minutes:0,...extra});
let primary,target,second,engine,watchTask,original,frozen,finalTask;
const suffix=Date.now().toString(36);
const person={open_id:'ou_reviewer',name:'吴伟',app_id:'cli_test'};
function actionFor(rules, extra={}) {return {id:'notify',kind:'feishu_app',target_id:target.id,target_revision:target.revision,card_mode:'auto',watchers:[person],watch_rules:rules,...extra};}
async function createTask(name,rules,extra={}) { const definition={...structuredClone(primary.definition),name:name+' · '+suffix,enabled:true,trigger:{kind:'manual'},actions:[{id:'report',kind:'artifact'},actionFor(rules)],...extra};return api('/automations','POST',definition,201); }
async function revise(task,changes){const current=await api('/automations/'+task.id);return api('/automations/'+task.id,'PUT',{...current.definition,...changes,expected_revision:current.current_revision});}
async function execute(task,event={},mode='execute',acceptOnly=false){const a=await api('/automations/'+task.id+'/runs','POST',{mode,event},202);runIds.push(a.run_id);if(acceptOnly)return a;for(let i=0;i<420;i++){const r=await api('/runs/'+a.run_id);if(['completed','failed','cancelled'].includes(r.status)&&r.deliveries.every(d=>!['pending','sending'].includes(d.status)))return r;await page.waitForTimeout(100);}throw new Error('Controlled run did not settle '+a.run_id);}
const ev=r=>r.context.watch_evaluations.notify;
try {
  assert.equal((await api('/settings')).instance.build,'workbench-isolated-fixture');
  const connections=(await api('/connections')).items;
  primary=(await api('/automations')).items.find(t=>t.definition.name==='每日巡检简报');assert(primary);
  target=connections.find(c=>c.kind==='feishu_app'&&c.config.app_id==='cli_test'&&c.config.chat_id==='oc_test_group');
  second=connections.find(c=>c.kind==='feishu_app'&&c.config.app_id==='cli_second');
  engine=connections.find(c=>c.name==='隔离 Agent');assert(target&&second&&engine);
  watchTask=await createTask('关注与提醒验收任务',[],{actions:[{id:'report',kind:'artifact'},actionFor([],{watchers:[]})]});
  original=await execute(watchTask,{},'preview');assert.equal(original.status,'completed');
  const entryCounts=await dbProbe('counts');
  await editor(watchTask);
  await wait(()=>!!document.querySelector('.watch-preview-summary'));
  assert.deepEqual(await dbProbe('counts'),entryCounts);
  await mark('P0-auto','entry automatically previews without Agent/model/outbox/cooldown writes');
  assert.equal(await page.evaluate(()=>document.querySelector('input[name=watch-delivery-mode]:checked').value),'always_mention_on_hit');
  assert(await page.evaluate(()=>document.querySelector('.watch-policy').textContent.includes('仅记录标黄')));
  await mark(1,'默认通知模式与 uncertain 策略');
  await click('.watch-add-person');await wait(()=>document.querySelector('.watch-member-results')?.textContent.includes('吴伟'));
  await click('.watch-member-results input');
  denyMembers=true;await click('[aria-label="刷新群成员"]');await wait(()=>document.querySelector('.watch-member-popover')?.textContent.includes('群成员权限不足'));
  assert(await page.evaluate(()=>!!document.querySelector('.watch-person-chip')));
  denyMembers=false;await click('[aria-label="刷新群成员"]');await wait(()=>!document.querySelector('.watch-member-popover .form-error')&&!document.querySelector('[aria-label="刷新群成员"]')?.disabled);
  await click('.watch-member-popover button','加载更多成员');await wait(()=>document.querySelector('.watch-member-results').textContent.includes('李明'));await click('[aria-label="收起群成员"]');
  await click('.watch-rule-list button','新建关注规则');await wait(()=>!!document.querySelector('.watch-rule-modal'));
  await fill('[aria-label="关注规则名称"]','异常记录关注');await fill('[aria-label="白话关注描述"]','需要关注的记录数量大于零时提醒我');
  await click('.watch-compile-button');await wait(()=>document.querySelector('.watch-explanation').textContent.includes('数量大于 0'));
  assert(await page.evaluate(()=>document.querySelector('.watch-explanation').textContent.includes('确定可执行')));
  await wait(()=>document.querySelector('.watch-rule-trial')?.textContent.includes('触发'));
  assert(await page.evaluate(()=>{const dialog=document.querySelector('.watch-rule-modal'),body=dialog.querySelector('.modal-body'),footer=dialog.querySelector('footer').getBoundingClientRect();return body.scrollHeight<=body.clientHeight+2&&footer.bottom<=innerHeight&&dialog.querySelector('.watch-section-toggle').getAttribute('aria-expanded')==='false';}),'Regular rule editor fits one desktop screen');
  await shot('ux-rule-modal-one-screen');
  await shot('02-rule-compiler');await click('.watch-advanced > button');assert(await page.evaluate(()=>{const r=document.querySelector('.watch-condition-row').getBoundingClientRect(),b=document.querySelector('.watch-rule-modal > .modal-body').getBoundingClientRect();return r.top>=b.top&&r.bottom<=b.bottom;}),'Advanced condition must be visible at 1440×900');await shot('02b-rule-advanced');await click('.watch-rule-modal footer button','应用到当前草稿');
  await wait(()=>document.querySelector('.watch-preview-summary')?.textContent.includes('@ 1 人'));assert(await page.evaluate(()=>document.querySelector('.watch-card-mention-preview').textContent.includes('异常记录关注')));
  await shot('01-watch-main');
  await click('.task-editor-header [aria-label="保存任务"]');await wait(()=>!document.querySelector('#task-form'));
  watchTask=await api('/automations/'+watchTask.id);const configuredAction=watchTask.definition.actions.find(a=>a.id==='notify');assert.equal(configuredAction.watch_rules.length,1);assert.equal(configuredAction.watchers[0].app_id,'cli_test');
  await editor(watchTask);assert(await page.evaluate(()=>document.querySelector('.watch-rule-card').textContent.includes('已保存')));await discardEditor();
  // Compile cancellation is a real controlled async job; it never modifies the rule in the editor.
  await editor(watchTask);await click('.watch-rule-list button','新建关注规则');await fill('[aria-label="白话关注描述"]','取消测试：这是一条等待取消的关注规则');await click('.watch-compile-button');await wait(()=>document.querySelector('.watch-progress')?.textContent.includes('正在生成'));
  await click('.watch-compile-row button','取消编译');await wait(()=>document.querySelector('.watch-rule-modal').textContent.includes('编译已取消'));
  await click('.watch-rule-modal footer button','取消');await click('[role=dialog] button','放弃修改并关闭');await discardEditor();
  await mark(7,'白话异步编译、可核对解释、取消、保存刷新及成员分页权限恢复');

  const missing=rule({conditions:[{path:'data.missing',op:'ne',value:0}]});
  const delta=rule({id:'delta',conditions:[{path:'data.attention',op:'increased'}]});
  const before=await dbProbe('counts');
  let p=await api('/notifications/watch/preview','POST',{run_id:original.id,watchers:[person],watch_rules:[missing,delta]});assert.equal(p.summary.uncertain,2);assert.deepEqual(p.mentions,[]);
  p=await api('/notifications/watch/preview','POST',{run_id:original.id,watchers:[person],watch_rules:[missing],watch_policy:{on_uncertain:'mention_watchers'}});assert.equal(p.mentions.length,1);
  assert.deepEqual(await dbProbe('counts'),before);
  watchTask=await revise(watchTask,{actions:[{id:'report',kind:'artifact'},actionFor([missing,delta])]});await editor(watchTask);await simulate();assert.equal(await page.evaluate(()=>document.querySelectorAll('.watch-verdict-card.uncertain').length),2);await shot('04-uncertain-preview');await click('.watch-policy > button');await select('[aria-label="无法判断处理策略"]','mention_watchers');await simulate();assert(await page.evaluate(()=>document.querySelector('.watch-preview-summary').textContent.includes('@ 1 人')));await discardEditor();
  await mark(2,'缺字段和缺基线严格 uncertain；默认不 @，可切换提醒策略；预演无数据库副作用');

  let t=await createTask('静默与冷却验收',[rule({cooldown_minutes:60,dedup_key_path:'data.issue_id'})]);
  t=await revise(t,{actions:[{id:'report',kind:'artifact'},actionFor([rule({cooldown_minutes:60,dedup_key_path:'data.issue_id'})],{delivery_mode:'only_on_hit'})]});
  const nohit=await execute(t,{fixture_data:{attention:0}});assert.equal(ev(nohit).suppressed_reason,'only_on_hit_no_trigger');assert.deepEqual(nohit.deliveries,[]);await runView(nohit);assert(await page.evaluate(()=>document.querySelector('.watch-suppressed').textContent.includes('静默模式')));await shot('05-silent-run');
  await mark(3,'静默未命中不入 Outbox，回看解释不发群消息');
  const first=await execute(t);assert.equal(first.deliveries.length,1);assert.equal(first.deliveries[0].status,'sent');assert(first.deliveries[0].sent_at>=first.finished_at);
  const repeated=await execute(t);assert.equal(ev(repeated).summary.cooldown_skipped,1);assert.deepEqual(repeated.deliveries,[]);
  const cb=await dbProbe('counts');await api('/notifications/watch/preview','POST',{run_id:first.id,automation_id:t.id,watchers:[person],watch_rules:[rule({cooldown_minutes:60,dedup_key_path:'data.issue_id'})]});assert.deepEqual(await dbProbe('counts'),cb);
  const different=await execute(t,{fixture_data:{issue_id:'issue-b'}});assert.equal(ev(different).mentions.length,1);
  await dbProbe('expire',t.id);const expired=await execute(t);assert.equal(ev(expired).mentions.length,1);
  await runView(repeated);await shot('06-cooldown-run');
  await mark(6,'同 Key 冷却、不同 Key 放行、过期放行，历史预演不写冷却表');

  let d=await createTask('跨次变化验收',[delta,rule({id:'new_items',conditions:[{path:'data.pending_items',op:'new_items'}]})]);
  const d1=await execute(d,{fixture_data:{attention:1,pending_items:['a']}});assert.equal(ev(d1).summary.uncertain,2);
  await execute(d,{fixture_data:{attention:100,pending_items:['a','preview-only']}},'preview');
  const d2=await execute(d,{fixture_data:{attention:2,pending_items:['a','b']}});assert.equal(ev(d2).baseline_run_id,d1.id);assert.equal(ev(d2).summary.triggered,2);
  p=await api('/notifications/watch/preview','POST',{run_id:d2.id,automation_id:d.id,watchers:[person],watch_rules:[delta,rule({id:'new_items',conditions:[{path:'data.pending_items',op:'new_items'}]})]});assert.equal(p.baseline_run_id,d1.id);assert.equal(p.summary.triggered,2);
  await editor(d);await simulate();await page.evaluate(()=>document.querySelectorAll('.watch-verdict-card details').forEach(n=>n.open=true));await shot('07-delta-preview');await discardEditor();
  await mark(4,'increased/new_items 仅使用此前 completed+execute 基线，排除 preview');

  const failureRule=rule({kind:'run_status',conditions:[],run_statuses:['failed','timeout']});
  const f=await createTask('运行异常验收',[failureRule],{timeout_seconds:1});
  const failed=await execute(f,{fixture_mode:'failed'});assert.equal(failed.status,'failed');assert.equal(ev(failed).mentions.length,1);assert.equal(failed.deliveries[0].status,'sent');
  const timeout=await execute(f,{fixture_mode:'timeout'});assert.equal(timeout.error.code,'RUN_TIMEOUT');assert.equal(ev(timeout).mentions.length,1);
  const cancel=await execute(f,{fixture_mode:'slow'},'execute',true);await wait(async()=>true);for(let i=0;i<50;i++){if((await api('/runs/'+cancel.run_id)).status==='running')break;await page.waitForTimeout(50);}await api('/runs/'+cancel.run_id+'/cancel','POST',{});let cancelled;for(let i=0;i<80;i++){cancelled=await api('/runs/'+cancel.run_id);if(cancelled.status==='cancelled')break;await page.waitForTimeout(100);}assert.equal(cancelled.status,'cancelled');assert.deepEqual(cancelled.deliveries,[]);
  await runView(timeout);assert(await page.evaluate(()=>document.querySelector('.watch-system-card-heading')?.textContent.includes('执行超时')));await shot('08-system-failure-card');
  await mark(5,'失败和超时生成同卡 @ 系统摘要，主动取消默认不投递');

  const semanticRule=rule({kind:'semantic',conditions:[],semantic_criteria:'语义：正文有重大变化时提醒'});
  const s=await createTask('语义判定验收',[semanticRule],{timeout_seconds:2});
  const valid=await execute(s);assert.equal(ev(valid).rules[0].verdict,'triggered');assert.equal(valid.deliveries[0].status,'sent');
  let sr=await revise(s,{actions:[{id:'report',kind:'artifact'},actionFor([{...semanticRule,semantic_criteria:'非法测试'}])]});
  const invalid=await execute(sr);assert.equal(ev(invalid).rules[0].verdict,'uncertain');assert.deepEqual(ev(invalid).mentions,[]);assert.equal(invalid.deliveries[0].status,'sent');
  sr=await revise(s,{actions:[{id:'report',kind:'artifact'},actionFor([{...semanticRule,semantic_criteria:'超时测试'}])]});
  const start=Date.now(),slow=await execute(sr);const elapsed=Date.now()-start;assert(elapsed>=25000&&elapsed<40000);assert.equal(ev(slow).rules[0].verdict,'uncertain');assert.equal(slow.deliveries[0].status,'sent');
  await runView(slow);await shot('09-semantic-timeout');
  const calls=(await fs.readFile(path.join(fixture,'watch-calls.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);assert(calls.every(c=>c.max_tool_calls===0&&!c.tools.length&&!c.mcp_servers.length&&c.bytes<=16384));
  await mark(8,'Tool-Free 三态语义、有界真实等待超时与非法 JSON 降级不影响主卡片',{timeoutElapsedMs:elapsed,toolFreeCalls:calls.length});

  watchTask=await revise(watchTask,{actions:[{id:'report',kind:'artifact'},actionFor([rule()])]});
  await editor(watchTask,'channels');await page.evaluate(id=>{const n=[...document.querySelectorAll('.watch-channel-settings select')].find(s=>[...s.options].some(o=>o.value===id));n.value=id;n.dispatchEvent(new Event('change',{bubbles:true}));},second.id);
  await click('.task-editor-header [aria-label="保存任务"]');await wait(()=>document.querySelector('.watch-warning')?.textContent.includes('旧关注人绑定'));
  assert.equal((await api('/automations/'+watchTask.id)).current_revision,watchTask.current_revision);
  await click('.watch-warning button','从新目标群重新校验');await wait(()=>document.querySelector('.watch-binding-error')?.textContent.includes('部分旧关注人'));
  assert.equal(await page.evaluate(()=>document.querySelectorAll('.watch-warning').length),1);await shot('10-sender-switch-guard');await click('.watch-warning button','清空旧关注人');await click('.watch-add-person');await wait(()=>document.querySelector('.watch-member-results')?.textContent.includes('ou_new_member'));await click('.watch-member-results input');await click('[aria-label="收起群成员"]');await click('.task-editor-header [aria-label="保存任务"]');await wait(()=>!document.querySelector('#task-form'));
  let switched=await api('/automations/'+watchTask.id);assert.equal(switched.definition.actions.find(a=>a.id==='notify').watchers[0].app_id,'cli_second');
  const daily=connections.find(c=>c.kind==='feishu_app'&&c.config.chat_id==='oc_daily_group');assert(daily);
  const groupTask=await createTask('仅切换目标群验收',[rule()]);await editor(groupTask,'channels');await page.evaluate(id=>{const n=[...document.querySelectorAll('.watch-channel-settings select')].find(s=>[...s.options].some(o=>o.value===id));n.value=id;n.dispatchEvent(new Event('change',{bubbles:true}));},daily.id);
  await click('.task-editor-header [aria-label="保存任务"]');await wait(()=>document.querySelector('.watch-warning')?.textContent.includes('旧关注人绑定'));assert.equal((await api('/automations/'+groupTask.id)).current_revision,groupTask.current_revision);
  await click('.watch-warning button','从新目标群重新校验');await wait(()=>!document.querySelector('.watch-warning'));await click('.task-editor-header [aria-label="保存任务"]');await wait(()=>!document.querySelector('[role=dialog]'));assert.equal((await api('/automations/'+groupTask.id)).definition.actions.find(a=>a.id==='notify').target_id,daily.id);
  await mark(9,'切换 Bot/群后保留旧名单、阻止保存，清理并按新 app_id 重选后可保存');

  const spec={template_id:'fixture_cardkit',template_version_name:'1.0',variables:[]};
  const unsupported=await api('/card-templates','POST',{name:'不支持提及的隔离模板',skill_name:'workbench-demo',source_run_id:original.id,spec},201);
  const supported=await api('/card-templates','POST',{name:'支持关注提及的隔离模板',skill_name:'workbench-demo',source_run_id:original.id,spec:{...spec,mention_var:'watch_mentions'}},201);
  const badAction=actionFor([rule()],{card_mode:'template',card_template_ref:{id:unsupported.id,revision:unsupported.revision}});
  const rejected=await api('/automations','POST',{...primary.definition,name:'禁止无变量模板',actions:[{id:'report',kind:'artifact'},badAction]},422);assert.equal(rejected.error.code,'WATCH_TEMPLATE_UNSUPPORTED');
  for(const kind of ['feishu_webhook','http']){const response=await context.request.post(base+'/api/v1/automations',{data:{...primary.definition,name:'禁止'+kind,actions:[{...actionFor([rule()]),kind}]},headers});assert.equal(response.status(),422);}
  for(const kind of ['feishu_webhook','http']){
    const connection=await api('/connections','POST',{name:'隔离不支持渠道 '+kind,kind,config:{url:'https://example.invalid/never-send'}},201);
    await editor(watchTask,'channels');await page.evaluate(id=>{const n=[...document.querySelectorAll('.watch-channel-settings select')].find(s=>[...s.options].some(o=>o.value===id));n.value=id;n.dispatchEvent(new Event('change',{bubbles:true}));},connection.id);
    await click('.task-editor-header [aria-label="保存任务"]');await wait(()=>document.querySelector('.watch-rule-list button')?.disabled);assert(await page.evaluate(()=>[...document.querySelectorAll('.watch-warning')].some(n=>n.textContent.includes('暂不支持'))));await discardEditor();
  }
  const tpl=await createTask('模板变量验收',[rule()],{actions:[{id:'report',kind:'artifact'},actionFor([rule()],{card_mode:'template',card_template_ref:{id:supported.id,revision:supported.revision}})]});
  const templateRun=await execute(tpl);assert.equal(templateRun.deliveries.length,1);const card=templateRun.context.watch_snapshots.notify.feishu_card;assert(card.data.template_variable.watch_mentions.includes('关注提醒'));assert(card.data.template_variable.watch_mentions.includes('<at id="ou_reviewer">'));
  await editor(tpl,'channels');await page.evaluate(id=>{const s=[...document.querySelectorAll('.watch-channel-settings select')].find(s=>[...s.options].some(o=>o.value.startsWith(id+'@')));s.value=[...s.options].find(o=>o.value.startsWith(id+'@')).value;s.dispatchEvent(new Event('change',{bubbles:true}));},unsupported.id);
  await click('.watch-notification-tabs button','关注与提醒');await wait(()=>document.querySelector('.watch-warning')?.textContent.includes('mention_var'));await click('.task-editor-header [aria-label="保存任务"]');await wait(()=>[...document.querySelectorAll('.watch-error')].some(n=>n.textContent.includes('mention_var')));assert.equal((await api('/automations/'+tpl.id)).current_revision,tpl.current_revision);await shot('11-template-capability-limit');await discardEditor();
  await mark(10,'CardKit mention_var 限制与变量注入，Webhook/HTTP 422 拦截；同次仅一个 Outbox');

  frozen=structuredClone(d2.context.watch_snapshots);
  d=await revise(d,{actions:[{id:'report',kind:'artifact'},actionFor([rule({conditions:[{path:'data.attention',op:'gt',value:9999}]})])]});
  const back=await api('/runs/'+d2.id);assert.deepEqual(back.context.watch_snapshots,frozen);
  await runView(back);assert(await page.evaluate(()=>document.querySelector('.watch-run-evaluations').textContent.includes('2 条触发')));await shot('03-run-snapshot');
  await click('.watch-run-modal .modal-header-actions button','基于此结果预演规则');await wait(()=>!!document.querySelector('[data-watch-panel]'));assert.equal(await page.evaluate(()=>document.querySelector('[aria-label="关注预演历史运行"]').value),d2.id);await simulate();assert(await page.evaluate(()=>document.querySelector('.watch-verdict-card').textContent.includes('未触发')));await discardEditor();
  // A generic Skill-event trigger also follows the same engine/card path.
  const eventTask=await createTask('Skill 事件验收',[rule({kind:'skill_event',conditions:[],event_types:['regression_detected']})]);
  const eventRun=await execute(eventTask,{fixture_events:[{id:'fixture-event',type:'regression_detected',payload:{}}]});assert.equal(ev(eventRun).summary.triggered,1);
  await mark(11,'旧快照与实际卡片 JSON 不变；从历史预演当前规则；Skill-event 通用触发');
  const ownRule=rule({watcher_mode:'override',watchers:[person]});
  const ownTask=await createTask('单独关注人摘要验收',[ownRule],{actions:[{id:'report',kind:'artifact'},actionFor([ownRule],{watchers:[]})]});
  await execute(ownTask,{},'preview');await editor(ownTask);
  await wait(()=>document.querySelector('.watch-default-summary')?.textContent.includes('1 条规则已单独指定共 1 位关注人'));
  await wait(()=>!!document.querySelector('.watch-preview-summary'));await shot('ux-watch-auto-preview-and-override-summary');await discardEditor();
  await editor(d,'channels');
  assert(await page.evaluate(()=>document.querySelector('.notification-timing-owned')?.textContent.includes('关注与提醒')));
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.watch-channel-settings .field-label')].some(label=>label.textContent==='什么时候通知')),false);
  await click('.notification-timing-owned button');await wait(()=>!!document.querySelector('[data-watch-panel]'));await discardEditor();
  assert(first.context.watch_snapshots.notify.feishu_card.body.elements[0].content.includes('**关注提醒**（需要关注的记录）'));
  await page.goto(base+'/#runs');await page.reload();await wait(()=>document.querySelector('.run-history-table')?.textContent.includes('通知与提醒'));
  await wait(()=>[...document.querySelectorAll('.run-notification-badge')].some(badge=>badge.textContent.includes('无法判断')));
  assert(await page.evaluate(()=>[...document.querySelectorAll('.run-notification-badge')].some(badge=>badge.textContent.includes('已发群'))));
  await shot('ux-run-history-reminder-badges');
  await mark('P0-P1-details','empty default watchers explained, timing ownership, named card mentions and run-list uncertain badges');
  const serialized=JSON.stringify(await api('/automations'));assert(!serialized.includes('synthetic-token-not-for-browser'));
  assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  finalTask=d;
  await mark(12,'1440×900 零页面异常/横溢；受控 Agent 与假飞书，零真实模型/消息');
  const result={status:'passed',checks:checks.sort((a,b)=>a.id-b.id),viewport:{width:1440,height:900},pageErrors:errors,screenshots,controlledRunIds:runIds,realModelCalls:0,realFeishuMessages:0,livePortTouched:false,liveDataTouched:false,committed:false,pushed:false,reviewTaskId:finalTask.id,reviewSnapshotRun:d2.id};
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({status:'passed',checks:checks.length,realModelCalls:0,realFeishuMessages:0}));
} catch(error) {await page.screenshot({path:path.join(evidence,'failure.png')});await fs.writeFile(path.join(evidence,'failure.txt'),String(error));console.error(JSON.stringify({pageErrors:errors}));throw error;}
finally{await browser.close();}
