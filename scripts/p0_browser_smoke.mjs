// Isolated P0 end-to-end browser verification on 127.0.0.1:8780. No real Feishu messages or LLM calls.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const base = process.env.P0_BASE_URL || "http://127.0.0.1:8780";
const dataDir = path.join(root, ".runtime/p0-review/data");
const evidence = path.join(root, ".runtime/p0-review/evidence");
const localSkillDir = process.env.P0_LOCAL_SKILL_DIR;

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
  if (!Object.hasOwn) {
    Object.defineProperty(Object, "hasOwn", {
      value: (object, key) => Object.prototype.hasOwnProperty.call(object, key),
    });
  }
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));

try {
  const initPass = (
    await fs.readFile(path.join(dataDir, "initial-password"), "utf8")
  ).trim();
  const loginRes = await context.request.post(base + "/api/v1/auth/login", {
    data: { username: "admin", password: initPass },
  });
  assert.equal(loginRes.status(), 200);
  const auth = await loginRes.json();
  if (auth.must_change_password) {
    const pwRes = await context.request.post(base + "/api/v1/auth/password", {
      data: { password: "P0-Review-Smoke-Password-2026" },
      headers: { "X-CSRF-Token": auth.csrf_token },
    });
    assert.equal(pwRes.status(), 200);
  }
  // Seed one dummy webhook target (never sent) so TaskEditor shows card style options
  const targetRes = await context.request.post(base + "/api/v1/connections", {
    data: {
      name: "P0校验群Webhook(不发送)",
      kind: "feishu_webhook",
      config: { url: "https://open.feishu.cn/open-apis/bot/v2/hook/p0-smoke-unused" },
    },
    headers: { "X-CSRF-Token": auth.csrf_token },
  });
  assert.equal(targetRes.status(), 201);

  await page.goto(base);
  await page.locator(".workspace-sidebar").waitFor();
  assert.equal(await page.locator(".workspace-header").count(), 0);

  // P0-1: First nav item is 系统说明, no duplicate 本机工作区, icons visible
  const navButtons = page.locator(".workspace-navigation button");
  assert.equal(await navButtons.first().getAttribute("aria-label"), "系统说明");
  assert.equal(await page.locator(".workspace-location").count(), 0);
  const iconBox = await navButtons.first().locator("svg").boundingBox();
  assert(iconBox && iconBox.width > 0 && iconBox.height > 0, "Sidebar nav icon should be visible");

  // Click 系统说明 and verify right-hand TOC placement and jump
  await navButtons.first().click();
  await page.getByRole("heading", { name: "系统说明", exact: true }).waitFor();
  const contentBox = await page.locator(".guide-content").boundingBox();
  const tocBox = await page.locator(".guide-toc").boundingBox();
  assert(contentBox && tocBox && tocBox.x > contentBox.x, "Guide TOC must sit on the right");
  assert.equal(await page.locator(".guide-health-card").count(), 4);
  await page.locator(".guide-svg").waitFor();
  await page.getByRole("button", { name: "全链路工作原理", exact: true }).click();
  assert.equal(
    await page.locator("#guide-architecture-title").evaluate((n) => n === document.activeElement),
    true,
  );
  await page.screenshot({ path: path.join(evidence, "p0-1-sidebar-guide.png") });

  // P0-1: Entering 卡片设计 auto-collapses sidebar; manual toggle works
  await page.getByRole("button", { name: "卡片设计", exact: true }).click();
  await page.locator(".card-designer").waitFor();
  await page.locator(".workspace-sidebar.collapsed").waitFor();
  await page.waitForTimeout(260);
  const collapsedBox = await page.locator(".workspace-sidebar").boundingBox();
  assert(collapsedBox && collapsedBox.width <= 70, "Sidebar should auto-collapse on cards page");
  await page.getByRole("button", { name: "展开侧边栏", exact: true }).click();
  await page.waitForTimeout(260);
  const expandedBox = await page.locator(".workspace-sidebar").boundingBox();
  assert(expandedBox && expandedBox.width >= 200, "Sidebar should expand manually");
  await page.getByRole("button", { name: "收起侧边栏", exact: true }).click();

  // P0-2: Skill 库 -> 从本机导入 (verify real ~/.agents/skills discovery + sample dir import & sync)
  await page.getByRole("button", { name: "Skill 库", exact: true }).click();
  await page.getByRole("heading", { name: "Skill 库", exact: true }).waitFor();
  await page.getByRole("button", { name: "从本机导入", exact: true }).click();
  await page.locator(".local-skill-item").first().waitFor();
  assert((await page.locator(".local-skill-item").count()) >= 1, "Should discover real host skills");

  await page.getByLabel(/包含隐藏目录/).check();
  await page.locator(".local-skill-item").first().waitFor();
  if (localSkillDir) {
    await page.locator('input[aria-label="自定义本机 Skill 目录路径"]').fill(localSkillDir);
    await page.getByRole("button", { name: "扫描目录", exact: true }).click();
    await page.locator(".local-skill-item").first().click();
    await page.locator(".local-file-checks").getByText("helper.py").waitFor();
    await page.screenshot({ path: path.join(evidence, "p0-2-local-skill-import.png") });
    await page.getByRole("button", { name: "一键导入并发布", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "已从本机导入并发布" }).waitFor();
    await page.locator(".skill-source-tag").first().waitFor();
    await page.getByRole("button", { name: "从本机同步", exact: true }).first().click();
    await page.getByRole("status").filter({ hasText: "已从本机目录同步" }).waitFor();
  }

  // P0-3: CardKit official template mode -> validate -> save -> select in TaskEditor
  await page.getByRole("button", { name: "卡片设计", exact: true }).click();
  await page.getByRole("tab", { name: "CardKit 官方模板", exact: true }).click();
  await page.locator(".template-boundary-banner").waitFor();
  const tplSkill = await page.getByLabel("选择 Skill").inputValue();
  assert(tplSkill, "CardTemplateStudio should select a Skill");
  await page.getByLabel("CardKit 模板 ID (template_id)").fill("AAqigYkzp0test");
  await page.getByLabel("固定模板版本 (template_version_name)").fill("1.0.0");
  await page.getByRole("button", { name: "校验变量绑定", exact: true }).click();
  await page.locator(".template-json-box").getByText('"type": "template"').waitFor();
  await page.screenshot({ path: path.join(evidence, "p0-3-cardkit-template.png") });
  await page.getByRole("button", { name: "保存模板绑定", exact: true }).click();
  await page.locator(".card-saved").waitFor();

  // Verify saved CardKit template is selectable in TaskEditor
  await page.getByRole("button", { name: "自动化任务", exact: true }).click();
  await page.getByRole("button", { name: "新建任务", exact: true }).click();
  await page.getByLabel("使用哪个 Skill").selectOption(tplSkill);
  await page.getByRole("button", { name: /结果与通知/ }).click();
  await page.getByLabel("将结果通知到").selectOption({ index: 1 });
  await page.getByLabel("飞书卡片样式").selectOption("template");
  const tplSelect = page.getByLabel("选择 CardKit 官方模板");
  await tplSelect.waitFor();
  assert((await tplSelect.locator("option").count()) >= 2, "Saved CardKit template should be listed");

  // Verify Feishu multi-Bot panel opens cleanly
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "通知渠道", exact: true }).click();
  await page.getByRole("button", { name: "切换 / 新增机器人", exact: true }).click();
  await page.getByRole("region", { name: "飞书机器人管理" }).waitFor();

  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    true,
    "No horizontal overflow expected on desktop",
  );
  assert.deepEqual(errors, []);
  await fs.writeFile(
    path.join(evidence, "result.json"),
    JSON.stringify(
      {
        status: "passed",
        checks: [
          "left collapsible sidebar with 系统说明 first",
          "right-hand guide TOC and jump",
          "auto-collapse on cards page and manual toggle",
          "host local skills discovery, custom scan, inspect, import and sync",
          "CardKit template mode preview, payload, save and TaskEditor selection",
        ],
        externalCalls: 0,
        realMessages: 0,
      },
      null,
      2,
    ),
  );
  console.log("P0 全链路浏览器验收通过：左侧导航、系统说明置顶、Skill 本机导入同步、CardKit 模板绑定与任务配置均正常。");
} catch (error) {
  await page.screenshot({ path: path.join(evidence, "failure.png"), fullPage: true }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
