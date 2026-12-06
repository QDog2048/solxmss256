// Rescue flow in Chromium, on the local validator, with TWO test wallets
// (two contexts = two keys): the owner creates a vault and turns on the rescue phrase in settings;
// the heir opens a request; the owner sees the alert and cancels with their 24 words; the heir sees
// the request disappear. The end (7 days) is covered by the program and SDK tests.
// Usage: node scripts/rescue-e2e.mjs [captures-dir]
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE ?? "http://127.0.0.1:4401";
const OUT = process.argv[2] ?? "/tmp/rescue-shots";
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const errors = [];

async function open(name) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${e}`));
  page.on("console", (m) => m.type() === "error" && errors.push(`${name}: ${m.text()}`));
  const btn = (n) => page.getByRole("button", { name: n, exact: true });
  const shot = async (s) => {
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${OUT}/${name}-${s}.png`, fullPage: true });
  };
  const finish = async () => {
    const r = await Promise.race([
      btn("Done").waitFor({ timeout: 120000 }).then(() => "done"),
      btn("Try again").waitFor({ timeout: 120000 }).then(() => "fail"),
    ]);
    if (r !== "done") throw new Error(`${name}: flow failed: ` + (await page.locator('[role="alert"]').last().innerText()));
  };
  /** Writes down a displayed phrase, passes the quiz; returns the 24 words. */
  const writePhrase = async () => {
    const words = await page.locator('ol[aria-label="24 words"] li span:last-child').allInnerTexts();
    if (words.length !== 24) throw new Error("grid " + words.length);
    await page.getByText("I wrote down all 24 words, in order.").click();
    await btn("Check my words").click();
    const inputs = page.locator('input[id^="quiz-"]');
    await inputs.first().waitFor();
    const ids = await inputs.evaluateAll((els) => els.map((e) => Number(e.id.slice(5))));
    for (const [k, i] of ids.entries()) await inputs.nth(k).fill(words[i]);
    await btn("Confirm").click();
    return words.join(" ");
  };
  await page.goto(BASE + "/app", { waitUntil: "networkidle" });
  await btn("Connect wallet").click();
  await page.getByRole("button", { name: /Local test wallet/ }).click();
  return { ctx, page, btn, shot, finish, writePhrase };
}

// ---------------- owner: vault + rescue phrase
const o = await open("owner");
await o.page.getByText("No vault yet").waitFor({ timeout: 30000 });
await o.btn("Create your vault").click();
await o.page.getByText("Write these 24 words on paper").waitFor();
const mainWords = await o.writePhrase();
await o.page.getByText("Total from your wallet").first().waitFor();
await o.btn("Create vault").click();
await o.finish();
await o.btn("Done").click();
await o.page.locator("#first-dep").fill("5");
await o.btn("Deposit").click();
await o.page.getByText("Protected by 2 keys").first().waitFor({ timeout: 90000 });
await o.page.getByRole("heading", { name: "Settings" }).waitFor({ timeout: 30000 });
await o.shot("settings-off");
await o.btn("Set up").click();
await o.page.getByText("A rescue phrase is a second set of 24 words.").waitFor();
await o.shot("rescue-info");
await o.btn("Create a rescue phrase").click();
await o.page.getByText("Write your rescue phrase on paper").waitFor();
await o.shot("rescue-words");
const rescueWords = await o.writePhrase();
await o.page.getByText(/write this vault.s address next to your rescue phrase/i).waitFor();
const vaultAddr = (await o.page.locator("span.font-mono.break-all").first().innerText()).trim();
await o.shot("rescue-confirm");
await o.btn("Turn on rescue phrase").click();
await o.finish();
await o.shot("rescue-done");
await o.btn("Done").click();
await o.page.getByText("On · can take over after 7 days").waitFor({ timeout: 30000 });
await o.shot("settings-on");
console.log("owner: vault", vaultAddr, "rescue phrase on");

// ---------------- heir: request
const h = await open("heir");
await h.page.getByText("No vault yet").waitFor({ timeout: 30000 });
await h.btn("I hold a rescue phrase for a vault").click();
await h.page.locator("#rescue-vault").fill(vaultAddr);
await h.btn("Continue").click();
await h.page.getByText("Enter the rescue phrase").waitFor();
// the main phrase first: rejected (separate domains)
await h.page.locator("#phrase").fill(mainWords);
await h.btn("Check").click();
await h.page.getByText("These 24 words do not match.", { exact: false }).waitFor({ timeout: 15000 });
await h.shot("wrong-phrase");
await h.page.locator("#phrase").fill(rescueWords);
await h.btn("Check").click();
await h.page.getByText("Write your new 24 words").waitFor({ timeout: 15000 });
await h.writePhrase();
await h.page.getByText("Open the rescue request").first().waitFor();
await h.page.getByText(/I understand the current holder/).click();
await h.shot("review");
await h.btn("Open the request").click();
await h.finish();
await h.shot("request-open");
await h.btn("Done").click();
await h.page.getByText("Your rescue requests").waitFor({ timeout: 60000 });
await h.shot("requests");
const finishBtn = h.btn("Finish");
if (!(await finishBtn.isDisabled())) throw new Error("Finish should be disabled before 7 days");
console.log("heir: request open, Finish disabled");

// ---------------- owner: alert, cancel with the 24 words
await o.page.reload({ waitUntil: "networkidle" });
await o.page.getByText("A rescue request is pending on this vault").waitFor({ timeout: 60000 });
await o.shot("banner");
await o.btn("Review and cancel").click();
await o.page.getByText("Someone used the rescue phrase").waitFor();
await o.btn("Enter 24 words").last().click();
await o.page.locator("#phrase").fill(mainWords);
await o.btn("Unlock").click();
await o.btn("Cancel the request").waitFor({ timeout: 15000 });
await o.shot("cancel");
await o.btn("Cancel the request").click();
await o.finish();
await o.shot("cancelled");
await o.btn("Done").click();
await o.page.waitForTimeout(3000);
if (await o.page.getByText("A rescue request is pending on this vault").count()) throw new Error("banner still shown");
// Cancelling removes the rescue phrase.
await o.page.getByText(/^Off · losing your wallet/).waitFor({ timeout: 30000 });
await o.shot("after-cancel");
console.log("owner: request cancelled, rescue phrase off");

await h.page.reload({ waitUntil: "networkidle" });
await h.page.waitForTimeout(5000);
if (await h.page.getByText("Your rescue requests").count()) throw new Error("heir still sees the request");
console.log("heir: request gone");

console.log(errors.length ? "ERRORS:\n" + errors.slice(0, 8).join("\n") : "no page errors");
await browser.close();
