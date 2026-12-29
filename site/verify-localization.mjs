// Local adaptation checks: theme survival, default-language → editor sync, old-option migration.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const BASE = "http://127.0.0.1:8788";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [];

// 1) Dark system → pin light → reload: the chosen daylight theme survives.
{
  const context = await browser.newContext({ colorScheme: "dark" });
  const page = await context.newPage();
  await page.goto(BASE + "/", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  assert(await page.evaluate(() => document.documentElement.classList.contains("dark")), "dark system starts dark");
  await page.locator('header button[aria-label*="点一下切到"]').click();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => localStorage.getItem("theme")), "light");
  assert(await page.evaluate(() => document.documentElement.classList.contains("light")), "theme switched to light");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  assert.equal(await page.evaluate(() => localStorage.getItem("theme")), "light");
  assert(await page.evaluate(() => document.documentElement.classList.contains("light")), "light theme survives reload");
  results.push("theme: dark system → pinned light → reload still light");
  await context.close();
}

// 2) Header default C++ updates the already-open editor and survives reload.
{
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(BASE + "/p/3/", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /开始练习/ }).first().waitFor({ timeout: 15000 });
  await page.getByRole("button", { name: /开始练习/ }).first().click();
  await page.waitForTimeout(700);
  assert.equal(await page.locator('[aria-label="练习语言"]').first().innerText(), "Python");

  await page.locator('header button[aria-label^="常用语言"]').click();
  const dialog = page.locator('[role="dialog"]');
  await dialog.waitFor();
  const row = dialog.locator("li", { hasText: "C++" });
  await row.getByRole("button", { name: "C++", exact: true }).click();
  await row.getByRole("button", { name: "设为默认" }).click();
  await page.waitForTimeout(700);
  assert.equal(await page.locator('[aria-label="练习语言"]').first().innerText(), "C++", "open editor follows new default immediately");
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem("hot100:practice:options"))).language, "cpp");
  await page.keyboard.press("Escape");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('[aria-label="练习语言"]').first().innerText(), "C++", "editor default survives reload");
  results.push("language: set-default C++ → editor immediately C++ → reload still C++");

  // Simulate the pre-fix state: default C++, old editor option Python, migration marker absent.
  await page.evaluate(() => {
    localStorage.setItem("hot100:practice:options", JSON.stringify({ mode: "leetcode", language: "python" }));
    localStorage.removeItem("hot100:practice:default-language-synced-v1");
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);
  assert.equal(await page.locator('[aria-label="练习语言"]').first().innerText(), "C++", "legacy Python editor option migrates to C++ default");
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem("hot100:practice:options"))).language, "cpp");
  results.push("migration: old editor option python + default C++ → C++");
  await context.close();
}

await browser.close();
for (const result of results) console.log("PASS", result);
