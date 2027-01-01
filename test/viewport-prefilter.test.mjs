import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { openPage, settled } from "./helpers/page.mjs";

// Repair compares the page's own layout with the converted one, which can
// shorten the page for a moment. Readers and page scripts must not notice.
let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

const prepare = (options = {}) => {
  const { authoredEmpty = false, bodyScroller = false, frame = false } = options, style = authoredEmpty ? ' style=""' : "";
  const pieces = (prefix) => `<div class="pane" id="${prefix}scroll"${style}><p class="extent">Native scrolling prose.</p></div>
    <pre class="pane" id="${prefix}protected"${style}><code class="extent">Protected code.</code></pre>
    <div class="mask" id="${prefix}layout"${style}><span class="strip">A long overflowing caption gets a real measured repair and restores.</span><div class="extent"></div></div>`;
  const css = `p{margin:0}.pane{width:180px;height:90px;overflow:auto}.extent{display:block;width:1000px;height:700px}
    .mask{position:relative;width:180px;height:100px;overflow:hidden;white-space:nowrap}.mask .extent{position:absolute;left:0;top:0}
    .strip{display:block;position:sticky;top:0;width:max-content}`;
  return openPage(browser, `<!doctype html><style>body{margin:0;font:16px/20px Arial}${css}
    ${bodyScroller ? "html{height:100%;overflow:hidden}body{height:100%;overflow:auto}" : ""}
    #clip{position:relative;width:240px;height:30px;max-height:30px;overflow:hidden}iframe{position:absolute;left:0;top:0;width:240px;height:30px;max-height:30px;border:0}
    </style>${pieces("")}
    <div class="pane" id="editor" contenteditable="true"><div class="extent">Editable draft.</div></div>
    ${frame ? '<div id="clip">Frame label<iframe title="Caption" src="http://lexend-page.test/frame"></iframe></div>' : ""}
    <div id="host"></div><section>${"<p>An unrelated line.</p>".repeat(80)}</section>`, {
    viewport: { width: 1000, height: 700 },
    settings: { layoutRepair: true, textScale: 120 },
    before: (page) => page.evaluate(([css, shadow]) => {
      document.querySelector("#host").attachShadow({ mode: "open" }).innerHTML = `<style>${css}</style>${shadow}`;
      globalThis.__root = document.querySelector("#host").shadowRoot;
      globalThis.__find = (id) => document.getElementById(id) ?? __root.getElementById(id);
      globalThis.__markup = () => ({ body: document.body.outerHTML.replace(/<script[\s\S]*?<\/script>/g, ""), root: __root.innerHTML });
      globalThis.__expected = __markup();
      globalThis.__scrollers = ["scroll", "protected", "layout", "shadow-scroll", "shadow-protected", "shadow-layout", "editor"];
      globalThis.__positions = () => ({ top: scrollY, body: document.body.scrollTop,
        ...Object.fromEntries(__scrollers.map((id) => [id, [__find(id).scrollLeft, __find(id).scrollTop]])) });
    }, [css, pieces("shadow-")])
  });
};
const recapture = async (page, textScale) => {
  const revision = await page.evaluate((textScale) => { const revision = __state().refreshRevision; __update({ textScale }); return revision; }, textScale);
  await page.waitForFunction((revision) => __state().healthy && !__state().pending && __state().refreshRevision > revision, revision);
};
const assertRestored = async (page, message) => {
  await page.evaluate(() => __update({ enabled: false }));
  assert.deepEqual(await page.evaluate(() => __markup()), await page.evaluate(() => __expected), message);
};

for (const authoredEmpty of [false, true]) for (const bodyScroller of [false, true]) {
  test(`repair keeps every scroll position and pause restores exact markup (empty styles=${authoredEmpty}, body scroller=${bodyScroller})`, async () => {
    const page = await prepare({ authoredEmpty, bodyScroller });
    try {
      assert.ok(await page.evaluate(() => __find("layout").hasAttribute("data-lexend-layout-repair") && __find("shadow-layout").hasAttribute("data-lexend-layout-repair")), "the fixture really is repaired");
      const before = await page.evaluate(() => {
        for (const id of __scrollers) __find(id).scrollTo(60, 70);
        (getComputedStyle(document.body).overflowY === "auto" ? document.body : window).scrollTo(0, 300);
        return __positions();
      });
      for (const id of ["scroll", "protected", "layout", "shadow-scroll", "shadow-layout"]) assert.ok(before[id][0] > 0 && before[id][1] > 0, `${id} is really scrolled`);
      assert.ok(before.top + before.body > 0);
      for (const scale of [130, 120]) {
        await recapture(page, scale);
        assert.deepEqual(await page.evaluate(() => __positions()), before);
      }
      await assertRestored(page);
      assert.deepEqual(await page.evaluate(() => __positions()), before, "pausing keeps the reader's place as well");
    } finally { await page.close(); }
  });
}

test("author styles set or removed after conversion win over what was there before", async () => {
  for (const authoredEmpty of [false, true]) for (const present of [false, true]) for (const delivered of [false, true]) {
    const page = await prepare({ authoredEmpty });
    try {
      const write = () => page.evaluate((present) => {
        const expected = new DOMParser().parseFromString(__expected.body, "text/html").body;
        for (const id of ["scroll", "protected", "layout"]) for (const element of [__find(id), expected.querySelector(`#${id}`)]) {
          if (present) element.setAttribute("style", "color: red;"); else element.removeAttribute("style");
        }
        __expected.body = expected.outerHTML;
      }, present);
      await write();
      if (delivered) await recapture(page, 130);
      await assertRestored(page, `empty=${authoredEmpty}, present=${present}, delivered=${delivered}`);
    } finally { await page.close(); }
  }
});

test("frame wrappers follow small and large sizing requests and restore exactly", async () => {
  const page = await prepare({ frame: true });
  try {
    const request = (requirement, sender = { id: "lexend", url: "http://lexend-page.test/background" }) => page.evaluate(([requirement, sender]) => {
      __send({ type: "LEXEND_APPLY_FRAME_REQUIREMENT", sourceFrameId: 3, frameUrl: "http://lexend-page.test/frame", requirement }, sender);
      return { frame: document.querySelector("iframe").clientHeight, wrapper: document.querySelector("#clip").clientHeight };
    }, [requirement, sender]);
    const requirement = (requiredHeight) => ({ viewportHeight: 30, baselineHeight: 30, requiredHeight });
    assert.equal((await request(requirement(60), { id: "another-extension", url: "http://lexend-page.test/background" })).frame, 30, "other senders are ignored");
    for (const requiredHeight of [31, 32, 100, 101, 130]) {
      const size = await request(requirement(requiredHeight));
      assert.equal(size.frame, requiredHeight);
      assert.ok(size.wrapper >= size.frame, JSON.stringify(size));
    }
    await recapture(page, 130);
    await assertRestored(page);
  } finally { await page.close(); }
});
