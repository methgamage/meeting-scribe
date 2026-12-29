import puppeteer from "puppeteer-core";
import assert from "node:assert/strict";

const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--disable-gpu"],
});

const page = await browser.newPage();
page.setDefaultTimeout(20000);
const errors = [];
page.on("pageerror", (err) => errors.push(err.message));

await page.goto("http://127.0.0.1:8080/?demo=1", { waitUntil: "networkidle0" });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: "networkidle0" });

const chipCount = await page.$$eval(".speaker-card", (els) => els.length);
assert.equal(chipCount, 6);
const names = await page.$$eval(".speaker-name", (els) => els.map((el) => el.textContent));
assert.deepEqual(names, ["Person 1", "Person 2", "Person 3", "Person 4", "Person 5", "Person 6"]);

await page.click("#btn-start");
await page.waitForSelector(".speaker-card.speaking");
await page.waitForSelector(".line");

const speakingBeforeRename = await page.$eval(".speaker-card.speaking .speaker-index", (el) => el.textContent);
assert.ok(speakingBeforeRename);

await page.click(".speaker-card .speaker-name");
await page.waitForSelector(".speaker-rename");
await page.$eval(".speaker-rename", (el) => {
  el.value = "";
});
await page.type(".speaker-rename", "Michael");
await page.keyboard.press("1");
const stillEditing = await page.$(".speaker-rename");
assert.ok(stillEditing, "number keys must not fire while renaming");
const attributionWhileTyping = await page.evaluate(() => window.meetingScribe.getState().meeting.attribution);
assert.equal(attributionWhileTyping, "auto");
await page.$eval(".speaker-rename", (el) => {
  el.value = "Michael";
});
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.body.innerText.includes("Michael"));

const statusWhileRenamed = await page.$eval("#status", (el) => el.textContent);
assert.match(statusWhileRenamed, /Listening/);

await page.waitForFunction(() => document.querySelectorAll(".line").length >= 2);
const lineNames = await page.$$eval(".line-name", (els) => els.map((el) => el.textContent));
assert.ok(lineNames.includes("Michael"));

await page.keyboard.press("2");
const manual = await page.$eval(".speaker-card.manual .speaker-index", (el) => el.textContent);
assert.equal(manual, "2");
await page.keyboard.press("a");

await page.waitForFunction(() => {
  const seen = new Set([...document.querySelectorAll(".line-name")].map((el) => el.textContent));
  return seen.size >= 3;
}, { timeout: 20000 });

await page.waitForFunction(() => !document.querySelector(".speaker-card.speaking"), { timeout: 4000 }).catch(() => {});

await page.click("#btn-stop");
await page.waitForFunction(() => document.getElementById("status").textContent === "Stopped");

const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("meeting-scribe:current")));
assert.equal(saved.meeting.speakers.length >= 6, true);
assert.ok(saved.meeting.speakers.some((speaker) => speaker.name === "Michael"));
assert.ok(saved.meeting.lines.length >= 2);

const drive = await page.evaluate(() => JSON.parse(localStorage.getItem("meeting-scribe:mock-drive") || "null"));
assert.ok(drive && Object.keys(drive.files).some((name) => name.endsWith(".txt")));
assert.ok(Object.values(drive.files).some((file) => String(file.content).includes("Michael")));

assert.deepEqual(errors, []);
await browser.close();
console.log("browser demo flow passed");
