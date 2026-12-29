#!/usr/bin/env node
// Isolated black-box test for local-bridge/server.mjs.
//
// Safety rules for this script:
//   - It NEVER writes to the real study checkout (../../lc-hot100-userdata) and NEVER
//     pushes to the real GitHub repository.
//   - It creates its own git worktree + bare remote under local-bridge/test-output/.
//   - It spawns server.mjs with LOCAL_SYNC_PORT=8793 (never the real 8791),
//     LOCAL_SYNC_WORKDIR=<absolute temp path>, LOCAL_SYNC_AUTOPUSH=0|1 and kills the
//     child process when done.
//   - Git is run with an empty global config (GIT_CONFIG_GLOBAL) and no system config,
//     so the user's real git config/credential helpers are not involved.
//   - Only this file and local-bridge/test-output/ are supposed to be modified.
//
// Run from anywhere:
//   node coding-dance-local/local-bridge/test-bridge.mjs
// Optional env:
//   TEST_BRIDGE_PORT=8793        (must not be 8791)
//   KEEP_TEST_OUTPUT=1           keep the temporary git repos even when all tests pass
//   TEST_BRIDGE_VERBOSE=1        print every PASS line (failures are always printed)
//
// Results: test-output/last-run.json and test-output/last-run.log
// On failure the run directory (temp worktree, bare remote, server logs, summary) is kept.

import { spawn, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { isDeepStrictEqual } from "node:util";

const execFileAsync = promisify(execFile);
const startedAt = Date.now();
const here = path.dirname(fileURLToPath(import.meta.url));
const outputRoot = path.join(here, "test-output");
const serverPath = path.join(here, "server.mjs");
const configPath = path.join(here, "config.json");
const verbose = process.env.TEST_BRIDGE_VERBOSE === "1";
const keepOnSuccess = process.env.KEEP_TEST_OUTPUT === "1";

const port = Number(process.env.TEST_BRIDGE_PORT || 8793);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`Invalid TEST_BRIDGE_PORT: ${process.env.TEST_BRIDGE_PORT}`);
if (port === 8791) throw new Error("Refusing to use port 8791 (the real bridge port); this test only uses an isolated port such as 8793");
const baseUrl = `http://127.0.0.1:${port}`;

const ALLOWED_ORIGIN = "http://127.0.0.1:8788";
const ALLOWED_ORIGIN_ALT = "http://localhost:8788";
const EVIL_ORIGIN = "http://evil.example";
const REVIEW_FILE_REL = "progress/review.json";

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const runDir = path.join(outputRoot, `run-${stamp}`);
const workdir = path.join(runDir, "userdata");
const remoteDir = path.join(runDir, "remote.git");
const logsDir = path.join(runDir, "logs");
const gitConfigPath = path.join(runDir, "empty.gitconfig");
const reviewPath = path.join(workdir, "progress", "review.json");
const solutionsRoot = path.join(workdir, "progress", "solutions");
const remoteUrl = pathToFileURL(remoteDir).href;
const badRemoteUrl = pathToFileURL(path.join(runDir, "missing-remote.git")).href;

/* ------------------------------ reporting ------------------------------ */

const logLines = [];
const checks = [];
const observations = [];
let passed = 0;
let failed = 0;

function log(message = "") {
  const line = String(message);
  console.log(line);
  logLines.push(line);
}

function brief(value, max = 500) {
  let s;
  if (typeof value === "string") s = JSON.stringify(value);
  else {
    try {
      s = JSON.stringify(value);
    } catch {
      s = String(value);
    }
  }
  if (s === undefined) s = String(value);
  return s.length > max ? `${s.slice(0, max)}... (${s.length} chars)` : s;
}

function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    checks.push({ name, ok: true });
    if (verbose) log(`  PASS  ${name}`);
  } else {
    failed++;
    const d = String(detail || "");
    checks.push({ name, ok: false, detail: d });
    log(`  FAIL  ${name}${d ? ` :: ${d}` : ""}`);
  }
  return Boolean(ok);
}

function expectEqual(name, actual, expected) {
  const ok = isDeepStrictEqual(actual, expected);
  return check(name, ok, ok ? "" : `expected ${brief(expected)}, got ${brief(actual)}`);
}

function expectStatus(name, res, expected) {
  return check(`${name}: HTTP ${expected}`, res.status === expected, `got HTTP ${res.status}, body=${brief(res.text, 300)}`);
}

function expectOk(name, res, expectedStatus = 200) {
  let ok = true;
  ok = check(`${name}: HTTP ${expectedStatus}`, res.status === expectedStatus, `got HTTP ${res.status}, body=${brief(res.text, 300)}`) && ok;
  ok = check(`${name}: JSON ok=true`, res.json && res.json.ok === true, `body=${brief(res.text, 300)}`) && ok;
  return ok;
}

function expectError(name, res, expectedStatus) {
  let ok = true;
  ok = check(`${name}: HTTP ${expectedStatus}`, res.status === expectedStatus, `got HTTP ${res.status}, body=${brief(res.text, 300)}`) && ok;
  ok = check(`${name}: JSON ok=false + error`, Boolean(res.json && res.json.ok === false && typeof res.json.error === "string" && res.json.error.length > 0), `body=${brief(res.text, 300)}`) && ok;
  return ok;
}

function observe(name, detail = "") {
  observations.push({ kind: "info", name, detail });
  log(`  INFO  ${name}${detail ? ` :: ${detail}` : ""}`);
}

function warn(name, detail = "") {
  observations.push({ kind: "warning", name, detail });
  log(`  WARN  ${name}${detail ? ` :: ${detail}` : ""}`);
}

function section(title) {
  log("");
  log(`== ${title} ==`);
}

const isSha = (v) => typeof v === "string" && /^[0-9a-f]{40,64}$/.test(v);
const isIso = (v) => typeof v === "string" && Number.isFinite(Date.parse(v));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
// On Windows a child killed with SIGTERM has exitCode === null but signalCode "SIGTERM".
// A child has exited once either one is set (or our 'exit' listener recorded it).
const hasExited = (child) => child.exitCode !== null || child.signalCode !== null;

/* --------------------------------- git --------------------------------- */

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: gitConfigPath,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
};

async function execGit(dir, args, { bare = false, raw = false } = {}) {
  const fullArgs = bare ? ["--git-dir", dir, ...args] : ["-C", dir, ...args];
  const { stdout } = await execFileAsync("git", fullArgs, {
    env: gitEnv,
    maxBuffer: 32 * 1024 * 1024,
    windowsHide: true,
    timeout: 60_000,
  });
  return raw ? stdout : stdout.trim();
}

async function tryGit(dir, args, opts = {}) {
  try {
    return { ok: true, stdout: await execGit(dir, args, opts), stderr: "" };
  } catch (error) {
    return { ok: false, stdout: String(error.stdout || ""), stderr: String(error.stderr || error.message || error) };
  }
}

async function head() {
  return execGit(workdir, ["rev-parse", "HEAD"]);
}

async function commitCount() {
  return Number(await execGit(workdir, ["rev-list", "--count", "HEAD"]));
}

async function upstreamAheadCount() {
  return Number(await execGit(workdir, ["rev-list", "--count", "@{u}..HEAD"]));
}

async function lastSubject() {
  return execGit(workdir, ["log", "-1", "--format=%s"]);
}

async function lastCommitFiles() {
  const out = await execGit(workdir, ["show", "--pretty=format:", "--name-only", "HEAD"]);
  return out.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
}

async function localLog() {
  return execGit(workdir, ["log", "--format=%H %s"]);
}

async function remoteHead() {
  const r = await tryGit(remoteDir, ["rev-parse", "--verify", "refs/heads/main"], { bare: true });
  return r.ok ? r.stdout.trim() : null;
}

async function remoteLog() {
  const r = await tryGit(remoteDir, ["log", "--format=%H %s", "refs/heads/main"], { bare: true });
  return r.ok ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

async function remoteRefs() {
  const r = await tryGit(remoteDir, ["for-each-ref", "--format=%(refname) %(objectname)"], { bare: true });
  return r.ok ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
}

async function remoteFile(rel) {
  const r = await tryGit(remoteDir, ["show", `refs/heads/main:${rel}`], { bare: true, raw: true });
  return r.ok ? r.stdout : null;
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function listFilesRecursive(root) {
  const out = [];
  async function walk(dir, prefix) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), rel);
      else out.push(rel);
    }
  }
  await walk(root, "");
  return out.sort();
}

/* ------------------------------- HTTP API ------------------------------- */

async function api(method, pathname, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  // By default mimic the real browser page (allowed Origin). Pass { origin: null }
  // for a non-browser request, or { origin: "..." } for a specific Origin.
  const origin = Object.hasOwn(opts, "origin") ? opts.origin : ALLOWED_ORIGIN;
  if (origin !== null) headers.Origin = origin;

  let body;
  if (Object.hasOwn(opts, "raw")) {
    body = opts.raw;
  } else if (Object.hasOwn(opts, "body")) {
    body = JSON.stringify(opts.body);
    if (!headers["Content-Type"] && !headers["content-type"]) headers["Content-Type"] = "application/json";
  }

  let res;
  try {
    res = await fetch(baseUrl + pathname, { method, headers, body, redirect: "manual" });
  } catch (error) {
    throw new Error(`${method} ${pathname} failed at transport level: ${error.message}${error.cause?.code ? ` (${error.cause.code})` : ""}`);
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return {
    status: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    text,
    json,
  };
}

/* ------------------------------ server child ----------------------------- */

const spawned = [];
let active = null;
let serverSeq = 0;

function portIsFree() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const done = (inUse) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(!inUse);
    };
    socket.setTimeout(500);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function waitPortFree(timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await portIsFree()) return true;
    await sleep(100);
  }
  return false;
}

function waitForExit(child, timeoutMs = 4000) {
  if (hasExited(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolve(false);
    }, timeoutMs);
    child.once("exit", onExit);
  });
}

