#!/usr/bin/env node
// 艾宾浩斯复习看板（/review/）端到端验证。
//
// 安全边界：
// - 只写 deployment-validation/qa-review/ 下的结果 JSON、报告与截图；不修改站点源码，不写真实数据。
// - 所有 http://127.0.0.1:8791/** 请求都在任何 goto 之前由 Playwright context.route 接管：
//   GET /api/health、GET /api/review、PUT /api/review 全由内存 mock 应答；其它 8791 请求直接 418 并记入 blocked。
//   脚本自身不直接请求真实同步桥；页面侧所有 8791 请求都会经过 mock handler。
// - 到期状态通过 localStorage（hot100:review:v1）注入；mock 远端保持更旧的 updatedAt，让本地状态胜出并走一次 PUT sync。
//
// 用法（在 coding-dance-local/site 下）：
//   node verify-review-e2e.mjs
// 退出码：0 = 全部通过；1 = 有失败（含已知缺陷 BUG-1）或脚本致命错误。

import { chromium } from "playwright";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SITE_DIR = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(SITE_DIR, "deployment-validation", "qa-review");
const SITE_URL = (process.env.QA_REVIEW_SITE_URL ?? "http://127.0.0.1:8788").replace(/\/+$/, "");
const BRIDGE_ORIGIN = "http://127.0.0.1:8791";
const STORAGE_KEY = "hot100:review:v1";
const INTERVALS = [1, 3, 7, 15, 30];
const STAGE_LABELS = ["第 1 天", "第 3 天", "第 7 天", "第 15 天", "第 30 天"];
const RATING_LABEL = { again: "完全不会", hint: "需要提示", hard: "独立完成，但不熟", good: "熟练独立完成" };
const DESKTOP = { width: 1440, height: 1000 };
const MOBILE = { width: 390, height: 844 };

// ---------------------------------------------------------------------------
// small utilities
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pad2 = (n) => String(n).padStart(2, "0");

function addDays(key, days) {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function pickItem(item) {
  if (!item) return null;
  return {
    problemId: item.problemId,
    level: item.level,
    dueAt: item.dueAt,
    mastered: item.mastered,
    reviews: item.reviews,
    lapses: item.lapses,
    goodStreak: item.goodStreak,
    lastRating: item.lastRating,
    lastReviewedOn: item.lastReviewedOn,
    historyLast: item.history?.at(-1) ?? null,
  };
}

function emptyReviewState() {
  return {
    version: 1,
    algorithm: "ebbinghaus-1-3-7-15-30",
    updatedAt: new Date(0).toISOString(),
    intervals: [...INTERVALS],
    items: {},
  };
}

function makeItem(level, today) {
  return {
    problemId: 1,
    level,
    dueAt: addDays(today, -1),
    addedAt: addDays(today, -30),
    lastReviewedOn: level > 0 ? addDays(today, -2) : null,
    lastRating: level > 0 ? "good" : null,
    reviews: level,
    lapses: 0,
    goodStreak: level,
    mastered: false,
    history: [],
  };
}

function makeDueState(today, { level = 0 } = {}) {
  return {
    version: 1,
    algorithm: "ebbinghaus-1-3-7-15-30",
    updatedAt: new Date().toISOString(),
    intervals: [...INTERVALS],
    items: { "1": makeItem(level, today) },
  };
}

// ---------------------------------------------------------------------------
// mock local sync bridge (sole owner of every 127.0.0.1:8791 request)
// ---------------------------------------------------------------------------
function createBridgeMock() {
  const mock = {
    remote: emptyReviewState(),
    healthGets: 0,
    reviewGets: 0,
    puts: [],
    blocked: [],
    hits: [],
  };
  mock.health = () => ({
    ok: true,
    service: "codingdance-study-bridge",
    repo: { slug: "qa-mock/hot100", url: "https://github.com/qa-mock/hot100", branch: "main", headBranch: "main" },
    workdir: "C:\\qa-mock\\hot100",
    autoPush: false,
    lastSync: { at: null, status: "idle", message: "QA mock bridge (no real writes)" },
  });
  mock.handler = async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    mock.hits.push({ method, path: url.pathname });
    try {
      if (url.origin !== BRIDGE_ORIGIN) throw new Error(`unexpected origin ${url.origin}`);
      if (url.pathname === "/api/health" && method === "GET") {
        mock.healthGets += 1;
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mock.health()) });
        return;
      }
      if (url.pathname === "/api/review" && method === "GET") {
        mock.reviewGets += 1;
        await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(mock.remote) });
        return;
      }
      if (url.pathname === "/api/review" && method === "PUT") {
        let body = null;
        try {
          body = request.postDataJSON();
        } catch {
          body = null;
        }
        const record = {
          seq: mock.puts.length + 1,
          at: new Date().toISOString(),
          method,
          url: request.url(),
          contentType: request.headers()["content-type"] ?? null,
          action: body?.action ?? null,
          body,
        };
        mock.puts.push(record);
        if (!body || typeof body !== "object" || !body.state || !body.action) {
          mock.blocked.push({ reason: "malformed PUT body (not forwarded)", method, url: request.url() });
          await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "malformed mock PUT" }) });
          return;
        }
        mock.remote = body.state;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            changed: true,
            commit: null,
            commitUrl: null,
            pushed: false,
            pendingPush: false,
            savedAt: new Date().toISOString(),
            file: "review/state.json",
          }),
        });
        return;
      }
      mock.blocked.push({ reason: "unexpected 8791 request (blocked by QA mock)", method, url: request.url() });
      await route.fulfill({ status: 418, contentType: "application/json", body: JSON.stringify({ error: "blocked by QA mock" }) });
    } catch (error) {
      mock.blocked.push({ reason: `handler error: ${String(error)}`, method, url: request.url() });
      try {
        await route.abort("failed");
      } catch {
        /* route may already be gone */
      }
    }
  };
  // Must be installed on every context BEFORE the first goto.
  mock.install = (context) => context.route(`${BRIDGE_ORIGIN}/**`, mock.handler);
  return mock;
}

// ---------------------------------------------------------------------------
// diagnostics / checks / screenshots
// ---------------------------------------------------------------------------
const checks = [];
const screenshots = [];
const diagnostics = [];
let currentPage = null;
let bridge = null;

