import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { instrumentContent } from "./helpers/conversation.mjs";
import { openPage, settled } from "./helpers/page.mjs";

let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });
const using = async (html, options, check) => {
  const page = await openPage(browser, html, options);
  try { await check(page); } finally { await page.close(); }
};
const LEXEND = /^"Lexend for the Web"/;

test("one mark converts a page that inherits its font, and nothing is written inline", () => using(
  `<!doctype html><style>body{font:16px Arial}code{font-family:monospace}</style>
   ${'<div class="card"><p>Text with <b>bold</b> words</p></div>'.repeat(300)}<code>const a = 1;</code><button>Go</button><input>`, { engine: "elements" }, async (page) => {
    const result = await page.evaluate(() => ({ marks: document.querySelectorAll("[data-lexend]").length, sized: document.querySelectorAll("[data-lexend-text]").length,
      inline: document.querySelectorAll("[style]").length, text: __family("b"), code: __family("code"), button: __family("button"), input: __family("input"),
      tags: [...document.querySelectorAll("[data-lexend]")].map((element) => element.localName) }));
    assert.deepEqual(result.tags.sort(), ["body", "button", "input"], "controls do not inherit, everything else does");
    assert.equal(result.sized, 0);
    assert.equal(result.inline, 0);
    for (const name of ["text", "button", "input"]) assert.match(result[name], LEXEND);
    assert.equal(result.code, "monospace");
  }));

test("headings, code and icons keep their own font inside converted text", () => using(
  `<!doctype html><style>
     @layer site { h2 { font-family: Georgia !important } }
     body,h1{font:16px Arial}.icon{font-family:"Site Icons"!important}p.own{font-family:Verdana!important}p.own code{font:inherit}
   </style><h1>Heading <span>part</span></h1><h2>Layered</h2><div role="heading">Role heading</div>
   <i class="icon">home</i><p class="own">Own font <code>inherits it</code></p>`, { settings: { scope: "body" } }, async (page) => {
    const family = (selector) => page.evaluate((selector) => __family(selector), selector);
    for (const selector of ["h1", "h1 span", "div"]) assert.equal(await family(selector), "Arial", selector);
    assert.equal(await family("h2"), "Georgia");
    assert.match(await family(".icon"), /^"Site Icons"(?:, "Lexend|$)/, "only what the icon font lacks comes from elsewhere");
    assert.match(await family("p.own"), /^"Lexend for the Web", Verdana/, "a layered mark outranks an author's important rule");
    assert.equal(await family("p.own code"), "Verdana", "code keeps the font it had, not the one its paragraph was given");
    await page.evaluate(() => __update({ scope: "all" }));
    for (const selector of ["h1", "h1 span", "div"]) assert.match(await family(selector), LEXEND, selector);
    await page.waitForFunction(() => /^"Lexend for the Web", Georgia/.test(__family("h2")));
    await page.evaluate(() => __update({ enabled: false }));
    assert.equal(await page.locator("h2").getAttribute("style"), null, "the inline override a layered important rule needs is taken back");
  }));

test("changes are converted before the next frame and settled text is never measured again", () => using(
  `<!doctype html><style>body{font:16px Arial}.serif{font-family:Georgia}</style><main>${"<p>Existing text</p>".repeat(400)}</main>`,
  { transform: instrumentContent, engine: "elements" }, async (page) => {
    const result = await page.evaluate(async () => {
      const conversions = __probe.conversions;
      const main = document.querySelector("main"), work = async (change) => {
        const before = __probe.inspected;
        change();
        await Promise.resolve();
        return __probe.inspected - before;
      };
      const added = await work(() => main.insertAdjacentHTML("beforeend", '<p id="plain">Plain</p><p id="serif" class="serif">Serif</p>'));
      const fonts = [__family("#plain"), __family("#serif")];
      const words = await work(() => { document.querySelector("#plain").firstChild.data += " more"; });
      const layout = await work(() => { main.className = "wide"; main.style.width = "500px"; dispatchEvent(new Event("resize")); });
      const moved = await work(() => main.prepend(document.querySelector("#serif")));
      return { added, fonts, words, layout, moved, conversions: __probe.conversions - conversions };
    });
    assert.equal(result.added, 2);
    for (const font of result.fonts) assert.match(font, LEXEND);
    assert.deepEqual([result.words, result.layout, result.moved], [0, 0, 0]);
    assert.equal(result.conversions, 0, "the page is not converted again");
  }));

test("classes that change a font are found through rules, nesting and variables", () => using(
  `<!doctype html><style>
     body{font:16px Arial}p{font-family:var(--body-font,inherit)}
     .theme{--body-font:Georgia}.outer{.nested{font-family:Verdana}}.color{color:red}
   </style><section><p>Paragraph</p></section><div><span>Nested <b>text</b></span></div>`, { transform: instrumentContent }, async (page) => {
    await page.evaluate(() => { document.querySelector("section").className = "theme"; document.querySelector("div").className = "outer"; });
    await page.evaluate(() => { document.querySelector("span").className = "nested"; });
    await page.waitForFunction(() => /^"Lexend for the Web", Georgia/.test(__family("p")) && /^"Lexend for the Web", Verdana/.test(__family("span")));
    const before = await page.evaluate(() => { const before = __probe.inspected; document.querySelector("section").classList.add("color"); return before; });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => __probe.inspected), before, "a color class does not touch the engine");
  }));

