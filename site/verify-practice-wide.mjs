// Wide-screen practice page layout: the expanded layout should fill the viewport with 24px side gutters.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:8788";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];

for (const width of [2560, 1920, 1440, 1200]) {
  const context = await browser.newContext({ viewport: { width, height: 1000 } });
  await context.addInitScript(() => {
    try {
      localStorage.setItem("hot100:practice:dock", "open");
      localStorage.setItem("hot100:practice:mode-intro-v1", "1");
    } catch { /* ignore */ }
  });
  const page = await context.newPage();
  await page.goto(BASE + "/p/49/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  const metrics = await page.evaluate(() => {
    const rect = (selector) => {
      const r = document.querySelector(selector)?.getBoundingClientRect();
      return r ? { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) } : null;
    };
    const header = document.querySelector(".site-header-inner");
    const hr = header?.getBoundingClientRect();
    return {
      viewport: innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      row: rect(".problem-page-layout"),
      statement: rect(".problem-original"),
      sidebar: rect(".practice-sidebar"),
      header: hr ? { l: Math.round(hr.left), r: Math.round(hr.right), w: Math.round(hr.width) } : null,
      dataPractice: document.documentElement.dataset.practice,
    };
  });
  assert.equal(metrics.scrollWidth, width, `${width}: no horizontal overflow`);
  assert.equal(metrics.dataPractice, "open", `${width}: practice dock open`);
  assert.equal(metrics.row.l, 24, `${width}: left gutter 24px`);
  assert.equal(metrics.row.r, width - 24, `${width}: right gutter 24px`);
  assert.equal(metrics.row.w, width - 48, `${width}: full row width`);
  assert.equal(metrics.header.w, width, `${width}: header spans the row`);
  assert.equal(metrics.sidebar.r, width - 24, `${width}: editor ends 24px from viewport edge`);
  assert(metrics.sidebar.w >= 360, `${width}: editor keeps usable width`);
  assert(metrics.statement.w >= 560, `${width}: statement keeps readable width`);
  results.push(`${width}px → row ${metrics.row.w}px (${metrics.row.l}px gutters), statement ${metrics.statement.w}px, editor ${metrics.sidebar.w}px`);
  if (width === 2560) await page.screenshot({ path: "deployment-validation/practice-widened-2560.png" });
  await context.close();
}

// Below the 1200px breakpoint the inline practice layout stays untouched.
{
  const context = await browser.newContext({ viewport: { width: 1024, height: 900 } });
  const page = await context.newPage();
  await page.goto(BASE + "/p/49/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.equal(overflow, 0, "1024px: no horizontal overflow");
  results.push("1024px → inline practice layout, no horizontal overflow");
  await context.close();
}

await browser.close();
for (const result of results) console.log("PASS", result);
