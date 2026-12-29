import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const base = "http://127.0.0.1:8788";
const out = path.resolve("deployment-validation");
await mkdir(out, { recursive: true });

const browser = await chromium.launch({ headless: true, channel: "chrome" });
const page = await browser.newPage({
  viewport: { width: 1440, height: 1100 },
  deviceScaleFactor: 1,
});
page.setDefaultTimeout(60000);
const errors = [];
const badResponses = [];
page.on("console", (message) => {
  if (message.type() === "error") errors.push(message.text());
});
page.on("pageerror", (error) => errors.push(String(error)));
page.on("response", (response) => {
  if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`);
});
page.on("requestfailed", (request) => {
  badResponses.push(`FAILED ${request.url()} ${request.failure()?.errorText ?? ""}`);
});

await page.goto(base + "/", { waitUntil: "networkidle" });
await page.screenshot({ path: path.join(out, "home.png") });
console.log("home title:", await page.title());
console.log("home text:", (await page.locator("body").innerText()).slice(0, 280).replace(/\n+/g, " | "));
console.log("problem links:", await page.locator('a[href*="/p/"]').count());
console.log("home buttons:", (await page.getByRole("button").allInnerTexts()).slice(0, 24).join(" | "));

await page.goto(base + "/p/3/", { waitUntil: "domcontentloaded" });
await page.getByRole("heading", { name: /无重复字符的最长子串/ }).first().waitFor();
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(out, "problem-3.png") });
console.log("problem title:", await page.title());
console.log("has problem name:", (await page.locator("body").innerText()).includes("无重复字符的最长子串"));
console.log("problem buttons:", (await page.getByRole("button").allInnerTexts()).slice(0, 40).join(" | "));
console.log("visible inputs:", await page.locator("input, textarea, [contenteditable=true]").count());
console.log("browser console errors:", JSON.stringify(errors));
console.log("bad responses:", JSON.stringify(badResponses));

await page.getByRole("button", { name: /开始练习/ }).first().click();
await page.waitForTimeout(1500);
await page.screenshot({ path: path.join(out, "problem-3-editor.png") });
console.log("after entering practice:");
console.log("buttons:", (await page.getByRole("button").allInnerTexts()).slice(0, 70).join(" | "));
console.log("comboboxes:", await page.getByRole("combobox").count());
console.log("inputs:", await page.locator("input, textarea, [contenteditable=true]").count());
console.log("bad responses after editor:", JSON.stringify(badResponses));

const languageButton = page.getByRole("button", { name: "练习语言" });
console.log("language button count:", await languageButton.count());
if (await languageButton.count()) {
  await languageButton.first().click();
  await page.waitForTimeout(500);
  console.log("language options:", (await page.getByRole("option").allInnerTexts()).join(" | "));
  await page.getByRole("option", { name: /C\+\+/ }).first().click();
  await page.waitForTimeout(800);
  console.log("C++ selected:", (await page.locator("body").innerText()).includes("solution.cpp"));
  await page.screenshot({ path: path.join(out, "problem-3-cpp-editor.png") });
  console.log("body after C++:", (await page.locator("body").innerText()).slice(-1400));
}

await page.getByRole("button", { name: /^看动画$/ }).first().click();
await page.waitForTimeout(800);
const beforeStep = await page.locator("body").innerText();
const nextButton = page.getByRole("button", { name: "下一步" }).first();
console.log("next button count:", await nextButton.count());
if (await nextButton.count()) {
  await nextButton.click();
  await page.waitForTimeout(500);
  const afterStep = await page.locator("body").innerText();
  console.log("animation changed after next:", beforeStep !== afterStep);
  console.log("animation tail:", afterStep.slice(-500));
}

await page.goto(base + "/learn/", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(800);
console.log("learn page title:", await page.title());
console.log("learn page has heading:", /数据结构|算法基础|基础/.test(await page.locator("body").innerText()));

await page.goto(base + "/p/3/", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1000);
const learnLinks = await page.locator('a[href*="/learn/"]').evaluateAll((links) =>
  [...new Set(links.map((link) => link.getAttribute("href")))].slice(0, 12),
);
console.log("learn links:", JSON.stringify(learnLinks));
if (learnLinks.length) {
  const target = learnLinks.find((href) => href.includes("sliding-window")) ?? learnLinks[0];
  await page.locator(`a[href="${target}"]`).first().click();
  await page.waitForTimeout(1500);
  console.log("learn client navigation url:", page.url());
  console.log("learn client navigation title:", await page.title());
}

await browser.close();