test("late stylesheets reconvert only what their font rules match", () => using(
  `<!doctype html><style>body{font:16px Arial}</style>${"<p>Text</p>".repeat(200)}<aside><p>Aside</p></aside>`, { transform: instrumentContent }, async (page) => {
    const inspected = await page.evaluate(async () => {
      const before = __probe.inspected, style = document.createElement("style");
      style.textContent = "aside p{font-family:Georgia}p{margin:1px}";
      document.head.append(style);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return __probe.inspected - before;
    });
    assert.match(await page.evaluate(() => __family("aside p")), /^"Lexend for the Web", Georgia/);
    assert.ok(inspected <= 2, `${inspected} elements`);
    await page.evaluate(() => {
      const style = document.createElement("style");
      style.textContent = "body{font-family:Verdana}";
      document.head.append(style);
    });
    await page.waitForFunction(() => /^"Lexend for the Web", Verdana/.test(__family("p")));
  }));

test("pages that drop our attributes or stylesheet get them back", () => using(
  '<!doctype html><style>body{font:16px Arial}p{font-family:Georgia}</style><p id="text">Text</p>', { settings: { textScale: 120 } }, async (page) => {
    await page.evaluate(() => { for (const name of ["data-lexend", "data-lexend-text"]) document.querySelector("#text").removeAttribute(name); });
    assert.deepEqual(await page.evaluate(() => [__family("#text").slice(1, 19), __size("#text")]), ["Lexend for the Web", 19.2]);
    await page.evaluate(() => { document.querySelectorAll("[id^='lexend-the-web-']").forEach((style) => style.remove()); });
    await page.waitForFunction(() => /^"Lexend/.test(__family("#text")) && __size("#text") === 19.2 && document.querySelector("#lexend-the-web-fonts"));
  }));

test("sizes are scaled once through nesting, components, states and :has()", () => using(
  `<!doctype html><style>body{font:20px Arial}.em{font-size:1.5em}[data-state=big]{font-size:30px}
     section:has(.flag) h3{font-size:40px}.host{font-size:10px}</style>
   <div>Outer <span class="em">inner <b class="em">deepest</b></span></div><p id="state">State</p>
   <section><h3>Related</h3><i></i></section><div class="host" id="host"></div>`, {
    settings: { textScale: 120 },
    before: (page) => page.evaluate(() => { document.querySelector("#host").attachShadow({ mode: "open" }).innerHTML = "<p>Component text</p>"; })
  }, async (page) => {
    const sizes = () => page.evaluate(() => ["div", ".em", "b", "#state", "h3"].map((selector) => __size(selector)).concat(__size("p", document.querySelector("#host").shadowRoot)));
    const near = (actual, expected) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 0.05, `${actual} instead of ${expected}`));
    near(await sizes(), [24, 36, 54, 24, 28.08, 12]);
    await page.evaluate(() => {
      document.querySelector("#state").dataset.state = "big";
      document.querySelector("#host").style.fontSize = "20px";
      document.querySelector("section i").className = "flag";
    });
    await page.waitForFunction(() => __size("#state") === 36);
    near((await sizes()).filter((_, index) => index !== 4), [24, 36, 54, 36, 24]);
    await page.evaluate(() => document.querySelector("section").append(document.createElement("hr")));
    await page.waitForFunction(() => __size("h3") === 48);
  }));

