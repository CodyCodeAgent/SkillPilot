// Read-only UI checks against the isolated fixture; no Agent runs or notifications.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const base = "http://127.0.0.1:8771";
const evidence = path.join(root, ".runtime/system-guide-evidence");
const { chromium } = await import(
  process.env.CODY_PLAYWRIGHT_MODULE || "../frontend/node_modules/playwright/index.mjs"
);
await fs.mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addInitScript(() => {
  if (!Object.hasOwn)
    Object.defineProperty(Object, "hasOwn", {
      value: (object, key) => Object.prototype.hasOwnProperty.call(object, key),
    });
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));

try {
  const { password } = JSON.parse(
    await fs.readFile(path.join(root, ".runtime/codex-ui/login.json"), "utf8"),
  );
  const login = await context.request.post(base + "/api/v1/auth/login", {
    data: { username: "admin", password },
  });
  assert.equal(login.status(), 200);
  const before = {};
  for (const endpoint of ["automations", "runs", "deliveries", "connections", "skills"])
    before[endpoint] = await (await context.request.get(base + "/api/v1/" + endpoint)).json();

  await page.goto(base);
  await page.getByRole("button", { name: "系统说明", exact: true }).click();
  await page.getByRole("heading", { name: "系统说明", exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, "#system");
  assert.equal(await page.locator(".guide-concepts > div").count(), 7);
  await page.screenshot({ path: path.join(evidence, "desktop.png") });
  await page.screenshot({ path: path.join(evidence, "desktop-full.png"), fullPage: true });

  await page.getByRole("button", { name: "工具从哪里来", exact: true }).click();
  assert.equal(await page.locator("#guide-tools-title").evaluate((node) => node === document.activeElement), true);
  await page.getByText(/这些勾选项不能限制 Codex 的全部能力/).waitFor();
  await page.screenshot({ path: path.join(evidence, "tool-boundaries.png") });

  await page.getByRole("button", { name: "第一次使用", exact: true }).click();
  await page.getByRole("button", { name: "前往工作区与引擎", exact: true }).click();
  await page.getByRole("heading", { name: "工作区与运行引擎", exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, "#settings");
  await page.goBack();
  await page.getByRole("heading", { name: "系统说明", exact: true }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "系统说明", exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, "#system");

  await page.getByRole("button", { name: "常见问题", exact: true }).click();
  const question = page.locator("summary").filter({ hasText: "别人下载仓库后，会用到我的 CLI 或账号吗？" });
  await question.focus();
  await page.keyboard.press("Enter");
  assert.equal(await question.locator("..").getAttribute("open"), "");
  await page.getByText(/每个部署使用自己的后端机器/).waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("heading", { name: "系统说明", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const mobilePage = page.locator('select[aria-label="工作台页面"]');
  assert.equal(await mobilePage.inputValue(), "system");
  assert.equal(await mobilePage.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= innerWidth;
  }), true);
  await page.screenshot({ path: path.join(evidence, "mobile.png") });
  await page.screenshot({ path: path.join(evidence, "mobile-full.png"), fullPage: true });
  await page.getByRole("button", { name: "一次任务怎样运行", exact: true }).click();
  assert.equal(await page.locator("#guide-execution-title").evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const header = document.querySelector(".sidebar").getBoundingClientRect();
    return node === document.activeElement && rect.top >= header.bottom && rect.bottom < innerHeight;
  }), true);
  await page.screenshot({ path: path.join(evidence, "mobile-flow.png") });
  await mobilePage.selectOption("skills");
  await page.getByRole("heading", { name: "Skill 库", exact: true }).waitFor();
  await mobilePage.selectOption("system");
  await page.getByRole("heading", { name: "系统说明", exact: true }).waitFor();

  for (const endpoint of Object.keys(before)) {
    const after = await (await context.request.get(base + "/api/v1/" + endpoint)).json();
    assert.deepEqual(after, before[endpoint], endpoint + " changed during read-only guide navigation");
  }
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(evidence, "result.json"), JSON.stringify({
    status: "passed",
    checks: ["navigation entry", "seven configuration objects", "directory and keyboard focus", "configuration link and browser back", "reload and direct route", "keyboard FAQ", "mobile layout and scroll position", "unchanged tasks, runs, deliveries, connections and skills"],
    externalModelCalls: 0,
    notifications: 0,
  }, null, 2));
  console.log("系统说明页验证通过：入口、目录、配置跳转、返回、刷新、键盘与窄屏；任务与通知数据未变。");
} catch (error) {
  await page.screenshot({ path: path.join(evidence, "failure.png") });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
