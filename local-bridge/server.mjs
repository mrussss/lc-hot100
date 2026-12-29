// Local-only bridge between the CodingDance static site and the user's study data repo.
// It writes to a local Git checkout and optionally pushes to GitHub. No token is stored here;
// Git uses the credential helper already configured for the current user (e.g. `gh auth setup-git`).
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(path.join(here, "config.json"), "utf8"));
const host = process.env.LOCAL_SYNC_HOST || config.host || "127.0.0.1";
const port = Number(process.env.LOCAL_SYNC_PORT || config.port || 8791);
const workdir = path.resolve(here, process.env.LOCAL_SYNC_WORKDIR || config.workdir);
const repository = config.repository || "mrussss/lc-hot100";
const branch = config.branch || "main";
const autoPush = process.env.LOCAL_SYNC_AUTOPUSH === "0" ? false : config.autoPush !== false;
const repoUrl = `https://github.com/${repository}`;
const reviewPath = path.join(workdir, "progress", "review.json");
const solutionsRoot = path.join(workdir, "progress", "solutions");
const allowedOrigins = new Set(["http://127.0.0.1:8788", "http://localhost:8788"]);
const execFileAsync = promisify(execFile);

const EXTENSIONS = {
  python: "py",
  javascript: "js",
  typescript: "ts",
  java: "java",
  cpp: "cpp",
  go: "go",
  c: "c",
  csharp: "cs",
  kotlin: "kt",
  swift: "swift",
  rust: "rs",
  ruby: "rb",
  php: "php",
  scala: "scala",
  dart: "dart",
};
const MODES = new Set(["leetcode", "acm"]);
const RATINGS = new Set(["again", "hint", "hard", "good"]);

let mutationQueue = Promise.resolve();
let lastSync = { at: null, status: "idle", message: "等待第一次保存" };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function git(args, timeout = 45_000) {
  try {
    return await execFileAsync("git", ["-C", workdir, ...args], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 8 * 1024 * 1024,
      timeout,
      windowsHide: true,
    });
  } catch (error) {
    const detail = String(error.stderr || error.stdout || error.message || error).trim();
    throw new Error(`git ${args[0]} 失败：${detail.split(/\r?\n/).filter(Boolean).slice(-2).join(" ")}`);
  }
}

function cleanOrigin(req) {
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.has(origin)) throw new HttpError(403, "只允许本地 CodingDance 页面访问同步桥");
}

function setCors(req, res) {
  const origin = req.headers.origin;
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store");
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw new HttpError(413, "请求内容过大");
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "请求不是有效的 JSON");
  }
}

async function writeAtomic(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, file);
}

function validateReviewState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new HttpError(400, "复习状态格式不对");
  if (value.version !== 1) throw new HttpError(400, "复习状态版本不对");
  if (!value.items || typeof value.items !== "object" || Array.isArray(value.items)) throw new HttpError(400, "复习状态缺少 items");
  for (const [id, item] of Object.entries(value.items)) {
    if (!/^[1-9]\d*$/.test(id) || Number(id) < 1 || Number(id) > 100 || !item || typeof item !== "object") throw new HttpError(400, "复习状态里有无效题目");
    if (typeof item.problemId !== "number" || !Number.isInteger(item.problemId) || item.problemId !== Number(id)) throw new HttpError(400, "复习状态的题号不一致");
  }
  return {
    ...value,
    version: 1,
    intervals: [1, 3, 7, 15, 30],
    updatedAt: typeof value.updatedAt === "string" && Number.isFinite(Date.parse(value.updatedAt)) ? value.updatedAt : "",
  };
}

function reviewMessage(action) {
  if (!action || typeof action !== "object") return "study: update review schedule";
  if (action.type === "add") return `review: add #${Number(action.problemId) || "?"}`;
  if (action.type === "remove") return `review: remove #${Number(action.problemId) || "?"}`;
  if (action.type === "rate" && RATINGS.has(action.rating)) return `review: #${Number(action.problemId) || "?"} ${action.rating}`;
  return "study: update review schedule";
}

function solutionPath(problemId, lang, mode) {
  if (!Number.isInteger(problemId) || problemId < 1 || problemId > 100) throw new HttpError(400, "题号无效");
  if (!Object.hasOwn(EXTENSIONS, lang)) throw new HttpError(400, "不支持的语言");
  if (!MODES.has(mode)) throw new HttpError(400, "模式无效");
  return path.join(solutionsRoot, lang, `${String(problemId).padStart(4, "0")}.${mode}.${EXTENSIONS[lang]}`);
}

async function hasUnpushedCommits() {
  try {
    const out = await git(["rev-list", "--count", "@{u}..HEAD"]);
    return Number(out.stdout.trim()) > 0;
  } catch {
    return true;
  }
}

async function pushIfNeeded() {
  if (!autoPush) return { pushed: false, pendingPush: false, pushSkipped: true };
  try {
    await git(["push", "origin", `HEAD:${branch}`], 60_000);
    return { pushed: true, pendingPush: false };
  } catch (error) {
    return { pushed: false, pendingPush: true, pushError: error.message };
  }
}

async function commitPaths(paths, message) {
  const unique = [...new Set(paths)];
  await git(["add", "--", ...unique]);
  const staged = (await git(["diff", "--cached", "--name-only"])).stdout.trim().split(/\r?\n/).filter(Boolean);
  let changed = false;
  let commit = null;
  if (staged.length) {
    await git(["commit", "-m", message]);
    commit = (await git(["rev-parse", "HEAD"])).stdout.trim();
    changed = true;
  }
  const pushed = changed || await hasUnpushedCommits()
    ? await pushIfNeeded()
    : { pushed: false, pendingPush: false };
  return {
    changed,
    commit,
    commitUrl: commit ? `${repoUrl}/commit/${commit}` : null,
    ...pushed,
  };
}

