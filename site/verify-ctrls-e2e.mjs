/**
 * Ctrl+S 本地/GitHub 保存链路 E2E（测试与审查脚本，不修改主源码）。
 *
 * 安全边界：所有 http://127.0.0.1:8791/** 请求都在 goto 之前由 page.route 拦截并返回 mock JSON；
 * 不向真实 8791 发出任何请求，不登录，不写 GitHub，不向真实进度仓写任何东西。
 * 8788 上的页面与只读 API 使用真实本地预览服务。
 *
 * 运行：cd coding-dance-local/site && node verify-ctrls-e2e.mjs
 * 产物：deployment-validation/qa-ctrls/*.png、report.json
 */
import { chromium } from "playwright";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "deployment-validation", "qa-ctrls");
const BASE = "http://127.0.0.1:8788";
const BRIDGE = "http://127.0.0.1:8791";
const DRAFT_KEY = "hot100:practice:draft:3:leetcode:cpp";
const COMMIT = "1111111111111111111111111111111111111111";
const COMMIT_URL = `https://github.com/mrussss/lc-hot100/commit/${COMMIT}`;
const CORS = {
  "Access-Control-Allow-Origin": BASE,
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Max-Age": "0",
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tidy = (value) => String(value ?? "").replace(/\r\n?/g, "\n").replace(/\s+$/, "");
/** 错误态文案在两次构建之间改过：旧构建“本地/GitHub 保存失败”，新源码“本地/GitHub 同步失败（浏览器草稿仍在）”。两者都接受。 */
const LOCAL_FAILURE_RE = /本地\/GitHub (?:保存失败|同步失败（浏览器草稿仍在）)/;
const short = (value, max = 240) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text && text.length > max ? `${text.slice(0, max)}… (len=${text.length})` : text;
};

await mkdir(OUT, { recursive: true });

const report = {
  startedAt: new Date().toISOString(),
  base: BASE,
  bridge: BRIDGE,
  bridgeMode: "page.route mock only — no real 8791 request",
  scenarios: [],
  defects: [],
  summary: {},
};
const run = { current: null, checks: [] };

function beginScenario(id, title) {
  run.current = { id, title, checks: [] };
  report.scenarios.push(run.current);
  console.log(`\n=== ${id} ${title} ===`);
}
function check(name, pass, detail) {
  const item = { name, pass: !!pass, ...(detail !== undefined ? { detail } : {}) };
  run.current.checks.push(item);
  run.checks.push(item);
  console.log(`${pass ? "PASS" : "FAIL"} [${run.current.id}] ${name}${detail !== undefined ? ` — ${short(detail)}` : ""}`);
  return !!pass;
}
function defect(id, title, evidence, severity = "low") {
  report.defects.push({ id, title, severity, evidence });
  console.log(`DEFECT ${id} (${severity}) ${title} — ${short(evidence)}`);
}

/* ----------------------------- 8791 mock ----------------------------- */

function solutionReply(overrides = {}) {
  const res = {
    ok: true,
    changed: true,
    commit: COMMIT,
    commitUrl: COMMIT_URL,
    pushed: true,
    pendingPush: false,
    file: "solutions/cpp/0003.leetcode.cpp",
    savedAt: "2026-12-29T10:00:00.000Z",
    ...overrides,
  };
  if (!res.changed && !("commit" in overrides)) res.commit = null;
  if (!res.changed && !("commitUrl" in overrides)) res.commitUrl = null;
  return res;
}

function makeBridge() {
  const bridge = {
    health: {
      ok: true,
      service: "codingdance-study-bridge",
      repo: {
        slug: "mrussss/lc-hot100",
        url: "https://github.com/mrussss/lc-hot100",
        branch: "main",
        headBranch: "main",
      },
      workdir: "C:/mock/lc-hot100-userdata",
      autoPush: true,
      lastSync: { at: null, status: "idle", message: "" },
    },
    review: {
      version: 1,
      algorithm: "ebbinghaus-1-3-7-15-30",
      updatedAt: new Date(0).toISOString(),
      intervals: [1, 3, 7, 15, 30],
      items: {},
    },
    /** "cpp:leetcode" -> { code }，模拟本地同步仓里的题解文件 */
    solutions: {},
    posts: [],
    gets: [],
    requests: [],
    options: 0,
    onPost: null,
  };
  // 默认行为尽量贴近真实桥：第一遍写入 changed:true，相同内容再存 changed:false。
  bridge.onPost = async (entry) => {
    const body = entry.body || {};
    const key = `${body.lang}:${body.mode}`;
    const prev = bridge.solutions[key]?.code;
    const changed = body.code !== prev;
    if (changed) bridge.solutions[key] = { code: body.code };
    return {
      status: 200,
      json: solutionReply(changed ? {} : { changed: false, commit: null, commitUrl: null }),
    };
  };
  return bridge;
}

