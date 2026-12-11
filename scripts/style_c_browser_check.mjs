// 只使用本机隔离夹具；不会触发真实 Agent 或发送通知。
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { chromium } from "../frontend/node_modules/playwright/index.mjs";

const origin = "http://127.0.0.1:8784";
assert(process.env.WORKBENCH_FIXTURE_DIR && process.env.STYLE_C_EVIDENCE);
const fixture = resolve(process.env.WORKBENCH_FIXTURE_DIR);
assert(fixture.startsWith(resolve(".runtime") + "/"));
const evidence = resolve(process.env.STYLE_C_EVIDENCE);
await mkdir(evidence, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ["--no-sandbox"] });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await context.addInitScript(() => {
    if (!Object.hasOwn) Object.defineProperty(Object, "hasOwn", { value: (obj, key) => Object.prototype.hasOwnProperty.call(obj, key) });
  });
  let password = await readFile(resolve(fixture, "data/initial-password"), "utf8").then(s => s.trim(), () => "Workbench-Fixture-2026");
  let login = await context.request.post(`${origin}/api/v1/auth/login`, { data: { username: "admin", password } });
  if (login.status() === 401 && password !== "Workbench-Fixture-2026") {
    password = "Workbench-Fixture-2026";
    login = await context.request.post(`${origin}/api/v1/auth/login`, { data: { username: "admin", password } });
  }
  assert.equal(login.status(), 200);
  const auth = await login.json();
  if (auth.must_change_password) assert.equal((await context.request.post(`${origin}/api/v1/auth/password`, {
    data: { password: "Workbench-Fixture-2026" }, headers: { "X-CSRF-Token": auth.csrf_token },
  })).status(), 200);
  assert.equal((await (await context.request.get(`${origin}/api/v1/settings`)).json()).instance.build, "workbench-isolated-fixture");
  async function fixtureApi(path, method = "GET", data, status = 200) {
    const response = await context.request.fetch(`${origin}/api/v1${path}`, {
      method, data, headers: { "X-CSRF-Token": auth.csrf_token, "Idempotency-Key": randomUUID() },
    });
    const payload = await response.json();
    assert.equal(response.status(), status, `${path}: ${payload.error?.message || ""}`);
    return payload;
  }
  const taskName = "隔离巡检 · 关注规则";
  const tasks = (await fixtureApi("/automations")).items;
  let task = tasks.find(item => item.definition.name === taskName);
  if (!task) {
    const primary = tasks.find(item => item.definition.name === "每日巡检简报");
    const target = (await fixtureApi("/connections")).items.find(item => item.kind === "feishu_app" &&
      item.config.app_id === "cli_test" && item.config.chat_id === "oc_test_group");
    assert(primary && target);
    task = await fixtureApi("/automations", "POST", {
      ...primary.definition, name: taskName, trigger: { kind: "manual" }, enabled: true,
      actions: [{ id: "report", kind: "artifact" }, {
        id: "notify", kind: "feishu_app", target_id: target.id, target_revision: target.revision,
        card_mode: "auto", watchers: [{ open_id: "ou_reviewer", name: "吴伟", app_id: "cli_test" }],
        watch_rules: [
          { id: "attention", name: "关注记录数量异常", kind: "structured", enabled: true,
            conditions: [{ path: "data.attention", op: "gt", value: 0 }], watcher_mode: "inherit", cooldown_minutes: 60 },
          { id: "runtime", name: "任务失败或超时", kind: "run_status", enabled: true,
            run_statuses: ["failed", "timeout"], watcher_mode: "inherit", cooldown_minutes: 0 },
          { id: "baseline", name: "历史基线对比", kind: "structured", enabled: true,
            conditions: [{ path: "data.baseline_diff", op: "gt", value: 0 }], watcher_mode: "inherit", cooldown_minutes: 60 },
        ],
      }],
    }, 201);
  }
  const runPage = await fixtureApi(`/runs?task_id=${encodeURIComponent(task.id)}`);
  if (!runPage.items.some(run => run.status === "completed")) {
    const { run_id } = await fixtureApi(`/automations/${task.id}/runs`, "POST", { mode: "preview", event: {} }, 202);
    await expectCompleted(run_id);
  }
  async function expectCompleted(id) {
    for (let i = 0; i < 80; i++) {
      const run = await fixtureApi(`/runs/${id}`);
      if (run.status === "completed") return;
      assert.notEqual(run.status, "failed");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail("隔离预览没有按时完成");
  }
  const page = await context.newPage();
  await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  async function shot(name) {
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.evaluate(() => ({
      dpr: devicePixelRatio,
      width: document.documentElement.scrollWidth,
      nav: getComputedStyle(document.querySelector(".workspace-sidebar")).backgroundColor,
      font: getComputedStyle(document.documentElement).fontSize,
      dialogs: [...document.querySelectorAll(".modal")].map(node => {
        const r = node.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
      }),
      wrappedButtons: [...document.querySelectorAll("main button,.modal button")].filter(node => {
        if (!node.getClientRects().length || !node.textContent.trim()) return false;
        const range = document.createRange();
        return [...node.childNodes].some(child => {
          if (child.nodeType !== Node.TEXT_NODE || !child.textContent.trim()) return false;
          range.selectNodeContents(child);
          return [...range.getClientRects()].filter(r => r.width > 0).length > 1;
        });
      }).map(node => node.textContent.trim()),
    }));
    await page.screenshot({ path: resolve(evidence, `${name}.png`), animations: "disabled" });
    assert.equal(layout.dpr, 2);
    assert.equal(layout.width, 1440, `${name}: document width`);
    assert.equal(layout.nav, "rgb(19, 23, 34)");
    assert.equal(layout.font, "13px");
    assert.deepEqual(layout.wrappedButtons, [], `${name}: button wrapping`);
    for (const dialog of layout.dialogs) {
      assert(dialog.top >= -1 && dialog.bottom <= 901 && dialog.left >= -1 && dialog.right <= 1441, `${name}: modal exceeds viewport`);
    }
    console.log(`passed ${name}`);
  }
  await page.goto(origin);
  for (const [route, label] of Object.entries({
    tasks: "自动化任务", runs: "运行记录", skills: "Skill 库", cards: "卡片设计",
    targets: "通知渠道", settings: "工作区与引擎", system: "系统说明",
  })) {
    await page.locator(".workspace-navigation").getByRole("button", { name: label, exact: true }).click();
    await page.locator(`main.page-${route}`).waitFor();
    if (route === "runs") await page.locator(".history-filters").waitFor();
    if (route === "tasks") await page.locator(".task-workbench-table tbody tr").first().waitFor();
    if (route === "cards") await page.locator(".feishu-preview").first().waitFor();
    await shot(route);
  }
  await page.locator(".workspace-navigation").getByRole("button", { name: "自动化任务", exact: true }).click();
  const row = page.locator(".task-workbench-table tbody tr").filter({ hasText: taskName }).first();
  await row.getByRole("button", { name: "编辑", exact: true }).click();
  await shot("task-step-1");
  await page.getByRole("button", { name: /触发计划/ }).click();
  await shot("task-step-2");
  await page.getByRole("button", { name: /结果与通知/ }).click();
  await shot("task-step-3");
  await page.getByRole("tab", { name: /关注与提醒/ }).click();
  await page.locator(".watch-preview-summary").waitFor();
  const history = page.getByRole("combobox", { name: "关注预演历史运行" });
  await history.focus();
  assert.equal(await history.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press("Tab");
  assert.equal(await page.locator(".watch-preview-source button").evaluate(node => node === document.activeElement), true);
  await page.locator(".watch-rules-table tbody tr").first().waitFor();
  await page.locator(".watch-rule-list h3").click();
  await shot("watch-preview");
  await page.getByRole("button", { name: "新建关注规则" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  await shot("watch-rule-dialog");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
