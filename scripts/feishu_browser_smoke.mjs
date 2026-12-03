// Isolated fixture on 8773 only. Its Feishu CLI and messages are synthetic.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture = path.join(root, ".runtime/feishu-ui");
const evidence = path.join(root, ".runtime/feishu-browser-evidence");
const base = "http://127.0.0.1:8773";
const { chromium } = await import(process.env.CODY_PLAYWRIGHT_MODULE || "../frontend/node_modules/playwright/index.mjs");
await fs.mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH, args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => { if (!Object.hasOwn) Object.defineProperty(Object, "hasOwn", { value: (object, key) => Object.prototype.hasOwnProperty.call(object, key) }); });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  let password;
  try { password = (await fs.readFile(path.join(fixture, "data/initial-password"), "utf8")).trim(); }
  catch { password = JSON.parse(await fs.readFile(path.join(fixture, "login.json"), "utf8")).password; }
  const response = await context.request.post(base + "/api/v1/auth/login", { data: { username: "admin", password } });
  assert.equal(response.status(), 200);
  const login = await response.json();
  if (login.must_change_password) {
    password = "Only-Feishu-UI-Test-Password-2026";
    assert.equal((await context.request.post(base + "/api/v1/auth/password", { data: { password }, headers: { "X-CSRF-Token": login.csrf_token } })).status(), 200);
    await fs.writeFile(path.join(fixture, "login.json"), JSON.stringify({ password }), { mode: 0o600 });
  }
  await page.goto(base + "/#targets");
  await page.getByRole("heading", { name: "通知渠道", exact: true }).waitFor();
  await page.locator(".platform-account").getByText("工作台账号：", { exact: false }).waitFor();
  await page.getByText("测试用户", { exact: true }).waitFor();
  await page.getByText("日报助手", { exact: true }).waitFor();
  await page.getByRole("button", { name: "选择飞书通知群", exact: true }).click();
  await page.getByRole("button", { name: "读取可通知的群", exact: true }).click();
  const group = page.locator('select[aria-label="目标群"]');
  await group.selectOption("oc_test_group");
  await page.screenshot({ path: path.join(evidence, "select-group.png") });
  await page.getByRole("button", { name: "使用这个通知群", exact: true }).click();
  await page.locator(".feishu-destination-picker").waitFor({ state: "hidden" });
  await page.locator(".channel-target strong").filter({ hasText: "通知联调测试群" }).waitFor();
  await page.screenshot({ path: path.join(evidence, "channel-connected.png") });
  const connections = await (await context.request.get(base + "/api/v1/connections")).json();
  const target = connections.items.find((value) => value.config.chat_id === "oc_test_group");
  assert.equal(target.config.bot_name, "日报助手");
  assert.equal(target.config.transport, "lark_cli");

  await page.getByRole("button", { name: "自动化任务", exact: false }).first().click();
  await page.getByRole("button", { name: "监控日报（受控测试）", exact: true }).click();
  await page.getByRole("button", { name: "下一步", exact: true }).click();
  await page.getByRole("button", { name: "下一步", exact: true }).click();
  await page.getByLabel("将结果通知到", { exact: true }).selectOption("");
  await page.locator(".task-notification-summary.unconfigured").waitFor();
  await page.screenshot({ path: path.join(evidence, "task-unconfigured.png") });
  await page.getByLabel("将结果通知到", { exact: true }).selectOption(target.id);
  await page.locator(".task-notification-summary").getByText("飞书 · 日报助手 → 通知联调测试群", { exact: true }).waitFor();
  await page.screenshot({ path: path.join(evidence, "task-destination.png") });
  await page.getByRole("button", { name: "保存任务", exact: true }).click();
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.reload();
  const taskRow = page.locator("tbody tr").filter({ has: page.getByRole("button", { name: "监控日报（受控测试）", exact: true }) });
  await taskRow.locator(".task-destination").filter({ hasText: "飞书 · 日报助手 → 通知联调测试群" }).waitFor();
  const tasks = await (await context.request.get(base + "/api/v1/automations")).json();
  const task = tasks.items.find((value) => value.definition.name === "监控日报（受控测试）");
  assert.equal(task.definition.actions.find((a) => a.target_id)?.target_id, target.id);
  assert.equal(task.enabled, false);

  await taskRow.getByRole("button", { name: "预览", exact: true }).click();
  await page.getByRole("heading", { name: "CLI 测试报告", exact: true }).waitFor();
  await page.locator(".run-notification").getByText("本次为预览，不发送平台通知。", { exact: true }).waitFor();
  const previewId = (await page.locator(".modal .footer-note").textContent()).trim();
  const preview = await (await context.request.get(base + "/api/v1/runs/" + previewId)).json();
  assert.equal(preview.deliveries.length, 0);
  const report = await context.request.get(base + "/api/v1/runs/" + previewId + "/artifacts/" + preview.artifacts[0].id + "/download");
  assert.match(await report.text(), /实际读取记录 3/);
  await page.getByRole("button", { name: "关闭", exact: true }).last().click();
  await taskRow.getByRole("button", { name: "正式运行", exact: true }).click();
  await page.getByRole("button", { name: "启动 Agent 并执行", exact: true }).click();
  await page.locator(".run-notification .badge.sent").waitFor({ timeout: 30000 });
  await page.locator(".run-notification").getByText("飞书 · 日报助手 → 通知联调测试群", { exact: true }).waitFor();
  assert.equal(await page.locator(".run-notification").evaluate((node) => node.getBoundingClientRect().top < document.querySelector(".report-heading").getBoundingClientRect().top), true);
  await page.screenshot({ path: path.join(evidence, "run-notification.png") });
  await page.getByRole("button", { name: "关闭", exact: true }).last().click();

  await page.getByRole("button", { name: "通知渠道", exact: true }).click();
  await page.getByRole("button", { name: "重新授权", exact: true }).click();
  await page.getByAltText("飞书登录授权二维码").waitFor();
  assert.match(await page.getByAltText("飞书登录授权二维码").getAttribute("src"), /^data:image\/png;base64,/);
  assert.equal(await page.getByRole("link", { name: "在浏览器打开授权页面", exact: true }).getAttribute("href"), "https://accounts.feishu.cn/oauth/test?opaque=abc%2Bdef");
  await page.screenshot({ path: path.join(evidence, "qr-login.png") });
  await page.getByRole("button", { name: "我已扫码，校验登录", exact: true }).click();
  await page.getByAltText("飞书登录授权二维码").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "发送测试通知", exact: true }).first().click();
  await page.getByRole("button", { name: "确认发送测试通知", exact: true }).click();
  await page.getByText("测试卡片已确认接收", { exact: true }).waitFor();
  const sent = JSON.parse(await fs.readFile(path.join(fixture, "last-send.json"), "utf8"));
  assert.equal(sent[sent.indexOf("--as") + 1], "bot");
  assert.equal(sent[sent.indexOf("--chat-id") + 1], "oc_test_group");

  await page.getByRole("button", { name: "选择飞书通知群", exact: true }).click();
  const statePath = path.join(fixture, "feishu-state.json");
  const state = JSON.parse(await fs.readFile(statePath, "utf8"));
  await fs.writeFile(statePath, JSON.stringify({ ...state, groups_denied: true }));
  await page.getByRole("button", { name: "读取可通知的群", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "飞书请求未通过" }).waitFor();
  await fs.writeFile(statePath, JSON.stringify(state));
  await page.getByRole("button", { name: "读取可通知的群", exact: true }).click();
  await group.locator('option[value="oc_test_group"]').waitFor({ state: "attached" });
  await page.getByRole("button", { name: "收起群选择", exact: true }).click();

  assert.equal((await (await context.request.get(base + "/api/v1/runs/" + previewId)).json()).deliveries.length, 0);
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(evidence, "result.json"), JSON.stringify({ status: "passed", checks: ["desktop platform account", "actual fixture user and bot identity", "bot member group selection", "task destination save and reload", "preview without delivery", "controlled formal run and top receipt", "QR and exact opaque URL", "controlled login completion", "explicit controlled send receipt", "permission error and recovery"], externalModelCalls: 0, realFeishuMessages: 0 }, null, 2));
  console.log("桌面通知页面验证通过：身份、群选择、保存读回、预览与正式受控回执、扫码及失败恢复；没有真实消息或模型调用。");
} catch (error) {
  await page.screenshot({ path: path.join(evidence, "failure.png") });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