test("repair is only downloaded where it is turned on, and stays idle on an idle page", async () => {
  const requests = [];
  const page = await openPage(browser, `<!doctype html><style>body{font:16px/20px Arial}#clip{width:120px;height:20px;overflow:hidden}</style>
    <div id="clip">Words that need several lines</div>${"<p>Text</p>".repeat(50)}`, { settings: { textScale: 120 } });
  try {
    page.on("request", (request) => { if (request.url().endsWith(".js")) requests.push(new URL(request.url()).pathname); });
    assert.equal(await page.evaluate(() => typeof globalThis.LexendRepair), "undefined");
    await page.evaluate(() => __update({ layoutRepair: true }));
    await settled(page);
    assert.deepEqual(requests, ["/src/adaptive-controls.js", "/src/adaptive-layout.js", "/src/repair.js"]);
    assert.ok(await page.evaluate(() => document.querySelector("#clip").clientHeight) > 20);
    // The last fonts can still announce themselves.
    await page.waitForTimeout(400);
    await settled(page);
    const revision = await page.evaluate(() => __state().refreshRevision);
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => __state().refreshRevision), revision);
    await page.evaluate(() => __update({ layoutRepair: false }));
    assert.equal(await page.evaluate(() => document.querySelector("#clip").clientHeight), 20);
    assert.equal(await page.locator("#clip").getAttribute("style"), null);
  } finally { await page.close(); }
});