function enqueue(task) {
  const run = mutationQueue.catch(() => {}).then(task);
  mutationQueue = run.catch(() => {});
  return run;
}

function syncOutcome(result, noun) {
  const at = new Date().toISOString();
  if (result.pushed) return { at, status: "pushed", message: `${noun}已同步` };
  if (result.pendingPush) return { at, status: "pending", message: `${noun}已保存到本地，尚未推送` };
  if (result.pushSkipped) return { at, status: "local", message: `${noun}已保存到本地（自动推送已关闭）` };
  return { at, status: "clean", message: `${noun}已是最新` };
}

async function getReviewState() {
  try {
    return JSON.parse(await readFile(reviewPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      return { version: 1, algorithm: "ebbinghaus-1-3-7-15-30", updatedAt: new Date(0).toISOString(), intervals: [1, 3, 7, 15, 30], items: {} };
    }
    throw new Error("读不到 progress/review.json");
  }
}

async function saveReview(body) {
  return enqueue(async () => {
    const state = validateReviewState(body?.state);
    if (!state.updatedAt) {
      const previous = await getReviewState().catch(() => null);
      state.updatedAt = typeof previous?.updatedAt === "string" && previous.updatedAt ? previous.updatedAt : new Date(0).toISOString();
    }
    await writeAtomic(reviewPath, JSON.stringify(state, null, 2) + "\n");
    const result = await commitPaths([reviewPath], reviewMessage(body?.action));
    lastSync = syncOutcome(result, "复习计划");
    return { ok: true, state, savedAt: new Date().toISOString(), ...result };
  });
}

async function saveSolution(body) {
  return enqueue(async () => {
    const problemId = body?.problemId;
    const lang = body?.lang;
    const mode = body?.mode;
    const code = typeof body?.code === "string" ? body.code : "";
    if (typeof problemId !== "number" || !Number.isInteger(problemId)) throw new HttpError(400, "题号必须是整数");
    if (typeof lang !== "string" || typeof mode !== "string") throw new HttpError(400, "语言或模式格式不对");
    if (!code.trim()) throw new HttpError(400, "代码为空，不保存");
    if (code.length > 500_000) throw new HttpError(400, "代码内容过大");
    const file = solutionPath(problemId, lang, mode);
    await writeAtomic(file, code.endsWith("\n") ? code : code + "\n");
    const result = await commitPaths([file], `save: #${problemId} ${lang} ${mode}`);
    lastSync = syncOutcome(result, "题解");
    return { ok: true, file: path.relative(workdir, file).replaceAll("\\", "/"), savedAt: new Date().toISOString(), ...result };
  });
}

async function route(req, res) {
  setCors(req, res);
  cleanOrigin(req);
  const url = new URL(req.url, `http://${host}:${port}`);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/health") {
    const branchCheck = await git(["rev-parse", "--abbrev-ref", "HEAD"]).then((x) => x.stdout.trim()).catch(() => null);
    const treeCheck = await git(["rev-parse", "--is-inside-work-tree"]).then((x) => x.stdout.trim() === "true").catch(() => false);
    sendJson(res, 200, {
      ok: treeCheck,
      service: "codingdance-study-bridge",
      repo: { slug: repository, url: repoUrl, branch, headBranch: branchCheck },
      workdir,
      autoPush,
      lastSync,
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/review") {
    sendJson(res, 200, await getReviewState());
    return;
  }
  if (req.method === "PUT" && url.pathname === "/api/review") {
    sendJson(res, 200, await saveReview(await readBody(req)));
    return;
  }
  if (req.method === "POST" && url.pathname === "/api/solution") {
    sendJson(res, 200, await saveSolution(await readBody(req)));
    return;
  }
  if (req.method === "GET" && url.pathname === "/api/solution") {
    const rawProblemId = url.searchParams.get("problemId") || "";
    const problemId = /^\d+$/.test(rawProblemId) ? Number(rawProblemId) : NaN;
    const lang = url.searchParams.get("lang") || "";
    const mode = url.searchParams.get("mode") || "";
    let file;
    try {
      file = solutionPath(problemId, lang, mode);
    } catch (error) {
      throw error;
    }
    try {
      const info = await stat(file);
      sendJson(res, 200, { ok: true, exists: true, code: await readFile(file, "utf8"), updatedAt: info.mtime.toISOString(), file: path.relative(workdir, file).replaceAll("\\", "/") });
    } catch (error) {
      if (error.code === "ENOENT") {
        sendJson(res, 200, { ok: true, exists: false });
        return;
      }
      throw error;
    }
    return;
  }
  throw new HttpError(404, "没有这个接口");
}

const server = http.createServer((req, res) => {
  route(req, res).catch((error) => {
    const status = error instanceof HttpError ? error.status : 500;
    if (status >= 500) console.error("[study-bridge]", error);
    if (!res.headersSent) sendJson(res, status, { ok: false, error: error.message || String(error) });
    else res.end();
  });
});

server.listen(port, host, () => {
  console.log(`[study-bridge] http://${host}:${port} -> ${repository} (${branch})`);
  console.log(`[study-bridge] data checkout: ${workdir}`);
  console.log(`[study-bridge] autoPush=${autoPush}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