function attachDiagnostics(page, label) {
  const diag = {
    label,
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
    failedRequests: [],
    httpErrors: [],
    bridgeRequests: [],
  };
  page.on("console", (message) => {
    const type = message.type();
    if (type === "error") diag.consoleErrors.push(message.text());
    else if (type === "warning") diag.consoleWarnings.push(message.text());
  });
  page.on("pageerror", (error) => diag.pageErrors.push(error.stack ?? String(error)));
  page.on("request", (request) => {
    if (request.url().startsWith(BRIDGE_ORIGIN)) diag.bridgeRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  page.on("requestfailed", (request) => {
    if (!request.url().startsWith(BRIDGE_ORIGIN)) {
      diag.failedRequests.push(`${request.method()} ${request.url()} :: ${request.failure()?.errorText ?? ""}`);
    }
  });
  page.on("response", (response) => {
    if (!response.url().startsWith(BRIDGE_ORIGIN) && response.status() >= 400) {
      diag.httpErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
  diagnostics.push(diag);
  return diag;
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message}: expected ${e}, got ${a}`);
}

async function waitFor(description, fn, timeout = 12000, interval = 100) {
  const started = Date.now();
  let lastError = null;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() - started > timeout) {
      throw new Error(`等待超时（${timeout}ms）：${description}${lastError ? `；最后错误：${lastError.message}` : ""}`);
    }
    await sleep(interval);
  }
}

async function check(id, title, fn) {
  const started = Date.now();
  try {
    const evidence = await fn();
    checks.push({ id, title, status: "pass", evidence: evidence ?? null, durationMs: Date.now() - started });
    console.log(`PASS  ${id}  ${title}`);
    return { ok: true, evidence };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    let failureScreenshot = null;
    if (currentPage && !currentPage.isClosed()) {
      const filename = `fail-${id.replace(/[^A-Za-z0-9._-]+/g, "_")}.png`;
      try {
        await currentPage.screenshot({ path: path.join(OUT_DIR, filename) });
        failureScreenshot = filename;
        screenshots.push(filename);
      } catch {
        /* best-effort evidence only */
      }
    }
    checks.push({ id, title, status: "fail", error: message, failureScreenshot, durationMs: Date.now() - started });
    console.log(`FAIL  ${id}  ${title}\n      ${message}`);
    return { ok: false, error: message };
  }
}

async function shot(page, filename, { scrollTo = null, fullPage = false } = {}) {
  if (scrollTo) {
    await page.locator(scrollTo).first().scrollIntoViewIfNeeded();
    await sleep(350);
  } else {
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(180);
  }
  await page.screenshot({ path: path.join(OUT_DIR, filename), fullPage });
  screenshots.push(filename);
  console.log(`SHOT  ${filename}`);
  return filename;
}

function assertNoPageOverflow(metrics, label) {
  assert(metrics.pageOverflowPx <= 1, `${label}: 390px 视口出现横向溢出 ${metrics.pageOverflowPx}px（scrollWidth=${metrics.documentScrollWidth}, innerWidth=${metrics.innerWidth}, offenders=${JSON.stringify(metrics.pageOffenders)}）`);
  assert(metrics.pageOffenders.length === 0, `${label}: 有元素越出 390px 视口: ${JSON.stringify(metrics.pageOffenders)}`);
  assert(metrics.reviewLink?.fullyVisible === true, `${label}: header「复习」入口未完整落在 390px 视口内: ${JSON.stringify(metrics.reviewLink)}`);
}

function metricsSummary(m) {
  return {
    viewportWidth: m.innerWidth,
    documentScrollWidth: m.documentScrollWidth,
    bodyScrollWidth: m.bodyScrollWidth,
    pageOverflowPx: m.pageOverflowPx,
    pageOffenders: m.pageOffenders,
    headerHeight: m.headerHeight,
    reviewLink: m.reviewLink,
  };
}

async function mobileAudit(page, filename, { sessionViewport = false } = {}) {
  await page.setViewportSize(MOBILE);
  await sleep(500);
  const metrics = await page.evaluate(() => {
    const vw = window.innerWidth;
    const insideXScroller = (el) => {
      let p = el.parentElement;
      while (p && p !== document.documentElement) {
        const style = getComputedStyle(p);
        if (["auto", "scroll", "hidden", "clip"].includes(style.overflowX)) return true;
        p = p.parentElement;
      }
      return false;
    };
    const offenders = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if ((r.right > vw + 1 || r.left < -1) && !insideXScroller(el)) {
        offenders.push({
          tag: el.tagName,
          id: el.id || undefined,
          left: Math.round(r.left),
          right: Math.round(r.right),
          cls: typeof el.className === "string" ? el.className.slice(0, 70) : undefined,
        });
      }
    }
    const header = document.querySelector("header");
    const review = document.querySelector('header a[href="/review/"]');
    const rr = review?.getBoundingClientRect();
    return {
      innerWidth: vw,
      documentScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      pageOverflowPx: Math.max(0, document.documentElement.scrollWidth - vw),
      pageOffenders: offenders.slice(0, 10),
      headerHeight: header ? Math.round(header.getBoundingClientRect().height) : null,
      reviewLink: rr
        ? { left: Math.round(rr.left), right: Math.round(rr.right), width: Math.round(rr.width), fullyVisible: rr.left >= -1 && rr.right <= vw + 1 }
        : null,
    };
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await sleep(180);
  await page.screenshot({ path: path.join(OUT_DIR, filename), fullPage: true });
  screenshots.push(filename);
  console.log(`SHOT  ${filename}`);
  if (sessionViewport) {
    await page.locator("#review-session").scrollIntoViewIfNeeded();
    await sleep(350);
    const viewportName = filename.replace(/\.png$/, "-viewport.png");
    await page.screenshot({ path: path.join(OUT_DIR, viewportName), fullPage: false });
    screenshots.push(viewportName);
    console.log(`SHOT  ${viewportName}`);
  }
  await page.setViewportSize(DESKTOP);
  await sleep(450);
  return metrics;
}

// ---------------------------------------------------------------------------
// review page helpers
// ---------------------------------------------------------------------------
async function bodyText(page) {
  return page.locator("body").innerText();
}

async function readStats(page) {
  const text = await page.locator('section[aria-label="复习统计"]').innerText();
  const stats = {};
  for (const label of ["今日到期", "复习计划中", "已掌握", "今日已复习"]) {
    const match = text.match(new RegExp(`${label}\\s*\\n\\s*(\\d+)`));
    stats[label] = match ? Number(match[1]) : null;
  }
  return stats;
}

function headerReviewLink(page) {
  return page.locator('header a[href="/review/"]');
}

async function readHeaderReview(page) {
  const link = headerReviewLink(page);
  return {
    ariaLabel: await link.getAttribute("aria-label"),
    text: (await link.innerText()).replace(/\s+/g, " ").trim(),
    ariaCurrent: await link.getAttribute("aria-current"),
  };
}

function planSection(page) {
  return page.locator("section").filter({ has: page.getByRole("heading", { name: "我的复习计划" }) });
}

function addPanel(page) {
  return page.locator("details").filter({ hasText: "ADD TO PLAN" }).first();
}

async function readState(page) {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  }, STORAGE_KEY);
}

async function writeState(page, state) {
  await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [STORAGE_KEY, state]);
}

async function bannerText(page) {
  const match = (await bodyText(page)).match(/#1 已自评：[^\n]*/);
  return match ? match[0].trim() : null;
}

// Inject a due item into localStorage, reload, and let the (newer) local state win over the
// stale mock remote. The provider then PUTs the injected state with action {type:"sync"}.
async function injectDueState(page, today, { level = 0 } = {}) {
  const state = makeDueState(today, { level });
  bridge.remote = emptyReviewState();
  await writeState(page, state);
  const getsBefore = bridge.reviewGets;
  const putsBefore = bridge.puts.length;
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("reload: GET /api/review", () => bridge.reviewGets > getsBefore);
  const syncPut = await waitFor("注入的 localStorage 状态经 PUT {type:'sync'} 写回 mock", () => bridge.puts.slice(putsBefore).find((p) => p.action?.type === "sync") ?? null);
  await waitFor("header 出现‘今天 1 道到期’", async () => ((await readHeaderReview(page)).ariaLabel ?? "").includes("今天 1 道到期"));
  await waitFor("统计 今日到期=1", async () => (await readStats(page))["今日到期"] === 1);
  return { state, syncPut };
}

async function startReview(page, { via = "top" } = {}) {
  if (via === "top") {
    await page.getByRole("button", { name: /开始今日复习/ }).click();
  } else {
    await planSection(page).getByRole("button", { name: "复习", exact: true }).click();
  }
  const session = page.locator("#review-session");
  await session.waitFor({ state: "visible" });
  await waitFor("会话标题为 1. 两数之和", async () => (await session.locator("h2").innerText()).includes("1. 两数之和"));
  return session;
}

async function revealSession(page, session) {
  const code = session.locator("pre code");
  if ((await code.count()) === 0) {
    await session.getByRole("button", { name: /显示思路与答案/ }).click();
  }
  await code.waitFor({ state: "visible" });
  await waitFor("思路/代码加载完成", async () => (await code.innerText()).trim().length > 20);
  await waitFor("四档评分按钮出现", async () => (await session.getByRole("button", { name: new RegExp(RATING_LABEL.good) }).count()) === 1);
  return session;
}

async function rateViaUi(page, rating) {
  const session = page.locator("#review-session");
  const putsBefore = bridge.puts.length;
  await session.getByRole("button", { name: new RegExp(RATING_LABEL[rating]) }).click();
  const put = await waitFor(`PUT /api/review（${rating}）`, () => bridge.puts.slice(putsBefore).find((p) => p.action?.type === "rate" && p.action.rating === rating) ?? null);
  const state = await waitFor(`localStorage lastRating=${rating}`, async () => {
    const s = await readState(page);
    return s?.items?.["1"]?.lastRating === rating ? s : null;
  });
  await page.locator("#review-session").waitFor({ state: "detached" });
  return { put, state, item: state.items["1"] };
}

// ---------------------------------------------------------------------------
// main flow
// ---------------------------------------------------------------------------
async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  // Remove screenshots produced by earlier runs of this script (never touches reports or unrelated files).
  for (const file of await readdir(OUT_DIR)) {
    if (/^(?:_probe.*|fail-.*|m?\d+-.*)\.png$/.test(file)) await unlink(path.join(OUT_DIR, file));
  }

  const startedAt = new Date();
  bridge = createBridgeMock();
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const browserVersion = browser.version();
  let today = null;
  let nodeToday = null;
  let fatalError = null;
  let context = null;

  try {
    context = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, locale: "zh-CN" });
    await bridge.install(context);
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    currentPage = page;
    attachDiagnostics(page, "main-context");

    // ---------- 1. header entry + empty state ----------
    await page.goto(`${SITE_URL}/`, { waitUntil: "domcontentloaded" });
    await page.locator("header").waitFor();
    today = await page.evaluate(() => {
      const d = new Date();
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    });
    nodeToday = `${startedAt.getFullYear()}-${pad2(startedAt.getMonth() + 1)}-${pad2(startedAt.getDate())}`;

    await check("1.1", "首页 header 有「复习」入口，点击进入 /review/（aria-current=page）", async () => {
      const link = headerReviewLink(page);
      await link.waitFor({ state: "visible" });
      const before = await readHeaderReview(page);
      assert(before.ariaLabel?.startsWith("艾宾浩斯复习"), `header 复习入口 aria-label 非预期: ${before.ariaLabel}`);
      assert(before.text === "复习", `header 复习入口文本非预期: ${before.text}`);
      await shot(page, "01-home-header-desktop.png");
      await link.click();
      await page.waitForURL((url) => url.pathname === "/review/");
      await page.locator("h1").filter({ hasText: "艾宾浩斯复习" }).waitFor();
      const after = await readHeaderReview(page);
      assert(after.ariaCurrent === "page", `进入 /review/ 后 aria-current 应为 page，实际 ${after.ariaCurrent}`);
      return { before, after, url: page.url() };
    });

    await check("1.2", "/review/ 空状态：统计全 0、空文案、添加面板自动展开、无到期角标、无开始按钮", async () => {
      await waitFor("空状态就绪（题目索引加载完成：100 道未加入）", async () => (await bodyText(page)).includes("100 道未加入"));
      await waitFor("添加题目面板自动展开", async () => (await addPanel(page).getAttribute("open")) !== null);
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 0, 复习计划中: 0, 已掌握: 0, 今日已复习: 0 }, "空状态统计");
      const body = await bodyText(page);
      for (const text of ["今天没有到期的题目。", "还没有题目。在下面「添加题目」里挑几道热题加进来。", "学完一题后，在下面把它加入计划；第一次复习安排在明天。"]) {
        assert(body.includes(text), `缺少空状态文案: ${text}`);
      }
      assert(!body.includes("提前复习"), "空状态不应提示不存在的「提前复习」入口");
      assert((await page.getByRole("button", { name: /开始今日复习/ }).count()) === 0, "空状态不应显示「开始今日复习」按钮");
      const header = await readHeaderReview(page);
      assert(header.ariaLabel === "艾宾浩斯复习", `空状态 header aria-label 不应带到期数: ${header.ariaLabel}`);
      assert(header.text === "复习", `空状态 header 不应有到期角标: ${header.text}`);
      assert(bridge.healthGets > 0 && bridge.reviewGets > 0, "应通过 mock 完成 /api/health 与 /api/review GET");
      assertEqual(bridge.puts.length, 0, "空状态不应产生 PUT");
      return { stats, header, healthGets: bridge.healthGets, reviewGets: bridge.reviewGets, putCount: 0, addPanelOpen: true };
    });

    await shot(page, "02-empty-desktop.png");

    await check("1.3", "390px 空状态：无横向溢出，header「复习」入口完整可见", async () => {
      const metrics = await mobileAudit(page, "m01-empty-390.png");
      assertNoPageOverflow(metrics, "空状态");
      return metricsSummary(metrics);
    });

    await check("1.4", "添加题目区：全部卡片直接展开无内部滚动，每张有复习节奏小字，悬浮只高亮当前卡片", async () => {
      const panel = addPanel(page);
      const cards = panel.locator("[data-review-add-card]");
      assertEqual(await cards.count(), 100, "空状态应直接展示 100 张待加入卡片");
      const innerScrollers = await panel.evaluate((el) => [...el.querySelectorAll("*")].filter((node) => {
        const style = getComputedStyle(node);
        return ["auto", "scroll"].includes(style.overflowY) && node.scrollHeight > node.clientHeight + 2;
      }).length);
      assertEqual(innerScrollers, 0, "添加面板不应再有内部滚动框");
      assertEqual(await panel.locator("[data-review-add-schedule]").count(), 100, "每张待加入卡片应有复习节奏小字");
      const titles = panel.locator("[data-review-add-title]");
      const before = await titles.evaluateAll((els) => els.slice(0, 3).map((el) => getComputedStyle(el).color));
      await cards.first().hover();
      await sleep(300);
      const after = await titles.evaluateAll((els) => els.slice(0, 3).map((el) => getComputedStyle(el).color));
      assert(before[0] !== after[0], "悬浮当前卡片应高亮它的标题");
      assert(before[1] === after[1] && before[2] === after[2], "悬浮一张卡片不应让其他卡片一起变蓝");
      return { cards: 100, innerScrollers, scheduleHints: 100, hovered: { before: before[0], after: after[0] }, untouched: [after[1], after[2]] };
    });

    await check("1.5", "空状态也显示搜索、三类分组与状态筛选控件", async () => {
      const plan = planSection(page);
      for (const label of ["重要程度", "难度", "题型", "全部", "今日到期", "未到期"]) {
        assert((await plan.getByRole("radio", { name: label, exact: true }).count()) === 1, `空状态应显示单选控件「${label}」`);
      }
      assertEqual(await plan.getByRole("radio", { name: "重要程度", exact: true }).getAttribute("aria-checked"), "true", "默认分组应为重要程度");
      assertEqual(await plan.getByRole("radio", { name: "全部", exact: true }).getAttribute("aria-checked"), "true", "默认状态筛选应为全部");
      assert((await plan.getByRole("searchbox", { name: "搜索复习题目" }).count()) === 1, "空状态应显示复习题目搜索框");
      const search = plan.getByRole("searchbox", { name: "搜索复习题目" });
      await search.fill("两数之和");
      await waitFor("空状态顶部搜索也能筛出添加卡片", async () => (await addPanel(page).locator("[data-review-add-card]").count()) === 1);
      await search.fill("");
      await waitFor("清空顶部搜索恢复 100 张添加卡片", async () => (await addPanel(page).locator("[data-review-add-card]").count()) === 100);
      await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
      await page.keyboard.press("/");
      await page.waitForTimeout(150);
      assertEqual(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""), "搜索复习题目", "按 / 应聚焦搜索框");
      assertEqual(await search.inputValue(), "", "按 / 聚焦搜索框时不应把斜杠输入进去");
      return { groupBy: ["重要程度", "难度", "题型"], filters: ["全部", "今日到期", "未到期"], searchVisible: true, searchFiltersAddCardsInEmptyState: true };
    });

    // ---------- 2. add a problem, persistence ----------
    await check("2.1", "「添加题目」搜索并加入 1. 两数之和：实际发出 PUT /api/review，action=add，首复明天", async () => {
      const panel = addPanel(page);
      const search = panel.locator('input[type="search"]');
      await search.fill("两数之和");
      await waitFor("搜索后只剩 1 条待加入题目", async () => (await panel.locator("div.rounded-xl").count()) === 1);
      const summaryWhileSearching = (await panel.locator("summary").innerText()).replace(/\s+/g, " ").trim();
      const row = panel.locator("div.rounded-xl").filter({ hasText: "两数之和" }).first();
      const rowText = (await row.innerText()).replace(/\n+/g, " | ");
      assert(rowText.includes("两数之和"), `搜索行不是题 1: ${rowText}`);
      const putsBefore = bridge.puts.length;
      await row.getByRole("button", { name: "加入", exact: true }).click();
      const put = await waitFor("add PUT /api/review", () => bridge.puts.slice(putsBefore).find((p) => p.action?.type === "add") ?? null);
      await waitFor("题 1 写入 localStorage", async () => !!(await readState(page))?.items?.["1"]);
      const local = await readState(page);
      const expectedDue = addDays(today, 1);
      assertEqual(put.method, "PUT", "add 请求 method");
      assertEqual(put.url, `${BRIDGE_ORIGIN}/api/review`, "add 请求 URL");
      assert((put.contentType ?? "").includes("application/json"), `add 请求 Content-Type 非 JSON: ${put.contentType}`);
      assertEqual(put.action, { type: "add", problemId: 1 }, "add PUT action");
      assertEqual(
        { level: put.body.state.items["1"].level, dueAt: put.body.state.items["1"].dueAt, addedAt: put.body.state.items["1"].addedAt, mastered: put.body.state.items["1"].mastered, reviews: put.body.state.items["1"].reviews, lastReviewedOn: put.body.state.items["1"].lastReviewedOn, history: put.body.state.items["1"].history },
        { level: 0, dueAt: expectedDue, addedAt: today, mastered: false, reviews: 0, lastReviewedOn: null, history: [] },
        "add PUT body.state.items['1']",
      );
      assertEqual(put.body.state.version, 1, "add PUT body.state.version");
      assertEqual(put.body.state.algorithm, "ebbinghaus-1-3-7-15-30", "add PUT body.state.algorithm");
      assertEqual(put.body.state.intervals, INTERVALS, "add PUT body.state.intervals");
      assertEqual(local, put.body.state, "localStorage 与 PUT body.state 应一致");
      return {
        putSeq: put.seq,
        request: `${put.method} ${put.url}`,
        action: put.action,
        putBodyState: { version: put.body.state.version, algorithm: put.body.state.algorithm, updatedAt: put.body.state.updatedAt },
        putBodyItem: pickItem(put.body.state.items["1"]),
        expectedDue,
        summaryWhileSearching,
      };
    });

    await check("2.2", "加入后 UI：统计/计划/未加入数/同步状态更新，计划行「第 1 天 · 明天」", async () => {
      const expectedDue = addDays(today, 1);
      const panel = addPanel(page);
      await panel.locator('input[type="search"]').fill("");
      await waitFor("未加入数显示 99 道未加入", async () => (await bodyText(page)).includes("99 道未加入"));
      await waitFor("计划列表出现 两数之和", async () => (await planSection(page).getByRole("link", { name: "两数之和", exact: true }).count()) > 0);
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 0, 复习计划中: 1, 已掌握: 0, 今日已复习: 0 }, "加入后统计");
      const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("1 道在计划中") && planText.includes("#1") && planText.includes("两数之和") && planText.includes("第 1 天") && planText.includes("明天"), `计划行异常: ${planText}`);
      assert((await planSection(page).getByRole("button", { name: "移出", exact: true }).count()) === 1, "计划行应有「移出」按钮");
      assert((await planSection(page).getByRole("button", { name: "复习", exact: true }).count()) === 0, "未到期行不应有「复习」按钮");
      const body = await bodyText(page);
      assert(body.includes(`下一批复习日期：${expectedDue}。`), `无到期卡片未显示下一批复习日期: ${expectedDue}`);
      await waitFor("同步状态显示「已保存到本地」", async () => (await page.locator('[role="status"]').first().innerText()).includes("已保存到本地"));
      assert((await panel.locator('[data-review-add-card="1"]').count()) === 0, "加入后添加列表不应再出现题 1");
      const local = await readState(page);
      assertEqual(local.items["1"].dueAt, expectedDue, "localStorage dueAt");
      return { stats, planText, nextDueCard: `下一批复习日期：${expectedDue}。`, untrackedLabel: "99 道未加入", syncText: "已保存到本地" };
    });

    await shot(page, "03-added-desktop.png");

    await check("2.3", "390px 加入后计划视图：无横向溢出，header 入口完整可见", async () => {
      const metrics = await mobileAudit(page, "m02-plan-390.png");
      assertNoPageOverflow(metrics, "加入后计划");
      return metricsSummary(metrics);
    });

    await check("2.4", "刷新页面：重新 GET mock /api/review 后题 1 仍在（统计/计划保持），且不重复 PUT", async () => {
      const getsBefore = bridge.reviewGets;
      const putsBefore = bridge.puts.length;
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitFor("刷新后的 GET /api/review", () => bridge.reviewGets > getsBefore);
      await waitFor("刷新后计划列表仍有两数之和", async () => (await planSection(page).getByRole("link", { name: "两数之和", exact: true }).count()) > 0);
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 0, 复习计划中: 1, 已掌握: 0, 今日已复习: 0 }, "刷新后统计");
      const local = await readState(page);
      assert(local?.items?.["1"] && local.items["1"].dueAt === addDays(today, 1), "刷新后 localStorage 应保留题 1（明天到期）");
      assertEqual(bridge.puts.length, putsBefore, "刷新后不应产生 PUT（本地与 mock 远端 updatedAt 相同）");
      assert(bridge.reviewGets > getsBefore, "刷新后应重新 GET /api/review");
      const body = await bodyText(page);
      assert(body.includes("两数之和") && body.includes("明天") && body.includes("99 道未加入"), "刷新后计划/未加入数未保持");
      return { getsAdded: bridge.reviewGets - getsBefore, putsAdded: 0, stats, itemLevel: local.items["1"].level, itemDueAt: local.items["1"].dueAt };
    });

    await check("2.5", "全新上下文（空 localStorage）仅凭 mock GET /api/review 恢复计划，且不触发 PUT", async () => {
      const ctx2 = await browser.newContext({ viewport: DESKTOP, locale: "zh-CN" });
      await bridge.install(ctx2);
      const p2 = await ctx2.newPage();
      p2.setDefaultTimeout(20000);
      attachDiagnostics(p2, "fresh-context-no-localstorage");
      currentPage = p2;
      try {
        const getsBefore = bridge.reviewGets;
        const putsBefore = bridge.puts.length;
        await p2.goto(`${SITE_URL}/review/`, { waitUntil: "domcontentloaded" });
        await waitFor("新上下文 GET /api/review", () => bridge.reviewGets > getsBefore);
        await waitFor("计划由 mock GET 恢复", async () => (await planSection(p2).getByRole("link", { name: "两数之和", exact: true }).count()) > 0);
        const stats = await readStats(p2);
        assertEqual(stats, { 今日到期: 0, 复习计划中: 1, 已掌握: 0, 今日已复习: 0 }, "新上下文统计");
        const localRaw = await p2.evaluate((key) => localStorage.getItem(key), STORAGE_KEY);
        assert(localRaw && JSON.parse(localRaw).items["1"]?.dueAt === addDays(today, 1), "新上下文应从 mock GET 写入 localStorage");
        assertEqual(bridge.puts.length, putsBefore, "remote 较新时不应写回 PUT");
        await shot(p2, "04-new-context-from-mock-get.png");
        return { getsAdded: bridge.reviewGets - getsBefore, putsAdded: 0, stats, itemDueAt: JSON.parse(localRaw).items["1"].dueAt };
      } finally {
        currentPage = page;
        await ctx2.close();
      }
    });

    // ---------- 3. due state injection, start review, reveal ----------
    await check("3.1", "localStorage 注入到期题 → 刷新后 header 角标/统计/今日到期列表/开始按钮正确，并 PUT {type:'sync'}", async () => {
      const { syncPut } = await injectDueState(page, today, { level: 0 });
      const header = await readHeaderReview(page);
      assert(header.ariaLabel === "艾宾浩斯复习，今天 1 道到期", `header aria-label 异常: ${header.ariaLabel}`);
      assertEqual(header.text, "复习 1", "header 到期角标文本");
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 1, 复习计划中: 1, 已掌握: 0, 今日已复习: 0 }, "到期状态统计");
      const body = await bodyText(page);
      assert(body.includes("开始今日复习 · 1"), "缺少「开始今日复习 · 1」按钮");
      const dueCard = planSection(page).locator('[data-review-card="1"]');
      await dueCard.waitFor();
      const dueText = (await dueCard.innerText()).replace(/\n+/g, " | ");
      assert(dueText.includes("两数之和") && dueText.includes("逾期 1 天") && dueText.includes("复习"), `到期卡片异常: ${dueText}`);
      const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("第 1 天") && planText.includes("逾期 1 天") && planText.includes("复习"), `到期计划行异常: ${planText}`);
      assertEqual(syncPut.action, { type: "sync" }, "注入后 PUT action");
      assertEqual(syncPut.body.state.items["1"].dueAt, addDays(today, -1), "注入后 PUT body dueAt");
      return { header, stats, dueText, planText, syncPutSeq: syncPut.seq, syncPutAction: syncPut.action, injectedDueAt: addDays(today, -1) };
    });

    await shot(page, "05-due-today-desktop.png");

    await check("3.2", "点击「开始今日复习」：显示题面；默认不泄露思路/答案/代码/评分按钮，也不改状态", async () => {
      const session = await startReview(page, { via: "top" });
      await sleep(300);
      const beforeText = await session.innerText();
      const preCount = await session.locator("pre").count();
      const goodCount = await session.getByRole("button", { name: new RegExp(RATING_LABEL.good) }).count();
      const stateBefore = await readState(page);
      assert(beforeText.includes("正在复习") && beforeText.includes("第 1 天") && beforeText.includes("显示思路与答案"), "复习会话头部/揭示按钮缺失");
      assert(beforeText.includes("1. 两数之和"), "会话中题目标题缺失");
      for (const forbidden of ["核心思路", "可直接背诵的解法", "暴力做法是两层循环", "def twoSum", "seen[target - x]"]) {
        assert(!beforeText.includes(forbidden), `未点击揭示就泄露了答案内容: ${forbidden}`);
      }
      assert(preCount === 0, `未揭示时不应渲染代码块，实际 pre=${preCount}`);
      assert(goodCount === 0, "未揭示时不应出现评分按钮");
      assertEqual(
        [stateBefore.items["1"].level, stateBefore.items["1"].reviews, stateBefore.items["1"].lastReviewedOn, stateBefore.items["1"].lastRating],
        [0, 0, null, null],
        "未揭示前不应修改复习状态",
      );
      return { title: "1. 两数之和", stage: "第 1 天", preCount, ratingButtons: 0, forbiddenSnippetsAbsent: 5, state: { level: 0, reviews: 0, lastReviewedOn: null, lastRating: null } };
    });

    await shot(page, "06-session-collapsed-desktop.png", { scrollTo: "#review-session" });

    await check("3.3", "点击「显示思路与答案」：出现核心思路/点子/可背诵代码 + 四档评分按钮；仅揭示不自动记分", async () => {
      const session = page.locator("#review-session");
      await revealSession(page, session);
      const text = await session.innerText();
      for (const snippet of ["核心思路", "暴力做法是两层循环找一对数", "先查再存", "返回的是下标", "复杂度", "可直接背诵的解法", "标准解法：一遍哈希表", "def twoSum", "seen[target - x]"]) {
        assert(text.includes(snippet), `揭示后缺少内容: ${snippet}`);
      }
      for (const [id, label] of Object.entries(RATING_LABEL)) {
        const count = await session.getByRole("button", { name: new RegExp(label) }).count();
        assert(count === 1, `评分按钮「${label}」（${id}）应出现 1 次，实际 ${count}`);
      }
      assert((await session.getByRole("button", { name: /显示思路与答案/ }).count()) === 0, "揭示后「显示思路与答案」按钮应消失");
      const state = await readState(page);
      assertEqual([state.items["1"].reviews, state.items["1"].lastReviewedOn, state.items["1"].lastRating], [0, null, null], "仅揭示不应自动评分或改状态");
      const code = await session.locator("pre code").innerText();
      return { answerSnippetsFound: 9, codeFirstLines: code.split("\n").slice(0, 3), codeLength: code.length, ratingButtons: Object.values(RATING_LABEL), stateReviews: 0 };
    });

    await shot(page, "07-session-revealed-desktop.png", { scrollTo: "#review-session" });

    // ---------- 4. good rating: 0 -> 1, ladder 1..3, level 4 -> mastered ----------
    await check("4.1", "good（第 1 天→第 3 天）：下次日期=今天+3 天；PUT body 与 localStorage 一致", async () => {
      const { put, item } = await rateViaUi(page, "good");
      const expectedDue = addDays(today, 3);
      assertEqual(
        { level: item.level, dueAt: item.dueAt, mastered: item.mastered, reviews: item.reviews, lastRating: item.lastRating, lastReviewedOn: item.lastReviewedOn, goodStreak: item.goodStreak, lapses: item.lapses },
        { level: 1, dueAt: expectedDue, mastered: false, reviews: 1, lastRating: "good", lastReviewedOn: today, goodStreak: 1, lapses: 0 },
        "good 后 localStorage item",
      );
      const last = item.history.at(-1);
      assertEqual({ rating: last?.rating, levelBefore: last?.levelBefore, levelAfter: last?.levelAfter, dueAt: last?.dueAt }, { rating: "good", levelBefore: 0, levelAfter: 1, dueAt: expectedDue }, "good history 最后一条");
      assertEqual(put.method, "PUT", "rate PUT method");
      assertEqual(put.url, `${BRIDGE_ORIGIN}/api/review`, "rate PUT url");
      assert((put.contentType ?? "").includes("application/json"), `rate PUT Content-Type 非 JSON: ${put.contentType}`);
      assertEqual(put.action, { type: "rate", problemId: 1, rating: "good" }, "rate PUT action");
      assertEqual(pickItem(put.body.state.items["1"]), pickItem(item), "PUT body.state.items['1'] 应与 localStorage 一致");
      return { expectedDue, putSeq: put.seq, action: put.action, putItem: pickItem(put.body.state.items["1"]), localItem: pickItem(item) };
    });

    await check("4.2", "good 后 UI：横幅显示下次日期（3 天后）、统计 今日已复习=1、计划行「第 3 天/3 天后」、到期提示消失", async () => {
      const expectedDue = addDays(today, 3);
      await waitFor("good 横幅显示已自评与下次日期", async () => {
        const b = await bannerText(page);
        return !!b && b.includes("#1 已自评：熟练独立完成。") && b.includes(`下次复习：${expectedDue}（3 天后）`);
      });
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 0, 复习计划中: 1, 已掌握: 0, 今日已复习: 1 }, "good 后统计");
      const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("第 3 天") && planText.includes("3 天后") && planText.includes("1 道在计划中"), `good 后计划异常: ${planText}`);
      assert(!planText.includes("逾期 1 天"), "good 后计划不应再显示逾期");
      assert((await planSection(page).getByRole("button", { name: "复习", exact: true }).count()) === 0, "已排到 3 天后的题不应有「复习」按钮");
      const body = await bodyText(page);
      assert(body.includes("今天没有到期的题目。") && body.includes(`下一批复习日期：${expectedDue}。`), "good 后应显示 CLEAR FOR TODAY 与下一批日期");
      const header = await readHeaderReview(page);
      assert(header.ariaLabel === "艾宾浩斯复习" && header.text === "复习", `good 后 header 应无到期角标: ${JSON.stringify(header)}`);
      return { stats, banner: await bannerText(page), planText, header, clearedForToday: true };
    });

    await shot(page, "08-after-good-level1-desktop.png");

    for (const level of [1, 2, 3]) {
      const nextLevel = level + 1;
      const intervalDays = INTERVALS[nextLevel];
      const expectedDue = addDays(today, intervalDays);
      const label = STAGE_LABELS[nextLevel];
      await check(`4.${level + 2}`, `good（level ${level}→${nextLevel}）：下次日期=今天+${intervalDays} 天（${label}），PUT 正确`, async () => {
        await injectDueState(page, today, { level });
        const session = await startReview(page, { via: "top" });
        const before = (await session.innerText()).replace(/\n+/g, " | ");
        assert(before.includes(STAGE_LABELS[level]), `注入 level ${level} 后会话应显示「${STAGE_LABELS[level]}」: ${before.slice(0, 180)}`);
        await revealSession(page, session);
        const { put, item } = await rateViaUi(page, "good");
        assertEqual(
          { level: item.level, dueAt: item.dueAt, mastered: item.mastered, lastRating: item.lastRating, lastReviewedOn: item.lastReviewedOn, reviews: item.reviews },
          { level: nextLevel, dueAt: expectedDue, mastered: false, lastRating: "good", lastReviewedOn: today, reviews: level + 1 },
          `good level ${level}→${nextLevel} 后 item`,
        );
        assertEqual({ rating: item.history.at(-1)?.rating, levelBefore: item.history.at(-1)?.levelBefore, levelAfter: item.history.at(-1)?.levelAfter, dueAt: item.history.at(-1)?.dueAt }, { rating: "good", levelBefore: level, levelAfter: nextLevel, dueAt: expectedDue }, "ladder history");
        assertEqual(put.action, { type: "rate", problemId: 1, rating: "good" }, "ladder PUT action");
        assertEqual(put.body.state.items["1"].dueAt, expectedDue, "ladder PUT body dueAt");
        await waitFor("ladder 横幅显示下次日期", async () => (await bannerText(page))?.includes(`下次复习：${expectedDue}（${intervalDays} 天后）`) === true);
        const stats = await readStats(page);
        assertEqual({ due: stats["今日到期"], tracked: stats["复习计划中"], mastered: stats["已掌握"], reviewedToday: stats["今日已复习"] }, { due: 0, tracked: 1, mastered: 0, reviewedToday: 1 }, "ladder stats");
        const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
        assert(planText.includes(label) && planText.includes(`${intervalDays} 天后`), `ladder 计划异常: ${planText}`);
        return { fromLevel: level, toLevel: nextLevel, expectedDue, intervalDays, label, putSeq: put.seq, banner: await bannerText(page), planText };
      });
    }

    await shot(page, "09-good-ladder-level4-30day-desktop.png");

    await check("4.6", "到期 level 4（第 30 天）会话：阶段/逾期正确，默认折叠答案（无 pre / 无评分）", async () => {
      await injectDueState(page, today, { level: 4 });
      const session = await startReview(page, { via: "top" });
      const text = await session.innerText();
      assert(text.includes("正在复习") && text.includes("第 30 天") && text.includes("逾期 1 天"), `第 30 天会话头部异常: ${text.slice(0, 200)}`);
      assert(text.includes("显示思路与答案") && (await session.locator("pre").count()) === 0, "level 4 会话默认不应显示代码");
      return { stage: "第 30 天", overdue: "逾期 1 天", collapsed: true };
    });

    await check("4.7", "390px 复习会话（折叠态）：无页面横向溢出，截屏", async () => {
      const metrics = await mobileAudit(page, "m03-session-collapsed-390.png", { sessionViewport: true });
      assertNoPageOverflow(metrics, "复习会话折叠态");
      return metricsSummary(metrics);
    });

    await check("4.8", "level 4 点「显示思路与答案」：出现核心思路、可背诵代码与四档评分", async () => {
      const session = page.locator("#review-session");
      await revealSession(page, session);
      const text = await session.innerText();
      assert(text.includes("核心思路") && text.includes("def twoSum") && text.includes("可直接背诵的解法"), "level 4 揭示后缺少思路/代码");
      return { answerSnippetsFound: 3 };
    });

    await check("4.9", "390px 复习会话（揭示答案+代码后）：页面无横向溢出（代码块内部横向滚动可接受），截屏", async () => {
      const metrics = await mobileAudit(page, "m04-session-revealed-390.png", { sessionViewport: true });
      assertNoPageOverflow(metrics, "复习会话揭示态");
      return metricsSummary(metrics);
    });

    await check("4.10", "good（level 4 满级）→「已掌握」：dueAt=null、已掌握=1、计划仅剩折叠的已掌握详情、PUT 正确", async () => {
      const { put, item } = await rateViaUi(page, "good");
      assertEqual(
        { level: item.level, dueAt: item.dueAt, mastered: item.mastered, lastRating: item.lastRating, lastReviewedOn: item.lastReviewedOn, reviews: item.reviews, goodStreak: item.goodStreak },
        { level: 4, dueAt: null, mastered: true, lastRating: "good", lastReviewedOn: today, reviews: 5, goodStreak: 5 },
        "满级 good 后 item",
      );
      assertEqual({ rating: item.history.at(-1)?.rating, levelBefore: item.history.at(-1)?.levelBefore, levelAfter: item.history.at(-1)?.levelAfter, dueAt: item.history.at(-1)?.dueAt }, { rating: "good", levelBefore: 4, levelAfter: 4, dueAt: null }, "mastered history");
      assertEqual(put.action, { type: "rate", problemId: 1, rating: "good" }, "mastered PUT action");
      assertEqual({ mastered: put.body.state.items["1"].mastered, dueAt: put.body.state.items["1"].dueAt, level: put.body.state.items["1"].level }, { mastered: true, dueAt: null, level: 4 }, "mastered PUT body item");
      await waitFor("已掌握横幅", async () => (await bannerText(page))?.includes("这一轮完成，已标记为「已掌握」。") === true);
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 0, 复习计划中: 1, 已掌握: 1, 今日已复习: 1 }, "满级 good 后统计");
      const plan = planSection(page);
      const planText = (await plan.innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("1 道在计划中") && planText.includes("已掌握 · 1 题"), `mastered 计划摘要异常: ${planText}`);
      assert((await plan.getByRole("button", { name: "复习", exact: true }).count()) === 0, "已掌握不应再有「复习」按钮");
      assert((await plan.getByRole("button", { name: "移出", exact: true }).count()) === 0, "已掌握题不应留在待复习行");
      assertEqual(await plan.locator("details").getAttribute("open"), null, "已掌握详情默认应折叠");
      const body = await bodyText(page);
      assert(body.includes("计划里的题目都已完成。"), "应提示计划里的题目都已完成");
      const header = await readHeaderReview(page);
      assert(header.ariaLabel === "艾宾浩斯复习" && header.text === "复习", `已掌握后 header 应无角标: ${JSON.stringify(header)}`);
      return { stats, banner: await bannerText(page), planText, header, putSeq: put.seq, putAction: put.action, putItem: pickItem(put.body.state.items["1"]), historyLast: item.history.at(-1) };
    });

    await check("4.11", "展开「已掌握」详情：列出 ✓ #1 两数之和 与「移出计划」", async () => {
      const plan = planSection(page);
      await plan.locator("details summary").click();
      await waitFor("已掌握详情展开", async () => (await plan.locator("details").getAttribute("open")) !== null);
      const detailsText = (await plan.locator("details").innerText()).replace(/\n+/g, " | ");
      assert(detailsText.includes("已掌握 · 1 题") && detailsText.includes("✓ #1") && detailsText.includes("1. 两数之和") && detailsText.includes("移出计划"), `已掌握详情异常: ${detailsText}`);
      await shot(page, "10-mastered-desktop.png", { fullPage: true });
      return { detailsText };
    });

    // ---------- 5. removals, again/hint/hard, stale-banner bug ----------
    await check("5.1", "移出「已掌握」题目：PUT action=remove，统计/计划归零并回到空状态", async () => {
      const plan = planSection(page);
      const putsBefore = bridge.puts.length;
      await plan.getByRole("button", { name: "移出计划" }).click();
      const put = await waitFor("remove PUT（已掌握）", () => bridge.puts.slice(putsBefore).find((p) => p.action?.type === "remove" && p.action.problemId === 1) ?? null);
      await waitFor("localStorage items 清空", async () => {
        const s = await readState(page);
        return !!s && Object.keys(s.items).length === 0;
      });
      assertEqual(put.action, { type: "remove", problemId: 1 }, "remove（已掌握）PUT action");
      assertEqual(put.body.state.items, {}, "remove（已掌握）PUT body.state.items");
      assertEqual(await readStats(page), { 今日到期: 0, 复习计划中: 0, 已掌握: 0, 今日已复习: 0 }, "移出已掌握后统计");
      const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("0 道在计划中") && planText.includes("还没有题目。在下面「添加题目」里挑几道热题加进来。"), `移出已掌握后计划异常: ${planText}`);
      assertEqual(await plan.locator("details").count(), 0, "已掌握详情应消失");
      const body = await bodyText(page);
      assert(body.includes("今天没有到期的题目。") && body.includes("学完一题后，在下面把它加入计划；第一次复习安排在明天。"), "移出已掌握后应回到空状态文案");
      await waitFor("清空后添加面板自动展开 + 100 道未加入", async () => (await addPanel(page).getAttribute("open")) !== null && (await bodyText(page)).includes("100 道未加入"));
      return { putSeq: put.seq, action: put.action, stats: await readStats(page), planText };
    });

    await check("5.2", "again（level 2→0）：完全不会 → 重置回第 1 天、下次日期=明天，lapses=1，PUT 正确", async () => {
      await injectDueState(page, today, { level: 2 });
      const session = await startReview(page, { via: "row" });
      const before = (await session.innerText()).replace(/\n+/g, " | ");
      assert(before.includes("第 7 天") && before.includes("逾期 1 天"), `level 2 会话头部异常: ${before.slice(0, 200)}`);
      await revealSession(page, session);
      const { put, item } = await rateViaUi(page, "again");
      const expectedDue = addDays(today, 1);
      assertEqual(
        { level: item.level, dueAt: item.dueAt, mastered: item.mastered, lastRating: item.lastRating, lastReviewedOn: item.lastReviewedOn, reviews: item.reviews, lapses: item.lapses, goodStreak: item.goodStreak },
        { level: 0, dueAt: expectedDue, mastered: false, lastRating: "again", lastReviewedOn: today, reviews: 3, lapses: 1, goodStreak: 0 },
        "again 后 item",
      );
      assertEqual({ rating: item.history.at(-1)?.rating, levelBefore: item.history.at(-1)?.levelBefore, levelAfter: item.history.at(-1)?.levelAfter, dueAt: item.history.at(-1)?.dueAt }, { rating: "again", levelBefore: 2, levelAfter: 0, dueAt: expectedDue }, "again history");
      assertEqual(put.action, { type: "rate", problemId: 1, rating: "again" }, "again PUT action");
      assertEqual(pickItem(put.body.state.items["1"]), pickItem(item), "again PUT body item");
      await waitFor("again 横幅", async () => {
        const b = await bannerText(page);
        return !!b && b.includes("#1 已自评：完全不会。") && b.includes(`下次复习：${expectedDue}（明天）`);
      });
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 0, 复习计划中: 1, 已掌握: 0, 今日已复习: 1 }, "again 后统计");
      const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("第 1 天") && planText.includes("明天") && planText.includes("1 道在计划中"), `again 后计划异常: ${planText}`);
      const header = await readHeaderReview(page);
      assert(header.ariaLabel === "艾宾浩斯复习" && header.text === "复习", "again 后 header 应无到期角标");
      return { fromLevel: 2, toLevel: 0, expectedDue, stats, banner: await bannerText(page), planText, putSeq: put.seq, putAction: put.action, putItem: pickItem(put.body.state.items["1"]) };
    });

    await shot(page, "11-after-again-desktop.png");

    await check("5.3", "移出复习计划中的题目（非已掌握）：PUT remove，计划清空、题 1 回到添加列表", async () => {
      const plan = planSection(page);
      const putsBefore = bridge.puts.length;
      await plan.getByRole("button", { name: "移出", exact: true }).click();
      const put = await waitFor("remove PUT（计划中）", () => bridge.puts.slice(putsBefore).find((p) => p.action?.type === "remove" && p.action.problemId === 1) ?? null);
      await waitFor("localStorage items 清空", async () => {
        const s = await readState(page);
        return !!s && Object.keys(s.items).length === 0;
      });
      assertEqual(put.action, { type: "remove", problemId: 1 }, "remove（计划中）PUT action");
      assertEqual(put.body.state.items, {}, "remove（计划中）PUT body.state.items");
      assertEqual(await readStats(page), { 今日到期: 0, 复习计划中: 0, 已掌握: 0, 今日已复习: 0 }, "移出后统计");
      const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("0 道在计划中") && planText.includes("还没有题目。在下面「添加题目」里挑几道热题加进来。"), `移出后计划异常: ${planText}`);
      const body = await bodyText(page);
      assert(body.includes("今天没有到期的题目。") && body.includes("学完一题后，在下面把它加入计划；第一次复习安排在明天。"), "移出后应回到空状态文案");
      await waitFor("清空后添加面板自动展开 + 100 道未加入", async () => (await addPanel(page).getAttribute("open")) !== null && (await bodyText(page)).includes("100 道未加入"));
      await shot(page, "12-stale-banner-after-remove.png");
      const panel = addPanel(page);
      await panel.locator('input[type="search"]').fill("两数之和");
      await waitFor("题 1 回到添加列表", async () => (await panel.locator('[data-review-add-card="1"]').count()) > 0);
      const rowText = (await panel.locator("div.rounded-xl").filter({ hasText: "两数之和" }).first().innerText()).replace(/\n+/g, " | ");
      await panel.locator('input[type="search"]').fill("");
      return { putSeq: put.seq, action: put.action, stats: await readStats(page), planText, addListRow: rowText, bannerAfterRemove: await bannerText(page) };
    });

    await check("BUG-1", "【缺陷·低】移出题目后顶部「#1 已自评…下次复习…」横幅应清除（当前仍残留被移除题目的提示）", async () => {
      const banner = await bannerText(page);
      assert(banner === null, `移出题目后仍残留「已自评」横幅: ${banner}（统计与计划已归零，横幅却仍显示已移除题目的下次复习日期）`);
      return { banner };
    });

    await check("5.5", "hint（level 2→1）：需要提示 → 降一档到第 3 天、明天再来，PUT 正确", async () => {
      await injectDueState(page, today, { level: 2 });
      const session = await startReview(page, { via: "top" });
      await revealSession(page, session);
      const { put, item } = await rateViaUi(page, "hint");
      const expectedDue = addDays(today, 1);
      assertEqual(
        { level: item.level, dueAt: item.dueAt, mastered: item.mastered, lastRating: item.lastRating, lastReviewedOn: item.lastReviewedOn, reviews: item.reviews, lapses: item.lapses, goodStreak: item.goodStreak },
        { level: 1, dueAt: expectedDue, mastered: false, lastRating: "hint", lastReviewedOn: today, reviews: 3, lapses: 0, goodStreak: 0 },
        "hint 后 item",
      );
      assertEqual({ rating: item.history.at(-1)?.rating, levelBefore: item.history.at(-1)?.levelBefore, levelAfter: item.history.at(-1)?.levelAfter, dueAt: item.history.at(-1)?.dueAt }, { rating: "hint", levelBefore: 2, levelAfter: 1, dueAt: expectedDue }, "hint history");
      assertEqual(put.action, { type: "rate", problemId: 1, rating: "hint" }, "hint PUT action");
      assertEqual(pickItem(put.body.state.items["1"]), pickItem(item), "hint PUT body item");
      await waitFor("hint 横幅", async () => {
        const b = await bannerText(page);
        return !!b && b.includes("#1 已自评：需要提示。") && b.includes(`下次复习：${expectedDue}（明天）`);
      });
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 0, 复习计划中: 1, 已掌握: 0, 今日已复习: 1 }, "hint 后统计");
      const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("第 3 天") && planText.includes("明天") && planText.includes("1 道在计划中"), `hint 后计划异常: ${planText}`);
      return { fromLevel: 2, toLevel: 1, expectedDue, stats, banner: await bannerText(page), planText, putSeq: put.seq, putAction: put.action, putItem: pickItem(put.body.state.items["1"]) };
    });

    await shot(page, "13-after-hint-desktop.png");

    await check("5.6", "hard（level 2，不升档）：缩短间隔到 4 天，仍为第 7 天档，PUT 正确", async () => {
      await injectDueState(page, today, { level: 2 });
      const session = await startReview(page, { via: "top" });
      await revealSession(page, session);
      const { put, item } = await rateViaUi(page, "hard");
      const expectedDue = addDays(today, 4); // ceil(7 / 2) = 4
      assertEqual(
        { level: item.level, dueAt: item.dueAt, mastered: item.mastered, lastRating: item.lastRating, lastReviewedOn: item.lastReviewedOn, reviews: item.reviews, lapses: item.lapses, goodStreak: item.goodStreak },
        { level: 2, dueAt: expectedDue, mastered: false, lastRating: "hard", lastReviewedOn: today, reviews: 3, lapses: 0, goodStreak: 0 },
        "hard 后 item",
      );
      assertEqual({ rating: item.history.at(-1)?.rating, levelBefore: item.history.at(-1)?.levelBefore, levelAfter: item.history.at(-1)?.levelAfter, dueAt: item.history.at(-1)?.dueAt }, { rating: "hard", levelBefore: 2, levelAfter: 2, dueAt: expectedDue }, "hard history");
      assertEqual(put.action, { type: "rate", problemId: 1, rating: "hard" }, "hard PUT action");
      assertEqual(pickItem(put.body.state.items["1"]), pickItem(item), "hard PUT body item");
      await waitFor("hard 横幅", async () => {
        const b = await bannerText(page);
        return !!b && b.includes("#1 已自评：独立完成，但不熟。") && b.includes(`下次复习：${expectedDue}（4 天后）`);
      });
      const stats = await readStats(page);
      assertEqual(stats, { 今日到期: 0, 复习计划中: 1, 已掌握: 0, 今日已复习: 1 }, "hard 后统计");
      const planText = (await planSection(page).innerText()).replace(/\n+/g, " | ");
      assert(planText.includes("第 7 天") && planText.includes("4 天后") && planText.includes("1 道在计划中"), `hard 后计划异常: ${planText}`);
      return { fromLevel: 2, levelAfter: 2, expectedDue, intervalDays: 4, stats, banner: await bannerText(page), planText, putSeq: put.seq, putAction: put.action, putItem: pickItem(put.body.state.items["1"]) };
    });

    await shot(page, "14-after-hard-desktop.png");

    // ---------- 6. diagnostics + bridge audit ----------
    await check("6.1", "控制台错误 / 页面错误 / 失败请求 / 非 mock 的 HTTP>=400 响应均为 0", async () => {
      const consoleErrors = diagnostics.flatMap((d) => d.consoleErrors.map((text) => `[${d.label}] ${text}`));
      const pageErrors = diagnostics.flatMap((d) => d.pageErrors.map((text) => `[${d.label}] ${text}`));
      const failedRequests = diagnostics.flatMap((d) => d.failedRequests.map((text) => `[${d.label}] ${text}`));
      const httpErrors = diagnostics.flatMap((d) => d.httpErrors.map((text) => `[${d.label}] ${text}`));
      const consoleWarnings = diagnostics.flatMap((d) => d.consoleWarnings.map((text) => `[${d.label}] ${text}`));
      assertEqual(consoleErrors, [], "console errors");
      assertEqual(pageErrors, [], "page errors");
      assertEqual(failedRequests, [], "failed requests");
      assertEqual(httpErrors, [], "HTTP>=400 responses");
      return { pagesChecked: diagnostics.map((d) => d.label), consoleErrors, pageErrors, failedRequests, httpErrors, consoleWarnings };
    });

    await check("6.2", "同步桥 mock 审计：所有 8791 请求均由 mock 应答（request 事件计数 == route 命中数），无未预期/被拦截请求；mock 远端 == 最后一次 PUT state", async () => {
      assertEqual(bridge.blocked, [], "8791 unexpected/blocked requests");
      const lastPut = bridge.puts.at(-1);
      assert(!!lastPut, "应至少有一次 PUT 记录");
      assertEqual(bridge.remote, lastPut.body.state, "mock remote 应等于最后一次 PUT 的 state");
      const observed = diagnostics.reduce((n, d) => n + d.bridgeRequests.length, 0);
      const handled = bridge.healthGets + bridge.reviewGets + bridge.puts.length + bridge.blocked.length;
      assertEqual(bridge.hits.length, handled, "handler 命中数应等于分类计数之和");
      assertEqual(observed, bridge.hits.length, "页面侧观测到的 8791 请求数应等于 route handler 命中数（没有任何请求绕过 mock）");
      const putActions = bridge.puts.map((p) => ({ seq: p.seq, action: p.action }));
      assert(putActions.some((x) => x.action?.type === "add"), "应记录到 add PUT");
      assert(putActions.some((x) => x.action?.type === "remove"), "应记录到 remove PUT");
      assert(putActions.filter((x) => x.action?.type === "rate").length === 8, "应有 8 次 rate PUT（good×5 + again + hint + hard）");
      return { healthGets: bridge.healthGets, reviewGets: bridge.reviewGets, putCount: bridge.puts.length, putActions, blocked: bridge.blocked, observedBridgeRequests: observed, handlerHits: bridge.hits.length, all8791RequestsFulfilledByMock: true };
    });

    await check("6.3", "复习计划同首页：搜索、重要程度/难度/题型分组顺序、今日到期/未到期筛选", async () => {
      const base = makeItem(0, today);
      const itemFor = (problemId) => ({ ...base, problemId, dueAt: addDays(today, 1) });
      const state = {
        version: 1,
        algorithm: "ebbinghaus-1-3-7-15-30",
        updatedAt: new Date().toISOString(),
        intervals: [...INTERVALS],
        items: { "49": itemFor(49), "1": itemFor(1), "42": itemFor(42), "3": itemFor(3) },
      };
      await writeState(page, state);
      await page.reload({ waitUntil: "domcontentloaded" });
      const plan = planSection(page);
      await waitFor("多题复习计划显示 4 张卡", async () => (await plan.locator("[data-review-card]").count()) === 4);
      assert((await plan.innerText()).includes("CLEAR FOR TODAY"), "未筛选时应显示今日队列已清空状态");
      const headings = async () => (await plan.locator("h2").allInnerTexts()).map((text) => text.trim()).filter((text) => text !== "我的复习计划");
      assertEqual(await headings(), ["Hot 20 · 重点", "P0 · 必做"], "重要程度分组顺序");
      assert((await plan.locator("[data-review-next-hint]").count()) === 4, "每张计划卡片都应有下次复习日期小字");

      await plan.getByRole("radio", { name: "难度", exact: true }).click();
      await waitFor("切到难度分组", async () => (await headings()).length === 3);
      assertEqual(await headings(), ["简单", "中等", "困难"], "难度分组顺序");

      await plan.getByRole("radio", { name: "题型", exact: true }).click();
      await waitFor("切到题型分组", async () => (await headings()).includes("滑动窗口"));
      assertEqual(await headings(), ["哈希", "双指针", "滑动窗口"], "题型分组顺序");
      await shot(page, "15-review-grouped-topic.png");

      const search = plan.getByRole("searchbox", { name: "搜索复习题目" });
      await search.fill("两数之和");
      await waitFor("搜索两数之和只剩 1 张卡", async () => (await plan.locator("[data-review-card]").count()) === 1);
      assert((await plan.locator('[data-review-card="1"]').count()) === 1, "搜索应只剩题 1");
      assert(!(await plan.innerText()).includes("CLEAR FOR TODAY"), "搜索时不应继续显示今日队列清空卡片");
      await search.fill("哈希");
      await waitFor("搜索题型哈希得到 2 张卡", async () => (await plan.locator("[data-review-card]").count()) === 2);
      await search.fill("不存在的题");
      await waitFor("搜索无结果显示空提示", async () => (await plan.innerText()).includes("没有符合条件的题目"));
      await plan.getByRole("button", { name: "清除搜索和筛选", exact: true }).click();
      await waitFor("清除搜索恢复 4 张卡", async () => (await plan.locator("[data-review-card]").count()) === 4);
      assertEqual(await search.inputValue(), "", "清除搜索按钮应清空搜索词");
      assert((await plan.innerText()).includes("CLEAR FOR TODAY"), "清空搜索后应恢复今日队列清空状态");

      await plan.getByRole("radio", { name: "今日到期", exact: true }).click();
      await waitFor("未到期筛选在无到期题时为空", async () => (await plan.innerText()).includes("没有符合条件的题目"));
      await plan.getByRole("radio", { name: "全部", exact: true }).click();
      await waitFor("全部筛选恢复 4 张卡", async () => (await plan.locator("[data-review-card]").count()) === 4);
      await plan.getByRole("radio", { name: "未到期", exact: true }).click();
      await waitFor("未到期筛选显示 4 张卡", async () => (await plan.locator("[data-review-card]").count()) === 4);
      await plan.getByRole("radio", { name: "全部", exact: true }).click();

      state.items["49"] = { ...state.items["49"], dueAt: addDays(today, -1) };
      state.updatedAt = new Date().toISOString();
      await writeState(page, state);
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitFor("到期状态重载后显示 4 张卡", async () => (await planSection(page).locator("[data-review-card]").count()) === 4);
      await planSection(page).getByRole("radio", { name: "今日到期", exact: true }).click();
      await waitFor("今日到期筛选只剩题 49", async () => (await planSection(page).locator("[data-review-card]").count()) === 1);
      assert((await planSection(page).locator('[data-review-card="49"]').count()) === 1, "今日到期筛选应只剩题 49");
      await planSection(page).getByRole("radio", { name: "全部", exact: true }).click();
      await waitFor("最终全部筛选恢复 4 张卡", async () => (await planSection(page).locator("[data-review-card]").count()) === 4);
      return { groups: { tier: ["Hot 20 · 重点", "P0 · 必做"], level: ["简单", "中等", "困难"], topic: ["哈希", "双指针", "滑动窗口"] }, search: ["两数之和 → 1", "哈希 → 2"], filter: "今日到期 → 题 49" };
    });
  } catch (error) {
    fatalError = error instanceof Error ? (error.stack ?? error.message) : String(error);
    console.error("FATAL:", fatalError);
  } finally {
    await browser.close().catch(() => {});
  }

  const passed = checks.filter((c) => c.status === "pass").length;
  const failed = checks.filter((c) => c.status === "fail").length;
  const failedChecks = checks.filter((c) => c.status === "fail").map((c) => ({ id: c.id, title: c.title, error: c.error }));
  const knownIssues = failedChecks.filter((c) => c.id.startsWith("BUG-"));
  const unexpectedFailures = failedChecks.filter((c) => !c.id.startsWith("BUG-"));
  const summary = {
    total: checks.length,
    passed,
    failed,
    knownIssues,
    unexpectedFailures,
    fatalError,
    exitCode: failed > 0 || fatalError ? 1 : 0,
  };
  const result = {
    suite: "coding-dance-review-e2e",
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt.getTime(),
    siteUrl: SITE_URL,
    bridgeOrigin: BRIDGE_ORIGIN,
    browser: `chrome ${browserVersion} (headless, channel=chrome)`,
    viewports: { desktop: DESKTOP, mobile: MOBILE },
    dates: { browserToday: today, nodeToday, note: "dueAt 期望值按浏览器本地日历日计算；today=浏览器日期" },
    summary,
    safeguards: {
      bridgeMockInstalledBeforeGoto: true,
      bridgeRoutePattern: `${BRIDGE_ORIGIN}/**`,
      methodsMocked: ["GET /api/health", "GET /api/review", "PUT /api/review"],
      unexpected8791Requests: bridge.blocked,
      browserObserved8791Requests: diagnostics.reduce((n, d) => n + d.bridgeRequests.length, 0),
      routeHandlerHits: bridge.hits.length,
      note: "脚本自身不直接访问真实 8791；所有浏览器侧 8791 请求由 context.route mock 应答（blocked=[] 即没有漏网请求）。",
    },
    checks,
    screenshots,
    diagnostics,
    bridgeMock: {
      healthGets: bridge.healthGets,
      reviewGets: bridge.reviewGets,
      puts: bridge.puts.map((p) => ({ seq: p.seq, at: p.at, method: p.method, url: p.url, contentType: p.contentType, action: p.action, state: p.body?.state ?? null })),
    },
  };
  await writeFile(path.join(OUT_DIR, "results.json"), `${JSON.stringify(result, null, 2)}\n`, "utf8");

  console.log("\n================ SUMMARY ================");
  console.log(`checks: ${passed}/${checks.length} passed, ${failed} failed, ${checks.length - passed - failed} skipped`);
  for (const item of failedChecks) console.log(`  FAIL ${item.id}: ${item.error}`);
  console.log(`screenshots: ${screenshots.length} -> ${OUT_DIR}`);
  console.log(`results.json written; exitCode=${summary.exitCode}`);
  process.exitCode = summary.exitCode;
}

main().catch(async (error) => {
  console.error("FATAL (outside flow):", error?.stack ?? error);
  try {
    await mkdir(OUT_DIR, { recursive: true });
    await writeFile(path.join(OUT_DIR, "results.json"), `${JSON.stringify({ suite: "coding-dance-review-e2e", fatalError: String(error?.stack ?? error), checks, screenshots }, null, 2)}\n`, "utf8");
  } catch {
    /* ignore */
  }
  process.exitCode = 1;
});
