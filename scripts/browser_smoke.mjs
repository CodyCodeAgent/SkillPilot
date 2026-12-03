// Isolated UI fixture: controlled model, actual SDK/tools, no real notifications.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium}=await import(process.env.CODY_PLAYWRIGHT_MODULE||'../frontend/node_modules/playwright/index.mjs');

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture=path.join(root,'.runtime/ui-test');
const evidence=path.join(root,'.runtime/browser-evidence');
const url=process.env.CODY_UI_TEST_URL||'http://127.0.0.1:8771';
assert.equal(new URL(url).hostname,'127.0.0.1');
await fs.mkdir(evidence,{recursive:true});
const context=await chromium.launchPersistentContext(path.join(root,'.runtime/browser-profile'),{headless:true,executablePath:process.env.CHROME_PATH,args:['--no-sandbox'],viewport:{width:1440,height:900},acceptDownloads:true});
await context.addInitScript(()=>{if(!Object.hasOwn)Object.defineProperty(Object,'hasOwn',{value:(object,key)=>Object.prototype.hasOwnProperty.call(object,key),writable:true,configurable:true})});
const errors=[];
const page=context.pages()[0]||await context.newPage();
page.on('pageerror',e=>errors.push(e.message));
let password;
try {password=(await fs.readFile(path.join(fixture,'data/initial-password'),'utf8')).trim();}
catch {password=JSON.parse(await fs.readFile(path.join(fixture,'login.json'),'utf8')).password;}
const response=await context.request.post(url+'/api/v1/auth/login',{data:{username:'admin',password}});
assert.equal(response.status(),200);
const session=await response.json();
if(session.must_change_password){
  password='Only-UI-Testing-Password-2026';
  const changed=await context.request.post(url+'/api/v1/auth/password',{data:{password},headers:{'X-CSRF-Token':session.csrf_token}});
  assert.equal(changed.status(),200);
  await fs.writeFile(path.join(fixture,'login.json'),JSON.stringify({username:'admin',password}),{mode:0o600});
}
await context.storageState({path:path.join(fixture,'session.json')});
await fs.chmod(path.join(fixture,'session.json'),0o600);
const stamp=Date.now();
const skillName='browser-skill-'+stamp;
const taskName='浏览器验证：Agent 按 Skill 取数 '+stamp;
try {
  await page.goto(url);
  await page.getByRole('button',{name:'Skill 库',exact:true}).click();
  await page.getByRole('button',{name:'新建 Skill',exact:true}).click();
  await page.getByLabel('Skill 名称（英文 ID）').fill(skillName);
  await page.getByLabel('中文名称').fill('浏览器发布的指令 Skill');
  await page.getByLabel('用途说明').fill('Agent 按说明自行选择工具取得资料。');
  await page.getByLabel(/SKILL.md · 给 Agent/).fill('请按任务要求，使用已授权 CLI 或 MCP 取得实际资料并形成有来源的结果。');
  await page.getByRole('button',{name:'校验并发布',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  await page.reload();
  await page.getByRole('button',{name:'Skill 库',exact:true}).click();
  await page.getByRole('heading',{name:'浏览器发布的指令 Skill'}).first().waitFor();
  await page.screenshot({path:path.join(evidence,'skills-desktop.png')});
  const proof=page.locator('.skill-card').filter({has:page.getByRole('heading',{name:'工具链验证',exact:true})});
  await proof.getByRole('button',{name:/用此 Skill 创建任务/}).click();
  await page.getByLabel('任务名称',{exact:true}).fill(taskName);
  await page.getByLabel('这次希望 Agent 做什么').fill('按 Skill 调用 scripts/collect.py，读取工作目录 records.json 的实际记录数并生成报告。');
  await page.getByLabel('运行引擎',{exact:true}).selectOption('cody');
  await page.getByLabel('模型服务',{exact:true}).selectOption({label:'受控测试模型'});
  await page.getByLabel('工作区',{exact:true}).selectOption({label:'测试工作目录'});
  await page.locator('.step-tabs button').nth(2).click();
  await page.getByRole('button',{name:'保存任务',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  await page.getByRole('button',{name:/自动化任务/}).first().click();
  await page.reload();
  const row=page.locator('tbody tr').filter({has:page.getByRole('button',{name:taskName,exact:true})});
  await row.waitFor();
  await page.screenshot({path:path.join(evidence,'tasks-desktop.png')});
  await row.getByRole('button',{name:'预览',exact:true}).click();
  await page.getByRole('heading',{name:'Skill 工具链验证',exact:true}).waitFor({timeout:45000});
  await page.getByText('Agent 通过 Skill 脚本实际读取了 7 条测试记录。',{exact:true}).waitFor();
  let downloadedName='report.md';
  if(process.env.CODY_BROWSER_LEGACY==='1'){
    const cdp=await context.newCDPSession(page);
    await cdp.send('Page.setDownloadBehavior',{behavior:'allow',downloadPath:evidence});
    await fs.unlink(path.join(evidence,'report.md')).catch(()=>{});
    await page.getByRole('link',{name:'下载报告',exact:true}).click();
    for(let i=0;i<100;i++){try{await fs.access(path.join(evidence,'report.md'));break}catch{await new Promise(r=>setTimeout(r,100))}}
  }else{
    const downloadPromise=page.waitForEvent('download');
    await page.getByRole('link',{name:'下载报告',exact:true}).click();
    const download=await downloadPromise;
    downloadedName=download.suggestedFilename();
    await download.saveAs(path.join(evidence,'report.md'));
  }
  assert.match(await fs.readFile(path.join(evidence,'report.md'),'utf8'),/实际读取了 7 条/);
  await page.getByText('Agent 流程已结束；取数是否完整、业务是否达成，请查看下方报告与提示。',{exact:true}).waitFor();
  await page.screenshot({path:path.join(evidence,'agent-result-desktop.png')});
  await page.getByRole('button',{name:'调整任务',exact:true}).click();
  assert.equal(await page.getByLabel('任务名称',{exact:true}).inputValue(),taskName);
  await page.getByText(/工具同时受 Skill 和环境限制/).waitFor();
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  await page.screenshot({path:path.join(evidence,'tasks-mobile.png')});
  const previewBounds=await row.getByRole('button',{name:'预览',exact:true}).boundingBox();
  assert(previewBounds && previewBounds.x>=0 && previewBounds.x+previewBounds.width<=390,'手机任务操作必须在视口内');
  await page.getByRole('button',{name:'新建任务',exact:true}).click();
  await page.waitForTimeout(300);
  await page.screenshot({path:path.join(evidence,'task-editor-mobile.png')});
  await page.getByRole('button',{name:'下一步',exact:true}).click();
  await page.getByLabel('何时唤醒 Agent').waitFor();
  await page.getByRole('button',{name:'下一步',exact:true}).click();
  await page.getByRole('button',{name:'保存任务',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await fs.writeFile(path.join(evidence,'browser-result.json'),JSON.stringify({status:'passed',skillName,taskName,download:downloadedName,consoleErrors:errors,model:'controlled local provider; actual SDK and tools',browserCompatibility:'Chromium 90 with standard Object.hasOwn polyfill in test context'},null,2));
  assert.deepEqual(errors,[]);
  console.log('浏览器流程通过：发布 Skill、保存刷新读回、Agent 预览、真实报告下载与窄屏检查。');
} catch(error) {
  await page.screenshot({path:path.join(evidence,'failure.png')});
  console.error(error); console.error("Browser runtime errors:",errors);
  process.exitCode=1;
} finally {await context.close();}
