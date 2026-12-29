import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const out = path.resolve("deployment-validation");
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1200 } });
const errors = [];
page.on("pageerror", (error) => errors.push(String(error)));
page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });

await page.goto("http://127.0.0.1:8788/review/", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(1800);
await page.screenshot({ path: path.join(out, "review-empty.png") });
console.log("title:", await page.title());
console.log("body:", (await page.locator("body").innerText()).slice(0, 1600).replace(/\n+/g, " | "));
console.log("buttons:", (await page.getByRole("button").allInnerTexts()).slice(0, 30).join(" | "));
console.log("errors:", JSON.stringify(errors));
await browser.close();