test("a streaming document is converted while it loads", async () => {
  // Scripts run at document_start, as in the browser, against a slow response.
  const { createServer } = await import("node:http");
  let finish;
  const server = createServer(async (request, response) => {
    if (request.url !== "/") { response.writeHead(200, { "content-type": "font/woff2" }); response.end(await readFile(`.${request.url}`)); return; }
    response.writeHead(200, { "content-type": "text/html" });
    response.write(`<!doctype html><style>body{font:16px Arial}p.own{font-family:Georgia}</style><p id="early">Early</p><p class="own" id="own">Own</p><p id="inline" style="font-family:Menlo,monospace">Inline</p><x-part><template shadowrootmode="open"><button>a</button>${" ".repeat(2000)}`);
    finish = () => response.end('<b>b</b></template></x-part><p class="own" id="late">Late</p>');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const page = await browser.newPage();
  try {
    await page.addInitScript(() => {
      globalThis.chrome = { runtime: { getURL: (path) => `/${path}`, sendMessage: async () => {}, onMessage: { addListener() {} } },
        storage: { sync: { get: async () => ({ enabled: true, scope: "all" }) }, onChanged: { addListener() {} } } };
    });
    for (const name of ["settings", "protection", "font", "rules", "content"]) await page.addInitScript({ path: `src/${name}.js` });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "commit" });
    await page.waitForFunction(() => document.readyState === "loading" && ["#early", "#own"].every((selector) => {
      const element = document.querySelector(selector);
      return element && /^"Lexend/.test(getComputedStyle(element).fontFamily);
    }), null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelector("x-part").shadowRoot.querySelector("style"));
    // Scripts take the first stylesheet for the page's own.
    assert.equal(await page.evaluate(() => document.styleSheets[0].cssRules[0].selectorText), "body");
    finish();
    await page.waitForFunction(() => document.querySelector("#late") && /^"Lexend.*Georgia/.test(getComputedStyle(document.querySelector("#late")).fontFamily));
    assert.deepEqual(await page.evaluate(() => [...document.querySelector("x-part").shadowRoot.children].map((element) => element.localName)), ["style", "button", "b"]);
    // Some frameworks build the whole document anew while it still loads.
    await page.reload({ waitUntil: "commit" });
    await page.waitForFunction(() => document.querySelector("#inline[data-lexend]"), null, { timeout: 15000 });
    await page.evaluate(() => {
      const fresh = document.documentElement.cloneNode(true);
      for (const style of fresh.querySelectorAll("[id^=lexend-the-web]")) style.remove();
      fresh.querySelector("#inline").removeAttribute("style");
      document.documentElement.replaceWith(fresh);
    });
    const converted = (state) => page.waitForFunction((state) => document.readyState === state && /^"Lexend.*Georgia/.test(getComputedStyle(document.querySelector("#own")).fontFamily), state, { timeout: 15000 });
    await converted("loading");
    finish();
    await converted("complete");
    await page.waitForFunction(() => /^"Lexend.*Arial/.test(getComputedStyle(document.querySelector("#inline")).fontFamily));
  } finally { await page.close(); server.close(); }
});

test("components that are moved or put back stay converted, once", async () => {
  for (const textScale of [100, 110]) {
    const page = await openPage(browser, '<!doctype html><style>body{font:20px Arial}</style><div id="host"></div><main></main>', { settings: { textScale }, before: (page) => page.evaluate(() => {
      const root = document.querySelector("#host").attachShadow({ mode: "open" });
      root.innerHTML = '<style>p{font:20px Georgia}</style><p>Shadow text</p><slot></slot>';
      document.querySelector("#host").innerHTML = '<p>Slotted text</p>';
    }) });
    try {
      const read = () => page.evaluate(() => ["#host p", "#host"].map((selector) => {
        const element = document.querySelector(selector), text = element.shadowRoot?.querySelector("p") ?? element, css = getComputedStyle(text);
        return [/^"Lexend/.test(css.fontFamily), Math.round(parseFloat(css.fontSize) * 10) / 10];
      }));
      const expected = [[true, textScale / 5], [true, textScale / 5]];
      assert.deepEqual(await read(), expected);
      await page.evaluate(() => { document.querySelector("main").append(document.querySelector("#host")); });
      await settled(page);
      assert.deepEqual(await read(), expected, "moved in one step");
      await page.evaluate(() => { globalThis.kept = document.querySelector("#host"); kept.remove(); });
      await page.waitForTimeout(100);
      await page.evaluate(() => { document.body.append(kept); });
      await settled(page);
      assert.deepEqual(await read(), expected, "put back later");
    } finally { await page.close(); }
  }
});

test("text that goes blank gives its size back until it returns", async () => {
  const page = await openPage(browser, '<!doctype html><style>body{font:20px Arial}</style><p>Text</p>', { settings: { textScale: 110 } });
  try {
    const size = () => page.evaluate(() => __size("p"));
    assert.equal(await size(), 22);
    for (const [text, expected] of [[" ", 20], ["Restored", 22]]) {
      await page.evaluate((text) => { document.querySelector("p").firstChild.data = text; }, text);
      await settled(page);
      assert.equal(await size(), expected);
    }
    await page.evaluate(() => { const span = document.createElement("span"); span.textContent = "Child"; document.querySelector("p").replaceChildren(span); });
    await settled(page);
    assert.deepEqual(await page.evaluate(() => [__size("p"), __size("span")]), [20, 22]);
  } finally { await page.close(); }
});

test("resizing text leaves spacing alone, and body text is resized whenever it arrives", async () => {
  const page = await openPage(browser, '<!doctype html><style>body{font:20px Arial}div{padding:1em}</style><div><p>Text</p></div><pre>code</pre>', { settings: { textScale: 120 } });
  try {
    const read = () => page.evaluate(() => [__size("body"), __size("p"), __size("pre"), getComputedStyle(document.querySelector("div")).paddingTop]);
    const before = await read();
    assert.deepEqual([before[0], before[1], before[3]], [20, 24, "20px"]);
    await page.evaluate(() => document.body.append("Loose text"));
    await page.waitForFunction(() => __size("body") === 24);
    await settled(page);
    assert.deepEqual((await read()).slice(0, 3), [24, 24, before[2]]);
  } finally { await page.close(); }
});

// The page's own geometry is measured branch by branch, in place. It must be
// the geometry the page has without the extension.
test("repair measures branches exactly as the page draws them without Lexend", async () => {
  const html = `<!doctype html><style>body{font:18px/1.4 Georgia;margin:0}.card{width:260px;padding:8px;border:1px solid}
    .who{font-family:Courier New}.grid{display:grid;grid-template-columns:1fr 1fr}h2{font-family:Arial;font-size:1.5em}button{font-size:1.1em}</style>
    <header><a href="#">Home page</a> <button>Sign in here</button></header>
    <main>${Array.from({ length: 60 }, (_, i) => `<section class="${i % 3 ? "card" : "grid"}"><h2>Heading number ${i}</h2><p>Reading text that wraps <em>across</em> several lines of the card</p>
    <span class="who">Author ${i}</span><code>code()</code></section>`).join("")}</main><div id="host"></div>`;
  const attach = (page) => page.evaluate(() => {
    document.querySelector("#host").attachShadow({ mode: "open" }).innerHTML = "<style>p{font:20px Verdana}</style><p>Shadow text in a component</p><p style='font-family:Tahoma'>Another font</p>";
    document.querySelector("header").after(document.querySelector("#host"));
  });
  const measure = () => {
    const roots = [document.querySelector("#host").shadowRoot, document.body];
    return roots.flatMap((root) => [...root.querySelectorAll("p,em,h2,a,button,span,code")]).slice(0, 16).map((element) => {
      const range = document.createRange(); range.selectNodeContents(element);
      const css = getComputedStyle(element), box = element.getBoundingClientRect(), text = range.getBoundingClientRect();
      return [element.localName, css.fontSize, css.lineHeight, css.letterSpacing, ...[box.width, box.height, text.width, text.height].map((n) => Math.round(n * 10) / 10)].join(" ");
    });
  };
  const plain = await openPage(browser, html, { settings: { enabled: false }, before: attach });
  const expected = await plain.evaluate(measure);
  await plain.close();
  for (const settings of [{}, { textScale: 125, letterSpacing: 0.05, lineHeight: 1.8 }, { scope: "body", textScale: 110 }]) {
    const page = await openPage(browser, html, { settings: { layoutRepair: true, ...settings }, eager: true, before: attach, beforeContent: (page) => page.evaluate((measure) => {
      const create = LexendLayout.create;
      globalThis.LexendLayout = { create: ({ withStylesDisabled }) => create({ withStylesDisabled: (callback, region) => withStylesDisabled(() => {
        globalThis.__native ??= new Function(`return (${measure})()`)();
        callback();
      }, region) }) };
    }, measure.toString()) });
    try {
      assert.deepEqual(await page.evaluate(() => __native), expected, JSON.stringify(settings));
      assert.equal(await page.evaluate(() => document.querySelectorAll("[data-lexend-native]").length), 0);
    } finally { await page.close(); }
  }
});

test("repair leaves settled sections alone and follows the reader", async () => {
  const page = await openPage(browser, `<!doctype html><style>body{font:16px/20px Arial;margin:0}.clip{width:120px;height:20px;overflow:hidden}section{height:300px}#panel{height:400px;overflow:auto}</style>
    ${Array.from({ length: 30 }, (_, i) => `<section id="s${i}"><div class="clip">Words that need several lines</div></section>`).join("")}`, { settings: { layoutRepair: true, textScale: 120 }, viewport: { width: 800, height: 600 }, eager: true,
    beforeContent: (page) => page.evaluate(() => {
      const create = LexendLayout.create;
      globalThis.__measured = [];
      globalThis.LexendLayout = { create: (options) => {
        const layout = create(options);
        return { ...layout, capture: (roots, options) => { __measured.push([...options.region.branches].map((branch) => branch.id)); return layout.capture(roots, options); } };
      } };
    }) });
  const passes = async (change) => {
    await page.evaluate(() => { __measured.length = 0; });
    await change();
    await page.waitForTimeout(700);
    await settled(page);
    return page.evaluate(() => __measured);
  };
  const height = (id) => page.evaluate((id) => document.querySelector(`#${id} .clip`).clientHeight, id);
  try {
    assert.ok(await height("s0") > 20);
    assert.equal(await height("s29"), 20, "far text waits until it can be seen");
    assert.deepEqual(await passes(() => page.evaluate(() => { document.querySelector("#s1 .clip").append(" and even more of them"); })), [["s1"]], "only the changed section is measured");
    assert.deepEqual(await passes(() => page.evaluate(() => { document.querySelector("#s29 .clip").append(" and more"); })), [], "changes out of reach cost no measurement");
    assert.deepEqual(await passes(() => page.evaluate(() => { document.body.style.background = "black"; })), [], "colours cost no measurement");
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#s0 .clip")).color), "rgb(255, 255, 255)", "but contrast is still corrected");
    await page.evaluate(() => document.body.removeAttribute("style"));
    await page.waitForFunction(() => document.querySelector("#s0 .clip").style.color === "", null, { timeout: 3000 });
    assert.ok(await height("s0") > 20);
    const scrolled = await passes(() => page.evaluate(() => scrollTo(0, 3000)));
    assert.ok(scrolled.length > 0 && !scrolled.flat().includes("s0"));
    assert.ok(await height("s10") > 20);
    assert.ok(await height("s0") > 20, "repairs stay in place behind the reader");
    const back = (await passes(() => page.evaluate(() => scrollTo(0, 0)))).flat();
    assert.ok(!["s0", "s1", "s2"].some((id) => back.includes(id)), `going back measures nothing twice: ${back}`);
    // Repairs that stay behind must not be mistaken for the page's own styles.
    await page.evaluate(() => scrollTo(0, 3000));
    await page.waitForTimeout(600);
    await page.evaluate(() => __update({ textScale: 100 }));
    await settled(page);
    await page.evaluate(() => __update({ layoutRepair: false }));
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll("[style],[data-lexend-layout-repair]")].map((element) => element.outerHTML.slice(0, 120))), [], "turning repair off restores every section");
  } finally { await page.close(); }
});

// Hidden text keeps its place, so nothing but its visibility gives it away.
test("text that becomes visible where it already was is repaired", async () => {
  for (const [hide, open] of [["visibility:hidden"], ["visibility:hidden", true], ["opacity:0"], ["content-visibility:hidden"]]) {
    const page = await openPage(browser, `<!doctype html><style>body{font:16px/20px Arial}.clip{width:120px;height:20px;overflow:hidden}.closed:not([open]){${hide}}</style>
      <section><p>Text that is always there</p><div class="closed"><div class="clip">Words that need several lines</div></div></section>`, { settings: { layoutRepair: true, textScale: 120 } });
    try {
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => document.querySelector(".clip").clientHeight), 20, `${hide}: hidden text is left alone`);
      await page.evaluate((open) => { const box = document.querySelector(".closed"); if (open) box.setAttribute("open", ""); else box.classList.remove("closed"); }, open);
      await page.waitForFunction(() => document.querySelector(".clip").clientHeight >= 40, null, { timeout: 4000 }).catch(() => assert.fail(`${hide}: never repaired`));
    } finally { await page.close(); }
  }
});

