// Full run of the core layer in Chromium, against the local validator.
import { chromium } from "playwright";
const b = await chromium.launch();
const p = await b.newPage();
const errors = [];
p.on("pageerror", (e) => errors.push(String(e)));
p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await p.goto("http://127.0.0.1:4401/dev-core-check", { waitUntil: "networkidle" });
await p.waitForFunction(() => document.querySelector("#wallets")?.textContent?.includes("Local test wallet"), null, { timeout: 30000 });
await p.click("#connect");
await p.waitForFunction(() => document.querySelector("#owner")?.textContent, null, { timeout: 30000 });
await p.click("#flow");
await p.waitForFunction(() => /DONE|FAIL/.test(document.querySelector("#log")?.textContent ?? ""), null, { timeout: 180000 });
console.log(await p.textContent("#log"));
console.log(await p.textContent("#vaults"));
if (errors.length) console.log("ERRORS:", errors.slice(0, 5).join("\n"));
await b.close();