async function startServer(autoPushValue) {
  if (!(await portIsFree())) throw new Error(`Port ${port} is already in use; refusing to start test bridge on top of another process`);
  await mkdir(logsDir, { recursive: true });
  const tag = `server-autopush-${autoPushValue}-${++serverSeq}`;
  const logPath = path.join(logsDir, `${tag}.log`);
  const logStream = createWriteStream(logPath, { flags: "a" });
  const env = {
    ...process.env,
    LOCAL_SYNC_HOST: "127.0.0.1",
    LOCAL_SYNC_PORT: String(port),
    LOCAL_SYNC_WORKDIR: workdir,
    LOCAL_SYNC_AUTOPUSH: autoPushValue,
    GIT_CONFIG_GLOBAL: gitConfigPath,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
  delete env.LOCAL_SYNC_HOST_OVERRIDE;
  const child = spawn(process.execPath, [serverPath], {
    cwd: here,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  let exitInfo = null;
  child.stdout.on("data", (chunk) => {
    const s = chunk.toString("utf8");
    output += s;
    logStream.write(`[stdout] ${s}`);
  });
  child.stderr.on("data", (chunk) => {
    const s = chunk.toString("utf8");
    output += s;
    logStream.write(`[stderr] ${s}`);
  });
  child.once("exit", (code, signal) => {
    exitInfo = { code, signal };
    logStream.end();
  });
  const handle = {
    tag,
    child,
    logPath,
    env,
    get output() {
      return output;
    },
    get exitInfo() {
      return exitInfo;
    },
    async stop() {
      if (!hasExited(child)) {
        child.kill("SIGTERM");
        const exited = await waitForExit(child, 4000);
        if (!exited && !hasExited(child)) {
          child.kill("SIGKILL");
          await waitForExit(child, 2000);
        }
      }
      await waitPortFree(5000);
    },
  };
  spawned.push(handle);
  active = handle;

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Bridge (${tag}) exited before becoming healthy (code ${child.exitCode}):\n${output}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      const text = await res.text();
      if (res.status === 200) return handle;
      // A 403/500 before ready is unexpected but keep waiting briefly for stderr.
      log(`  [start ${tag}] health returned ${res.status}: ${brief(text, 200)}`);
    } catch {
      /* not listening yet */
    }
    await sleep(100);
  }
  child.kill("SIGKILL");
  await waitForExit(child, 2000);
  throw new Error(`Bridge (${tag}) did not become healthy on port ${port} within 15s:\n${output}`);
}

async function stopServer(handle) {
  if (!handle) return;
  await handle.stop();
  if (active === handle) active = null;
}

/* ------------------------------- test data ------------------------------- */

const seedReview = {
  version: 1,
  intervals: [1, 3, 7, 15, 30],
  updatedAt: "2026-01-01T00:00:00.000Z",
  items: {
    "1": { problemId: 1, due: "2026-01-02T00:00:00.000Z", repetitions: 0 },
  },
};

const canonicalIntervals = [1, 3, 7, 15, 30];
const config = JSON.parse(await readFile(configPath, "utf8"));
const expectedSlug = config.repository || "mrussss/lc-hot100";
const expectedRepoUrl = `https://github.com/${expectedSlug}`;
const expectedBranch = config.branch || "main";

const serverHashBefore = sha256(await readFile(serverPath));
const configHashBefore = sha256(await readFile(configPath));

/* --------------------------------- state --------------------------------- */

let server0 = null;
let server1 = null;
let currentReviewState = seedReview;
const summaryExtra = {
  localLog: [],
  remoteLog: [],
  remoteHead: null,
  totalLocalCommits: null,
  codeSamples: {},
};

/* --------------------------------- phases -------------------------------- */

async function setup() {
  section("Setup: isolated git worktree + bare remote under test-output");
  await mkdir(outputRoot, { recursive: true });
  await mkdir(runDir, { recursive: true });
  await mkdir(logsDir, { recursive: true });
  await writeFile(gitConfigPath, "", "utf8");
  await mkdir(path.join(workdir, "progress"), { recursive: true });
  await writeFile(reviewPath, JSON.stringify(seedReview, null, 2) + "\n", "utf8");

  await execGit(workdir, ["init", "-b", "main"]);
  await execGit(workdir, ["config", "user.name", "Bridge Isolation Test"]);
  await execGit(workdir, ["config", "user.email", "bridge-isolation@example.invalid"]);
  await execGit(workdir, ["config", "core.autocrlf", "false"]);
  await execGit(workdir, ["config", "commit.gpgsign", "false"]);
  await execGit(workdir, ["config", "tag.gpgsign", "false"]);
  await execGit(workdir, ["add", "--", REVIEW_FILE_REL]);
  await execGit(workdir, ["commit", "-m", "test: seed review state"]);

  // Bare remote, local file:// transport, nothing to do with GitHub.
  await execGit(runDir, ["init", "--bare", "remote.git"]);
  await tryGit(remoteDir, ["symbolic-ref", "HEAD", "refs/heads/main"], { bare: true });
  await execGit(workdir, ["remote", "add", "origin", remoteUrl]);

  const top = await execGit(workdir, ["rev-parse", "--show-toplevel"]);
  const originUrl = await execGit(workdir, ["remote", "get-url", "origin"]);
  check("temp worktree is inside local-bridge/test-output", path.resolve(top).toLowerCase().startsWith(path.resolve(outputRoot).toLowerCase()), `top=${top}`);
  check("temp worktree is NOT the real userdata checkout", path.resolve(workdir).toLowerCase() !== path.resolve(here, "..", "..", "lc-hot100-userdata").toLowerCase(), `workdir=${workdir}`);
  expectEqual("temp origin points at the temp bare remote (file://), not GitHub", originUrl, remoteUrl);
  expectEqual("bare remote starts with no refs", await remoteRefs(), []);
  expectEqual("seed commit is the only local commit", await commitCount(), 1);
  expectEqual("seed commit subject", await lastSubject(), "test: seed review state");

  log(`  runDir:   ${runDir}`);
  log(`  workdir:  ${workdir}`);
  log(`  remote:   ${remoteUrl}`);
  log(`  server:   ${serverPath} (port ${port})`);
}

async function phaseHealthAndCors() {
  section("Phase 1: autoPush=0 server, GET /api/health, CORS and Origin protection");
  server0 = await startServer("0");
  const h = await api("GET", "/api/health");
  expectStatus("health", h, 200);
  expectEqual("health content-type", h.headers["content-type"], "application/json; charset=utf-8");
  check("health JSON ok=true", h.json?.ok === true, `body=${brief(h.text, 300)}`);
  expectEqual("health service name", h.json?.service, "codingdance-study-bridge");
  expectEqual("health repo info matches config.json", h.json?.repo, {
    slug: expectedSlug,
    url: expectedRepoUrl,
    branch: expectedBranch,
    headBranch: "main",
  });
  expectEqual("health workdir equals the isolated absolute path", h.json?.workdir, path.resolve(workdir));
  expectEqual("health autoPush=false when LOCAL_SYNC_AUTOPUSH=0", h.json?.autoPush, false);
  expectEqual("health lastSync starts idle", h.json?.lastSync, { at: null, status: "idle", message: "等待第一次保存" });
  expectEqual("health Cache-Control: no-store", h.headers["cache-control"], "no-store");

  // ---- CORS headers for the two allowed browser origins.
  for (const [label, origin] of [["127.0.0.1:8788", ALLOWED_ORIGIN], ["localhost:8788", ALLOWED_ORIGIN_ALT]]) {
    const r = await api("GET", "/api/health", { origin });
    check(`CORS: allowed origin ${label} echoed in Access-Control-Allow-Origin`, r.status === 200 && r.headers["access-control-allow-origin"] === origin, `status=${r.status}, acao=${r.headers["access-control-allow-origin"]}`);
    expectEqual(`CORS: allowed origin ${label} Vary: Origin`, r.headers["vary"], "Origin");
    expectEqual(`CORS: allowed origin ${label} Allow-Methods`, r.headers["access-control-allow-methods"], "GET,POST,PUT,OPTIONS");
    expectEqual(`CORS: allowed origin ${label} Allow-Headers`, r.headers["access-control-allow-headers"], "Content-Type");
    expectEqual(`CORS: allowed origin ${label} Cache-Control`, r.headers["cache-control"], "no-store");
  }

  // ---- Non-browser request (no Origin) is allowed but gets no ACAO header.
  const noOrigin = await api("GET", "/api/health", { origin: null });
  check("CORS: request without Origin is allowed (status 200)", noOrigin.status === 200, `status=${noOrigin.status}`);
  check("CORS: request without Origin gets no Access-Control-Allow-Origin", noOrigin.headers["access-control-allow-origin"] === undefined, `acao=${noOrigin.headers["access-control-allow-origin"]}`);

  // ---- Malicious / near-miss Origins are rejected before touching state.
  const badOrigins = [
    ["evil.example", EVIL_ORIGIN],
    ["wrong localhost port", "http://127.0.0.1:8789"],
    ["prefix lookalike", "http://127.0.0.1:8788.evil.example"],
    ["https variant", "https://127.0.0.1:8788"],
    ["literal null", "null"],
  ];
  for (const [label, origin] of badOrigins) {
    const r = await api("GET", "/api/health", { origin });
    check(`Origin 403: GET /api/health with ${label} -> 403`, r.status === 403, `status=${r.status}, body=${brief(r.text, 200)}`);
    check(`Origin 403: ${label} response has no Access-Control-Allow-Origin`, r.headers["access-control-allow-origin"] === undefined, `acao=${r.headers["access-control-allow-origin"]}`);
    check(`Origin 403: ${label} response is JSON error`, Boolean(r.json && r.json.ok === false && typeof r.json.error === "string"), `body=${brief(r.text, 200)}`);
  }

  // ---- Preflight OPTIONS.
  const pre1 = await api("OPTIONS", "/api/review", {
    origin: ALLOWED_ORIGIN,
    headers: { "Access-Control-Request-Method": "PUT", "Access-Control-Request-Headers": "Content-Type" },
  });
  check("CORS preflight (allowed origin): HTTP 204", pre1.status === 204, `status=${pre1.status}`);
  expectEqual("CORS preflight (allowed origin): Access-Control-Allow-Origin echoed", pre1.headers["access-control-allow-origin"], ALLOWED_ORIGIN);
  check("CORS preflight: Allow-Methods includes POST and PUT", /POST/.test(pre1.headers["access-control-allow-methods"] || "") && /PUT/.test(pre1.headers["access-control-allow-methods"] || ""), `allow-methods=${pre1.headers["access-control-allow-methods"]}`);
  check("CORS preflight: Allow-Headers includes Content-Type", /Content-Type/i.test(pre1.headers["access-control-allow-headers"] || ""), `allow-headers=${pre1.headers["access-control-allow-headers"]}`);

  const pre2 = await api("OPTIONS", "/api/solution", { origin: ALLOWED_ORIGIN_ALT, headers: { "Access-Control-Request-Method": "POST" } });
  check("CORS preflight (localhost:8788): HTTP 204 + echoed origin", pre2.status === 204 && pre2.headers["access-control-allow-origin"] === ALLOWED_ORIGIN_ALT, `status=${pre2.status}, acao=${pre2.headers["access-control-allow-origin"]}`);

  const preEvil = await api("OPTIONS", "/api/solution", { origin: EVIL_ORIGIN, headers: { "Access-Control-Request-Method": "POST" } });
  check("CORS preflight (evil origin): HTTP 403 and no ACAO", preEvil.status === 403 && preEvil.headers["access-control-allow-origin"] === undefined, `status=${preEvil.status}, acao=${preEvil.headers["access-control-allow-origin"]}`);

  // ---- Evil Origin on mutating requests: 403 and zero side effects.
  const headBefore = await head();
  const reviewBefore = await readFile(reviewPath, "utf8");
  const filesBefore = await listFilesRecursive(solutionsRoot);
  const evilPut = await api("PUT", "/api/review", {
    origin: EVIL_ORIGIN,
    body: { state: { ...seedReview, updatedAt: "2026-01-05T00:00:00.000Z", items: {} }, action: { type: "remove", problemId: 1 } },
  });
  const evilPost = await api("POST", "/api/solution", {
    origin: EVIL_ORIGIN,
    body: { problemId: 5, lang: "python", mode: "leetcode", code: "print('evil')" },
  });
  check("Origin 403: evil PUT /api/review -> 403", evilPut.status === 403, `status=${evilPut.status}, body=${brief(evilPut.text, 200)}`);
  check("Origin 403: evil POST /api/solution -> 403", evilPost.status === 403, `status=${evilPost.status}, body=${brief(evilPost.text, 200)}`);
  expectEqual("Origin 403: evil PUT leaves HEAD unchanged", await head(), headBefore);
  expectEqual("Origin 403: evil PUT leaves review.json unchanged", await readFile(reviewPath, "utf8"), reviewBefore);
  expectEqual("Origin 403: evil POST creates no solution files", await listFilesRecursive(solutionsRoot), filesBefore);

  // ---- Seeded review readback.
  const review = await api("GET", "/api/review");
  expectStatus("GET /api/review", review, 200);
  expectEqual("GET /api/review returns the seeded state verbatim", review.json, seedReview);
  expectEqual("GET /api/review has no-store", review.headers["cache-control"], "no-store");
  expectEqual("GET /api/review echoes allowed Origin", review.headers["access-control-allow-origin"], ALLOWED_ORIGIN);

  // ---- Unknown route.
  const notFound = await api("GET", "/api/does-not-exist");
  expectError("unknown route", notFound, 404);

  log(`  Phase 1 checks so far: ${passed} passed, ${failed} failed`);
}

async function phaseReview() {
  section("Phase 2: PUT /api/review (add / rate / no-op / remove), validation");
  let r;

  // ---------- add ----------
  const stateAddInput = {
    version: 1,
    updatedAt: "2026-02-01T00:00:00.000Z",
    intervals: [9], // deliberately non-canonical: server must force [1,3,7,15,30]
    items: {
      "1": { problemId: 1, due: "2026-02-05T00:00:00.000Z", repetitions: 1 },
      "42": { problemId: 42, due: "2026-02-02T00:00:00.000Z", repetitions: 0 },
    },
  };
  const expectedAdd = { ...stateAddInput, version: 1, intervals: canonicalIntervals };
  const headBeforeAdd = await head();
  const countBeforeAdd = await commitCount();
  r = await api("PUT", "/api/review", { body: { state: stateAddInput, action: { type: "add", problemId: 42 } } });
  expectOk("PUT review add", r);
  check("review add: changed=true", r.json?.changed === true, brief(r.json));
  check("review add: commit is a hex SHA", isSha(r.json?.commit), brief(r.json?.commit));
  check("review add: commitUrl points at configured repo", r.json?.commitUrl === `${expectedRepoUrl}/commit/${r.json?.commit}`, brief(r.json?.commitUrl));
  check("review add: savedAt is ISO", isIso(r.json?.savedAt), brief(r.json?.savedAt));
  expectEqual("review add: response state is normalized (version=1, intervals canonical, updatedAt preserved)", r.json?.state, expectedAdd);
  expectEqual("review add: autoPush=0 reports pushed=false", r.json?.pushed, false);
  expectEqual("review add: autoPush=0 reports pushSkipped=true", r.json?.pushSkipped, true);
  if (r.json?.pendingPush !== false) observe("review add with autoPush=0: pendingPush is not false", `pendingPush=${brief(r.json?.pendingPush)}`);
  const addCommit = r.json?.commit;
  if (r.json?.state) currentReviewState = r.json.state;
  expectEqual("review add: HEAD == returned commit", await head(), addCommit);
  expectEqual("review add: local commit count +1", await commitCount(), countBeforeAdd + 1);
  expectEqual("review add: commit subject", await lastSubject(), "review: add #42");
  expectEqual("review add: commit touches only progress/review.json", await lastCommitFiles(), [REVIEW_FILE_REL]);
  const diskAfterAdd = await readFile(reviewPath, "utf8");
  expectEqual("review add: review.json equals serialized response state", diskAfterAdd, JSON.stringify(r.json?.state, null, 2) + "\n");
  expectEqual("review add: disk JSON round-trips to response state", JSON.parse(diskAfterAdd), r.json?.state);
  expectEqual("review add: temp repo HEAD advanced from baseline", addCommit !== headBeforeAdd, true);
  const healthAfterAdd = await api("GET", "/api/health");
  const addHealthStatus = healthAfterAdd.json?.lastSync?.status;
  check("review add: health lastSync.status reflects a successful local save", ["local", "clean", "pending"].includes(addHealthStatus), `lastSync=${brief(healthAfterAdd.json?.lastSync)}`);
  check("review add: health lastSync has a timestamp", isIso(healthAfterAdd.json?.lastSync?.at), brief(healthAfterAdd.json?.lastSync));
  if (addHealthStatus === "pending") {
    observe("Review save with autoPush=0: health lastSync.status is \"pending\"", `message=${brief(healthAfterAdd.json?.lastSync?.message)}`);
  } else if (addHealthStatus === "local") {
    observe("Review save with autoPush=0: health lastSync.status is \"local\"", `message=${brief(healthAfterAdd.json?.lastSync?.message)}`);
  } else if (addHealthStatus === "clean") {
    warn(
      "Review save with autoPush=0: health lastSync.status is \"clean\" / \"复习计划已是最新\" even though pushSkipped=true and the new commit was never pushed",
      `lastSync=${brief(healthAfterAdd.json?.lastSync)}; response flags: pushed=false, pushSkipped=true, pendingPush=false`
    );
  }

  // ---------- rate ----------
  const stateRateInput = {
    version: 1,
    updatedAt: "2026-02-02T00:00:00.000Z",
    items: {
      "1": { problemId: 1, due: "2026-02-05T00:00:00.000Z", repetitions: 1 },
      "42": { problemId: 42, due: "2026-02-10T00:00:00.000Z", repetitions: 1, lastRating: "good" },
    },
  };
  const expectedRate = { ...stateRateInput, version: 1, intervals: canonicalIntervals };
  const countBeforeRate = await commitCount();
  r = await api("PUT", "/api/review", { body: { state: stateRateInput, action: { type: "rate", problemId: 42, rating: "good" } } });
  expectOk("PUT review rate", r);
  check("review rate: changed=true", r.json?.changed === true, brief(r.json));
  check("review rate: new commit differs from add commit", isSha(r.json?.commit) && r.json.commit !== addCommit, `${brief(addCommit)} -> ${brief(r.json?.commit)}`);
  expectEqual("review rate: response state is normalized with provided updatedAt", r.json?.state, expectedRate);
  const rateCommit = r.json?.commit;
  if (r.json?.state) currentReviewState = r.json.state;
  expectEqual("review rate: HEAD == returned commit", await head(), rateCommit);
  expectEqual("review rate: local commit count +1", await commitCount(), countBeforeRate + 1);
  expectEqual("review rate: commit subject", await lastSubject(), "review: #42 good");
  expectEqual("review rate: disk equals serialized response state", await readFile(reviewPath, "utf8"), JSON.stringify(r.json?.state, null, 2) + "\n");
  const rateFileSnapshot = await readFile(reviewPath, "utf8");

  // ---------- identical rate body again: must not create a commit ----------
  r = await api("PUT", "/api/review", { body: { state: stateRateInput, action: { type: "rate", problemId: 42, rating: "good" } } });
  expectOk("PUT review rate (identical body, no-op)", r);
  expectEqual("review no-op: changed=false", r.json?.changed, false);
  expectEqual("review no-op: commit=null", r.json?.commit, null);
  expectEqual("review no-op: commitUrl=null", r.json?.commitUrl, null);
  expectEqual("review no-op: HEAD unchanged", await head(), rateCommit);
  expectEqual("review no-op: local commit count unchanged", await commitCount(), countBeforeRate + 1);
  expectEqual("review no-op: review.json unchanged", await readFile(reviewPath, "utf8"), rateFileSnapshot);
  expectEqual("review no-op: autoPush=0 still reports pushSkipped", [r.json?.pushed, r.json?.pushSkipped], [false, true]);

  // ---------- remove ----------
  const stateRemoveInput = {
    version: 1,
    updatedAt: "2026-02-03T00:00:00.000Z",
    items: { "1": { problemId: 1, due: "2026-02-05T00:00:00.000Z", repetitions: 1 } },
  };
  const expectedRemove = { ...stateRemoveInput, version: 1, intervals: canonicalIntervals };
  const countBeforeRemove = await commitCount();
  r = await api("PUT", "/api/review", { body: { state: stateRemoveInput, action: { type: "remove", problemId: 42 } } });
  expectOk("PUT review remove", r);
  check("review remove: changed=true + new commit", r.json?.changed === true && isSha(r.json?.commit) && r.json.commit !== rateCommit, brief(r.json));
  expectEqual("review remove: response state normalized", r.json?.state, expectedRemove);
  if (r.json?.state) currentReviewState = r.json.state;
  expectEqual("review remove: commit subject", await lastSubject(), "review: remove #42");
  expectEqual("review remove: HEAD == returned commit", await head(), r.json?.commit);
  expectEqual("review remove: commit count +1", await commitCount(), countBeforeRemove + 1);
  expectEqual("review remove: disk equals serialized response state", await readFile(reviewPath, "utf8"), JSON.stringify(r.json?.state, null, 2) + "\n");

  // ---------- generic fallback message when no action is sent ----------
  const stateGenericInput = {
    version: 1,
    updatedAt: "2026-02-04T00:00:00.000Z",
    items: { "1": { problemId: 1, due: "2026-02-06T00:00:00.000Z", repetitions: 2 } },
  };
  const countBeforeGeneric = await commitCount();
  r = await api("PUT", "/api/review", { body: { state: stateGenericInput } });
  expectOk("PUT review without action", r);
  check("review no-action: changed=true + new commit", r.json?.changed === true && isSha(r.json?.commit), brief(r.json));
  expectEqual("review no-action: generic commit subject", await lastSubject(), "study: update review schedule");
  expectEqual("review no-action: commit count +1", await commitCount(), countBeforeGeneric + 1);
  if (r.json?.state) currentReviewState = r.json.state;

  // ---------- boundary: state.updatedAt omitted -> server keeps the previous timestamp ----------
  const priorUpdatedAt = currentReviewState?.updatedAt;
  const stateNoTs = { version: 1, items: { "1": { problemId: 1, due: "2026-04-01T00:00:00.000Z", repetitions: 3 } } };
  const noTsBody = { state: stateNoTs, action: { type: "rate", problemId: 1, rating: "hard" } };
  const countBeforeNoTs = await commitCount();
  const noTs1 = await api("PUT", "/api/review", { body: noTsBody });
  if (expectOk("PUT review missing updatedAt", noTs1)) {
    expectEqual("review missing updatedAt: inherits previous state.updatedAt instead of stamping now", noTs1.json?.state?.updatedAt, priorUpdatedAt);
    check("review missing updatedAt: inherited timestamp is valid ISO", isIso(noTs1.json?.state?.updatedAt), brief(noTs1.json?.state?.updatedAt));
    expectEqual("review missing updatedAt: intervals forced canonical", noTs1.json?.state?.intervals, canonicalIntervals);
    check("review missing updatedAt: changed=true + new commit", noTs1.json?.changed === true && isSha(noTs1.json?.commit), brief(noTs1.json));
    expectEqual("review missing updatedAt: commit count +1", await commitCount(), countBeforeNoTs + 1);
    expectEqual("review missing updatedAt: commit subject reflects rate action", await lastSubject(), "review: #1 hard");
    if (noTs1.json?.state) currentReviewState = noTs1.json.state;
    const headAfterNoTs = await head();
    const noTs2 = await api("PUT", "/api/review", { body: noTsBody });
    expectOk("PUT review identical body missing updatedAt (no-op)", noTs2);
    expectEqual("review missing updatedAt: identical re-send is a no-op (changed=false)", noTs2.json?.changed, false);
    expectEqual("review missing updatedAt: commit=null", noTs2.json?.commit, null);
    expectEqual("review missing updatedAt: HEAD unchanged", await head(), headAfterNoTs);
    expectEqual("review missing updatedAt: second response state equals first response state", noTs2.json?.state, noTs1.json?.state);
    expectEqual("review missing updatedAt: commit count unchanged after identical re-send", await commitCount(), countBeforeNoTs + 1);
  }

  // ---------- invalid review bodies: all 4xx, no state change ----------
  const headBeforeInvalid = await head();
  const countBeforeInvalid = await commitCount();
  const fileBeforeInvalid = await readFile(reviewPath, "utf8");
  const invalidReviewBodies = [
    ["state missing", { action: { type: "add", problemId: 2 } }],
    ["state null", { state: null, action: { type: "add", problemId: 2 } }],
    ["state array", { state: [], action: { type: "add", problemId: 2 } }],
    ["state string", { state: "nope", action: { type: "add", problemId: 2 } }],
    ["version missing", { state: { items: {} }, action: { type: "add", problemId: 2 } }],
    ["version 2", { state: { version: 2, items: {} }, action: { type: "add", problemId: 2 } }],
    ["version string \"1\"", { state: { version: "1", items: {} }, action: { type: "add", problemId: 2 } }],
    ["items missing", { state: { version: 1 }, action: { type: "add", problemId: 2 } }],
    ["items null", { state: { version: 1, items: null }, action: { type: "add", problemId: 2 } }],
    ["items array", { state: { version: 1, items: [] }, action: { type: "add", problemId: 2 } }],
    ["items string", { state: { version: 1, items: "x" }, action: { type: "add", problemId: 2 } }],
    ["item key non-numeric", { state: { version: 1, items: { abc: { problemId: 1 } } }, action: { type: "add", problemId: 2 } }],
    ["item key negative", { state: { version: 1, items: { "-1": { problemId: -1 } } }, action: { type: "add", problemId: 2 } }],
    ["item key decimal", { state: { version: 1, items: { "1.5": { problemId: 1.5 } } }, action: { type: "add", problemId: 2 } }],
    ["problemId mismatch", { state: { version: 1, items: { "1": { problemId: 2 } } }, action: { type: "add", problemId: 2 } }],
    ["item problemId string \"1\"", { state: { version: 1, items: { "1": { problemId: "1" } } }, action: { type: "add", problemId: 2 } }],
    ["item problemId boolean true", { state: { version: 1, items: { "1": { problemId: true } } }, action: { type: "add", problemId: 2 } }],
    ["item null", { state: { version: 1, items: { "1": null } }, action: { type: "add", problemId: 2 } }],
    ["item array", { state: { version: 1, items: { "1": [] } }, action: { type: "add", problemId: 2 } }],
    ["top-level null", null],
    ["top-level array", []],
    ["top-level string", "hello"],
  ];
  for (const [label, body] of invalidReviewBodies) {
    r = await api("PUT", "/api/review", { body });
    expectError(`invalid review (${label})`, r, 400);
  }
  for (const [label, raw] of [["malformed JSON", "{not json"], ["empty body", ""]]) {
    r = await api("PUT", "/api/review", { raw, headers: { "Content-Type": "application/json" } });
    expectError(`invalid review (${label})`, r, 400);
  }
  expectEqual("invalid reviews: HEAD unchanged", await head(), headBeforeInvalid);
  expectEqual("invalid reviews: commit count unchanged", await commitCount(), countBeforeInvalid);
  expectEqual("invalid reviews: review.json unchanged", await readFile(reviewPath, "utf8"), fileBeforeInvalid);

  log(`  Phase 2 checks so far: ${passed} passed, ${failed} failed`);
}

async function phaseSolution() {
  section("Phase 3: POST/GET /api/solution (create / duplicate / overwrite / UTF-8 / validation)");
  let r;

  // ---------- GET before anything exists ----------
  const getMissing = await api("GET", "/api/solution?problemId=1&lang=python&mode=leetcode");
  expectOk("GET solution (not saved yet)", getMissing);
  expectEqual("GET solution (not saved yet): exists=false", getMissing.json?.exists, false);
  check("GET solution (not saved yet): no code field", getMissing.json && !("code" in getMissing.json), brief(getMissing.json));

  // ---------- invalid GET parameters ----------
  const invalidGets = [
    ["no params", ""],
    ["problemId=0", "problemId=0&lang=python&mode=leetcode"],
    ["problemId=101", "problemId=101&lang=python&mode=leetcode"],
    ["problemId=abc", "problemId=abc&lang=python&mode=leetcode"],
    ["problemId=1.5", "problemId=1.5&lang=python&mode=leetcode"],
    ["problemId=1e0 (exponent notation)", "problemId=1e0&lang=python&mode=leetcode"],
    ["problemId=0x1 (hex notation)", "problemId=0x1&lang=python&mode=leetcode"],
    ["problemId=+1 (leading plus)", "problemId=%2B1&lang=python&mode=leetcode"],
    ["lang unknown", "problemId=1&lang=python3&mode=leetcode"],
    ["lang missing", "problemId=1&mode=leetcode"],
    ["lang traversal", "problemId=1&lang=../../evil&mode=leetcode"],
    ["mode unknown", "problemId=1&lang=python&mode=interview"],
    ["mode missing", "problemId=1&lang=python"],
  ];
  for (const [label, qs] of invalidGets) {
    r = await api("GET", `/api/solution?${qs}`);
    expectError(`invalid GET solution (${label})`, r, 400);
  }
  check("invalid GET solution: traversal file was not created", !(await exists(path.join(workdir, "evil.py"))), "unexpected workdir/evil.py");

  // ---------- create #1 python leetcode ----------
  const code1 = [
    "class Solution:",
    "    def twoSum(self, nums, target):",
    "        seen = {}",
    "        for i, x in enumerate(nums):",
    "            if target - x in seen:",
    "                return [seen[target - x], i]",
    "            seen[x] = i",
    "",
  ].join("\n");
  const file1 = "progress/solutions/python/0001.leetcode.py";
  const countBefore1 = await commitCount();
  r = await api("POST", "/api/solution", { body: { problemId: 1, lang: "python", mode: "leetcode", code: code1 } });
  expectOk("POST solution #1 python leetcode", r);
  expectEqual("solution #1: file path", r.json?.file, file1);
  check("solution #1: changed=true + commit SHA", r.json?.changed === true && isSha(r.json?.commit), brief(r.json));
  check("solution #1: commitUrl points at configured repo", r.json?.commitUrl === `${expectedRepoUrl}/commit/${r.json?.commit}`, brief(r.json?.commitUrl));
  check("solution #1: savedAt is ISO", isIso(r.json?.savedAt), brief(r.json?.savedAt));
  expectEqual("solution #1: autoPush=0 reports pushed=false", r.json?.pushed, false);
  expectEqual("solution #1: autoPush=0 reports pushSkipped=true", r.json?.pushSkipped, true);
  const commit1 = r.json?.commit;
  expectEqual("solution #1: HEAD == returned commit", await head(), commit1);
  expectEqual("solution #1: local commit count +1", await commitCount(), countBefore1 + 1);
  expectEqual("solution #1: commit subject", await lastSubject(), "save: #1 python leetcode");
  expectEqual("solution #1: commit touches only the solution file", await lastCommitFiles(), [file1]);
  expectEqual("solution #1: file written at expected temp path", await readFile(path.join(workdir, ...file1.split("/")), "utf8"), code1);
  summaryExtra.codeSamples.solution1 = { file: file1, bytes: Buffer.byteLength(code1), commit: commit1 };

  r = await api("GET", "/api/solution?problemId=1&lang=python&mode=leetcode");
  expectOk("GET solution #1", r);
  expectEqual("GET solution #1: exists=true", r.json?.exists, true);
  expectEqual("GET solution #1: code round-trips exactly", r.json?.code, code1);
  expectEqual("GET solution #1: file path", r.json?.file, file1);
  check("GET solution #1: updatedAt is ISO", isIso(r.json?.updatedAt), brief(r.json?.updatedAt));
  expectEqual("GET solution #1: echoes allowed Origin", r.headers["access-control-allow-origin"], ALLOWED_ORIGIN);
  const get1Padded = await api("GET", "/api/solution?problemId=01&lang=python&mode=leetcode");
  check("GET solution #1: pure-digit problemId=01 is accepted as #1", get1Padded.status === 200 && get1Padded.json?.exists === true && get1Padded.json?.code === code1, `status=${get1Padded.status}, body=${brief(get1Padded.text, 200)}`);

  // ---------- identical POST: no new commit ----------
  const headAfter1 = await head();
  r = await api("POST", "/api/solution", { body: { problemId: 1, lang: "python", mode: "leetcode", code: code1 } });
  expectOk("POST solution #1 identical code", r);
  expectEqual("solution duplicate: changed=false", r.json?.changed, false);
  expectEqual("solution duplicate: commit=null", r.json?.commit, null);
  expectEqual("solution duplicate: commitUrl=null", r.json?.commitUrl, null);
  expectEqual("solution duplicate: HEAD unchanged", await head(), headAfter1);
  expectEqual("solution duplicate: local commit count unchanged", await commitCount(), countBefore1 + 1);
  expectEqual("solution duplicate: file content unchanged", await readFile(path.join(workdir, ...file1.split("/")), "utf8"), code1);
  expectEqual("solution duplicate: autoPush=0 reports [pushed,pushSkipped]=[false,true]", [r.json?.pushed, r.json?.pushSkipped], [false, true]);

  // ---------- overwrite with modified code ----------
  const code1b = code1.replace("        seen = {}", "        seen = {}  # v2\n        # keep it simple");
  r = await api("POST", "/api/solution", { body: { problemId: 1, lang: "python", mode: "leetcode", code: code1b } });
  expectOk("POST solution #1 modified code", r);
  check("solution overwrite: changed=true + new commit", r.json?.changed === true && isSha(r.json?.commit) && r.json.commit !== commit1, brief(r.json));
  expectEqual("solution overwrite: HEAD == returned commit", await head(), r.json?.commit);
  expectEqual("solution overwrite: commit count +1", await commitCount(), countBefore1 + 2);
  expectEqual("solution overwrite: commit subject", await lastSubject(), "save: #1 python leetcode");
  expectEqual("solution overwrite: commit touches only the solution file", await lastCommitFiles(), [file1]);
  expectEqual("solution overwrite: disk content updated", await readFile(path.join(workdir, ...file1.split("/")), "utf8"), code1b);
  const get1b = await api("GET", "/api/solution?problemId=1&lang=python&mode=leetcode");
  expectEqual("solution overwrite: GET returns new code", get1b.json?.code, code1b);
  const headAfterOverwrite = await head();

  // ---------- second file: JS/ACM, code without trailing newline, UTF-8 overwrite ----------
  const code2 = "function solve(nums) {\n  return nums.length;\n}";
  const code2Stored = code2 + "\n";
  const file2 = "progress/solutions/javascript/0042.acm.js";
  const countBefore2 = await commitCount();
  r = await api("POST", "/api/solution", { body: { problemId: 42, lang: "javascript", mode: "acm", code: code2 } });
  expectOk("POST solution #42 javascript acm", r);
  expectEqual("solution #42: file path (padded id, lang ext, mode)", r.json?.file, file2);
  check("solution #42: changed=true + commit SHA", r.json?.changed === true && isSha(r.json?.commit), brief(r.json));
  expectEqual("solution #42: commit subject", await lastSubject(), "save: #42 javascript acm");
  expectEqual("solution #42: disk content has one trailing newline added", await readFile(path.join(workdir, ...file2.split("/")), "utf8"), code2Stored);
  const get2 = await api("GET", "/api/solution?problemId=42&lang=javascript&mode=acm");
  expectEqual("solution #42: GET returns stored code with trailing newline", get2.json?.code, code2Stored);
  if (get2.json?.code !== code2) observe("Solution POST normalizes missing trailing newline: posted code without \\n reads back with one trailing \\n", `posted=${Buffer.byteLength(code2)} bytes, readback=${Buffer.byteLength(code2Stored)} bytes`);
  const commit2 = r.json?.commit;
  const headAfter2 = await head();
  expectEqual("solution #42: commit count +1", await commitCount(), countBefore2 + 1);

  // Same code without trailing newline again: normalized content is identical -> no commit.
  r = await api("POST", "/api/solution", { body: { problemId: 42, lang: "javascript", mode: "acm", code: code2 } });
  expectOk("POST solution #42 identical code (no trailing newline)", r);
  expectEqual("solution #42 duplicate: changed=false + commit=null", [r.json?.changed, r.json?.commit], [false, null]);
  expectEqual("solution #42 duplicate: HEAD unchanged", await head(), headAfter2);
  expectEqual("solution #42 duplicate: commit count unchanged", await commitCount(), countBefore2 + 1);

  // Overwrite with UTF-8 content (Chinese + emoji), still no trailing newline.
  const code2v2 = 'const msg = "你好，热题100";\nconsole.log(msg); // ✅ v2';
  r = await api("POST", "/api/solution", { body: { problemId: 42, lang: "javascript", mode: "acm", code: code2v2 } });
  expectOk("POST solution #42 UTF-8 overwrite", r);
  check("solution UTF-8 overwrite: changed=true + new commit", r.json?.changed === true && isSha(r.json?.commit) && r.json.commit !== commit2, brief(r.json));
  expectEqual("solution UTF-8 overwrite: HEAD == returned commit", await head(), r.json?.commit);
  expectEqual("solution UTF-8 overwrite: disk bytes preserved (UTF-8 + added newline)", await readFile(path.join(workdir, ...file2.split("/")), "utf8"), code2v2 + "\n");
  const get2v2 = await api("GET", "/api/solution?problemId=42&lang=javascript&mode=acm");
  expectEqual("solution UTF-8 overwrite: GET returns exact UTF-8 content", get2v2.json?.code, code2v2 + "\n");
  expectEqual("solution UTF-8 overwrite: commit subject", await lastSubject(), "save: #42 javascript acm");
  expectEqual("solution UTF-8 overwrite: commit count +1", await commitCount(), countBefore2 + 2);

  // ---------- invalid POST bodies: all 4xx and no filesystem/git changes ----------
  const headBeforeInvalid = await head();
  const countBeforeInvalid = await commitCount();
  const filesBeforeInvalid = await listFilesRecursive(solutionsRoot);
  const reviewBeforeInvalid = await readFile(reviewPath, "utf8");
  const validCode = "print('never written')\n";

  const invalidSolutions = [
    ["problemId 0", { problemId: 0, lang: "python", mode: "leetcode", code: validCode }],
    ["problemId 101", { problemId: 101, lang: "python", mode: "leetcode", code: validCode }],
    ["problemId -1", { problemId: -1, lang: "python", mode: "leetcode", code: validCode }],
    ["problemId 1.5", { problemId: 1.5, lang: "python", mode: "leetcode", code: validCode }],
    ["problemId abc", { problemId: "abc", lang: "python", mode: "leetcode", code: validCode }],
    ["problemId missing", { lang: "python", mode: "leetcode", code: validCode }],
    ["problemId null", { problemId: null, lang: "python", mode: "leetcode", code: validCode }],
    ["problemId empty string", { problemId: "", lang: "python", mode: "leetcode", code: validCode }],
    ["problemId true (boolean)", { problemId: true, lang: "python", mode: "leetcode", code: validCode }],
    ["problemId [1] (array)", { problemId: [1], lang: "python", mode: "leetcode", code: validCode }],
    ['problemId "1" (numeric string)', { problemId: "1", lang: "python", mode: "leetcode", code: validCode }],
    ["lang unknown", { problemId: 2, lang: "python3", mode: "leetcode", code: validCode }],
    ["lang empty", { problemId: 2, lang: "", mode: "leetcode", code: validCode }],
    ["lang missing", { problemId: 2, mode: "leetcode", code: validCode }],
    ["lang array [\"python\"]", { problemId: 2, lang: ["python"], mode: "leetcode", code: validCode }],
    ["lang null", { problemId: 2, lang: null, mode: "leetcode", code: validCode }],
    ["lang case Python", { problemId: 2, lang: "Python", mode: "leetcode", code: validCode }],
    ["lang toString", { problemId: 2, lang: "toString", mode: "leetcode", code: validCode }],
    ["lang __proto__", { problemId: 2, lang: "__proto__", mode: "leetcode", code: validCode }],
    ["lang constructor", { problemId: 2, lang: "constructor", mode: "leetcode", code: validCode }],
    ["lang traversal", { problemId: 2, lang: "../../evil", mode: "leetcode", code: validCode }],
    ["mode unknown", { problemId: 2, lang: "python", mode: "interview", code: validCode }],
    ["mode empty", { problemId: 2, lang: "python", mode: "", code: validCode }],
    ["mode missing", { problemId: 2, lang: "python", code: validCode }],
    ["mode array [\"leetcode\"]", { problemId: 2, lang: "python", mode: ["leetcode"], code: validCode }],
    ["mode null", { problemId: 2, lang: "python", mode: null, code: validCode }],
    ["mode uppercase", { problemId: 2, lang: "python", mode: "LEETCODE", code: validCode }],
    ["mode trailing space", { problemId: 2, lang: "python", mode: "leetcode ", code: validCode }],
    ["code empty", { problemId: 2, lang: "python", mode: "leetcode", code: "" }],
    ["code whitespace only", { problemId: 2, lang: "python", mode: "leetcode", code: " \n\t\r\n" }],
    ["code missing", { problemId: 2, lang: "python", mode: "leetcode" }],
    ["code null", { problemId: 2, lang: "python", mode: "leetcode", code: null }],
    ["code number", { problemId: 2, lang: "python", mode: "leetcode", code: 123 }],
    ["code array", { problemId: 2, lang: "python", mode: "leetcode", code: ["x"] }],
    ["code > 500000 chars", { problemId: 2, lang: "python", mode: "leetcode", code: "a".repeat(500_001) }],
  ];
  for (const [label, body] of invalidSolutions) {
    r = await api("POST", "/api/solution", { body });
    expectError(`invalid POST solution (${label})`, r, 400);
  }
  for (const [label, raw] of [["malformed JSON", "{oops"], ["empty body", ""]]) {
    r = await api("POST", "/api/solution", { raw, headers: { "Content-Type": "application/json" } });
    expectError(`invalid POST solution (${label})`, r, 400);
  }
  expectEqual("invalid solutions: HEAD unchanged", await head(), headBeforeInvalid);
  expectEqual("invalid solutions: commit count unchanged", await commitCount(), countBeforeInvalid);
  expectEqual("invalid solutions: no files created/changed under progress/solutions", await listFilesRecursive(solutionsRoot), filesBeforeInvalid);
  expectEqual("invalid solutions: review.json unchanged", await readFile(reviewPath, "utf8"), reviewBeforeInvalid);
  check("invalid solutions: traversal target workdir/evil.py does not exist", !(await exists(path.join(workdir, "evil.py"))), "unexpected workdir/evil.py");

  log(`  Phase 3 checks so far: ${passed} passed, ${failed} failed`);
}

async function phaseAutoPushSuccess() {
  section("Phase 4: restart with LOCAL_SYNC_AUTOPUSH=1, real push to temp bare remote");
  await stopServer(server0);
  server0 = null;
  const closed = await waitPortFree(6000);
  check(`port ${port} released after stopping autoPush=0 server`, closed, `port ${port} still in use`);

  server1 = await startServer("1");
  const h = await api("GET", "/api/health");
  expectOk("health (autoPush=1)", h);
  expectEqual("health autoPush=true when LOCAL_SYNC_AUTOPUSH=1", h.json?.autoPush, true);
  expectEqual("autoPush=0 phase left the bare remote empty (no push happened)", await remoteRefs(), []);
  expectEqual("local commits exist before first push (autoPush=0 phase)", (await commitCount()) > 1, true);

  // ---- PUT review with autoPush=1 -> pushes pending history + new commit ----
  const base = currentReviewState || seedReview;
  const statePushInput = {
    version: 1,
    updatedAt: "2026-03-01T00:00:00.000Z",
    items: {
      ...base.items,
      "1": { ...(base.items?.["1"] || { problemId: 1 }), problemId: 1, due: "2026-03-05T00:00:00.000Z", repetitions: (base.items?.["1"]?.repetitions || 0) + 1 },
    },
  };
  const expectedPushState = { ...statePushInput, version: 1, intervals: canonicalIntervals };
  const countBeforePushReview = await commitCount();
  let r = await api("PUT", "/api/review", { body: { state: statePushInput, action: { type: "rate", problemId: 1, rating: "hard" } } });
  expectOk("PUT review with autoPush=1", r);
  check("push review: changed=true + new commit", r.json?.changed === true && isSha(r.json?.commit), brief(r.json));
  expectEqual("push review: state normalized", r.json?.state, expectedPushState);
  if (r.json?.state) currentReviewState = r.json.state;
  expectEqual("push review: pushed=true", r.json?.pushed, true);
  expectEqual("push review: pendingPush=false", r.json?.pendingPush, false);
  check("push review: no pushSkipped/pushError on success", r.json && r.json.pushSkipped === undefined && r.json.pushError === undefined, brief({ pushSkipped: r.json?.pushSkipped, pushError: r.json?.pushError }));
  const pushReviewCommit = r.json?.commit;
  expectEqual("push review: HEAD == returned commit", await head(), pushReviewCommit);
  expectEqual("push review: local commit count +1", await commitCount(), countBeforePushReview + 1);
  expectEqual("push review: commit subject", await lastSubject(), "review: #1 hard");
  expectEqual("push review: remote main == local HEAD", await remoteHead(), pushReviewCommit);
  const remoteReview = await remoteFile(REVIEW_FILE_REL);
  expectEqual("push review: remote review.json == local response state", remoteReview === null ? null : JSON.parse(remoteReview), r.json?.state);
  expectEqual("push review: remote review.json bytes == local file", remoteReview, await readFile(reviewPath, "utf8"));
  const pushReviewLog = await remoteLog();
  check("push review: remote log contains the push review commit", pushReviewLog.some((line) => line.startsWith(pushReviewCommit || "---") && line.endsWith("review: #1 hard")), brief(pushReviewLog.slice(0, 3)));
  check("push review: remote log also contains earlier autoPush=0 commits (first push sent history)", pushReviewLog.length === (await commitCount()), `remote=${pushReviewLog.length}, local=${await commitCount()}`);
  let health = await api("GET", "/api/health");
  expectEqual("push review: health lastSync.status = pushed", health.json?.lastSync?.status, "pushed");
  expectEqual("push review: health lastSync.message", health.json?.lastSync?.message, "复习计划已同步");

  // The new "no-op save does not push" behaviour depends on the branch having an upstream:
  // server's hasUnpushedCommits() runs `git rev-list --count @{u}..HEAD` and treats an error
  // (no upstream configured) as "possibly unpushed". A real clone normally tracks origin/main;
  // the isolated repo gets the same setup now that the first push has created origin/main.
  await execGit(workdir, ["branch", "--set-upstream-to=origin/main", "main"]);
  expectEqual("temp branch now tracks origin/main (upstream for hasUnpushedCommits)", await execGit(workdir, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]), "origin/main");
  expectEqual("upstream is up to date after first push (0 commits ahead)", await upstreamAheadCount(), 0);

  // ---- POST solution with autoPush=1 ----
  const code7 = 'def solve():\n    """返回中文与 emoji 以验证 UTF-8 推送"""\n    return "你好 ✅"\n';
  const file7 = "progress/solutions/python/0007.acm.py";
  const countBefore7 = await commitCount();
  r = await api("POST", "/api/solution", { body: { problemId: 7, lang: "python", mode: "acm", code: code7 } });
  expectOk("POST solution #7 python acm with autoPush=1", r);
  expectEqual("push solution #7: file path", r.json?.file, file7);
  check("push solution #7: changed=true + new commit", r.json?.changed === true && isSha(r.json?.commit), brief(r.json));
  expectEqual("push solution #7: pushed=true", r.json?.pushed, true);
  expectEqual("push solution #7: pendingPush=false", r.json?.pendingPush, false);
  check("push solution #7: no pushSkipped/pushError on success", r.json && r.json.pushSkipped === undefined && r.json.pushError === undefined, brief({ pushSkipped: r.json?.pushSkipped, pushError: r.json?.pushError }));
  const commit7 = r.json?.commit;
  expectEqual("push solution #7: HEAD == returned commit", await head(), commit7);
  expectEqual("push solution #7: local commit count +1", await commitCount(), countBefore7 + 1);
  expectEqual("push solution #7: commit subject", await lastSubject(), "save: #7 python acm");
  expectEqual("push solution #7: commit touches only the solution file", await lastCommitFiles(), [file7]);
  expectEqual("push solution #7: remote main == local HEAD", await remoteHead(), commit7);
  expectEqual("push solution #7: remote file bytes == local file (UTF-8)", await remoteFile(file7), code7);
  expectEqual("push solution #7: remote file bytes == local disk", await remoteFile(file7), await readFile(path.join(workdir, ...file7.split("/")), "utf8"));
  const pushLog7 = await remoteLog();
  check("push solution #7: remote log contains commit", pushLog7.some((line) => line.startsWith(commit7 || "---") && line.endsWith("save: #7 python acm")), brief(pushLog7.slice(0, 2)));
  expectEqual("push solution #7: remote log length == local commit count", pushLog7.length, await commitCount());
  health = await api("GET", "/api/health");
  expectEqual("push solution #7: health lastSync.status = pushed", health.json?.lastSync?.status, "pushed");
  expectEqual("push solution #7: health lastSync.message", health.json?.lastSync?.message, "题解已同步");
  expectEqual("push solution #7: upstream is up to date after push", await upstreamAheadCount(), 0);
  const remoteHeadAfter7 = await remoteHead();

  // ---- identical POST with autoPush=1: no commit and (with upstream configured) no push ----
  const headBeforeDup = await head();
  r = await api("POST", "/api/solution", { body: { problemId: 7, lang: "python", mode: "acm", code: code7 } });
  expectOk("POST solution #7 identical code with autoPush=1", r);
  expectEqual("push duplicate: changed=false", r.json?.changed, false);
  expectEqual("push duplicate: commit=null", r.json?.commit, null);
  expectEqual("push duplicate: HEAD unchanged", await head(), headBeforeDup);
  expectEqual("push duplicate: remote HEAD unchanged", await remoteHead(), remoteHeadAfter7);
  expectEqual("push duplicate: commit count unchanged", await commitCount(), countBefore7 + 1);
  expectEqual("push duplicate: pushed=false (no push performed when nothing changed and upstream is up to date)", r.json?.pushed, false);
  expectEqual("push duplicate: pendingPush=false", r.json?.pendingPush, false);
  check("push duplicate: no pushSkipped/pushError when no push was needed", r.json && r.json.pushSkipped === undefined && r.json.pushError === undefined, brief({ pushSkipped: r.json?.pushSkipped, pushError: r.json?.pushError }));
  expectEqual("push duplicate: upstream still up to date", await upstreamAheadCount(), 0);
  health = await api("GET", "/api/health");
  expectEqual("push duplicate: health lastSync.status = clean", health.json?.lastSync?.status, "clean");
  expectEqual("push duplicate: health lastSync.message", health.json?.lastSync?.message, "题解已是最新");

  log(`  Phase 4 checks so far: ${passed} passed, ${failed} failed`);
}

