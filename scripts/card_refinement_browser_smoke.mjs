// Isolated local fixture only: no real model, identity change, or Feishu message.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, ".runtime/card-refinement-browser");
await fs.mkdir(out, { recursive: true });
const { chromium } = await import(
  process.env.CODY_PLAYWRIGHT_MODULE ||
    "../frontend/node_modules/playwright/index.mjs"
);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
});
await context.addInitScript(() => {
  if (!Object.hasOwn)
    Object.defineProperty(Object, "hasOwn", {
      value: (o, k) => Object.prototype.hasOwnProperty.call(o, k),
    });
});
const page = await context.newPage();
// Use the studio outline to enter an editor; source context remains a separate view.
async function showContext() {
  const back = page.getByRole("button", { name: "卡片内容", exact: true });
  if (await back.isVisible()) await back.click();
}
async function openEditor(label) {
  const tab = page.getByRole("tab", { name: label, exact: true });
  if (!(await tab.isVisible())) {
    const entry = { "基础样式": "标题与基础样式", "指标": "关键指标", "内容区块": "数据时点与口径", "JSON": "JSON 与字段绑定" }[label];
    if (label === "内容区块") {
      await page.locator(".studio-outline button").nth(2).click();
    } else await page.getByRole("button", { name: entry, exact: label !== "指标" }).click();
  }
  await tab.click();
}

const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const base = "http://127.0.0.1:8775",
  api = base + "/api/v1";