// A prompt has no text node, and changing it moves nothing. It is noticed as
// soon as anything else on the page changes.
test("a field is widened for a prompt that changes later", async () => {
  const page = await openPage(browser, `<!doctype html><style>body{font:16px/20px Arial}input{font:inherit;width:150px;box-sizing:border-box}</style>
    <section><p id="status">Ready</p></section><section style="width:600px"><input placeholder="Find"></section><div style="height:3000px"></div>`, { settings: { layoutRepair: true, textScale: 120 } });
  try {
    await page.waitForTimeout(500);
    const width = () => page.evaluate(() => document.querySelector("input").offsetWidth);
    assert.equal(await width(), 150);
    await page.evaluate(() => { document.querySelector("input").placeholder = "Search all the books"; document.querySelector("#status").textContent = "Loaded"; });
    await page.waitForFunction(() => document.querySelector("input").offsetWidth > 155, null, { timeout: 4000 }).catch(async () => assert.fail(`still ${await width()}px wide`));
  } finally { await page.close(); }
});

// A site moves these strips by whole rows, so a taller row shows a wrong digit.
test("rolling counters show the right digits behind a closed window", async () => {
  const strip = (rows) => `<b class="strip" style="margin-top:-${rows * 20}px"><div>&nbsp;</div>${[..."1234567890123456789"].map((digit) => `<div>${digit}</div>`).join("")}<div>&nbsp;</div></b>`;
  const html = `<!doctype html><style>body{font:14px/20px Arial;margin:0}.row,.host,.host span{display:flex}.host{overflow:hidden;height:20px;line-height:20px}.strip{display:block;font-weight:400}.clip{overflow:hidden}</style>
    <p>Some reading text</p><div class="row">Now <span class="host"><span>${strip(10)}<b class="strip" style="margin-top:-20px"><div>&nbsp;</div><div>.</div><div>&nbsp;</div></b>${strip(4)}</span></span> watching</div>
    <button style="display:flex;align-items:center;height:24px;font:12px/18px Arial"><i>*</i><div class="clip"><span class="host" id="unit" style="height:16px;line-height:16px;font-size:14px"><span><b class="strip" style="margin-top:-160px"><div>&nbsp;</div>${[..."1234567890123456789"].map((digit) => `<div>${digit}</div>`).join("")}<div>&nbsp;</div></b><b class="strip" style="margin-top:-16px"><div>&nbsp;</div><div>&nbsp;XP</div><div>&nbsp;</div></b></span></span></div></button>
    <div class="clip"><span id="letter">T</span><span>2</span><span>0</span><span>2</span><span>6</span><span>1</span></div><ul class="clip"><li id="item">1</li><li>12</li><li>3</li><li>4</li><li>5</li><li>6</li></ul>`;
  for (const settings of [{ lineHeight: 1.5 }, { textScale: 120, letterSpacing: 0.05 }]) for (const layoutRepair of [false, true]) {
    const page = await openPage(browser, html, { settings: { ...settings, layoutRepair } });
    try {
      await page.waitForTimeout(400);
      const state = (selector = ".host", height = 20) => page.evaluate(([selector, height]) => {
        const host = document.querySelector(selector), box = host.getBoundingClientRect();
        return { height: box.height, shown: [...host.querySelectorAll(".strip")].map((strip) => [...strip.children].filter((row) => {
          const { top, bottom } = row.getBoundingClientRect();
          return Math.min(bottom, box.top + height) - Math.max(top, box.top) > 1;
        }).map((row) => row.textContent.trim()).join("/")).join("") };
      }, [selector, height]);
      assert.deepEqual(await state("#unit", 16), { height: 16, shown: "0XP" }, `unit ${JSON.stringify({ ...settings, layoutRepair })}`);
      assert.deepEqual(await state(), { height: 20, shown: "0.4" }, JSON.stringify({ ...settings, layoutRepair }));
      assert.match(await page.evaluate(() => __family(".strip div:nth-child(3)")), /^"Lexend/);
      await page.evaluate(() => { document.querySelector(".strip").style.marginTop = "-140px"; });
      await page.waitForTimeout(400);
      assert.deepEqual(await state(), { height: 20, shown: "7.4" }, "the counter keeps rolling");
      // Split headings and short lists are ordinary text.
      if (settings.textScale) assert.deepEqual(await page.evaluate(() => ["#letter", "#item"].map((selector) => Math.round(__size(selector) * 10) / 10)), [16.8, 16.8]);
    } finally { await page.close(); }
  }
});

// A low box that already hides much of its content does so by design: a pill
// that slides between a name and its statistics, for example.
test("labels that end in an ellipsis stay on their line in a button", async () => {
  const names = ["Kim", "@example-name", "@example-names", "@example-names-long"];
  const page = await openPage(browser, `<!doctype html><style>body{font:14px/18px Arial;margin:0}.pill{display:inline-block;overflow:hidden;white-space:nowrap;padding:4px;border-radius:999px}.content{display:flex;align-items:center;height:24px}
    .name{max-width:96px;overflow:hidden;text-overflow:ellipsis}</style><p>Some reading text</p>
    ${names.map((name) => `<div class="pill" role="button" tabindex="0"><div class="content"><div class="name"><span>${name}</span></div></div></div>`).join("")}`, { settings: { layoutRepair: true, lineHeight: 1.5, letterSpacing: 0.04 } });
  try {
    await page.waitForTimeout(400);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".pill")].map((pill) => [pill.offsetHeight, pill.querySelector(".name").scrollWidth > 96])), names.map((name) => [32, name !== "Kim"]));
    assert.match(await page.evaluate(() => __family(".name span")), /^"Lexend/);
  } finally { await page.close(); }
});

