// Isolated desktop acceptance only. Never point this script at the live workbench.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";

const root = process.cwd(), base = process.env.WORKBENCH_BASE_URL || "http://127.0.0.1:8784";
assert(["127.0.0.1", "localhost"].includes(new URL(base).hostname) && ["8784", "8785"].includes(new URL(base).port), "Use isolated fixture ports only");
const fixtureDirectory = path.resolve(process.env.WORKBENCH_FIXTURE_DIR || path.join(root, ".runtime/workbench-ui-acceptance"));
const evidence = path.resolve(process.env.WORKBENCH_EVIDENCE_DIR || path.join(root, ".runtime/workbench-acceptance"));
await fs.mkdir(evidence, { recursive: true });
const { chromium } = await import(pathToFileURL(path.join(root, "frontend/node_modules/playwright/index.mjs")));
const oldChrome = path.join(os.homedir(), ".cache/ms-playwright/chromium-857950/chrome-linux/chrome");
const executablePath = process.env.CHROME_PATH || (await fs.stat(oldChrome).then(v => v.isFile()).catch(() => false) ? oldChrome : undefined);
const browser = await chromium.launch({ headless: true, executablePath, args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => { if (!Object.hasOwn) Object.defineProperty(Object, "hasOwn", { value: (v, k) => Object.prototype.hasOwnProperty.call(v, k) }); });
const fixturePassword = "Workbench-Fixture-2026";
let password;
try { password = (await fs.readFile(path.join(fixtureDirectory, "data/initial-password"), "utf8")).trim(); } catch { password = fixturePassword; }
const login = await context.request.post(base + "/api/v1/auth/login", { data: { username: "admin", password } });
assert.equal(login.status(), 200);
const auth = await login.json();
if (auth.must_change_password) {
  const changed = await context.request.post(base + "/api/v1/auth/password", { data: { password: fixturePassword }, headers: { "X-CSRF-Token": auth.csrf_token } });
  assert.equal(changed.status(), 200);
}
const page = await context.newPage(), errors = [], checks = [];
let offline = false, failIncrementalOnce = true, incrementalFailureInjected = false;
const uiRunModes = [];
page.on("pageerror", error => errors.push(error.message));
await page.route("**/api/v1/**", route => {
  if (offline) return route.abort("connectionfailed");
  const url = new URL(route.request().url());
  if (route.request().method() === "POST" && /\/automations\/[^/]+\/runs$/.test(url.pathname)) uiRunModes.push(route.request().postDataJSON().mode);
  if (failIncrementalOnce && url.pathname.endsWith("/events") && url.searchParams.get("after") === "500") {
    failIncrementalOnce = false; incrementalFailureInjected = true; return route.abort("connectionfailed");
  }
  return route.continue();
});
async function get(url) { const res = await context.request.get(base + "/api/v1" + url); assert.equal(res.status(), 200, url); return res.json(); }
async function wait(predicate, arg) { await page.waitForFunction(predicate, arg, { timeout: 25000 }); }
async function shot(name) { await page.screenshot({ path: path.join(evidence, name + ".png") }); }
async function visit(hash) { await page.goto(base + "/#" + hash, { waitUntil: "domcontentloaded" }); await wait(() => !!document.querySelector(".workspace-sidebar")); }
async function click(selector, text) {
  await page.evaluate(({ selector, text }) => {
    const nodes = [...document.querySelectorAll(selector)];
    const node = text ? nodes.find(n => n.textContent.trim() === text || n.getAttribute("aria-label") === text || (n.matches(".step-tabs button,.history-source button") && n.textContent.includes(text))) : nodes[0];
    if (!node || node.disabled) throw new Error("Unavailable control: " + selector + " / " + text);
    node.click();
  }, { selector, text });
  await page.waitForTimeout(160);
}
async function fill(selector, value) {
  await page.evaluate(({ selector, value }) => {
    const node = document.querySelector(selector);
    const prototype = node.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  }, { selector, value });
}
async function choose(selector, optionText) {
  await page.evaluate(({ selector, optionText }) => {
    const node = document.querySelector(selector);
    const option = [...node.options].find(o => o.textContent.includes(optionText));
    if (!option) throw new Error("Option missing: " + optionText);
    node.value = option.value; node.dispatchEvent(new Event("change", { bubbles: true }));
  }, { selector, optionText });
}
async function rowAction(name, control) {
  await page.evaluate(({ name, control }) => {
    const row = [...document.querySelectorAll(".task-workbench-table tbody tr")].find(r => r.querySelector(".task-name-link")?.dataset.taskName === name);
    const node = [...row.querySelectorAll("button")].find(b => b.textContent.trim() === control || b.dataset.taskName === control || b.getAttribute("aria-label")?.startsWith(control));
    if (!node || node.disabled) throw new Error("Task action unavailable: " + control);
    node.click();
  }, { name, control });
  await page.waitForTimeout(160);
}
async function mark(name) { checks.push(name); console.log("passed=" + name); }

try {
  const settings = await get("/settings");
  assert.equal(settings.instance.build, "workbench-isolated-fixture");
  assert(settings.legacy_sources[0].startsWith(fixtureDirectory));
  let tasks = (await get("/automations")).items;
  const primary = tasks.find(t => t.definition.name === "每日巡检简报"), paused = tasks.find(t => t.definition.name === "停用的日报");
  assert(primary && paused);
  await visit("tasks");
  await wait(() => document.querySelectorAll('.task-switch:not(:disabled)').length >= 3);
  await shot("tasks-desktop");
  await page.setViewportSize({ width: 2560, height: 1440 }); await shot("tasks-wide");
  await page.setViewportSize({ width: 1440, height: 900 });
  await rowAction("每日巡检简报", "停用任务"); await click('[role="dialog"] button', "确认停用");
  await wait(() => !document.querySelector('[role="dialog"]'));
  assert.equal((await get("/automations/" + primary.id)).enabled, false);
  assert(await page.evaluate(()=>[...document.querySelectorAll(".task-workbench-table tr")].find(row=>row.querySelector(".task-name-link")?.dataset.taskName==="每日巡检简报")?.textContent.includes("仍可手动运行")));
  await rowAction("每日巡检简报", "启用任务"); await click('[role="dialog"] button', "确认启用");
  await wait(() => !document.querySelector('[role="dialog"]'));
  assert.equal((await get("/automations/" + primary.id)).enabled, true);
  await rowAction("停用的日报", "启用任务"); await click('[role="dialog"] button', "确认启用");
  await wait(() => !document.querySelector('[role="dialog"]'));
  assert((await get("/automations/" + paused.id)).next_due_ms > Date.now());
  await rowAction("停用的日报", "停用任务"); await click('[role="dialog"] button', "确认停用");
  await wait(() => !document.querySelector('[role="dialog"]'));
  assert.equal((await get("/automations/" + paused.id)).next_due_ms, null);
  await mark("manual-and-scheduled-enable-disable");

  await fill('input[aria-label="搜索任务"]', "不存在的任务");
  await wait(() => document.querySelector(".search-empty")?.textContent.includes("没有匹配"));
  await click(".search-empty button");
  await wait(() => document.querySelectorAll(".task-name-link").length >= 3);
  await rowAction("停用的日报", "停用的日报");
  await wait(() => location.hash.includes("task=") && document.querySelectorAll(".page-runs tbody tr").length === 25);
  const first = await page.evaluate(() => [...document.querySelectorAll(".page-runs tbody tr")].map(n => n.dataset.runId));
  await click(".history-pagination button", "下一页");
  await wait(() => document.querySelector(".history-pagination")?.textContent.includes("26–50"));
  const second = await page.evaluate(() => [...document.querySelectorAll(".page-runs tbody tr")].map(n => n.dataset.runId));
  assert(!first.some(id => second.includes(id)));
  await click(".history-pagination button", "下一页");
  await wait(() => document.querySelector(".history-pagination")?.textContent.includes("51–57"));
  await choose('select[aria-label="筛选运行状态"]', "失败");
  await wait(() => document.querySelectorAll(".page-runs tbody tr").length === 19);
  await shot("task-history-filtered");
  await click(".page-runs tbody tr:first-child button", "查看结果");
  await wait(() => document.querySelectorAll(".timeline > div").length > 500);
  assert.equal(await page.evaluate(() => document.querySelectorAll(".timeline > div").length), 606);
  assert(incrementalFailureInjected, "The incremental-read failure recovery was exercised");
  await shot("long-run-logs");
  await click('[role="dialog"] header button[aria-label="关闭"]');
  await mark("task-history-links-filtering-pagination-and-606-events");

  await visit("tasks"); await wait(() => !!document.querySelector(".task-name-link"));
  await rowAction("每日巡检简报", "编辑");
  await fill('#task-form [data-step="0"] input', "未保存的改名");
  await click('.task-editor-header button', '取消');
  await wait(() => document.querySelectorAll('[role="dialog"]').length === 1);
  await click('[role="dialog"] button', "继续编辑");
  assert.equal(await page.evaluate(() => document.querySelector('#task-form [data-step="0"] input').value), "未保存的改名");
  await page.keyboard.press("Escape");
  await wait(() => document.querySelectorAll('[role="dialog"]').length === 1);
  await click('[role="dialog"] button', "放弃修改");
  await wait(() => !document.querySelector('[role="dialog"]'));
  assert.equal((await get("/automations/" + primary.id)).definition.name, "每日巡检简报");
  await rowAction("每日巡检简报", "编辑");
  await click(".skill-update-notice button");
  await wait(() => document.querySelectorAll(".version-comparison pre").length === 2);
  await shot("skill-version-comparison");
  await click('[role="dialog"] button', "使用此版本");
  await shot("ux-step-1");
  assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.task-step-narrow')).maxWidth), "760px");
  assert.equal(await page.evaluate(()=>document.querySelector('.task-environment-summary button').getAttribute('aria-expanded')), "false");
  // Existing tasks can save directly from step one; keep a later visit for channel checks.
  await click('.task-editor-header [aria-label="保存任务"]');await wait(()=>!document.querySelector('#task-form'));
  assert.equal((await get('/automations/'+primary.id)).definition.skill_version,(await get('/skills')).items.find(s=>s.name==='workbench-demo').version);
  await rowAction('每日巡检简报','编辑');
  const headerPosition=await page.evaluate(()=>{const r=document.querySelector('.task-editor-header [aria-label="保存任务"]').getBoundingClientRect();return {x:r.x,y:r.y};});
  await click(".step-tabs button", "触发计划");
  await wait(()=>!!document.querySelector('[data-schedule-preview] strong'));
  await shot('ux-step-2-manual');
  await click(".step-tabs button", "结果与通知");
  assert.deepEqual(await page.evaluate(()=>{const r=document.querySelector('.task-editor-header [aria-label="保存任务"]').getBoundingClientRect();return {x:r.x,y:r.y};}),headerPosition);
  assert.equal(await page.evaluate(()=>!!document.querySelector('.task-editor-page')&&!document.querySelector('.watch-task-modal')),true);
  await click(".summary-heading button", "核对配置");
  await wait(() => !!document.querySelector(".configuration-check-result"));
  await shot("task-configuration");
  await click('.task-editor-header [aria-label="保存任务"]');
  await wait(() => !document.querySelector('#task-form'));
  const skill = (await get("/skills")).items.find(s => s.name === "workbench-demo");
  assert.equal((await get("/automations/" + primary.id)).definition.skill_version, skill.version);
  await mark("draft-protection-version-review-and-effective-configuration");
  await rowAction('停用的日报','编辑');await click('.step-tabs button','触发计划');
  await page.evaluate(()=>{const label=[...document.querySelectorAll('#task-form .field-label')].find(n=>n.textContent==='Cron 表达式');const node=document.getElementById(label.htmlFor);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(node,'0 22 * * *');node.dispatchEvent(new Event('input',{bubbles:true}));});
  await wait(()=>document.querySelector('[data-schedule-preview]')?.textContent.includes('每天 22:00')&&document.querySelectorAll('[aria-label="未来三次触发时间"] li').length===3);
  await shot('ux-step-2-schedule');
  await click('.step-tabs button','结果与通知');
  const target=(await get('/connections')).items.find(c=>c.kind==='feishu_app'&&c.config.app_id==='cli_test');
  await page.evaluate(id=>{const label=[...document.querySelectorAll('#task-form .field-label')].find(n=>n.textContent==='将结果通知到');const node=document.getElementById(label.htmlFor);node.value=id;node.dispatchEvent(new Event('change',{bubbles:true}));},target.id);
  await shot('ux-step-3-channels');
  const channelHeight=await page.evaluate(()=>document.querySelector('.watch-channel-form').getBoundingClientRect().height);
  await click('.notification-picker-toggle');await wait(()=>!!document.querySelector('.task-target-picker'));
  assert.equal(await page.evaluate(()=>document.querySelector('.watch-channel-form').getBoundingClientRect().height),channelHeight);
  await shot('ux-target-picker');await click('.task-target-picker footer button');
  await fill('#task-form [data-step="0"] input','跨页保留的任务草稿');
  const popupEvent=context.waitForEvent('page');await click('.task-card-style .text-button','预览与设计此 Skill 的卡片');const cardPage=await popupEvent;
  await cardPage.waitForFunction(()=>!!document.querySelector('.task-return-link'));
  assert((await cardPage.evaluate(()=>document.querySelector('.task-return-link').textContent)).includes('跨页保留的任务草稿'));
  cardPage.once('dialog',dialog=>dialog.accept());await cardPage.evaluate(()=>document.querySelector('.task-return-link').click());
  await cardPage.waitForFunction(()=>!!document.querySelector('#task-form'));
  assert.equal(await cardPage.evaluate(()=>document.querySelector('#task-form [data-step="0"] input').value),'跨页保留的任务草稿');
  assert.equal(await cardPage.evaluate(()=>document.querySelector('.step-tabs button.current').textContent.includes('结果与通知')),true);
  await cardPage.screenshot({path:path.join(evidence,'ux-task-draft-return.png')});await cardPage.close();
  await click('.task-editor-header button','取消');await click('[role="dialog"] button','放弃修改');await wait(()=>!document.querySelector('#task-form'));
  await mark('stable-editor-three-steps-schedule-preview-picker-and-card-return');
  await page.evaluate(()=>{const row=[...document.querySelectorAll('.task-workbench-table tr')].find(r=>r.textContent.includes('每日巡检简报'));row.querySelector('.task-more-actions').open=true;});
  await rowAction('每日巡检简报','复制任务');await wait(()=>!!document.querySelector('#task-form'));
  assert.equal(await page.evaluate(()=>document.querySelector('.task-editor-save input').checked),false);
  assert((await page.evaluate(()=>document.querySelector('#task-form [data-step="0"] input').value)).endsWith('副本'));
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.step-tabs button')].filter(button=>button.disabled).length),2);
  await click('.task-editor-wizard button','下一步');await click('.task-editor-wizard button','下一步');
  assert.equal(await page.evaluate(()=>document.querySelector('.task-editor-header [aria-label="保存任务"]').disabled),false);
  await click('.task-editor-wizard button','创建任务');await wait(()=>!document.querySelector('#task-form'));
  const savedCopies=(await get('/automations')).items.filter(task=>task.definition.name==='每日巡检简报 · 副本');
  assert.equal(savedCopies.length,1);assert.equal(savedCopies[0].enabled,false);
  await mark('copy-task-prefilled-disabled-and-new-task-guidance');
  await choose('[aria-label="任务 Skill 筛选"]','巡检业务 Skill');
  assert.equal(await page.evaluate(()=>document.querySelector('[aria-label="任务 Skill 筛选"]').value),'workbench-demo');
  await choose('[aria-label="任务目标群筛选"]','仅保存报告');await wait(()=>!!document.querySelector('.task-name-link'));
  await choose('[aria-label="任务目标群筛选"]','全部');await choose('[aria-label="任务 Skill 筛选"]','全部');
  const noRunBefore=(await get('/runs?limit=100')).items.length;
  assert.equal(await page.evaluate(()=>[...document.querySelectorAll('.task-row-actions button')].some(button=>button.textContent.includes('试跑')||button.textContent.includes('正式运行'))),false);
  await rowAction('每日巡检简报','运行一次');await wait(()=>!!document.querySelector('[role="dialog"]'));
  assert.equal((await get('/runs?limit=100')).items.length,noRunBefore);
  await click('[role="dialog"] button','取消');assert.equal((await get('/runs?limit=100')).items.length,noRunBefore);
  await mark('skill-destination-filters-and-normal-run-confirmation');



  // The only run action must execute and deliver by the saved notification config.
  const notifyTarget = (await get('/connections')).items.find(target=>target.kind==='feishu_app'&&target.config.app_id==='cli_test');
  assert(notifyTarget);
  const createdResponse=await context.request.post(base+'/api/v1/automations',{headers:{'X-CSRF-Token':auth.csrf_token},data:{...primary.definition,name:'运行与通知验收',enabled:false,trigger:{kind:'manual'},actions:[{id:'report',kind:'artifact',when:'always'},{id:'notify',kind:'feishu_app',target_id:notifyTarget.id,target_revision:notifyTarget.revision,card_mode:'auto',when:'always'}]}});
  assert.equal(createdResponse.status(),201);const normalTask=await createdResponse.json();
  await visit('tasks');await wait(()=>[...document.querySelectorAll('.task-name-link')].some(node=>node.dataset.taskName==='运行与通知验收'));
  await rowAction('运行与通知验收','运行一次');await wait(()=>!!document.querySelector('[role="dialog"]'));
  await click('[role="dialog"] button','确认运行');await wait(()=>location.hash.includes('run='));
  const normalRunId=await page.evaluate(()=>new URLSearchParams(location.hash.split('?')[1]).get('run'));
  let normalRun;
  for(let i=0;i<150;i++){normalRun=await get('/runs/'+normalRunId);if(normalRun.status==='completed'&&normalRun.deliveries[0]?.status==='sent')break;await page.waitForTimeout(100);}
  assert.equal(normalRun.mode,'execute');assert.equal(normalRun.status,'completed');assert.equal(normalRun.deliveries.length,1);assert.equal(normalRun.deliveries[0].status,'sent');
  assert.deepEqual(uiRunModes,['execute']);
  assert.equal((await get('/automations/'+normalTask.id)).enabled,false);
  await wait(()=>!!document.querySelector('[role="dialog"]'));await shot('gemini-normal-run-and-delivery');
  await click('[role="dialog"] header button[aria-label="关闭"]');await visit('tasks');
  await mark('single-run-action-executes-and-delivers-without-enabling-schedule');

  const beforeRuns = (await get("/runs?limit=100")).items.length;
  await click(".head-actions button", "从旧版导入");
  await click('[role="dialog"] button', "只读预览");
  await wait(() => !!document.querySelector('.legacy-task-list input:not(:disabled)'));
  await click('.legacy-task-list input:not(:disabled)');
  const engine = (await get("/connections")).items.find(c => c.name === "隔离 Agent");
  await page.evaluate(id => { const label = [...document.querySelectorAll('[role="dialog"] label')].find(n => n.textContent === "运行引擎"); const node = document.getElementById(label.htmlFor); node.value = id; node.dispatchEvent(new Event("change", { bubbles: true })); }, engine.id);
  await shot("legacy-import-preview");
  await click('[role="dialog"] button', "导入并保持停用");
  await wait(() => !document.querySelector('[role="dialog"]'));
  tasks = (await get("/automations")).items;
  const imported = tasks.find(t => t.source?.kind === "cody_legacy");
  assert(imported && !imported.enabled && imported.next_due_ms === null);
  assert.equal(imported.source.history_count, 1);
  assert.equal((await get("/runs?limit=100")).items.length, beforeRuns);
  await rowAction("旧版每日简报", "旧版每日简报");
  await wait(() => !!document.querySelector(".history-source"));
  await click(".history-source button", "旧版历史");
  await wait(() => document.querySelector(".page-runs tbody")?.textContent.includes("aaaaaaaa"));
  await click(".page-runs tbody button", "查看结果");
  await wait(() => document.querySelector('[role="dialog"]')?.textContent.includes("旧版已经生成的报告"));
  await shot("legacy-history");
  await click('[role="dialog"] header button[aria-label="关闭"]');
  await mark("legacy-import-disabled-with-frozen-history-no-replay");

  await visit("cards");
  await wait(() => !!document.querySelector(".studio-preview-paper article"));
  await page.evaluate(() => { const node = [...document.querySelectorAll('select')].find(n => [...n.options].some(o => o.value === "blue") && [...n.options].some(o => o.value === "purple")); if (node) { node.value = "blue"; node.dispatchEvent(new Event("change", { bubbles: true })); } });
  // Theme controls are reached from the existing outline properties.
  let comparisonEnabled = await page.evaluate(() => [...document.querySelectorAll('.card-preview-toolbar button')].some(n => n.textContent === "对比调整" && !n.disabled));
  if (!comparisonEnabled) {
    await click(".studio-outline button", "标题与基础样式");
    await page.evaluate(() => { const node = [...document.querySelectorAll('select')].find(n => [...n.options].some(o => o.value === "blue") && [...n.options].some(o => o.value === "purple")); if (!node) throw new Error("Theme selector unavailable"); node.value = "blue"; node.dispatchEvent(new Event("change", { bubbles: true })); });
  }
  await wait(() => [...document.querySelectorAll('.card-preview-toolbar button')].some(n => n.textContent === "对比调整" && !n.disabled));
  await click(".card-preview-toolbar button", "对比调整");
  await wait(() => document.querySelectorAll(".card-comparison > section article").length >= 2);
  await shot("card-comparison");
  await click('[role="dialog"] button', "返回继续调整");
  await click(".studio-statusbar button");
  await wait(() => document.querySelector('[role="dialog"]')?.textContent.includes("固定修订不会自动升级"));
  await click('[role="dialog"] button', "知道了");
  await choose(".studio-assistant select", "隔离 Agent");
  await fill("#card-design-instruction", "标题改成紫色，三列指标");
  await click(".studio-assistant button", "生成调整");
  await wait(() => document.body.textContent.includes("模型调整已加入预览"));
  await click(".studio-heading button", "保存样式");
  await wait(() => document.querySelector(".studio-statusbar")?.textContent.includes("当前样式已保存"));
  await shot("card-studio");
  await mark("card-before-after-impact-preview-and-controlled-cli-adjustment");
  await click('.studio-mode-switch button','CardKit 官方模板');await wait(()=>!!document.querySelector('.template-context-toolbar'));
  assert.equal(await page.evaluate(()=>document.querySelector('.template-builder-grid').children.length),2);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await shot('ux-cardkit-two-panels');
  await visit('skills');await wait(()=>!!document.querySelector('.skill-card'));
  assert(await page.evaluate(()=>[...document.querySelectorAll('.skill-card .tool-pills')].every(node=>node.children.length<=2)));
  assert(await page.evaluate(()=>!!document.querySelector('.skill-create-task')));
  await mark('cardkit-top-selector-and-skill-library-reduced-noise');


  await visit("tasks"); await wait(() => !!document.querySelector('.task-switch:not(:disabled)'));
  offline = true;
  await wait(() => document.querySelector(".connection-banner")?.textContent.includes("连接中断"));
  assert.equal(await page.evaluate(() => document.querySelectorAll('.task-switch:not(:disabled)').length), 0);
  await page.evaluate(() => document.querySelector('.workspace-account summary').click());
  await shot("offline-feedback");
  assert(!await page.evaluate(() => document.querySelector('.workspace-service').textContent.includes("服务运行中")));
  offline = false;
  await click(".connection-banner button", "重新连接");
  await wait(() => !document.querySelector(".connection-banner") && !!document.querySelector('.task-switch:not(:disabled)'));
  await mark("connection-loss-stale-state-protection-and-recovery");
  assert.deepEqual(errors, []);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(overflow, false);
  await fs.writeFile(path.join(evidence, "result.json"), JSON.stringify({ status: "passed", checks, pageErrors: errors, horizontalOverflow: overflow, realModelCalls: 0, realFeishuMessages: 0 }, null, 2));
  console.log(JSON.stringify({ status: "passed", checks: checks.length, realFeishuMessages: 0 }));
} catch (error) {
  await shot("failure");
  await fs.writeFile(path.join(evidence, "failure.txt"), String(error));
  console.error(JSON.stringify({ pageErrors: errors }));
  console.error(error); process.exitCode = 1;
} finally {
  await browser.close();
}
