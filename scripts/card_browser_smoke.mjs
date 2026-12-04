// Only the isolated 8775 fixture is used. No real model, OAuth or Feishu messages.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fixture = path.join(root, ".runtime/card-ui");
const evidence = path.join(root, ".runtime/card-browser-evidence");
const base = "http://127.0.0.1:8775";
const { chromium } = await import(
  process.env.CODY_PLAYWRIGHT_MODULE ||
    "../frontend/node_modules/playwright/index.mjs"
);
await fs.mkdir(evidence, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  acceptDownloads: true,
});
await context.addInitScript(() => {
  if (!Object.hasOwn)
    Object.defineProperty(Object, "hasOwn", {
      value: (obj, key) => Object.prototype.hasOwnProperty.call(obj, key),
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
try {
  let password;
  try {
    password = (
      await fs.readFile(path.join(fixture, "data/initial-password"), "utf8")
    ).trim();
  } catch {
    password = JSON.parse(
      await fs.readFile(path.join(fixture, "login.json"), "utf8"),
    ).password;
  }
  const response = await context.request.post(base + "/api/v1/auth/login", {
    data: { username: "admin", password },
  });
  assert.equal(response.status(), 200);
  const auth = await response.json();
  if (auth.must_change_password) {
    password = "Card-UI-Isolated-Test-2026";
    assert.equal(
      (
        await context.request.post(base + "/api/v1/auth/password", {
          data: { password },
          headers: { "X-CSRF-Token": auth.csrf_token },
        })
      ).status(),
      200,
    );
    await fs.writeFile(
      path.join(fixture, "login.json"),
      JSON.stringify({ password }),
      { mode: 0o600 },
    );
  }
  await page.goto(base + "/#cards?skill=pre-review-monitor");
  await page.locator(".feishu-preview .card-kpi").nth(5).waitFor();
  assert.equal(await page.locator(".card-kpi").count(), 6);
  await page
    .locator(".card-kpi")
    .first()
    .getByText("19", { exact: false })
    .waitFor();
  await page.screenshot({ path: path.join(evidence, "designer-monitor.png") });
  await openEditor("基础样式");
  await page.getByLabel("标题主题", { exact: true }).selectOption("purple");
  await page.locator(".feishu-preview.theme-purple").waitFor();
  await openEditor("指标");
  await page.getByLabel("指标 1 名称", { exact: true }).fill("窗口送审 · 轮次");
  await page
    .locator(".card-kpi")
    .first()
    .getByText("窗口送审 · 轮次", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "保存样式", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "已保存修订" }).waitFor();
  await page.reload();
  await page.locator(".feishu-preview.theme-purple").waitFor();
  await page
    .locator(".card-kpi")
    .first()
    .getByText("窗口送审 · 轮次", { exact: true })
    .waitFor();
  assert(
    !(await page.locator(".card-preview-source").innerText()).includes(
      "Invalid Date",
    ),
  );
  assert(
    (await page.locator(".card-preview-source").innerText()).includes(
      "预审监控简报",
    ),
  );
  const selectedId = await page
    .getByLabel("已保存样式", { exact: true })
    .inputValue();
  const saved = await (
    await context.request.get(base + "/api/v1/cards/designs/" + selectedId)
  ).json();
  assert.equal(saved.spec.theme, "purple");
  assert.equal(saved.spec.metrics[0].path, "data.totals.submitted_rounds");
  assert.equal(saved.is_default, 1);
  await openEditor("JSON");
  const editor = page.locator("textarea.card-json-editor");
  const good = await editor.inputValue();
  await editor.fill("{");
  await page.getByRole("alert").filter({ hasText: "样式 JSON 无效" }).waitFor();
  assert.equal(
    await page
      .getByRole("button", { name: "保存样式", exact: true })
      .isDisabled(),
    true,
  );
  const malformed = JSON.parse(good);
  malformed.metrics = "not-an-array";
  await editor.fill(JSON.stringify(malformed));
  await page.getByRole("alert").filter({ hasText: "样式校验未通过" }).waitFor();
  assert.equal(await page.locator(".card-kpi").count(), 6);
  assert.equal(
    await page
      .getByRole("button", { name: "保存样式", exact: true })
      .isDisabled(),
    true,
  );
  await editor.fill(good);
  await page
    .locator(".card-kpi")
    .first()
    .getByText("19", { exact: false })
    .waitFor();
  const missing = JSON.parse(good);
  missing.metrics[0].path = "data.not_available";
  await editor.fill(JSON.stringify(missing, null, 2));
  await page
    .locator(".card-kpi")
    .first()
    .getByText("未提供", { exact: true })
    .waitFor();
  await page.screenshot({ path: path.join(evidence, "missing-data.png") });
  await editor.fill(good);
  await page
    .locator(".card-kpi")
    .first()
    .getByText("19", { exact: false })
    .waitFor();
  await page
    .getByRole("button", { name: "按 Skill 自动设计", exact: true })
    .click();
  await page
    .locator(".card-kpi")
    .first()
    .getByText("窗口内送审轮次", { exact: true })
    .waitFor();
  await page.getByRole("button", { name: "保存样式", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "已保存修订" }).waitFor();

  const defaultsBefore = (
    await (await context.request.get(base + "/api/v1/cards/designs")).json()
  ).items;
  const defaultId = defaultsBefore.find(
    (d) => d.skill_name === "pre-review-monitor" && d.is_default,
  ).id;
  await page.getByRole("button", { name: "另存为", exact: true }).click();
  await page
    .getByRole("status")
    .filter({ hasText: "未更改 Skill 默认样式" })
    .waitFor();
  const defaultsAfter = (
    await (await context.request.get(base + "/api/v1/cards/designs")).json()
  ).items;
  assert.equal(
    defaultsAfter.find(
      (d) => d.skill_name === "pre-review-monitor" && d.is_default,
    ).id,
    defaultId,
  );
  await showContext();
  await page
    .getByLabel("选择 Skill", { exact: true })
    .selectOption("health-digest");
  await page
    .getByRole("button", { name: "按 Skill 自动设计", exact: true })
    .click();
  await page.locator(".card-line").waitFor();
  await page.locator(".card-table-scroll tbody tr").nth(1).waitFor();
  await page.screenshot({ path: path.join(evidence, "designer-charts.png") });
  await openEditor("内容区块");
  await page.getByLabel("区块 1 类型", { exact: true }).selectOption("bar");
  await page.locator(".card-bars").waitFor();
  await page.getByRole("button", { name: "保存样式", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "已保存修订" }).waitFor();
  if (process.env.CODY_BROWSER_LEGACY === "1") {
    const cdp = await context.newCDPSession(page);
    await cdp.send("Page.setDownloadBehavior", {
      behavior: "allow",
      downloadPath: evidence,
    });
    const file = path.join(evidence, "skillpilot-feishu-card.json");
    await fs.unlink(file).catch(() => {});
    await page
      .getByRole("button", { name: "导出飞书 JSON", exact: true })
      .click();
    for (let i = 0; i < 100; i++) {
      try {
        await fs.access(file);
        break;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await fs.copyFile(file, path.join(evidence, "exported-card.json"));
  } else {
    const downloadEvent = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "导出飞书 JSON", exact: true })
      .click();
    const download = await downloadEvent;
    await download.saveAs(path.join(evidence, "exported-card.json"));
  }
  const native = JSON.parse(
    await fs.readFile(path.join(evidence, "exported-card.json"), "utf8"),
  );
  assert.equal(native.schema, "2.0");
  assert(native.body.elements.some((e) => e.tag === "table"));
  assert.equal(
    native.body.elements.find((e) => e.tag === "chart").chart_spec.type,
    "bar",
  );
  await openEditor("JSON");
  const chartJSON = await page
    .locator("textarea.card-json-editor")
    .inputValue();
  const wrongFunnel = JSON.parse(chartJSON);
  wrongFunnel.blocks[0].kind = "funnel";
  wrongFunnel.blocks[0].scope = "同一序列，待核对是否符合阶段关系";
  await page
    .locator("textarea.card-json-editor")
    .fill(JSON.stringify(wrongFunnel, null, 2));
  await page
    .locator(".card-preview-notice")
    .filter({ hasText: "未绘制" })
    .waitFor();
  await page.screenshot({ path: path.join(evidence, "invalid-funnel.png") });
  await page.locator("textarea.card-json-editor").fill(chartJSON);
  await page.locator(".card-bars").waitFor();
  await page.getByRole("button", { name: "测试通知", exact: true }).click();
  await page
    .getByLabel("测试发送到", { exact: true })
    .selectOption({ label: "飞书 · 日报助手 → 通知联调测试群" });
  await page.getByRole("button", { name: "发送测试卡片", exact: true }).click();
  await page.getByRole("group", { name: "确认发送设计卡片" }).waitFor();
  await page.waitForFunction(() => {
    const buttons = document.querySelectorAll(".card-test-confirm button");
    return (
      buttons.length &&
      buttons[buttons.length - 1].getBoundingClientRect().bottom <= innerHeight
    );
  });
  await page
    .getByRole("button", { name: "确认发送测试卡片", exact: true })
    .click();
  await page
    .getByRole("status")
    .filter({ hasText: "测试卡片已确认接收" })
    .waitFor();
  const sent = JSON.parse(
    await fs.readFile(path.join(fixture, "last-send.json"), "utf8"),
  );
  assert.equal(sent[sent.indexOf("--msg-type") + 1], "interactive");
  const card = JSON.parse(sent[sent.indexOf("--content") + 1]);
  assert.equal(card.schema, "2.0");
  assert(card.body.elements.some((e) => e.tag === "chart"));
  assert.equal(sent[sent.indexOf("--as") + 1], "bot");
  await fs.writeFile(
    path.join(evidence, "sent-card.json"),
    JSON.stringify(card, null, 2),
  );
  // A real isolated Agent process reads fixture data, then the Outbox sends native JSON through the synthetic CLI.
  const apiRoot = base + "/api/v1";
  const csrfHeaders = { "X-CSRF-Token": auth.csrf_token };
  const savedDesigns = (
    await (await context.request.get(apiRoot + "/cards/designs")).json()
  ).items;
  const style = savedDesigns.find(
    (d) =>
      d.skill_name === "health-digest" && d.name !== "UX走查 · 研发巡检通知",
  );
  const tasks = (
    await (await context.request.get(apiRoot + "/automations")).json()
  ).items;
  const original = tasks.find(
    (t) => t.definition.skill_name === "health-digest",
  );
  const connections = (
    await (await context.request.get(apiRoot + "/connections")).json()
  ).items;
  const destination = connections.find((t) => t.kind === "feishu_app");
  const definition = {
    ...original.definition,
    name: "原生卡片投递联调 " + Date.now(),
    enabled: false,
    trigger: { kind: "manual" },
    actions: [
      { id: "report", kind: "artifact" },
      {
        id: "notify",
        kind: "feishu_app",
        target_id: destination.id,
        target_revision: destination.revision,
        card_mode: "design",
        card_design_ref: { id: style.id, revision: style.revision },
      },
    ],
  };
  const createdResponse = await context.request.post(apiRoot + "/automations", {
    data: definition,
    headers: csrfHeaders,
  });
  assert.equal(createdResponse.status(), 201, await createdResponse.text());
  const task = await createdResponse.json();
  const admission = await context.request.post(
    apiRoot + "/automations/" + task.id + "/runs",
    {
      data: { mode: "execute" },
      headers: {
        ...csrfHeaders,
        "Idempotency-Key": "card-smoke-" + Date.now(),
      },
    },
  );
  assert.equal(admission.status(), 202, await admission.text());
  const runId = (await admission.json()).run_id;
  let detail;
  for (let i = 0; i < 100; i++) {
    detail = await (
      await context.request.get(apiRoot + "/runs/" + runId)
    ).json();
    if (
      ["failed", "cancelled"].includes(detail.status) ||
      (detail.status === "completed" &&
        detail.deliveries.some((d) => d.status === "sent"))
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.equal(detail.status, "completed", JSON.stringify(detail.error));
  assert.equal(detail.deliveries[0].status, "sent");
  assert(
    detail.context.card_previews.notify.feishu_card.body.elements.some(
      (e) => e.tag === "chart",
    ),
  );
  const formalSent = JSON.parse(
    await fs.readFile(path.join(fixture, "last-send.json"), "utf8"),
  );
  const formalCard = JSON.parse(
    formalSent[formalSent.indexOf("--content") + 1],
  );
  assert.equal(formalCard.schema, "2.0");
  assert(formalCard.body.elements.some((e) => e.tag === "table"));
  await fs.writeFile(
    path.join(evidence, "formal-native-card.json"),
    JSON.stringify(formalCard, null, 2),
  );
  await page.goto(base + "/#runs?run=" + runId);
  await page
    .getByRole("heading", { name: "Agent 运行详情", exact: true })
    .waitFor();
  await page.locator(".run-card-preview summary").click();
  await page.locator(".run-card-preview .card-kpi").first().waitFor();
  await page.screenshot({ path: path.join(evidence, "formal-run-card.png") });
  assert.deepEqual(errors, []);
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await fs.writeFile(
    path.join(evidence, "result.json"),
    JSON.stringify(
      {
        status: "passed",
        checks: [
          "Skill native metric design",
          "custom theme and label",
          "save reload default revision",
          "invalid JSON recovery",
          "missing is not zero",
          "automatic redesign",
          "second Skill trend and table",
          "bar adjustment and native JSON export",
          "invalid funnel suppressed",
          "explicit synthetic interactive card and receipt",
        ],
        realModelCalls: 0,
        realMessages: 0,
        realIdentityChanges: 0,
      },
      null,
      2,
    ),
  );
  console.log(
    "通用卡片桌面验收通过：两类 Skill、预览调整保存、字段缺失、图表、JSON 导出及模拟卡片回执；真实模型和消息均为 0。",
  );
} catch (error) {
  await page.screenshot({
    path: path.join(evidence, "failure.png"),
    fullPage: true,
  });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
