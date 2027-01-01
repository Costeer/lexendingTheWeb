import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { openPage, settled } from "./helpers/page.mjs";

// Inline author styles, in every shape that has to come back unchanged.
let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

const styles = [
  "font-size:16px;/* harmless author comment */line-height:40px",
  "font-size:var(/* author token */ --guard-font,16px)",
  "font-size:v\\61 r(--guard-font,16px)",
  "--unused:v/**/ar(--guard-font);font-size:16px",
  "content:'&quot;';font-size:16px",
  "font-family:'A&quot;B';font-size:16px"
];

test("ordinary inline styles are never rewritten, however they are spelled", async () => {
  const page = await openPage(browser, `<!doctype html><style>body{font:16px/20px Arial;--guard-font:20px}</style>
    ${styles.map((style) => `<p style="${style}">Readable text</p>`).join("")}`, { settings: { textScale: 125 } });
  try {
    const read = () => page.evaluate(() => [...document.querySelectorAll("p")].map((element) => element.getAttribute("style")));
    const expected = styles.map((style) => style.replaceAll("&quot;", '"'));
    assert.deepEqual(await read(), expected);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("p")].map((element) => parseFloat(getComputedStyle(element).fontSize))), [20, 25, 25, 20, 20, 20]);
    await page.evaluate(() => __update({ enabled: false }));
    assert.deepEqual(await read(), expected);
  } finally { await page.close(); }
});

test("an important inline variable is converted, follows its value and is restored", async () => {
  const page = await openPage(browser, `<!doctype html><style>body{font:16px/20px Arial}</style>
    <p id="text" style="font-size: var(--registered-font, 16px) !important; font-family: Georgia !important;">Readable text</p>`, { settings: { textScale: 125 } });
  try {
    assert.equal(await page.evaluate(() => __size("#text")), 20);
    assert.match(await page.evaluate(() => __family("#text")), /Lexend for the Web.*Georgia/);
    await page.evaluate(() => { document.body.style.setProperty("--registered-font", "20px"); __update({ textScale: 140 }); });
    await settled(page);
    assert.equal(await page.evaluate(() => __size("#text")), 28, "the new size starts from the variable, not from our override");
    await page.evaluate(() => __update({ enabled: false }));
    assert.equal(await page.locator("#text").getAttribute("style"), "font-size: var(--registered-font, 16px) !important; font-family: Georgia !important;");
  } finally { await page.close(); }
});
