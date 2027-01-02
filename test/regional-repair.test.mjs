import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { openPage, settled } from "./helpers/page.mjs";

// Changes in one place while the rest of the page stays converted and repaired.
let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

const text = "Read this reply. ";
const addition = "A longer explanation needs several complete lines inside this component. ".repeat(5);
const prepare = (before = () => {}) => openPage(browser, `<!doctype html><style>
    body{margin:12px;font:16px/20px Arial}p{margin:0}#outside-clip{width:180px;height:20px;max-height:20px;overflow:hidden}
    .component{position:relative;width:300px;height:200px;contain:strict;overflow:auto}
  </style><section id="outside-clip"><p id="outside">Readable label with a complete explanation.</p></section>
  <div class="component" id="first"></div><div class="component" id="second"></div>`, {
  viewport: { width: 1280, height: 800 }, settings: { layoutRepair: true, textScale: 120 }, eager: true,
  before: async (page) => {
    await page.evaluate((text) => {
      globalThis.__roots = ["first", "second"].map((id) => {
        const root = document.getElementById(id).attachShadow({ mode: "open" });
        root.innerHTML = `<style>p{margin:0}#clip{height:20px;max-height:20px;overflow:hidden}</style><section id="clip"><p id="stream">${text}</p></section>`;
        return root;
      });
      globalThis.__append = (index, value) => { __roots[index].querySelector("#stream").firstChild.data += value; };
      globalThis.__fits = (index) => {
        const clip = __roots[index].querySelector("#clip"), range = document.createRange();
        range.selectNodeContents(__roots[index].querySelector("#stream"));
        return range.getBoundingClientRect().bottom <= clip.getBoundingClientRect().bottom + 2;
      };
    }, text);
    await before(page);
  },
  beforeContent: (page) => page.evaluate(() => {
    const create = LexendLayout.create;
    globalThis.__repairs = [];
    globalThis.LexendLayout = { create: (options) => {
      const layout = create(options);
      return { ...layout, isProse: () => false, repair: () => { layout.repair(); __repairs.push({ at: performance.now(), length: __roots[0].querySelector("#stream").textContent.length }); } };
    } };
  })
});

test("text that outgrows a component is repaired in every component and pause restores them", async () => {
  const page = await prepare();
  try {
    await page.evaluate((value) => { __append(0, value); __append(1, value); }, addition);
    await settled(page);
    assert.deepEqual(await page.evaluate(() => [__fits(0), __fits(1)]), [true, true]);
    await page.evaluate(() => { __roots[1].querySelector("#clip").contentEditable = "true"; });
    await settled(page);
    assert.equal(await page.evaluate(() => __roots[1].querySelector("#clip").outerHTML),
      `<section id="clip" contenteditable="true"><p id="stream">${text}${addition}</p></section>`, "a repaired region that becomes an editor holds author markup only");
    await page.evaluate(() => __update({ enabled: false }));
    assert.equal(await page.evaluate(() => __roots[0].querySelector("#clip").outerHTML), `<section id="clip"><p id="stream">${text}${addition}</p></section>`);
    assert.equal(await page.evaluate(() => __roots[0].querySelectorAll("style").length), 1);
  } finally { await page.close(); }
});

test("streamed text shares repair passes and is repaired before the stream ends", async () => {
  const page = await prepare();
  const edits = 24, token = "Stream words. ";
  try {
    const before = await page.evaluate(() => __repairs.length);
    const last = await page.evaluate(async ({ token, edits }) => {
      await new Promise((resolve) => setTimeout(resolve, 600));
      for (let i = 0; i < edits; i++) { await new Promise((resolve) => setTimeout(resolve, 30)); __append(0, token); }
      return performance.now();
    }, { token, edits });
    await settled(page);
    const repairs = (await page.evaluate(() => __repairs)).slice(before);
    assert.ok(repairs.length > 0 && repairs.length < edits, `${repairs.length} passes for ${edits} edits`);
    assert.ok(repairs[0].at < last, "the reader does not wait for the stream to finish");
    assert.equal(repairs.at(-1).length, text.length + token.length * edits, "the last pass covers the last word");
    assert.equal(await page.evaluate(() => __fits(0)), true);
  } finally { await page.close(); }
});

test("page code that answers our marks synchronously still ends up converted", async () => {
  const page = await prepare((page) => page.evaluate(() => {
    globalThis.__reactions = 0;
    customElements.define("reacting-text", class extends HTMLElement {
      static observedAttributes = ["data-lexend-text"];
      attributeChangedCallback(name, before, after) {
        if (before === after || __reactions++) return;
        const outside = document.querySelector("#outside");
        outside.style.setProperty("font-size", "25px", "important");
        outside.append(" Newly authored text as well.");
      }
    });
    __roots[0].querySelector("#clip").innerHTML = '<reacting-text id="stream" style="display:block">Read this reply. </reacting-text>';
  }));
  try {
    await page.evaluate((value) => __append(0, value), addition);
    await settled(page);
    assert.ok(await page.evaluate(() => __reactions) > 0);
    assert.equal(await page.evaluate(() => __size("#outside")), 30, "the size the page asked for in between is scaled once");
    assert.equal(await page.evaluate(() => __state().healthy), true);
    await page.evaluate(() => __update({ enabled: false }));
    assert.equal(await page.locator("#outside").getAttribute("style"), "font-size: 25px !important;");
  } finally { await page.close(); }
});
