// Run against the isolated Codex UI fixture, never the user's preview instance.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium}=await import(process.env.CODY_PLAYWRIGHT_MODULE||'../frontend/node_modules/playwright/index.mjs');
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture=path.join(root,'.runtime/codex-ui');
const evidence=path.join(root,'.runtime/codex-browser-evidence');
const base='http://127.0.0.1:8771';
await fs.mkdir(evidence,{recursive:true});
const checkProgress=process.env.CODY_UI_TEST_PROGRESS==='1';
if(checkProgress)await fs.unlink(path.join(fixture,'workspace/continue')).catch(()=>{});
const context=await chromium.launchPersistentContext(path.join(root,'.runtime/codex-browser-profile'),{headless:true,executablePath:process.env.CHROME_PATH,args:['--no-sandbox'],viewport:{width:1440,height:900},acceptDownloads:true});
await context.addInitScript(()=>{if(!Object.hasOwn)Object.defineProperty(Object,'hasOwn',{value:(object,key)=>Object.prototype.hasOwnProperty.call(object,key),writable:true,configurable:true})});
const page=context.pages()[0]||await context.newPage();
const errors=[];page.on('pageerror',e=>errors.push(e.message));
try{
  let password;
  try{password=(await fs.readFile(path.join(fixture,'data/initial-password'),'utf8')).trim()}
  catch{password=JSON.parse(await fs.readFile(path.join(fixture,'login.json'),'utf8')).password}
  const logged=await context.request.post(base+'/api/v1/auth/login',{data:{username:'admin',password}});
  assert.equal(logged.status(),200);
  const session=await logged.json();
  if(session.must_change_password){
    password='Only-Codex-UI-Test-Password-2026';
    const changed=await context.request.post(base+'/api/v1/auth/password',{data:{password},headers:{'X-CSRF-Token':session.csrf_token}});
    assert.equal(changed.status(),200);
    await fs.writeFile(path.join(fixture,'login.json'),JSON.stringify({username:'admin',password}),{mode:0o600});
  }
  await page.goto(base);
  await page.getByRole('button',{name:'工作区与引擎',exact:true}).click();
  await page.getByRole('button',{name:'添加运行引擎',exact:true}).click();
  const stamp=Date.now(),engineName='指定 Codex '+stamp,workspaceName='独立工作区 '+stamp,taskName='无 Key 简报 '+stamp;
  await page.getByLabel('名称',{exact:true}).fill(engineName);
  await page.getByLabel('Codex 程序路径',{exact:true}).fill(path.join(fixture,'my codex binary'));
  await page.getByLabel('Codex 登录目录（可选）',{exact:true}).fill(path.join(fixture,'auth-home'));
  await page.getByRole('button',{name:'保存连接',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  await page.locator('.connection-row').filter({hasText:engineName}).getByRole('button',{name:'检查引擎',exact:true}).click();
  await page.getByRole('button',{name:'添加工作区',exact:true}).click();
  await page.getByLabel('名称',{exact:true}).fill(workspaceName);
  await page.getByLabel('Agent 工作目录',{exact:true}).fill(path.join(fixture,'workspace'));
  if(checkProgress){await page.getByText('CLI 环境变量与 MCP',{exact:true}).click();await page.getByLabel('附加环境变量（JSON 对象）',{exact:true}).fill(JSON.stringify({CODEX_TEST_MODE:'progress-pause'}));}
  await page.getByRole('button',{name:'保存连接',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  await page.screenshot({path:path.join(evidence,'workspaces-and-engines.png')});
  await page.getByRole('button',{name:'Skill 库',exact:true}).click();
  const skill=page.locator('.skill-card').filter({has:page.getByRole('heading',{name:'工作目录简报',exact:true})});
  await skill.getByRole('button',{name:/用此 Skill 创建任务/}).click();
  await page.getByLabel('任务名称',{exact:true}).fill(taskName);
  await page.getByLabel('运行引擎',{exact:true}).selectOption('cody');
  await page.getByLabel('模型服务',{exact:true}).waitFor();
  await page.getByLabel('运行引擎',{exact:true}).selectOption({label:engineName});
  await page.getByLabel('工作区',{exact:true}).selectOption({label:workspaceName});
  assert.equal(await page.getByLabel('模型服务',{exact:true}).count(),0);
  await page.getByLabel('这次希望 Agent 做什么',{exact:true}).fill('读取 records.json 并生成有依据的简报，不修改资料，不发送消息。');
  await page.screenshot({path:path.join(evidence,'task-with-codex.png')});
  await page.getByRole('button',{name:'下一步',exact:true}).click();
  await page.getByRole('button',{name:'下一步',exact:true}).click();
  await page.getByRole('button',{name:'保存任务',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  await page.reload();
  const tasks=await (await context.request.get(base+'/api/v1/automations')).json();
  const task=tasks.items.find(t=>t.definition.name===taskName);
  assert.equal(task.definition.executor,'codex');assert.equal(task.definition.model_ref,null);
  assert.notEqual(task.definition.engine_ref.id,task.definition.environment_ref.id);
  const row=page.locator('tbody tr').filter({has:page.getByRole('button',{name:taskName,exact:true})});
  await row.getByRole('button',{name:'编辑',exact:true}).click();
  assert.equal(await page.getByLabel('运行引擎',{exact:true}).locator('option:checked').textContent(),engineName);
  assert.equal(await page.getByLabel('工作区',{exact:true}).locator('option:checked').textContent(),workspaceName);
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await row.getByRole('button',{name:'预览',exact:true}).click();
  if(checkProgress){
    await page.getByRole('heading',{name:'工具已返回，Agent 继续处理',exact:true}).waitFor({timeout:15000});
    await page.getByText(/已运行 \d+ 秒 \/ 上限/).waitFor();
    assert.equal(await page.getByRole('heading',{name:'CLI 测试报告',exact:true}).count(),0);
    await page.screenshot({path:path.join(evidence,'live-progress.png')});
    await fs.writeFile(path.join(fixture,'workspace/continue'),'continue');
  }
  await page.getByRole('heading',{name:'CLI 测试报告',exact:true}).waitFor({timeout:30000});
  await page.getByText('实际读取记录 3',{exact:true}).waitFor();
  await page.screenshot({path:path.join(evidence,'codex-report.png')});
  const cdp=await context.newCDPSession(page);
  await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:evidence});
  await fs.unlink(path.join(evidence,'report.md')).catch(()=>{});
  await page.getByRole('link',{name:'下载报告',exact:true}).click();
  for(let i=0;i<100;i++){try{await fs.access(path.join(evidence,'report.md'));break}catch{await new Promise(r=>setTimeout(r,100))}}
  assert.match(await fs.readFile(path.join(evidence,'report.md'),'utf8'),/实际读取记录 3/);
  await page.getByRole('button',{name:'关闭',exact:true}).last().click();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'新建任务',exact:true}).click();
  await page.waitForTimeout(300);
  await page.screenshot({path:path.join(evidence,'codex-task-mobile.png')});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.deepEqual(errors,[]);
  await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({status:'passed',taskId:task.id,checks:['custom CLI path and login directory','independent workspace','no model/API key','save and reload','actual controlled CLI subprocess','report download','mobile dialog',...(checkProgress?['live tool progress and elapsed time before result']:[])],externalModelCalls:0},null,2));
  console.log('Codex 页面验证通过：引擎与工作区独立配置、无 Key 预览、保存读回与报告下载。');
}catch(error){await page.screenshot({path:path.join(evidence,'failure.png')});console.error(error);console.error(errors);process.exitCode=1}
finally{await context.close()}