try {
  const password = JSON.parse(
    await fs.readFile(path.join(root, ".runtime/card-ui/login.json"), "utf8"),
  ).password;
  assert.equal(
    (
      await context.request.post(api + "/auth/login", {
        data: { username: "admin", password },
      })
    ).status(),
    200,
  );
  const beforeRuns = (await (await context.request.get(api + "/runs")).json())
    .items.length;
  const beforeDeliveries = (
    await (await context.request.get(api + "/deliveries")).json()
  ).items.length;
  const connections = (
    await (await context.request.get(api + "/connections")).json()
  ).items;
  const engine = connections.find(
    (c) => c.kind === "engine" && c.name === "隔离 Agent",
  );
  await page.goto(base + "/#cards?skill=pre-review-monitor");
  await page.locator(".card-kpi").nth(5).waitFor();
  await page
    .getByRole("button", { name: "按 Skill 自动设计", exact: true })
    .click();
  await page
    .locator(".card-kpi")
    .first()
    .getByText("窗口内送审轮次", { exact: true })
    .waitFor();
  const designId = await page
    .locator(".card-source-controls select")
    .nth(2)
    .inputValue();
  const initial = await (
    await context.request.get(api + "/cards/designs/" + designId)
  ).json();
  await page.getByRole("button", { name: "自然语言调整", exact: true }).click();
  await page.locator("#card-design-provider").selectOption(engine.id);
  await page
    .locator("#card-design-instruction")
    .fill("把超时和技术失败放在第一排，蓝色标题，两列，明细折叠");
  await page.getByRole("button", { name: "生成调整", exact: true }).click();
  await page.locator(".card-language-progress").waitFor();
  assert(
    await page
      .getByRole("button", { name: "保存样式", exact: true })
      .isDisabled(),
  );
  await page.locator(".feishu-preview.theme-blue").waitFor();
  await page
    .locator(".card-kpi")
    .first()
    .getByText("已达到超时阈值", { exact: true })
    .waitFor();
  await page.locator(".card-language-result").waitFor();
  assert.equal(
    (
      await (
        await context.request.get(api + "/cards/designs/" + designId)
      ).json()
    ).revision,
    initial.revision,
  );
  await page.screenshot({ path: path.join(out, "natural-draft.png") });
  await page.getByRole("button", { name: "撤回上次调整", exact: true }).click();
  await page
    .locator(".card-kpi")
    .first()
    .getByText("窗口内送审轮次", { exact: true })
    .waitFor();
  await openEditor("指标");
  await page
    .getByRole("button", { name: "快速上移指标 2", exact: true })
    .click();
  await page
    .locator(".card-kpi")
    .first()
    .getByText("已有有效业务结论", { exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "快速下移指标 1", exact: true })
    .click();
  await page
    .locator(".card-kpi")
    .first()
    .getByText("窗口内送审轮次", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "自然语言调整", exact: true }).click();
  await page.locator("#card-design-instruction").fill("改为紫色标题，三列");
  await page.getByRole("button", { name: "生成调整", exact: true }).click();
  await page.locator(".feishu-preview.theme-purple").waitFor();
  await page.waitForFunction(
    () =>
      getComputedStyle(
        document.querySelector(".card-kpis"),
      ).gridTemplateColumns.split(" ").length === 3,
  );
  await page.getByRole("button", { name: "保存样式", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "已保存修订" }).waitFor();
  assert(!(await page.locator(".card-language-result").innerText()).includes("尚未保存"));
  assert(await page.locator(".studio-design-state").getByText("已保存", { exact: true }).isVisible());
  const saved = await (
    await context.request.get(api + "/cards/designs/" + designId)
  ).json();
  assert.equal(saved.spec.theme, "purple");
  assert.equal(saved.spec.columns, 3);
  await page.locator("#card-design-instruction").fill("新增缺失字段");
  await page.getByRole("button", { name: "生成调整", exact: true }).click();
  await page
    .locator(".card-language-editor [role=alert]")
    .filter({ hasText: "本次结果没有" })
    .waitFor();
  assert.equal(await page.locator(".card-kpi").count(), 6);
  assert(await page.locator(".feishu-preview.theme-purple").count());
  await page.screenshot({ path: path.join(out, "invalid-model-recovery.png") });
  const failedId = (
    await (
      await context.request.get(
        api + "/cards/refinements?skill_name=pre-review-monitor",
      )
    ).json()
  ).items[0].id;
  await page.getByRole("button", { name: "生成调整", exact: true }).click();
  await page.locator(".card-language-progress").waitFor();
  await page
    .locator(".card-language-editor [role=alert]")
    .filter({ hasText: "本次结果没有" })
    .waitFor();
  const retriedId = (
    await (
      await context.request.get(
        api + "/cards/refinements?skill_name=pre-review-monitor",
      )
    ).json()
  ).items[0].id;
  assert.notEqual(failedId, retriedId);
  await page
    .locator(".card-designer-notice.warning")
    .filter({ hasText: "调整未完成" })
    .waitFor();
  await page.locator("#card-design-instruction").fill("等待取消");
  await page.getByRole("button", { name: "生成调整", exact: true }).click();
  await page.locator(".card-language-progress").waitFor();
  await page.getByRole("button", { name: "取消生成", exact: true }).click();
  await page.locator(".card-language-progress").waitFor({ state: "hidden" });
  assert(await page.locator(".feishu-preview.theme-purple").count());
  await page.locator("#card-design-instruction").fill("蓝色标题");
  await page.getByRole("button", { name: "生成调整", exact: true }).click();
  await page.locator(".feishu-preview.theme-blue").waitFor();
  await page.locator("#card-design-instruction").fill("蓝色标题");
  await page.getByRole("button", { name: "生成调整", exact: true }).click();
  await page
    .locator(".card-language-result strong")
    .filter({ hasText: "本轮未改变布局" })
    .waitFor();
  await page
    .locator(".card-designer-notice")
    .filter({ hasText: "本轮没有改变" })
    .waitFor();
  page.once("dialog", (dialog) => dialog.accept());
  await page.reload();
  await page.locator(".feishu-preview.theme-purple").waitFor();
  assert.equal(
    (
      await (
        await context.request.get(api + "/cards/designs/" + designId)
      ).json()
    ).revision,
    saved.revision,
  );
  await page.getByRole("button", { name: "自然语言调整", exact: true }).click();
  await page.locator(".card-language-history summary").click();
  await page.locator(".card-language-history button").first().click();
  await page.locator(".feishu-preview.theme-blue").waitFor();
  assert.equal(
    (await (await context.request.get(api + "/runs")).json()).items.length,
    beforeRuns,
  );
  assert.equal(
    (await (await context.request.get(api + "/deliveries")).json()).items
      .length,
    beforeDeliveries,
  );
  assert.deepEqual(errors, []);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.screenshot({ path: path.join(out, "restored-draft.png") });
  await fs.writeFile(
    path.join(out, "result.json"),
    JSON.stringify(
      {
        status: "passed",
        checks: [
          "Skill first draft",
          "existing CLI selection",
          "natural refinement and preview",
          "no automatic save",
          "undo",
          "followup",
          "explicit save",
          "missing-field rejection",
          "cancel",
          "refresh preserves saved style",
          "restore generated draft",
        ],
        businessRunsCreated: 0,
        deliveriesCreated: 0,
        realModelCalls: 0,
        realMessages: 0,
      },
      null,
      2,
    ),
  );
  console.log(
    "自然语言卡片桌面链路通过：生成、预览、继续调整、撤回、保存读回、错误恢复、取消与草稿恢复；业务运行和通知均无新增。",
  );
} catch (error) {
  await page.screenshot({
    path: path.join(out, "failure.png"),
    fullPage: true,
  });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