function fulfillJson(route, status, body) {
  return route.fulfill({
    status,
    contentType: "application/json; charset=utf-8",
    headers: CORS,
    body: JSON.stringify(body),
  });
}

async function handleBridgeRoute(route, bridge) {
  const request = route.request();
  const url = new URL(request.url());
  const method = request.method();

  if (method === "OPTIONS") {
    bridge.options += 1;
    return route.fulfill({ status: 204, headers: CORS });
  }
  bridge.requests.push({ method, url: request.url(), path: url.pathname });

  if (method === "GET" && url.pathname === "/api/health") {
    return fulfillJson(route, 200, bridge.health);
  }
  if (method === "GET" && url.pathname === "/api/review") {
    return fulfillJson(route, 200, bridge.review);
  }
  if (method === "GET" && url.pathname === "/api/solution") {
    const query = {
      problemId: Number(url.searchParams.get("problemId")),
      lang: url.searchParams.get("lang") || "",
      mode: url.searchParams.get("mode") || "",
    };
    bridge.gets.push({ ...query, url: request.url() });
    const saved = bridge.solutions[`${query.lang}:${query.mode}`];
    if (saved && typeof saved.code === "string") {
      return fulfillJson(route, 200, {
        ok: true,
        exists: true,
        code: saved.code,
        updatedAt: saved.updatedAt || "2026-12-29T10:00:00.000Z",
        file: saved.file || `solutions/${query.lang}/0003.${query.mode}.cpp`,
      });
    }
    return fulfillJson(route, 200, { ok: true, exists: false });
  }
  if (method === "POST" && url.pathname === "/api/solution") {
    let body = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = null;
    }
    const entry = {
      method,
      url: request.url(),
      at: Date.now(),
      body,
      contentType: request.headers()["content-type"] || "",
    };
    bridge.posts.push(entry);
    let reply;
    try {
      reply = await bridge.onPost(entry, bridge.posts.length - 1);
    } catch (error) {
      reply = { status: 500, json: { error: `mock handler 失败：${String(error)}` } };
    }
    if (reply && reply.abort) return route.abort(reply.abort);
    return fulfillJson(route, reply?.status ?? 200, reply?.json ?? {});
  }
  return fulfillJson(route, 404, { error: `QA mock 未处理的请求：${method} ${url.pathname}` });
}

/* ----------------------------- browser / page ----------------------------- */

let browser = null;

async function newPage(bridge) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    deviceScaleFactor: 1,
    locale: "zh-CN",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(45000);
  const log = {
    consoleErrors: [],
    hydration: [],
    pageErrors: [],
    badResponses: [],
    requestFailed: [],
  };
  page.on("console", (message) => {
    const item = { type: message.type(), text: message.text(), url: message.location().url };
    if (message.type() === "error") log.consoleErrors.push(item);
    if (/hydrat|did not match|mismatch/i.test(message.text())) log.hydration.push(item);
  });
  page.on("pageerror", (error) => log.pageErrors.push(String(error)));
  page.on("response", (response) => {
    if (response.status() >= 400) {
      log.badResponses.push({
        status: response.status(),
        method: response.request().method(),
        url: response.url(),
      });
    }
  });
  page.on("requestfailed", (request) => {
    log.requestFailed.push({
      method: request.method(),
      url: request.url(),
      error: request.failure()?.errorText || "",
    });
  });
  // 必须在任何 goto / reload 之前安装；之后本页的所有 8791 请求都由上面的 mock 回答。
  await page.route("http://127.0.0.1:8791/**", (route) => handleBridgeRoute(route, bridge));
  return { context, page, log };
}

const BASELINE_NOISE_RE = /\/learn\/.*\/__next\.[^/]*\.txt(?:\?|$)/;

function classifyLog(log, { allowBridgeSolutionErrors = false } = {}) {
  const noise = (url) => BASELINE_NOISE_RE.test(url || "");
  const expectedBridge = (url) => allowBridgeSolutionErrors && String(url || "").startsWith(`${BRIDGE}/api/solution`);
  const consoleUnexpected = log.consoleErrors.filter((e) => !noise(e.url) && !expectedBridge(e.url));
  const badUnexpected = log.badResponses.filter((r) => !noise(r.url) && !expectedBridge(r.url));
  // reload 时浏览器会取消尚未完成的 /learn/*.txt?_rsc 预取，以及页面重新加载时在途的 _next/static chunk 预取
  //（都是 net::ERR_ABORTED），属于与 Ctrl+S 无关的导航基线噪声，不算应用错误。
  const abortedNavigationNoise = (r) =>
    r.error === "net::ERR_ABORTED" && (noise(r.url) || r.url.startsWith(`${BASE}/_next/static/`));
  const failedUnexpected = log.requestFailed.filter(
    (r) => !expectedBridge(r.url) && !noise(r.url) && !abortedNavigationNoise(r),
  );
  return {
    consoleUnexpected,
    badUnexpected,
    failedUnexpected,
    pageErrors: log.pageErrors,
    hydration: log.hydration,
    baselineNoiseConsole: log.consoleErrors.filter((e) => noise(e.url)),
    baselineNoiseBad: log.badResponses.filter((r) => noise(r.url)),
    expectedBridgeConsole: log.consoleErrors.filter((e) => expectedBridge(e.url)),
    expectedBridgeBad: log.badResponses.filter((r) => expectedBridge(r.url)),
    expectedBridgeFailed: log.requestFailed.filter((r) => expectedBridge(r.url)),
  };
}