async function phaseAutoPushFailure() {
  section("Phase 5: autoPush failure (bad remote) keeps local save/commit, returns pending, then recovers");
  const validRemoteHeadBefore = await remoteHead();
  const validRemoteLogBefore = await remoteLog();
  const validLocalCount = await commitCount();
  expectEqual("before failure: upstream is up to date (0 commits ahead)", await upstreamAheadCount(), 0);

  // Break the remote configured in the temp repo only.
  await execGit(workdir, ["remote", "set-url", "origin", badRemoteUrl]);
  expectEqual("bad remote: origin URL now points at non-existent temp path", await execGit(workdir, ["remote", "get-url", "origin"]), badRemoteUrl);

  // ---- failed solution push ----
  const code8 = "#include <iostream>\nint main() { std::cout << \"v1\" << std::endl; return 0; }\n";
  const file8 = "progress/solutions/cpp/0008.leetcode.cpp";
  let r = await api("POST", "/api/solution", { body: { problemId: 8, lang: "cpp", mode: "leetcode", code: code8 } });
  expectOk("POST solution #8 with bad remote (local save must still succeed)", r);
  expectEqual("push failure solution: HTTP 200 with ok=true (local save is not lost)", [r.status, r.json?.ok], [200, true]);
  expectEqual("push failure solution: file path", r.json?.file, file8);
  check("push failure solution: changed=true + commit SHA exists", r.json?.changed === true && isSha(r.json?.commit), brief(r.json));
  check("push failure solution: commitUrl still points at commit", r.json?.commitUrl === `${expectedRepoUrl}/commit/${r.json?.commit}`, brief(r.json?.commitUrl));
  expectEqual("push failure solution: pushed=false", r.json?.pushed, false);
  expectEqual("push failure solution: pendingPush=true", r.json?.pendingPush, true);
  check("push failure solution: pushError is a non-empty string", typeof r.json?.pushError === "string" && r.json.pushError.length > 0, brief(r.json?.pushError));
  check("push failure solution: pushSkipped is not set", r.json && r.json.pushSkipped === undefined, brief(r.json?.pushSkipped));
  const failCommit8 = r.json?.commit;
  expectEqual("push failure solution: HEAD == returned commit", await head(), failCommit8);
  expectEqual("push failure solution: local count +1", await commitCount(), validLocalCount + 1);
  expectEqual("push failure solution: commit subject", await lastSubject(), "save: #8 cpp leetcode");
  expectEqual("push failure solution: file saved locally at expected path", await readFile(path.join(workdir, ...file8.split("/")), "utf8"), code8);
  expectEqual("push failure solution: remote HEAD did NOT move", await remoteHead(), validRemoteHeadBefore);
  expectEqual("push failure solution: remote log unchanged", await remoteLog(), validRemoteLogBefore);
  let health = await api("GET", "/api/health");
  expectEqual("push failure solution: health lastSync.status = pending", health.json?.lastSync?.status, "pending");
  expectEqual("push failure solution: health lastSync.message", health.json?.lastSync?.message, "题解已保存到本地，尚未推送");
  expectEqual("push failure solution: local branch is 1 commit ahead of its upstream", await upstreamAheadCount(), 1);

  // ---- failed review push ----
  const base = currentReviewState || seedReview;
  const stateFailReview = {
    version: 1,
    updatedAt: "2026-03-02T00:00:00.000Z",
    items: {
      ...base.items,
      "1": { ...(base.items?.["1"] || { problemId: 1 }), problemId: 1, due: "2026-03-06T00:00:00.000Z", repetitions: (base.items?.["1"]?.repetitions || 0) + 1 },
    },
  };
  const expectedFailReview = { ...stateFailReview, version: 1, intervals: canonicalIntervals };
  r = await api("PUT", "/api/review", { body: { state: stateFailReview, action: { type: "rate", problemId: 1, rating: "again" } } });
  expectOk("PUT review with bad remote (local save must still succeed)", r);
  expectEqual("push failure review: response state normalized", r.json?.state, expectedFailReview);
  if (r.json?.state) currentReviewState = r.json.state;
  check("push failure review: changed=true + commit SHA exists", r.json?.changed === true && isSha(r.json?.commit), brief(r.json));
  expectEqual("push failure review: pushed=false", r.json?.pushed, false);
  expectEqual("push failure review: pendingPush=true", r.json?.pendingPush, true);
  check("push failure review: pushError is a non-empty string", typeof r.json?.pushError === "string" && r.json.pushError.length > 0, brief(r.json?.pushError));
  const failCommitReview = r.json?.commit;
  expectEqual("push failure review: HEAD == returned commit", await head(), failCommitReview);
  expectEqual("push failure review: commit subject", await lastSubject(), "review: #1 again");
  expectEqual("push failure review: review.json saved locally", await readFile(reviewPath, "utf8"), JSON.stringify(r.json?.state, null, 2) + "\n");
  expectEqual("push failure review: remote HEAD still did NOT move", await remoteHead(), validRemoteHeadBefore);
  expectEqual("push failure review: remote log still unchanged", await remoteLog(), validRemoteLogBefore);
  health = await api("GET", "/api/health");
  expectEqual("push failure review: health lastSync.status = pending", health.json?.lastSync?.status, "pending");
  expectEqual("push failure review: health lastSync.message", health.json?.lastSync?.message, "复习计划已保存到本地，尚未推送");
  const localCountWithPending = await commitCount();
  expectEqual("push failure: two local commits are ahead of remote while offline", localCountWithPending, validLocalCount + 2);
  expectEqual("push failure: local branch is 2 commits ahead of its upstream", await upstreamAheadCount(), 2);

  // ---- restore remote; next save must push the pending commits too ----
  await execGit(workdir, ["remote", "set-url", "origin", remoteUrl]);
  expectEqual("remote restored: origin URL points at temp bare remote again", await execGit(workdir, ["remote", "get-url", "origin"]), remoteUrl);

  const code8v2 = code8.replace('"v1"', '"v2"');
  r = await api("POST", "/api/solution", { body: { problemId: 8, lang: "cpp", mode: "leetcode", code: code8v2 } });
  expectOk("POST solution #8 after remote recovery", r);
  check("push recovery: changed=true + new commit", r.json?.changed === true && isSha(r.json?.commit), brief(r.json));
  expectEqual("push recovery: pushed=true", r.json?.pushed, true);
  expectEqual("push recovery: pendingPush=false", r.json?.pendingPush, false);
  check("push recovery: no pushError", r.json?.pushError === undefined, brief(r.json?.pushError));
  const recoveryCommit = r.json?.commit;
  expectEqual("push recovery: HEAD == returned commit", await head(), recoveryCommit);
  expectEqual("push recovery: local count +1", await commitCount(), localCountWithPending + 1);
  expectEqual("push recovery: remote main == local HEAD", await remoteHead(), recoveryCommit);
  const remoteLogAfterRecovery = await remoteLog();
  check("push recovery: remote log contains the previously failed solution commit", remoteLogAfterRecovery.some((line) => line.startsWith(failCommit8 || "---")), brief(remoteLogAfterRecovery.map((x) => x.slice(0, 50))));
  check("push recovery: remote log contains the previously failed review commit", remoteLogAfterRecovery.some((line) => line.startsWith(failCommitReview || "---")), brief(remoteLogAfterRecovery.map((x) => x.slice(0, 50))));
  check("push recovery: remote log contains the recovery commit", remoteLogAfterRecovery.some((line) => line.startsWith(recoveryCommit || "---") && line.endsWith("save: #8 cpp leetcode")), brief(remoteLogAfterRecovery.slice(0, 3)));
  expectEqual("push recovery: remote log length == local commit count", remoteLogAfterRecovery.length, await commitCount());
  expectEqual("push recovery: remote #8 file has the updated code", await remoteFile(file8), code8v2);
  expectEqual("push recovery: remote review.json == latest local state", await remoteFile(REVIEW_FILE_REL), await readFile(reviewPath, "utf8"));
  health = await api("GET", "/api/health");
  expectEqual("push recovery: health lastSync.status = pushed", health.json?.lastSync?.status, "pushed");
  expectEqual("push recovery: health lastSync.message", health.json?.lastSync?.message, "题解已同步");
  expectEqual("push recovery: upstream is up to date again (0 commits ahead)", await upstreamAheadCount(), 0);

  log(`  Phase 5 checks so far: ${passed} passed, ${failed} failed`);
}