test("text the site already cuts to one line keeps that line", async () => {
  const page = await openPage(browser, `<!doctype html><style>body{font:14px/20px Arial;margin:0}.card{display:flex;width:200px;padding:8px;background:#c00;color:#fff}.name{width:64px;overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1}
    .two{width:120px;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}</style><p>Some reading text</p>
    <div class="card"><span class="name">@example-names</span><b>100</b></div><div class="card"><span class="name"><span>@example-names</span></span><b>100</b></div><div class="two">Words that need several lines in a narrow column</div>`, { settings: { layoutRepair: true, lineHeight: 1.5, letterSpacing: 0.04 } });
  try {
    await page.waitForTimeout(400);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".name")].map((name) => [name.clientHeight, getComputedStyle(name).webkitLineClamp])), [[21, "1"], [21, "1"]]);
    assert.match(await page.evaluate(() => __family(".name")), /^"Lexend/);
    assert.ok(await page.evaluate(() => document.querySelector(".two").clientHeight) > 42, "longer clamped text is still opened");
  } finally { await page.close(); }
});

test("slots that hide part of their content stay closed", async () => {
  const pill = (name) => `<div class="item" role="button" tabindex="0"><div class="pill"><div class="content"><i class="photo"></i><div class="slides"><div class="name"><span>${name}</span></div><div class="stats"><span>12</span><span>34</span></div></div></div></div></div>`;
  const page = await openPage(browser, `<!doctype html><style>body{font:14px/18px Arial;margin:0}.bar{display:flex;overflow:hidden;height:32px;padding:4px 0;white-space:nowrap;width:400px}
    .item{display:inline-block;overflow:hidden;margin-right:8px}.pill{height:24px;padding:4px;border-radius:999px;background:#c00;color:#fff}.content{display:flex;align-items:center;height:24px}
    .photo{width:24px;height:24px;flex:none}.slides{overflow:hidden;padding-top:14px}.name{line-height:20px;margin:14px 8px 0;min-width:87px;max-width:100px;overflow:hidden;text-overflow:ellipsis}.stats{display:flex;margin-top:14px}
    .label{width:120px;height:20px;overflow:hidden}</style><p>Some reading text</p><div class="bar">${pill("@example-names")}${pill("Kim")}</div><div class="label">Words that need several lines</div>`, { settings: { layoutRepair: true, lineHeight: 1.5, letterSpacing: 0.04 } });
  try {
    await page.waitForTimeout(400);
    const sizes = () => page.evaluate(() => ["#none", ".bar", ".item", ".pill"].slice(1).map((selector) => document.querySelector(selector).getBoundingClientRect().height));
    assert.deepEqual(await sizes(), [40, 32, 32]);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".name span")).whiteSpace), "nowrap", "the site's own ellipsis shortens the name");
    assert.match(await page.evaluate(() => __family(".name span")), /^"Lexend/);
    assert.ok(await page.evaluate(() => document.querySelector(".label").clientHeight) > 40, "an ordinary clipped label is still repaired");
    await page.evaluate(() => { document.querySelector(".item:last-child .name span").textContent = "@a-much-longer-name"; });
    await page.waitForTimeout(500);
    assert.deepEqual(await sizes(), [40, 32, 32]);
  } finally { await page.close(); }
});