function checkClean(log, options = {}) {
  const c = classifyLog(log, options);
  check(
    "无与 Ctrl+S/页面相关的控制台或页面错误",
    c.consoleUnexpected.length === 0 && c.pageErrors.length === 0 && c.badUnexpected.length === 0 && c.failedUnexpected.length === 0,
    {
      consoleUnexpected: c.consoleUnexpected,
      pageErrors: c.pageErrors,
      badUnexpected: c.badUnexpected,
      failedUnexpected: c.failedUnexpected,
      baselineNoise: {
        console: c.baselineNoiseConsole.length,
        bad: c.baselineNoiseBad.length,
        sampleUrl: c.baselineNoiseBad[0]?.url || c.baselineNoiseConsole[0]?.url || null,
      },
      expectedBridge: {
        console: c.expectedBridgeConsole.length,
        bad: c.expectedBridgeBad.length,
        failed: c.expectedBridgeFailed.length,
      },
    },
  );
  check("无 hydration / mismatch 警告", c.hydration.length === 0, c.hydration.slice(0, 3));
}

function checkBridgeRequests(bridge) {
  const unexpected = bridge.requests.filter((r) => {
    const p = new URL(r.url).pathname;
    if (r.method === "GET") return !["/api/health", "/api/review", "/api/solution"].includes(p);
    if (r.method === "POST") return p !== "/api/solution";
    return true; // 本脚本不应发出 PUT /api/review 等任何其它方法
  });
  const seen = [...new Set(bridge.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`))];
  check("8791 只收到预期的 GET/POST mock 请求（无 PUT、无其它写）", unexpected.length === 0, { seen, options: bridge.options });
}

/* ----------------------------- UI helpers ----------------------------- */

async function openPractice(page, { afterReload = false } = {}) {
  await page.goto(`${BASE}/p/3/`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { name: /无重复字符的最长子串/ }).first().waitFor({ state: "visible" });
  const start = page.getByRole("button", { name: /开始练习/ }).first();
  if (afterReload) {
    await page.waitForTimeout(1400);
  } else {
    // 模式介绍弹层里的「开始练习」比 DOM 稍晚出现；等它，等不到再当作已在练习区。
    await start.waitFor({ state: "visible", timeout: 12000 }).catch(() => {});
  }
  if (await start.isVisible().catch(() => false)) await start.click();
  await page.locator(".cm-content").first().waitFor({ state: "visible", timeout: 30000 });
  await page.waitForTimeout(600);
}

async function ensureCpp(page) {
  const trigger = page.getByRole("button", { name: "练习语言" }).first();
  await trigger.waitFor({ state: "visible", timeout: 15000 });
  const current = (await trigger.innerText()).trim();
  if (!/\.cpp\b/.test(current)) {
    await trigger.click();
    const option = page.getByRole("option", { name: /C\+\+/ }).first();
    await option.waitFor({ state: "visible", timeout: 8000 });
    await option.click();
    await page
      .waitForFunction(
        () => {
          const el = document.querySelector(".practice-file-trigger");
          return !!el && /\.cpp/.test(el.textContent || "");
        },
        null,
        { timeout: 10000 },
      )
      .catch(() => {});
  }
  await page.locator(".cm-content").first().waitFor({ state: "visible" });
  // 让切换语言后的 GET /api/solution（以及可能的恢复）有机会完成。
  await page.waitForTimeout(700);
}

async function editorInfo(page) {
  const text = await page.locator(".cm-content").first().innerText();
  return { text };
}

/** 在编辑器文档末尾键入给定文本；返回此时 localStorage 里的草稿（即前端保存快照的权威值） */
async function appendCode(page, text) {
  const content = page.locator(".cm-content").first();
  await content.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text, { delay: 8 });
  const needle = text.trim();
  await page
    .waitForFunction(
      ([key, value]) => (localStorage.getItem(key) || "").includes(value),
      [DRAFT_KEY, needle],
      { timeout: 5000 },
    )
    .catch(() => {});
  return await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY);
}

async function readStatus(page) {
  const root = page.getByTestId("practice-save-status");
  const count = await root.count();
  if (!count) return { count: 0, text: "", title: null, html: "" };
  const first = root.first();
  const text = (await first.innerText()).trim();
  const html = await first.innerHTML();
  let title = null;
  const titled = first.locator("span[title]");
  if (await titled.count()) title = await titled.first().getAttribute("title");
  return { count, text, title, html };
}

async function waitForStatus(page, predicate, timeout = 8000) {
  const started = Date.now();
  let last = { count: 0, text: "", title: null, html: "" };
  while (Date.now() - started < timeout) {
    try {
      last = await readStatus(page);
      if (last.count && predicate(last)) return { ...last, ok: true };
    } catch {
      /* 页面正在 reload / 重新挂载，继续等 */
    }
    await sleep(100);
  }
  return { ...last, ok: false };
}

async function waitForPosts(bridge, count, timeout = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (bridge.posts.length >= count) return true;
    await sleep(60);
  }
  return bridge.posts.length >= count;
}

async function draftState(page) {
  return await page.evaluate((key) => {
    const entries = {};
    for (const name of Object.keys(localStorage)) {
      if (name === key || name.startsWith(`${key}:`)) entries[name] = localStorage.getItem(name);
    }
    return entries;
  }, DRAFT_KEY);
}

async function snap(page, name) {
  await page.screenshot({ path: path.join(OUT, name) });
  const locator = page.getByTestId("practice-save-status");
  if ((await locator.count()) > 0) {
    await locator
      .first()
      .screenshot({ path: path.join(OUT, name.replace(/\.png$/i, "-status.png")) })
      .catch(() => {});
  }
}

function samePostTarget(posts, count) {
  return (
    posts.length === count &&
    posts.every((p) => p.method === "POST" && p.url === `${BRIDGE}/api/solution`) &&
    posts.every((p) => p.contentType.toLowerCase().startsWith("application/json"))
  );
}

function bodiesSummary(posts) {
  return posts.map((p) => ({ problemId: p.body?.problemId, lang: p.body?.lang, mode: p.body?.mode, codeLen: p.body?.code?.length }));
}

async function withScenario(id, title, fn) {
  beginScenario(id, title);
  const bridge = makeBridge();
  let context = null;
  try {
    const opened = await newPage(bridge);
    context = opened.context;
    await fn({ page: opened.page, bridge, log: opened.log });
  } catch (error) {
    check("场景执行未抛异常", false, String(error?.stack || error).split("\n").slice(0, 4).join(" | "));
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

/* ================================ scenarios ================================ */

browser = await chromium.launch({ channel: "chrome", headless: true });

// S1：相同模板按 Ctrl+S → 不发送 save 请求（同时确认 C++ 的 GET 查询参数）
await withScenario("S1", "相同模板按 Ctrl+S 不发 save 请求", async ({ page, bridge, log }) => {
  await openPractice(page);
  await ensureCpp(page);
  const before = await editorInfo(page);
  const draftBefore = await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY);
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(1300);
  const after = await editorInfo(page);

  check("选 C++ 后请求 GET /api/solution?problemId=3&lang=cpp&mode=leetcode", bridge.gets.some((g) => g.problemId === 3 && g.lang === "cpp" && g.mode === "leetcode"), bridge.gets);
  check("模板状态没有生成浏览器草稿 key", draftBefore === null, { draftKey: draftBefore });
  check("模板 Ctrl+S 没有发出任何 POST /api/solution", bridge.posts.length === 0, { posts: bridge.posts.length, requests: bridge.requests });
  check("编辑器仍是 C++ 模板（未被清空或改动）", tidy(after.text) === tidy(before.text) && after.text.includes("class Solution"), short(after.text));
  const status = await readStatus(page);
  check("模板 Ctrl+S 不出现失败/已保存状态（默认提示，或新源码的“还是模板，没有要存的。”）", status.count === 1 && (status.text === "Ctrl+S 存本地并同步 GitHub" || status.text.includes("还是模板，没有要存的。")), status.text);
  await snap(page, "01-template-noop.png");
  checkBridgeRequests(bridge);
  checkClean(log);
});

// S2：正常保存 → POST 载荷 / 目标 / 成功文案 / 草稿仍在
await withScenario("S2", "Ctrl+S 保存：POST 载荷、目标、成功状态与草稿", async ({ page, bridge, log }) => {
  bridge.onPost = async (entry) => {
    const body = entry.body || {};
    bridge.solutions[`${body.lang}:${body.mode}`] = { code: body.code };
    return { status: 200, json: solutionReply({ changed: true, pushed: true }) };
  };
  await openPractice(page);
  await ensureCpp(page);
  const draft = await appendCode(page, "int qaMarker = 42; // qa-ctrls-e2e");
  check("输入后 localStorage 草稿即时写入并含键入内容", typeof draft === "string" && draft.includes("int qaMarker = 42; // qa-ctrls-e2e"), { draftLen: draft?.length });
  const editorBefore = await editorInfo(page);

  await page.keyboard.press("Control+s");
  const gotPost = await waitForPosts(bridge, 1, 6000);
  const status = await waitForStatus(page, (s) => s.text.includes("已存本地并提交 GitHub"), 6000);
  const post = bridge.posts[0];

  check("Ctrl+S 后收到 1 次 POST", gotPost && bridge.posts.length === 1, { posts: bridge.posts.length });
  check("POST 目标 URL 为 http://127.0.0.1:8791/api/solution，方法 POST，Content-Type JSON", samePostTarget(bridge.posts, 1), post && { method: post.method, url: post.url, contentType: post.contentType });
  check("POST body.problemId === 3（number）", post?.body?.problemId === 3, post?.body?.problemId);
  check("POST body.lang === 'cpp'", post?.body?.lang === "cpp", post?.body?.lang);
  check("POST body.mode === 'leetcode'", post?.body?.mode === "leetcode", post?.body?.mode);
  check("POST body.code 严格等于 Ctrl+S 时编辑器/草稿里的代码", post?.body?.code === draft, { equal: post?.body?.code === draft, sentLen: post?.body?.code?.length, draftLen: draft?.length, sentHead: short(post?.body?.code, 80) });
  check("POST body 顶层字段恰为 problemId/lang/mode/code", JSON.stringify(Object.keys(post?.body || {})) === JSON.stringify(["problemId", "lang", "mode", "code"]), Object.keys(post?.body || {}));
  check("状态栏出现“已存本地并提交 GitHub”及 commitUrl", status.ok && status.text.includes("已存本地并提交 GitHub") && status.text.includes(COMMIT_URL), status.text);
  check("状态栏 title 为 commitUrl，且只有 1 个状态元素", status.title === COMMIT_URL && status.count === 1, { title: status.title, count: status.count });
  const editorAfter = await editorInfo(page);
  check("保存后编辑器内容未变且仍含键入代码", editorAfter.text.includes("qaMarker") && tidy(editorAfter.text) === tidy(editorBefore.text), short(editorAfter.text, 120));
  check("保存后 localStorage 草稿仍在且与 POST body 一致", (await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY)) === draft, await draftState(page));
  check("Ctrl+S 未导致页面跳转", page.url() === `${BASE}/p/3/`, page.url());
  await snap(page, "02-save-success.png");
  checkBridgeRequests(bridge);
  checkClean(log);
});

// S3：不同成功返回的文案映射：待推送 / 本地已是最新 / 已存本地（autoPush 关闭）
await withScenario("S3", "保存成功文案：待重试 / 本地已是最新 / 仅本地", async ({ page, bridge, log }) => {
  let stage = 0;
  bridge.onPost = async (entry) => {
    if (stage === 0) {
      stage = 1;
      return {
        status: 200,
        json: solutionReply({
          changed: true,
          pushed: false,
          pendingPush: true,
          pushError: "fatal: simulated push failure (qa mock)",
        }),
      };
    }
    if (stage === 1) {
      stage = 2;
      return { status: 200, json: solutionReply({ changed: false, pushed: true, pendingPush: false }) };
    }
    stage = 3;
    return { status: 200, json: solutionReply({ changed: true, pushed: false, pendingPush: false, pushSkipped: true }) };
  };
  await openPractice(page);
  await ensureCpp(page);

  const draft1 = await appendCode(page, "int qaPending = 1; // qa-ctrls-e2e");
  await page.keyboard.press("Control+s");
  await waitForPosts(bridge, 1, 6000);
  const pending = await waitForStatus(page, (s) => s.text.includes("已存本地，GitHub 待重试"), 6000);
  check("changed:true + pendingPush:true → “已存本地，GitHub 待重试”并带 pushError", pending.ok && pending.text.includes("已存本地，GitHub 待重试") && pending.text.includes("GitHub 推送失败：fatal: simulated push failure (qa mock)"), pending.text);
  check("待推送时草稿未丢", (await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY)) === draft1, { len: draft1?.length });
  await snap(page, "03-pending-push.png");

  const draft2 = await appendCode(page, " /*v2*/");
  await page.keyboard.press("Control+s");
  await waitForPosts(bridge, 2, 6000);
  const latest = await waitForStatus(page, (s) => s.text === "本地已是最新", 6000);
  check("changed:false → “本地已是最新”（无 commitUrl 后缀）", latest.ok && latest.text === "本地已是最新", latest.text);
  check("第二次 POST 的 code 是更新后的编辑器内容", bridge.posts[1]?.body?.code === draft2 && draft2 !== draft1, bodiesSummary(bridge.posts.slice(0, 2)));

  const draft3 = await appendCode(page, " /*v3*/");
  await page.keyboard.press("Control+s");
  await waitForPosts(bridge, 3, 6000);
  const localOnly = await waitForStatus(page, (s) => s.text.startsWith("已存本地：") || s.text === "已存本地", 6000);
  check("changed:true、未 push 且非 pendingPush → “已存本地”（autoPush 关闭）", localOnly.ok && localOnly.text.includes("已存本地") && !localOnly.text.includes("GitHub") && !localOnly.text.includes("待重试"), localOnly.text);
  check("第三次 POST 的 code 是更新后的编辑器内容", bridge.posts[2]?.body?.code === draft3 && draft3 !== draft2, bodiesSummary(bridge.posts.slice(0, 3)));

  check("三次 POST 均指向 /api/solution 且载荷 problemId/lang/mode 正确", bridge.posts.length === 3 && bridge.posts.every((p) => p.body?.problemId === 3 && p.body?.lang === "cpp" && p.body?.mode === "leetcode"), bodiesSummary(bridge.posts));
  checkBridgeRequests(bridge);
  checkClean(log);
});

// S4：POST 500 → 编辑器/草稿不丢、失败文案；重试成功；断网（abort）同样不丢
await withScenario("S4", "POST 失败（500 / 连不上）不清空输入，状态显示失败", async ({ page, bridge, log }) => {
  let step = "fail500";
  bridge.onPost = async () => {
    if (step === "fail500") return { status: 500, json: { error: "模拟保存失败：磁盘只读 (qa mock)" } };
    if (step === "success") return { status: 200, json: solutionReply({ changed: true, pushed: true }) };
    return { abort: "connectionrefused" };
  };
  await openPractice(page);
  await ensureCpp(page);
  const draft1 = await appendCode(page, "int qaFail = 7; // qa-ctrls-e2e");
  const editorBefore = await editorInfo(page);

  // —— 500 ——
  await page.keyboard.press("Control+s");
  await waitForPosts(bridge, 1, 6000);
  const err = await waitForStatus(page, (s) => LOCAL_FAILURE_RE.test(s.text), 6000);
  check("POST 500 → 状态栏显示本地/GitHub 保存失败并带服务端 error", err.ok && LOCAL_FAILURE_RE.test(err.text) && err.text.includes("模拟保存失败：磁盘只读 (qa mock)"), err.text);
  check("失败提示为 danger 样式且 title 为错误信息", err.html.includes("text-danger") && err.title === "模拟保存失败：磁盘只读 (qa mock)", { title: err.title, hasDanger: err.html.includes("text-danger") });
  check("POST 500 后编辑器内容未丢", (await editorInfo(page)).text.includes("qaFail = 7") && tidy((await editorInfo(page)).text) === tidy(editorBefore.text), short((await editorInfo(page)).text, 100));
  check("POST 500 后 localStorage 草稿未丢且一致", (await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY)) === draft1, { len: draft1?.length });
  await snap(page, "04-error-500.png");

  // —— 再按一次成功（可恢复）——
  step = "success";
  await page.keyboard.press("Control+s");
  await waitForPosts(bridge, 2, 6000);
  const recovered = await waitForStatus(page, (s) => s.text.includes("已存本地并提交 GitHub"), 6000);
  check("失败后再次 Ctrl+S 成功可恢复正常状态", recovered.ok && bridge.posts[1]?.body?.code === draft1, { status: recovered.text, secondCodeMatches: bridge.posts[1]?.body?.code === draft1 });

  // —— 连不上（requestfailed / TypeError）——
  step = "offline";
  const draft2 = await appendCode(page, " /*offline*/");
  await page.keyboard.press("Control+s");
  await waitForPosts(bridge, 3, 6000);
  const offline = await waitForStatus(page, (s) => LOCAL_FAILURE_RE.test(s.text), 6000);
  check("POST 连接失败 → 状态栏显示本地/GitHub 保存失败及“连不上本地同步桥…”", offline.ok && LOCAL_FAILURE_RE.test(offline.text) && offline.text.includes("连不上本地同步桥（请确认 8791 端口服务在运行）"), offline.text);
  check("断网后编辑器内容未丢，新输入仍在", (await editorInfo(page)).text.includes("/*offline*/"), short((await editorInfo(page)).text, 100));
  check("断网后 localStorage 草稿未丢（含新输入）", (await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY)) === draft2, { len: draft2?.length });
  check("断网时确实产生 1 次失败的 POST 尝试，且没有其它 8791 写请求", bridge.posts.length === 3 && log.requestFailed.some((r) => r.url === `${BRIDGE}/api/solution`), { posts: bridge.posts.length, failed: log.requestFailed });
  await snap(page, "04-error-offline.png");

  checkBridgeRequests(bridge);
  checkClean(log, { allowBridgeSolutionErrors: true });
});

// S5：保存成功 → 清掉 localStorage 草稿 → reload → 从 mock GET /api/solution 恢复
await withScenario("S5", "清掉本地草稿后刷新，从 mock GET /api/solution 恢复代码", async ({ page, bridge, log }) => {
  bridge.onPost = async (entry) => {
    const body = entry.body || {};
    bridge.solutions[`${body.lang}:${body.mode}`] = { code: body.code };
    return { status: 200, json: solutionReply({ changed: true, pushed: true }) };
  };
  await openPractice(page);
  await ensureCpp(page);
  await appendCode(page, "int qaRestore = 99; // qa-ctrls-e2e");
  await page.keyboard.press("Control+s");
  await waitForPosts(bridge, 1, 6000);
  const savedStatus = await waitForStatus(page, (s) => s.text.includes("已存本地并提交 GitHub"), 6000);
  const savedCode = bridge.posts[0]?.body?.code;
  check("前置：Ctrl+S 保存成功并拿到保存的 code", savedStatus.ok && typeof savedCode === "string" && savedCode.includes("qaRestore = 99"), { status: savedStatus.text, len: savedCode?.length });

  // 只清浏览器草稿（含可能的 :synced / :before-template-migration 派生 key），桥里仍保留 savedCode。
  await page.evaluate((key) => {
    for (const name of Object.keys(localStorage)) {
      if (name === key || name.startsWith(`${key}:`)) localStorage.removeItem(name);
    }
  }, DRAFT_KEY);
  const afterClear = await draftState(page);
  check("已清掉 DRAFT_KEY 及相关派生 key（刷新前无浏览器草稿）", Object.keys(afterClear).length === 0, Object.keys(afterClear));

  const getsBefore = bridge.gets.length;
  const postsBefore = bridge.posts.length;
  await page.reload({ waitUntil: "domcontentloaded" });
  await openPractice(page, { afterReload: true });
  await ensureCpp(page);

  // 等待恢复：applyCode 会把桥里代码写回 localStorage 草稿。
  let restored = false;
  const waitStarted = Date.now();
  while (Date.now() - waitStarted < 9000) {
    const current = await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY);
    if (current && current.includes("qaRestore = 99")) {
      restored = true;
      break;
    }
    await sleep(100);
  }
  const restoreStatus = await waitForStatus(page, (s) => s.text.includes("已从本地同步仓恢复"), 4000);
  const editorRestored = await editorInfo(page);
  const draftRestored = await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY);
  const reloadGets = bridge.gets.slice(getsBefore);

  check("刷新后无本地草稿时，发出了 GET /api/solution?problemId=3&lang=cpp&mode=leetcode", reloadGets.some((g) => g.problemId === 3 && g.lang === "cpp" && g.mode === "leetcode"), reloadGets);
  check("刷新后从桥恢复代码到编辑器（与保存内容一致）", restored && tidy(editorRestored.text) === tidy(savedCode), { restored, editorLen: editorRestored.text.length, savedLen: savedCode?.length, head: short(editorRestored.text, 100) });
  check("恢复的代码被写回 localStorage 草稿", draftRestored === savedCode, { draftLen: draftRestored?.length, savedLen: savedCode?.length });
  check("状态栏提示“已从本地同步仓恢复这道题的代码。”", restoreStatus.ok && restoreStatus.text.includes("已从本地同步仓恢复这道题的代码。"), restoreStatus.text);
  check("刷新恢复过程不会自动 POST 保存（仍只有原来的 1 次）", bridge.posts.length === postsBefore, { posts: bridge.posts.length });
  await snap(page, "05-restored-after-reload.png");
  checkBridgeRequests(bridge);
  checkClean(log);
});

// S6：连按两次 Ctrl+S（正常序）→ 两个请求 / 状态；外加乱序响应探测
await withScenario("S6", "连按两次 Ctrl+S：正常两个请求/状态，以及乱序响应探测", async ({ page, bridge, log }) => {
  let call = 0;
  bridge.onPost = async () => {
    const index = call++;
    if (index === 0) {
      await sleep(700);
      return { status: 200, json: solutionReply({ changed: true, pushed: true }) };
    }
    await sleep(500);
    return { status: 200, json: solutionReply({ changed: false, pushed: true, pendingPush: false }) };
  };
  await openPractice(page);
  await ensureCpp(page);
  const draft = await appendCode(page, "int qaDouble = 2; // qa-ctrls-e2e");

  await page.keyboard.press("Control+s");
  const saving = await waitForStatus(page, (s) => s.text.includes("正在存到本地"), 3000);
  check("第一次 POST 未返回时状态栏显示“正在存到本地…”", saving.ok && saving.text === "正在存到本地…", saving.text);
  await snap(page, "06-double-saving.png");

  await page.keyboard.press("Control+s");
  const twoPosts = await waitForPosts(bridge, 2, 6000);
  const finalStatus = await waitForStatus(page, (s) => s.text === "本地已是最新", 6000);

  check("连按两次 Ctrl+S 产生 2 个 POST /api/solution", twoPosts && bridge.posts.length === 2, { posts: bridge.posts.length });
  check("两次 POST 目标/方法一致，且 body 都是同一个草稿快照", samePostTarget(bridge.posts, 2) && bridge.posts.every((p) => p.body?.code === draft && p.body?.problemId === 3 && p.body?.lang === "cpp" && p.body?.mode === "leetcode"), bodiesSummary(bridge.posts));
  check("正常顺序下最终状态为“本地已是最新”，草稿仍在", finalStatus.ok && (await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY)) === draft, finalStatus.text);
  await snap(page, "06-double-save-final.png");
  checkBridgeRequests(bridge);
  checkClean(log);

  // 乱序响应探测：第一次慢且成功，第二次快且 500；按响应到达顺序覆盖状态会误显示成功。
  const raceDraft = await appendCode(page, " /*race*/");
  let raceCall = 0;
  bridge.onPost = async () => {
    const index = raceCall++;
    if (index === 0) {
      await sleep(800);
      return { status: 200, json: solutionReply({ changed: true, pushed: true }) };
    }
    await sleep(100);
    return { status: 500, json: { error: "模拟第二次保存失败 (race mock)" } };
  };
  await page.keyboard.press("Control+s");
  await page.keyboard.press("Control+s");
  await waitForPosts(bridge, 4, 6000);
  await sleep(1300);
  const raceStatus = await readStatus(page);
  const raceDraftNow = await page.evaluate((key) => localStorage.getItem(key), DRAFT_KEY);
  const stillHasRace = raceDraftNow === raceDraft;
  console.log(`RACE probe: status=${JSON.stringify(raceStatus.text)} draftIntact=${stillHasRace}`);
  if (stillHasRace && raceStatus.text.includes("已存本地并提交 GitHub")) {
    defect(
      "D1",
      "连按两次 Ctrl+S 的响应乱序时，旧的成功响应会覆盖较新的失败状态",
      `第二次请求（500）先返回失败，第一次请求（成功，800ms）后返回并把状态栏改成“${raceStatus.text}”；实际最新一次保存尝试失败。无请求序号/去重保护（saveLocalSnapshot）。`,
      "low",
    );
  } else {
    check("乱序响应（先成功后失败）最终状态体现最新一次失败，未被旧成功响应覆盖", /失败/.test(raceStatus.text), raceStatus.text);
  }
  check("乱序场景后编辑器草稿仍在（失败不会清空输入）", stillHasRace, { len: raceDraftNow?.length });
  checkClean(log, { allowBridgeSolutionErrors: true });
});

/* ================================ summary ================================ */

const allChecks = report.scenarios.flatMap((s) => s.checks);
const passed = allChecks.filter((c) => c.pass).length;
const failed = allChecks.filter((c) => !c.pass);
report.summary = {
  scenarios: report.scenarios.length,
  checksPassed: passed,
  checksFailed: failed.length,
  defects: report.defects.length,
  failedChecks: failed.map((c) => c.name),
};
try {
  report.build = {
    outIndexMtime: (await stat(path.join(HERE, "out", "index.html"))).mtime.toISOString(),
    newestChunkMtime: (await stat(path.join(HERE, "out", "_next", "static", "chunks", "0t~~zmn5micz_.js"))).mtime.toISOString(),
    workbenchSourceMtime: (await stat(path.join(HERE, "components", "practice", "workbench.tsx"))).mtime.toISOString(),
    localSyncSourceMtime: (await stat(path.join(HERE, "lib", "local-sync.ts"))).mtime.toISOString(),
  };
} catch (error) {
  report.build = { error: String(error) };
}
report.finishedAt = new Date().toISOString();
await writeFile(path.join(OUT, "report.json"), JSON.stringify(report, null, 2), "utf8");

console.log("\n================ 汇总 ================");
for (const scenario of report.scenarios) {
  const ok = scenario.checks.filter((c) => c.pass).length;
  console.log(`${scenario.id} ${scenario.title}: ${ok}/${scenario.checks.length} passed`);
}
if (report.defects.length) {
  console.log(`Defects: ${report.defects.map((d) => `${d.id}(${d.severity}) ${d.title}`).join("; ")}`);
}
console.log(`TOTAL: ${passed} passed, ${failed.length} failed, ${report.defects.length} defect(s); report=${path.join(OUT, "report.json")}`);
if (failed.length) console.log("FAILED CHECKS: " + JSON.stringify(failed.map((f) => f.name)));
if (browser) await browser.close();
process.exitCode = failed.length ? 1 : 0;