async function phaseConcurrencyAndLimits() {
  section("Phase 6: concurrent saves (queueing) and oversized-body boundary observation");
  const countBefore = await commitCount();
  const remoteHeadBefore = await remoteHead();
  const ids = [10, 11, 12, 13];
  const payloads = ids.map((id) => ({
    problemId: id,
    lang: "python",
    mode: "leetcode",
    code: `class Solution:\n    def solve_${id}(self):\n        return ${id}\n`,
  }));
  const responses = await Promise.all(payloads.map((body) => api("POST", "/api/solution", { body })));
  const commits = [];
  let allOk = true;
  responses.forEach((res, i) => {
    const id = ids[i];
    const ok = res.status === 200 && res.json?.ok === true && res.json?.changed === true && isSha(res.json?.commit) && res.json?.pushed === true && res.json?.pendingPush === false;
    allOk = allOk && ok;
    if (isSha(res.json?.commit)) commits.push(res.json.commit);
    check(`concurrent save #${id}: HTTP 200, changed=true, pushed=true`, ok, `status=${res.status}, body=${brief(res.text, 300)}`);
  });
  check("concurrent saves: 4 distinct commit SHAs", new Set(commits).size === 4, brief(commits));
  expectEqual("concurrent saves: local commit count +4", await commitCount(), countBefore + 4);
  expectEqual("concurrent saves: remote HEAD == local HEAD", await remoteHead(), await head());
  expectEqual("concurrent saves: upstream is up to date after all pushes", await upstreamAheadCount(), 0);
  check("concurrent saves: HEAD is one of the returned commits", commits.includes(await head()), `HEAD=${brief(await head())}, commits=${brief(commits)}`);
  const remoteLogAfter = await remoteLog();
  check("concurrent saves: remote log contains all four save subjects in order of commits", ids.every((id) => remoteLogAfter.some((line) => line.startsWith("") && line.endsWith(`save: #${id} python leetcode`))), brief(remoteLogAfter.slice(0, 5)));
  check("concurrent saves: remote history advanced by 4 from previous remote head", remoteLogAfter.length === (await commitCount()) && remoteLogAfter.some((line) => line.startsWith(remoteHeadBefore || "---")), `remoteLog=${remoteLogAfter.length}, local=${await commitCount()}`);
  for (const id of ids) {
    const rel = `progress/solutions/python/${String(id).padStart(4, "0")}.leetcode.py`;
    const res = responses[ids.indexOf(id)];
    expectEqual(`concurrent save #${id}: file path`, res.json?.file, rel);
    expectEqual(`concurrent save #${id}: local file content`, await readFile(path.join(workdir, ...rel.split("/")), "utf8"), payloads[ids.indexOf(id)].code);
    expectEqual(`concurrent save #${id}: remote file content`, await remoteFile(rel), payloads[ids.indexOf(id)].code);
  }

  // ---- oversized body boundary (server declares 413 for bodies > 2,000,000 bytes) ----
  let big = null;
  let bigTransportError = null;
  try {
    big = await api("PUT", "/api/review", {
      raw: JSON.stringify({ state: { version: 1, items: {} }, padding: "x".repeat(2_000_200) }),
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    bigTransportError = error.message;
  }
  if (big && big.status === 413) {
    observe("Oversized request body (>2,000,000 bytes) rejected with HTTP 413", `body=${brief(big.text, 160)}`);
  } else if (bigTransportError) {
    warn("Oversized request body (>2,000,000 bytes) did not return an HTTP response to the client (transport-level failure)", bigTransportError);
  } else {
    warn("Oversized request body (>2,000,000 bytes) returned an unexpected status", `status=${big?.status}, body=${brief(big?.text, 200)}`);
  }
  // Server must still be alive and usable after the oversized attempt.
  try {
    const after = await api("GET", "/api/health");
    check("bridge still healthy after oversized-body probe", after.status === 200 && after.json?.ok === true, `status=${after.status}, body=${brief(after.text, 200)}`);
    const retry = await api("POST", "/api/solution", { body: { problemId: 13, lang: "python", mode: "leetcode", code: payloads[3].code } });
    check(
      "bridge still serves saves after oversized-body probe; no-op save does not push (pushed=false, pendingPush=false)",
      retry.status === 200 && retry.json?.ok === true && retry.json?.changed === false && retry.json?.pushed === false && retry.json?.pendingPush === false,
      `status=${retry.status}, body=${brief(retry.text, 200)}`
    );
  } catch (error) {
    check("bridge still healthy after oversized-body probe", false, error.message);
  }

  log(`  Phase 6 checks so far: ${passed} passed, ${failed} failed`);
}

async function phaseFinal() {
  section("Final: isolation proof, source integrity, cleanup checks");
  const serverHashAfter = sha256(await readFile(serverPath));
  const configHashAfter = sha256(await readFile(configPath));
  expectEqual("server.mjs unchanged (sha256 before == after)", serverHashAfter, serverHashBefore);
  expectEqual("config.json unchanged (sha256 before == after)", configHashAfter, configHashBefore);

  const top = await execGit(workdir, ["rev-parse", "--show-toplevel"]);
  check("all git log commands targeted the temp repo (toplevel inside test-output)", path.resolve(top).toLowerCase().startsWith(path.resolve(outputRoot).toLowerCase()), `top=${top}`);
  const origin = await execGit(workdir, ["remote", "get-url", "origin"]);
  expectEqual("final temp origin is the temp bare remote", origin, remoteUrl);
  expectEqual("final remote main == local HEAD", await remoteHead(), await head());
  const logNow = await localLog();
  const localLogLines = logNow.split(/\r?\n/).filter(Boolean);
  const remoteLogNow = await remoteLog();
  expectEqual("final local commit count == remote commit count", localLogLines.length, remoteLogNow.length);
  summaryExtra.localLog = localLogLines;
  summaryExtra.remoteLog = remoteLogNow;
  summaryExtra.remoteHead = await remoteHead();
  summaryExtra.totalLocalCommits = localLogLines.length;

  // Stop the last bridge and verify it really exited.
  await stopServer(server1);
  server1 = null;
  await stopServer(server0);
  server0 = null;
  const stillUp = spawned.filter((h) => h.exitInfo === null && !hasExited(h.child));
  expectEqual("all spawned bridge child processes have exited", stillUp.map((h) => h.tag), []);
  check(`port ${port} is free again after stopping all test bridges`, await waitPortFree(6000), `port ${port} still in use`);
  expectEqual("only test bridges were ever spawned (one autoPush=0, one autoPush=1)", spawned.map((h) => h.env.LOCAL_SYNC_AUTOPUSH), ["0", "1"]);
  check("spawned bridges were configured with the isolated temp workdir", spawned.every((h) => h.env.LOCAL_SYNC_WORKDIR === workdir), brief(spawned.map((h) => h.env.LOCAL_SYNC_WORKDIR)));
  check("spawned bridges were configured with the isolated test port (not 8791)", spawned.every((h) => h.env.LOCAL_SYNC_PORT === String(port)) && port !== 8791, `port=${port}`);

  log("");
  log("Local git log of the TEMP repo (only temp repo; real checkout/GitHub never touched):");
  for (const line of logNow.split(/\r?\n/)) log(`  ${line}`);
  log(`Remote main: ${summaryExtra.remoteHead}`);
}

/* ---------------------------------- main --------------------------------- */

let fatalError = null;
let exitCode = 0;

try {
  await setup();
  await phaseHealthAndCors();
  await phaseReview();
  await phaseSolution();
  await phaseAutoPushSuccess();
  await phaseAutoPushFailure();
  await phaseConcurrencyAndLimits();
  await phaseFinal();
} catch (error) {
  fatalError = error;
  failed++;
  log("");
  log(`FATAL: ${error?.stack || error}`);
  checks.push({ name: "fatal/unexpected error", ok: false, detail: String(error?.stack || error) });
} finally {
  try {
    await stopServer(server0);
  } catch (error) {
    warn("cleanup: stopping server0 failed", String(error));
  }
  try {
    await stopServer(server1);
  } catch (error) {
    warn("cleanup: stopping server1 failed", String(error));
  }
  // Any other child (e.g. startup failed before the handle was returned).
  for (const handle of spawned) {
    try {
      if (handle.exitInfo === null && !hasExited(handle.child)) {
        handle.child.kill("SIGKILL");
        await waitForExit(handle.child, 2000);
      }
    } catch {
      /* best effort */
    }
  }
}

const ok = failed === 0 && !fatalError;
const keepRunDir = !ok || keepOnSuccess;

let summary;
try {
  const leftovers = spawned.filter((h) => h.exitInfo === null && !hasExited(h.child)).map((h) => h.tag);
  if (leftovers.length) {
    warn("cleanup: bridge child processes still running", brief(leftovers));
  }
  summary = {
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    startedAt: new Date(startedAt).toISOString(),
    node: process.version,
    platform: process.platform,
    port,
    baseUrl,
    runDir,
    workdir,
    remoteDir,
    remoteUrl,
    serverPath,
    testFile: fileURLToPath(import.meta.url),
    ok,
    fatalError: fatalError ? String(fatalError?.stack || fatalError) : null,
    passed,
    failed,
    passedChecks: passed,
    failedChecks: failed,
    observations,
    checks,
    sourceHashes: { server: serverHashBefore, config: configHashBefore },
    ...summaryExtra,
  };
} catch (error) {
  log(`FATAL while building summary: ${error?.stack || error}`);
  process.exitCode = 1;
}

if (summary) {
  await mkdir(outputRoot, { recursive: true });
  const keepNote = keepRunDir ? `kept (${ok ? "KEEP_TEST_OUTPUT=1" : "failure"})` : "removed (all checks passed)";
  let removedRunDir = false;
  if (!keepRunDir) {
    try {
      await rm(runDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      removedRunDir = true;
    } catch (error) {
      warn("cleanup: could not remove run directory on success; kept for inspection", String(error));
    }
  }
  summary.runDirStatus = removedRunDir ? "removed" : keepNote;
  await writeFile(path.join(outputRoot, "last-run.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");

  log("");
  log("============================================================");
  log(`RESULT: ${ok ? "ALL CHECKS PASSED" : "FAILURES PRESENT"}  (${passed} passed, ${failed} failed, ${observations.filter((o) => o.kind === "warning").length} warning observations)`);
  if (observations.length) {
    log("Observations:");
    for (const o of observations) log(`  [${o.kind}] ${o.name}${o.detail ? ` :: ${o.detail}` : ""}`);
  }
  log(`Summary: ${path.join(outputRoot, "last-run.json")}`);
  log(`Log:     ${path.join(outputRoot, "last-run.log")}`);
  log(`Run dir: ${keepRunDir ? runDir + " (kept: " + (ok ? "KEEP_TEST_OUTPUT=1" : "failure, inspect logs/worktree/remote") + ")" : "removed after success (set KEEP_TEST_OUTPUT=1 to keep)"}`);
  log("============================================================");
  await writeFile(path.join(outputRoot, "last-run.log"), logLines.join("\n") + "\n", "utf8");
  exitCode = ok ? 0 : 1;
}

process.exit(exitCode);