// A busy computer can stretch one pass to seconds. Resting in proportion to
// that would leave later text clipped for far longer than the holdup itself.
test("a pass that was held up does not put off the next one for long", async () => {
  const page = await openPage(browser, `<!doctype html><style>body{font:16px/20px Arial}.clip{width:120px;height:20px;overflow:hidden}</style>
    <section><div class="clip">Words that need several lines</div></section>`, { settings: { layoutRepair: true, textScale: 120 }, eager: true,
    beforeContent: (page) => page.evaluate(() => {
      const create = LexendLayout.create;
      globalThis.LexendLayout = { create: (options) => {
        const layout = create(options);
        return { ...layout, capture: (...args) => {
          if (globalThis.__hold) { __hold = false; for (const end = performance.now() + 1500; performance.now() < end;); }
          return layout.capture(...args);
        } };
      } };
    }) });
  try {
    await page.evaluate(() => { globalThis.__hold = true; document.querySelector(".clip").append(" and more of them"); });
    await page.waitForFunction(() => !__hold);
    const waited = await page.evaluate(async () => {
      const late = document.querySelector("section").cloneNode(), started = performance.now();
      late.innerHTML = '<div class="clip">Late words that need several lines too</div>';
      document.body.append(late);
      while (late.clientHeight < 40 && performance.now() - started < 8000) await new Promise((resolve) => setTimeout(resolve, 20));
      return performance.now() - started;
    });
    assert.ok(waited < 4500, `the next repair came after ${Math.round(waited)} ms`);
  } finally { await page.close(); }
});

test("text scrolled into view inside a panel is repaired", async () => {
  const page = await openPage(browser, `<!doctype html><style>body{font:16px/20px Arial;margin:0}.clip{width:120px;height:20px;overflow:hidden;margin-bottom:200px}#panel{height:500px;overflow:auto}</style>
    <div id="panel">${Array.from({ length: 40 }, (_, i) => `<div class="clip" id="c${i}">Words that <b>need</b> <i>several</i> lines</div>`).join("")}</div>`, { settings: { layoutRepair: true, textScale: 120 }, viewport: { width: 800, height: 600 } });
  try {
    assert.equal(await page.evaluate(() => document.querySelector("#c30").clientHeight), 20);
    await page.evaluate(() => document.querySelector("#c30").scrollIntoView());
    await page.waitForFunction(() => document.querySelector("#c30").clientHeight > 20, null, { timeout: 5000 });
  } finally { await page.close(); }
});
