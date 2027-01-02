import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium } from "playwright";
import { openPage, settled } from "./helpers/page.mjs";

// Pages whose font rules are converted, so that the browser does the rest.
let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });
// Counts every time the page's changes reach the content script.
const counting = (source) => {
  const receive = "const receive = (records) => {";
  assert.equal(source.split(receive).length, 2);
  return source.replace(receive, `${receive} globalThis.__received = (globalThis.__received ?? 0) + records.length;`);
};
const using = async (html, options, check) => {
  const page = await openPage(browser, html, { transform: counting, engine: "rules", ...options });
  try { await check(page); } finally { await page.close(); }
};
const LEXEND = /^"Lexend for the Web"/;
const fonts = (page, ...selectors) => page.evaluate((selectors) => selectors.map((selector) => __family(selector)), selectors);
const lexend = async (page, ...selectors) => { for (const [index, family] of (await fonts(page, ...selectors)).entries()) assert.match(family, LEXEND, selectors[index]); };
const own = async (page, expected) => { for (const [selector, family] of Object.entries(expected)) assert.equal((await fonts(page, selector))[0], family, selector); };

test("streaming, themes, states and layout changes never reach a script", () => using(
  `<!doctype html><style>body{font:16px Arial}.dark{color:#eee}.dark p{font-family:Georgia}@media (max-width:600px){p{font-family:Verdana}}</style>
   <main>${"<p>Existing text</p>".repeat(50)}</main><button aria-expanded="false">Go</button>`, {}, async (page) => {
    await page.evaluate(async () => {
      const text = document.querySelector("p").firstChild;
      for (let i = 0; i < 20; i++) text.data += "word ";
      document.body.className = "dark";
      document.querySelector("button").setAttribute("aria-expanded", "true");
      document.querySelector("button").focus();
      await new Promise(requestAnimationFrame);
    });
    assert.match((await fonts(page, "p"))[0], /^"Lexend for the Web", Georgia/, "the browser applied the theme's font to converted text");
    await page.setViewportSize({ width: 500, height: 800 });
    assert.equal(await page.evaluate(() => globalThis.__received ?? 0), 0);
    assert.equal(await page.evaluate(() => document.querySelectorAll("[data-lexend],[style]").length), 0);
  }));

test("new elements are right as soon as they exist", () => using(
  "<!doctype html><style>body{font:16px Arial}.serif{font-family:Georgia,serif}.i{font-family:'Site Icons'}</style><main></main>", {}, async (page) => {
    const families = await page.evaluate(() => {
      document.querySelector("main").innerHTML = '<p>Plain</p><p class="serif">Serif</p><code>code</code><i class="i">home</i><input>';
      return ["p", ".serif", "code", ".i", "input"].map((selector) => __family(selector));
    });
    for (const index of [0, 1, 4]) assert.match(families[index], LEXEND);
    assert.equal(families[2], "monospace");
    assert.match(families[3], /^"Site Icons"/);
  }));

test("rules that scripts add are converted, wherever they add them", () => using(
  `<!doctype html><style id="main">body{font:16px Arial}@media all{#b{color:red}}</style>
   ${["a", "b", "c", "d", "e", "f"].map((id) => `<p id="${id}">Text</p>`).join("")}`, {}, async (page) => {
    await page.evaluate(async () => {
      const sheet = document.querySelector("#main").sheet;
      sheet.insertRule("#a{font-family:Georgia}", sheet.cssRules.length);
      [...sheet.cssRules].find((rule) => rule.media).insertRule("#b{font-family:Georgia}", 0);
      const adopted = new CSSStyleSheet();
      adopted.replaceSync("#c{font-family:Georgia}");
      document.adoptedStyleSheets = [adopted];
      const later = new CSSStyleSheet();
      document.adoptedStyleSheets = [adopted, later];
      later.replaceSync("#d{font-family:Georgia}");
      const style = document.createElement("style");
      style.textContent = "#e{font-family:Georgia}";
      document.head.append(style);
      await new Promise((resolve) => setTimeout(resolve));
      style.append("#f{font-family:Georgia}");
      await new Promise((resolve) => setTimeout(resolve));
    });
    for (const id of ["a", "b", "c", "d", "e", "f"]) assert.match((await fonts(page, `#${id}`))[0], /^"Lexend for the Web", Georgia/, id);
  }));

test("variables, keywords and mixed lists keep their meaning", () => using(
  `<!doctype html><style>
     :root{--text:Georgia;--code:"Fira Code",monospace;--alias:var(--code);--swap:Verdana}
     body{font-family:var(--text)}.code{font-family:var(--code)}.alias{font-family:var(--alias)}.fallback{font-family:var(--missing,Verdana)}
     .swap{font-family:var(--swap)}.terminal{--swap:monospace}
     .inherit{font-family:inherit}.unset{all:unset}.initial{font-family:initial}.revert{font-family:revert}
     h2{font-family:Times}h2 .inherit,h2 button{font-family:inherit}
   </style>
   <p id="text">Text</p><p class="code">Code</p><p class="alias">Code</p><p class="fallback">Text</p><p class="swap">Text</p>
   <div class="terminal"><p class="swap" id="terminal">Code</p></div>
   <p class="inherit">Text</p><p class="unset">Text</p><p class="initial">Text</p><p class="revert">Text</p><button class="revert" id="control">Go</button>
   <h2>Title <span class="inherit">part</span><button id="inside">Go</button></h2>`, { settings: { scope: "body" } }, async (page) => {
    await lexend(page, "#text", ".fallback", ".swap", ".inherit", ".unset", ".initial", ".revert", "#control");
    const code = await page.evaluate(() => [...document.querySelectorAll(".code,.alias,#terminal")].map((element) => getComputedStyle(element).fontFamily));
    for (const family of code) assert.doesNotMatch(family, /Lexend for the Web/);
    await own(page, { h2: "Times", "h2 .inherit": "Times", "#inside": "Times" });
  }));

test("inline fonts are converted without touching the page's own declaration", () => using(
  `<!doctype html><style>body{font:16px Arial}</style><p id="a" style="font-family:Georgia">A</p><p id="b" style="font-family:monospace">B</p>
   <p id="c" style="font-family:Georgia!important">C</p><font face="Verdana" id="d">D</font><p id="e">E</p>`, {}, async (page) => {
    await lexend(page, "#a", "#c", "#d");
    await own(page, { "#b": "monospace" });
    assert.equal(await page.locator("#a").getAttribute("style"), "font-family:Georgia");
    await page.evaluate(async () => { document.querySelector("#e").style.fontFamily = "Georgia"; document.querySelector("#a").style.fontFamily = ""; await Promise.resolve(); });
    assert.match((await fonts(page, "#e"))[0], /^"Lexend for the Web", Georgia/);
    assert.match((await fonts(page, "#a"))[0], /^"Lexend for the Web", Arial/);
    await page.evaluate(() => __update({ enabled: false }));
    await own(page, { "#a": "Arial", "#c": "Georgia", "#d": "Verdana", "#e": "Georgia" });
    assert.equal(await page.evaluate(() => document.querySelectorAll("[data-lexend],[data-lexend-native]").length), 0);
  }));

// Each page shows one way in which a rule's meaning can get lost.
test("resets, fallbacks and rewritten variables end in the right font", async () => {
  const text = '<p id="t">Text</p>', yes = [
    ["html,body,div,p{font:inherit}", text], ["*{font-family:inherit}", text], ["p{font-family/**/:Verdana}", text],
    [":root{--face:Georgia}p{font-family:var(--face,monospace)}", text],
    [":root{--face:Georgia;--alias:var(--face)}.x{--face:monospace}p{font-family:var(--alias)}", text],
    [":root{--face:monospace}p{font-family:var(--face)}", '<p id="t" style="--face:Georgia">Text</p>'],
    [":root{--face:Arial;--code:monospace}p{font-family:var(--face,var(--code))}", text], ["i{color:red}", '<p id="t" style="all:initial">Text</p>'],
    [".x:bogus{color:red} p.y{font-family:Georgia} @layer a", '<p id="t" class="y">Text</p>'],
    ["@keyframes k{from,to{font-family:Georgia}}p{animation:k 9s infinite}", text],
    [".a{background:url(\"data:image/svg+xml,<svg fill='rgb(0,0,0)'/>\");font-family:Georgia;--label:\"hi\"}", '<p id="t" class="a">Text</p>'],
    [".card{.a{color:red}margin:0;.b{font-family:Georgia}@bogus{color:blue}}", '<div class="card"><p id="t" class="b">Text</p></div>']
  ], no = [
    ["@layer a,b;@layer a{p{font-family:monospace}}@layer b{p{font-family:revert-layer}}", text],
    ["p{font-family:var(--face)}", '<p id="t" style="--face:monospace">Text</p>'],
    [":root{--face:monospace}", '<p id="t" style="font-family:var(--face)">Text</p>'],
    [".a{font-family:monospace!important}", '<p id="t" class="a" style="font-family:Georgia">Text</p>'],
    ["@media print{:root{--face:Georgia}}p{font-family:var(--face,monospace)}", text],
    [":root{--face:Arial}p{--face:initial;font-family:var(--face,monospace)}", text],
    [":root{--f:monospace}.child{--f:inherit}p{font-family:var(--f)}", '<div class="child"><p id="t">Text</p></div>'],
    ["body{font-family:Georgia}code{font-family:revert}code span{font-family:inherit}", '<code><span id="t">Text</span></code>'],
    [":root{--face:monospace}", '<p id="t" style="font-family:var(--face)!important">Text</p>'],
    ["body{font-family:Georgia}", '<textarea id="t" style="font-family:revert">Text</textarea>'],
    ["@layer a{p{font-family:monospace}}", '<p id="t" style="font-family:revert-layer">Text</p>']
  ];
  for (const [converted, cases] of [[true, yes], [false, no]]) {
    for (const [css, body] of cases) {
      const page = await openPage(browser, `<!doctype html><style>${css}</style>${body}`);
      try { assert.equal(LEXEND.test((await fonts(page, "#t"))[0]), converted, css); } finally { await page.close(); }
    }
  }
});

test("fonts that scripts change through rules and lists of sheets are followed", () => using(
  '<!doctype html><style>.m{font-family:monospace}:root{--type:Georgia}p{font-family:var(--type)}</style><p id="a" class="m">A</p><p id="b">B</p><p id="c">C</p><b id="d">D</b>', {}, async (page) => {
    await own(page, { "#a": "monospace" });
    await page.evaluate(async () => {
      const sheet = [...document.styleSheets].find((sheet) => !sheet.ownerNode.id);
      [...sheet.cssRules].find((rule) => rule.selectorText === ".m").style.fontFamily = "Tahoma";
      sheet.insertRule("#b{--type:monospace}", sheet.cssRules.length);
      const adopted = new CSSStyleSheet();
      adopted.replaceSync("#d{font-family:Verdana}");
      document.adoptedStyleSheets.push(adopted);
      // Ours can be the first sheet, where some scripts add their rules.
      document.styleSheets[0].insertRule("#c{color:rgb(255,0,0)}", 0);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await lexend(page, "#a", "#c", "#d");
    await own(page, { "#b": "monospace" });
    for (const change of [{ scope: "body" }, { enabled: false }, { enabled: true }]) {
      await page.evaluate((change) => __update(change), change);
      await settled(page);
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#c")).color), "rgb(255, 0, 0)", JSON.stringify(change));
      if (change.enabled === false) await own(page, { "#a": "Tahoma", "#b": "monospace", "#d": "Verdana" });
    }
  }));

test("inline fonts answer to the page's own rules, also when those change", () => using(
  `<!doctype html><style>body{font-family:Georgia}:root{--face:Arial}.strong{font-family:monospace!important}.terminal{--face:monospace}</style>
   <p id="a" style="font-family:Georgia">A</p><p id="b" style="font-family:var(--face)">B</p><code id="c" style="font-family:inherit">C</code>
   <div id="d" style="font-family:Georgia!important"><h2 style="font-family:inherit">D</h2></div>`, {}, async (page) => {
    await lexend(page, "#a", "#b", "#d");
    await own(page, { "#c": "Georgia" });
    await page.evaluate(async () => {
      document.querySelector("#a").className = "strong";
      document.querySelector("#b").className = "terminal";
      document.querySelector("#d").style.fontFamily = "Verdana";
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    await own(page, { "#a": "monospace", "#b": "monospace" });
    assert.match((await fonts(page, "h2"))[0], /^"Lexend for the Web", Verdana/);
    await page.evaluate(() => __update({ enabled: false }));
    assert.doesNotMatch(await page.evaluate(() => document.body.innerHTML), /lexend/i);
  }));

test("rules added while paused, and sheets and components that are put away, are not forgotten", async () => {
  const page = await openPage(browser, '<!doctype html><style>body{font-family:Georgia}</style><p id="t">Text</p><p id="k">Text</p><div id="h1"></div><div id="h2"></div>', { settings: { enabled: false }, engine: "rules" });
  try {
    await page.evaluate(async () => {
      const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
      const sheet = [...document.styleSheets].find((sheet) => !sheet.ownerNode.id);
      sheet.insertRule("#t{font-family:Tahoma}", 0);
      globalThis.__sheet = new CSSStyleSheet();
      __sheet.replaceSync("#k{font-family:inherit}");
      document.adoptedStyleSheets = [__sheet];
      for (const host of document.querySelectorAll("div")) host.attachShadow({ mode: "open" }).innerHTML = "<style>h2{font-family:Georgia}</style><h2>Title</h2>";
      await wait();
      __update({ enabled: true });
      await wait();
      document.adoptedStyleSheets = [];
      globalThis.__host = document.querySelector("#h1");
      __host.remove();
      await wait();
      __update({ scope: "body" });
      document.body.prepend(document.querySelector("#h2"));
      await wait();
    });
    assert.match((await fonts(page, "#t"))[0], /^"Lexend for the Web", Tahoma/);
    assert.equal(await page.evaluate(() => __family("h2", document.querySelector("#h2").shadowRoot)), "Georgia");
    await page.evaluate(async () => {
      document.body.append(__host);
      await new Promise((resolve) => setTimeout(resolve, 50));
      __update({ enabled: false });
      document.adoptedStyleSheets = [__sheet];
    });
    assert.equal((await fonts(page, "#k"))[0], "Georgia");
    assert.doesNotMatch(await page.evaluate(() => __sheet.cssRules[0].cssText + [__host, document.querySelector("#h2")].map((host) => host.shadowRoot.innerHTML).join()), /lexend/i);
  } finally { await page.close(); }
});

test("a page that writes itself anew is converted again", () => using("<!doctype html><style>body{font:16px Arial}</style><p>Old</p>", {}, async (page) => {
  await page.evaluate(() => { document.open(); document.write('<!doctype html><style>body{font:16px Arial}#t{font-family:Georgia}</style><p id="t">Text</p><b>Text</b>'); document.close(); });
  await page.waitForTimeout(200);
  await settled(page);
  await lexend(page, "#t", "b");
}));

test("inserting rules costs the same however many there are", () => using("<!doctype html><p>Text</p>", {}, async (page) => {
  const reads = await page.evaluate(async () => {
    const sheet = document.head.appendChild(document.createElement("style")).sheet;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const { get } = Object.getOwnPropertyDescriptor(CSSStyleRule.prototype, "style");
    let reads = 0;
    Object.defineProperty(CSSStyleRule.prototype, "style", { configurable: true, get() { reads++; return get.call(this); } });
    for (let i = 0; i < 500; i++) sheet.insertRule(i % 10 ? `.x${i}{color:red}` : `.x${i}{font-family:Arial}`, sheet.cssRules.length);
    return reads;
  });
  assert.ok(reads < 1000, `${reads} rules were read`);
}));

test("nothing is written into editors, and clones and removed elements are given back", () => using(
  `<!doctype html><main contenteditable><span style="font-family:Georgia">a</span><i style="font-family:Tahoma!important">b</i></main>
   <section><span style="font-family:Georgia">c</span></section><article><span style="font-family:Georgia!important">e</span></article><p id="t" style="font-family:Times!important">d</p>`, {}, async (page) => {
    const html = (selector) => page.evaluate((selector) => document.querySelector(selector).outerHTML, selector);
    await page.evaluate(async () => {
      document.querySelector("main").insertAdjacentHTML("beforeend", '<b style="font-family:Verdana">x</b>');
      document.querySelector("section").setAttribute("contenteditable", "");
      const text = document.querySelector("#t"), clone = text.cloneNode(true);
      clone.id = "clone";
      text.after(clone);
      document.querySelector("main").append(text.cloneNode(true));
      document.querySelector("article").className = "cm-editor";
      await new Promise((resolve) => setTimeout(resolve, 50));
      globalThis.__removed = text;
      text.remove();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    assert.doesNotMatch(await html("main") + await html("section") + await html("article"), /lexend/i);
    assert.equal((await fonts(page, "#clone"))[0].match(/Lexend for the Web/g)?.length, 1);
    await page.evaluate(() => { __update({ enabled: false }); document.body.append(__removed); });
    assert.doesNotMatch(await html("#clone") + await html("#t"), /lexend/i);
  }));

test("a page that keeps undoing our marks stays alive", () => using(
  '<!doctype html><b id="a" style="font-family:Georgia">a</b><b id="b" style="font-family:Georgia!important">b</b>', {}, async (page) => {
    const rounds = await page.evaluate(async () => {
      const a = document.querySelector("#a"), b = document.querySelector("#b"), style = "font-family: Georgia !important;";
      let rounds = 0;
      const undo = () => { if (++rounds > 500) return; a.removeAttribute("data-lexend"); if (b.getAttribute("style") !== style) b.setAttribute("style", style); };
      new MutationObserver(undo).observe(document.body, { subtree: true, attributes: true });
      undo();
      await new Promise((resolve) => setTimeout(resolve, 200));
      return rounds;
    });
    assert.ok(rounds < 200, `${rounds} rounds in 200 ms`);
  }));

test("text a site generates keeps its font beside converted elements", () => using(
  `<!doctype html><style>body{font:16px Arial}.a,.a::before{font-family:Georgia}select,::picker(select){font-family:Arial}.a::before{content:"x"}.b::before{content:"y";font-family:Verdana}details::details-content{font-family:Tahoma}</style>
   <p class="a">A</p><p class="b">B</p><details open><summary>C</summary><p class="c">C</p></details>`, {}, async (page) => {
    await lexend(page, ".a", ".b", ".c");
    assert.equal(await page.evaluate(() => __family(".a", document, "::before")), "Georgia");
    assert.equal(await page.evaluate(() => __family(".b", document, "::before")), "Verdana");
  }));

test("components are converted however their shadow trees come about", async () => {
  const shadow = "<style>p{font-family:Georgia}</style><p>Text</p>";
  await using(`<!doctype html><style>body{font:16px Arial}</style>
    <div class="host"><template shadowrootmode="open">${shadow}</template></div>
    <span class="host"><template shadowrootmode="open">${shadow}<slot></slot></template>Light</span>
    <x-known class="host"><template shadowrootmode="open">${shadow}</template></x-known><main></main>`, {}, async (page) => {
    await page.evaluate(async (shadow) => {
      const main = document.querySelector("main"), host = () => Object.assign(document.createElement("div"), { className: "host" });
      const attached = host();
      main.append(attached);
      attached.attachShadow({ mode: "open" }).innerHTML = shadow;
      const before = host();
      before.attachShadow({ mode: "open" }).innerHTML = shadow;
      main.append(before);
      const unsafe = host();
      main.append(unsafe);
      unsafe.setHTMLUnsafe(`<div class="host"><template shadowrootmode="open">${shadow}</template></div>`);
      await new Promise((resolve) => setTimeout(resolve));
      main.prepend(before);
    }, shadow);
    await page.waitForFunction(() => [...document.querySelectorAll(".host")].filter((host) => host.shadowRoot)
      .every((host) => /^"Lexend for the Web", Georgia/.test(getComputedStyle(host.shadowRoot.querySelector("p")).fontFamily)));
    assert.equal(await page.evaluate(() => [...document.querySelectorAll(".host")].filter((host) => host.shadowRoot).length), 6);
  });
});

test("pausing gives every rule back exactly", () => using(
  `<!doctype html><style>
     @import url("data:text/css,.x{font-family:Georgia}");@layer a,b;
     body{font:italic 700 16px/1.5 Arial,sans-serif}.a{font-family:Georgia!important;color:red}.b\\{c{content:"{font:"}
     @media (min-width:1px){.c{font-family:"Site Icons",Arial}@supports (display:grid){.d{&:hover{font-family:Times}color:red;font-family:Verdana}}}
     :root{--f:monospace}.e{font-family:var(--f)}.f{--f:Arial}.g{all:unset}.h{font:inherit}
   </style><p class="a">A</p>`, {}, async (page) => {
    const text = () => page.evaluate(() => [...document.styleSheets].filter((sheet) => !sheet.ownerNode.id).map((sheet) => [...sheet.cssRules].map((rule) => rule.cssText).join("\n")).join("\n"));
    const converted = await text();
    assert.match(converted, /--lexend-on/);
    await page.evaluate(() => __update({ enabled: false }));
    const restored = await text();
    assert.equal(restored, await page.evaluate(() => {
      const copy = document.createElement("style");
      copy.textContent = document.querySelector("style").textContent;
      document.head.append(copy);
      return [...copy.sheet.cssRules].map((rule) => rule.cssText).join("\n");
    }));
    await page.evaluate(() => __update({ enabled: true }));
    await settled(page);
    await lexend(page, ".a");
  }));

test("headings follow the scope without converting anything again", () => using(
  "<!doctype html><style>body{font:16px Arial}h1{font-family:Georgia}</style><h1>Title <b>part</b></h1><p>Text</p>", {}, async (page) => {
    await lexend(page, "h1", "h1 b", "p");
    await page.evaluate(() => __update({ scope: "body" }));
    await settled(page);
    await own(page, { h1: "Georgia", "h1 b": "Georgia" });
    await lexend(page, "p");
  }));

test("rules that cannot be read or converted fall back to marking elements", async () => {
  for (const css of ["p{font:var(--title)}:root{--title:700 20px Georgia}", '@import url("http://foreign.test/a.css");']) {
    await using(`<!doctype html><style>body{font:16px Arial}</style><style>${css}</style><p>Text</p><code>code</code>`, {}, async (page) => {
      if (css.startsWith("@import")) await page.waitForFunction(() => document.querySelector("[data-lexend]"));
      await settled(page);
      await lexend(page, "p");
      await own(page, { code: "monospace" });
      assert.equal(await page.evaluate(() => document.styleSheets[0].cssRules.length > 0 && [...document.styleSheets].some((sheet) => {
        try { return !sheet.ownerNode.id && [...sheet.cssRules].some((rule) => rule.cssText.includes("--lexend-on")); } catch { return false; }
      })), false, "no rule stays converted");
    });
  }
});

test("rolling counters keep their rows at the page's own height", () => using(
  `<!doctype html><style>body{font:16px Arial}.window{height:18px;overflow:hidden;display:inline-block}.strip{display:block}.strip span{display:block}</style>
   <span class="window"><span class="strip">${Array.from({ length: 10 }, (_, i) => `<span>${i}</span>`).join("")}</span></span><p>Text</p>`, {}, async (page) => {
    await own(page, { ".strip span": "Arial" });
    await lexend(page, "p");
  }));

test("the embedded font is ready without a request", async () => {
  const requests = [];
  await using("<!doctype html><style>body{font:16px Arial}</style><p>Text</p>", { before: (page) => page.on("request", (request) => requests.push(request.url())) }, async (page) => {
    assert.equal(await page.evaluate(() => document.fonts.check('16px "Lexend for the Web"', "Text")), true);
    assert.deepEqual(requests.filter((url) => url.endsWith(".woff2")), []);
  });
});

test("the embedded font draws exactly what the font file draws", async () => {
  const { embeddedFontHeader } = await import("../scripts/embed-font.mjs");
  assert.ok((await readFile("src/font.js", "utf8")).startsWith(await embeddedFontHeader()), "src/font.js was made from the current font file");
  const page = await browser.newPage();
  try {
    await page.addScriptTag({ path: "src/font.js" });
    const [embedded, file] = await page.evaluate(async (file) => {
      const text = Array.from({ length: 0x17f - 0x20 }, (_, i) => String.fromCharCode(i + 0x20)).join("");
      const bytes = (base64) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      return Promise.all([LexendFont, file].map(async (data, index) => {
        document.fonts.add(await new FontFace(`Face${index}`, bytes(data), { weight: "400 900" }).load());
        const canvas = Object.assign(document.createElement("canvas"), { width: 4000, height: 200 }), context = canvas.getContext("2d");
        [400, 550, 900].forEach((weight, row) => { context.font = `${weight} 24px Face${index}`; context.fillText(text, 0, 40 + row * 60); });
        return canvas.toDataURL();
      }));
    }, (await readFile("assets/fonts/lexend-latin-wght-normal.woff2")).toString("base64"));
    assert.equal(embedded, file);
  } finally { await page.close(); }
});

test("a font list that a variable hides is found when the rule sets one of its parts again", async () => {
  for (const css of ["body{font:16px var(--none,Arial);line-height:1.5}", ":root{--title:16px Arial}body{font:var(--title);font-weight:bold}"]) {
    await using(`<!doctype html><style>${css}</style><p>Text</p>`, {}, (page) => lexend(page, "p"));
  }
  await using(`<!doctype html><p style="font:16px var(--none,Arial);line-height:1.5">Text</p>`, {}, (page) => lexend(page, "p"));
});

test("many comments in a row take no time", () => using(
  `<!doctype html><style>body{font:16px Arial}${"/* color: red; */\n".repeat(200)}p{font-family:Georgia}</style><p>Text</p>`, {}, (page) => lexend(page, "p")));

test("a component that renders again keeps its headings, controls and editors", () => using(
  `<!doctype html><style>body{font:16px Arial}</style><div id="host"></div>`, { settings: { scope: "body" } }, async (page) => {
    const families = await page.evaluate(async () => {
      const root = document.querySelector("#host").attachShadow({ mode: "open" });
      for (let render = 0; render < 3; render++) {
        root.innerHTML = '<button>Go</button><p style="font-family:Georgia">Text</p><h2>Title</h2><div contenteditable="true">Draft</div>';
        await new Promise((done) => setTimeout(done, 50));
      }
      return ["button", "p", "h2", "div"].map((selector) => __family(selector, root));
    });
    assert.deepEqual(families.map((family) => LEXEND.test(family)), [true, true, false, false]);
  }));

test("an icon font in a variable stays first, with text and missing icons after it", () => using(
  `<!doctype html><style>:root{--icons:SiteIcons,Arial;--alias:var(--icons);--code:monospace}.i{font-family:var(--alias)}.c{font-family:var(--code)}b{font-family:inherit}.t{--icons:Georgia}</style>
   <p class="i">Text <b>inside</b></p><code></code><p class="c">Code</p><p class="i t" style="--alias:var(--icons)">Text</p>`, {}, async (page) => {
    await own(page, { ".i": 'SiteIcons, "Lexend for the Web", SiteIcons, Arial, "Lexend Nerd Symbols"', b: 'SiteIcons, "Lexend for the Web", SiteIcons, Arial, "Lexend Nerd Symbols"', ".c": "monospace", ".t": '"Lexend for the Web", Georgia, "Lexend Nerd Symbols"' });
  }));

test("a variable set inline follows the page's own priorities, and leaves nothing behind", () => using(
  `<!doctype html><style>p{font-family:var(--face)}#rule{--face:monospace!important}.low{--face:Arial!important}</style>
   <p id="rule" style="--face:Georgia">Text</p><p id="inline" class="low" style="--face:monospace!important">Text</p>
   <section id="gone" style="font-family:Georgia;--face:monospace"><p>Text</p></section>
   <i style="font-family:monospace!important">Code</i><div contenteditable="true"></div>`, {}, async (page) => {
    await own(page, { "#rule": "monospace", "#inline": "monospace", "#gone p": "monospace" });
    const editor = await page.evaluate(async () => {
      document.querySelector("#gone").style.setProperty("--face", "Arial");
      const editor = document.querySelector("[contenteditable]");
      for (const element of document.querySelectorAll("#inline,i")) editor.append(element.cloneNode(true));
      await new Promise((done) => setTimeout(done, 50));
      return editor.innerHTML;
    });
    assert.doesNotMatch(editor, /lexend/);
    await lexend(page, "#gone p");
  }));

test("a font whose variable is missing is the page's own around it", async () => {
  const georgia = "body{font-family:Georgia}", body = '<h2>Title</h2><div contenteditable="true">Draft</div><p>Text</p>';
  const check = async (css, html, expected, change, scope = "body") => using(`<!doctype html><style>${css}</style>${html}`, { settings: { scope } }, async (page) => {
    if (change) await page.evaluate(change, body);
    await page.waitForFunction((expected) => Object.entries(expected).every(([selector, family]) => __family(selector)?.startsWith(family)), expected, { timeout: 5000 });
  });
  const lexend = { p: '"Lexend for the Web"' }, kept = { ...lexend, h2: "Georgia", div: "Georgia" };
  for (const css of ["html,body{font-family:var(--site)}", ":where(html){font-family:var(--site,inherit)}"]) await check(css, "<p>Text</p>", lexend);
  for (const css of ["h2,div{font-family:var(--none)}", "h2,div{font-family:var(--none,inherit)}", ".theme{--some:Arial}h2,div{font-family:var(--some)}", "*{font-family:var(--none)}body{font-family:Georgia}"]) await check(georgia + css, body, kept);
  for (const where of ["body", "main"]) await check(`${where}{font-family:Georgia}section{font-family:var(--none)}`, `<main><section>${body}</section></main>`, kept);
  await check(`:root{--wrong:Source Sans 3,serif}html{font-family:Georgia}body{font-family:var(--wrong)}`, body, kept);
  await check(`${georgia}h2,div{font-family:var(--none)}`, "<main></main>", kept, (body) => { document.querySelector("main").innerHTML = body; });
  await check(`${georgia}h2{font-family:var(--none)}`, body, kept, () => __update({ scope: "body" }), "all");
  for (const style of ["font-family:inherit", "all:unset", "font:var(--none)"]) await check(georgia, `<div contenteditable="true" style="${style}">Draft</div><p>Text</p>`, { ...lexend, div: "Georgia" });
  await check(`${georgia}.theme{--some:Arial}h2,div{font-family:var(--some)}`, `<main class="theme">${body}</main>`, kept, () => { document.querySelector("main").className = ""; });
  await check(`${georgia}.none{font-family:var(--none)}`, body, kept, () => { document.querySelector("h2").style.fontFamily = "var(--none)"; document.querySelector("div").className = "none"; });
});

test("fonts that fallbacks, registered variables and drawings give are the page's own", () => using(
  `<!doctype html><style>@property --code{syntax:"*";inherits:true;initial-value:monospace}body{font-family:Georgia}h2{font-family:var(--none,) Arial}.code{font-family:var(--code)}
   text{font-family:var(--none)}.tick text{font-family:inherit}</style><h2>Title</h2><p class="code">code</p><svg font-family="Arial"><text>x</text><g class="tick" font-family="Verdana"><text id="tick">x</text></g></svg>`, { settings: { scope: "body" } }, async (page) => {
    await page.waitForFunction(() => __family(".code") === "monospace");
    await own(page, { h2: "Arial", text: "Arial", "#tick": "Verdana" });
  }));

test("a reverted font is the browser's own, whatever the page's layers say", () => using(
  `<!doctype html><style>@layer site{.code{font-family:Georgia}}section *{all:revert}body{font-family:Arial}</style><section><pre><b class="code">code</b></pre><p class="code">Text</p></section>`, {}, async (page) => {
    await own(page, { b: "monospace", p: '"Lexend for the Web", Arial, "Lexend Nerd Symbols"' });
  }));

test("the page's own layers come after ours, and formulas keep their fonts", () => using(
  `<!doctype html><style>@layer base{button{font-family:Georgia}}body{font-family:Arial}.sum{font-family:MJXZERO,MJXTEX}</style><button>Go</button><p class="sum">x</p>`, {}, async (page) => {
    await own(page, { button: '"Lexend for the Web", Georgia, "Lexend Nerd Symbols"', p: "MJXZERO, MJXTEX" });
  }));

test("an inline font that arrives as the page removes our stylesheet is converted", () => using(
  `<!doctype html><style>body{font-family:Arial}</style><main></main>`, {}, async (page) => {
    await page.evaluate(() => { document.querySelector("#lexend-the-web-styles").remove(); document.querySelector("main").innerHTML = '<p style="font-family:Georgia">Text</p>'; });
    await own(page, { p: '"Lexend for the Web", Georgia, "Lexend Nerd Symbols"' });
  }));

test("components find their own stylesheet and elements first, unless they have layers", () => using(
  `<!doctype html><style>@layer base{body{font-family:Arial}}</style><div id="plain"></div><div id="layered"></div><div id="adopting"></div>`, {}, async (page) => {
    const result = await page.evaluate(async () => {
      const root = (id, html) => { const root = document.querySelector(id).attachShadow({ mode: "open" }); root.innerHTML = html; return root; };
      const plain = root("#plain", "<p>Text</p><style>p{font-family:Georgia}</style>");
      const layered = root("#layered", "<style>@layer base{button{font-family:Georgia}}</style><button>Go</button>");
      // An adopted stylesheet can fill a layer that was named before.
      const adopting = root("#adopting", "<style>@layer base;</style><button>Go</button>"), sheet = new CSSStyleSheet();
      sheet.replaceSync("@layer base{button{font-family:Georgia}}");
      adopting.adoptedStyleSheets = [sheet];
      await new Promise((resolve) => setTimeout(resolve, 100));
      return [plain.firstElementChild.localName, plain.querySelector("style").id, __family("p", plain), __family("button", layered), __family("button", adopting)];
    });
    assert.deepEqual(result, ["p", "", ...Array(3).fill('"Lexend for the Web", Georgia, "Lexend Nerd Symbols"')]);
  }));

test("a priority that the page changed meanwhile stays when everything is given back", () => using(
  `<!doctype html><style>p{font-family:Verdana!important}.b{font-family:monospace}</style><p id="a" style="font-family:monospace">A<span data-lexend-ignore>C</span></p><p class="b">B</p>`, {}, async (page) => {
    await page.evaluate(() => { for (const { style } of [document.querySelector("#a"), document.styleSheets[0].cssRules[1]]) style.setProperty("font-family", "monospace", "important"); });
    await page.waitForFunction(() => __family("#a") === "monospace" && __family("span") === "monospace");
    await page.evaluate(() => __update({ enabled: false }));
    await page.waitForFunction(() => !document.querySelector("#lexend-the-web-styles"));
    await own(page, { "#a": "monospace", ".b": "monospace" });
  }));

test("a component gets our stylesheet when something in it needs one", () => using(
  `<!doctype html><style>body{font-family:Arial}h2{font-family:Georgia}</style><div id="host"></div>`, { settings: { scope: "body" } }, async (page) => {
    const result = await page.evaluate(async () => {
      const wait = () => new Promise((resolve) => setTimeout(resolve, 100)), root = document.querySelector("#host").attachShadow({ mode: "open" });
      root.innerHTML = "<span>now</span>";
      await wait();
      // Some components keep a single element there, or read all of its text.
      const before = [root.childNodes.length, __family("span", root)];
      root.innerHTML = '<h2>Title</h2><i>Text</i>';
      await wait();
      root.querySelector("i").setAttribute("contenteditable", "");
      await wait();
      return [...before, __family("h2", root), __family("i", root)];
    });
    assert.deepEqual(result, [1, '"Lexend for the Web", Arial, "Lexend Nerd Symbols"', "Arial", "Arial"]);
  }));

test("one more component does not look at all others again", () => using(
  `<!doctype html><style>body{font-family:Arial}</style><main></main>`, {}, async (page) => {
    const [read, family] = await page.evaluate(async () => {
      const wait = () => new Promise((resolve) => setTimeout(resolve, 100)), sheet = new CSSStyleSheet();
      sheet.replaceSync("p{font-family:Georgia}");
      const add = () => {
        const host = document.querySelector("main").appendChild(document.createElement("div")), root = host.attachShadow({ mode: "open" });
        root.adoptedStyleSheets = [sheet];
        root.innerHTML = "<p>Text</p>";
        return root;
      };
      for (let i = 0; i < 200; i++) add();
      await wait();
      const { get } = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, "cssRules");
      let read = 0;
      Object.defineProperty(CSSStyleSheet.prototype, "cssRules", { configurable: true, get() { read++; return get.call(this); } });
      const root = add();
      await wait();
      return [read, __family("p", root)];
    });
    assert.ok(read < 20, `stylesheets were read ${read} times`);
    assert.match(family, /^"Lexend for the Web", Georgia/);
  }));

test("several new components and a changed stylesheet do not make it look at all others", () => using(
  `<!doctype html><style>body{font-family:Arial}</style><main></main>`, {}, async (page) => {
    const [reads, families] = await page.evaluate(async () => {
      const wait = () => new Promise((resolve) => setTimeout(resolve, 100)), main = document.querySelector("main");
      const sheetWith = (family) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(`p{font-family:${family}}`); return sheet; };
      const add = (sheet = new CSSStyleSheet()) => {
        const root = main.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
        root.adoptedStyleSheets = [sheet];
        root.innerHTML = "<p>Text</p>";
        return root;
      };
      const all = Array.from({ length: 200 }, () => add(sheetWith("Georgia"))), shared = sheetWith("Georgia"), first = add(shared);
      add(shared);
      await wait();
      const { get } = Object.getOwnPropertyDescriptor(CSSStyleSheet.prototype, "cssRules"), reads = [], families = [];
      let read = 0;
      Object.defineProperty(CSSStyleSheet.prototype, "cssRules", { configurable: true, get() { read++; return get.call(this); } });
      const check = async (...roots) => { await wait(); reads.push(read); read = 0; for (const root of roots) families.push(__family("p", root)); };
      await check(...[1, 2, 3].map(() => { const root = add(); root.adoptedStyleSheets[0].replaceSync("p{font-family:Tahoma}"); return root; }));
      shared.replaceSync("p{font-family:Tahoma}");
      all[5].adoptedStyleSheets[0].replaceSync("p{font-family:Tahoma}");
      await check(first, all[5]);
      return [reads, families];
    });
    for (const read of reads) assert.ok(read < 40, `stylesheets were read ${reads} times`);
    for (const family of families) assert.match(family, /^"Lexend for the Web", Tahoma/);
  }));

test("a stylesheet that a component in an editor shares is read where it changed, and only that one", () => using(
  `<!doctype html><style>body{font-family:Arial}</style><div id="a"></div><div contenteditable><div id="b"></div></div><div id="c"></div>`, {}, async (page) => {
    const [read, ...families] = await page.evaluate(async () => {
      const wait = () => new Promise((resolve) => setTimeout(resolve, 100)), sheet = new CSSStyleSheet(), large = new CSSStyleSheet();
      const add = (id, parent = document, mode = "open") => { const root = parent.querySelector(id).attachShadow({ mode }); root.innerHTML = '<p>Text</p><div id="d"></div>'; return root; };
      sheet.replaceSync("p{font-family:Georgia}");
      large.replaceSync(Array.from({ length: 50 }, (_, i) => `.r${i}{font-family:Georgia}`).join(""));
      const roots = [add("#a"), add("#b"), add("#d", add("#c", document, "closed"))], [shown, editor] = roots, seen = [];
      // The last one to take a stylesheet is where it is looked for first.
      for (const root of roots) root.adoptedStyleSheets = [large, sheet];
      await wait();
      let read = 0;
      const { get } = Object.getOwnPropertyDescriptor(CSSStyleRule.prototype, "style");
      const rule = large.cssRules[7];
      Object.defineProperty(rule, "style", { configurable: true, get() { read++; return get.call(this); } });
      sheet.replaceSync("p{font-family:Tahoma}");
      await wait();
      seen.push(__family("p", shown));
      shown.adoptedStyleSheets = [large, sheet];
      editor.adoptedStyleSheets = [];
      await wait();
      editor.adoptedStyleSheets = [sheet];
      await wait();
      sheet.replaceSync("p{font-family:Verdana}");
      await wait();
      seen.push(__family("p", shown), __family("p", editor));
      // Nobody else uses this one, so it stays as the page wrote it.
      const own = new CSSStyleSheet();
      editor.adoptedStyleSheets = [own];
      own.replaceSync("p{font-family:Georgia}");
      await wait();
      seen.push(own.cssRules[0].style.fontFamily);
      // Other documents have such a list as well.
      document.implementation.createHTMLDocument("").adoptedStyleSheets = [];
      return [read, ...seen];
    });
    assert.equal(read, 0);
    assert.match(families[0], /^"Lexend for the Web", Tahoma/);
    assert.match(families[1], /^"Lexend for the Web", Verdana/);
    assert.deepEqual(families.slice(2), ["Verdana", "Georgia"]);
  }));

test("a font rule that others move at once, and a stylesheet that a component took to another document, are read", () => using(
  `<!doctype html><style>body{font-family:Arial}</style><p class="a">A</p><p class="b">B</p><div></div><iframe></iframe>`, {}, async (page) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const families = await page.evaluate(async () => {
      const wait = () => new Promise((resolve) => setTimeout(resolve, 100)), sheet = new CSSStyleSheet(), host = document.querySelector("div");
      sheet.replaceSync("i{color:red}");
      document.adoptedStyleSheets = [sheet];
      await wait();
      // Without a place, each comes before the last one.
      sheet.insertRule(".a{font-family:Georgia}");
      sheet.insertRule(".a{color:blue}");
      await wait();
      host.attachShadow({ mode: "open" }).adoptedStyleSheets = [sheet];
      await wait();
      document.querySelector("iframe").contentDocument.body.append(host);
      sheet.insertRule(".b{font-family:Georgia}");
      await wait();
      return [__family(".a"), __family(".b")];
    });
    for (const family of families) assert.match(family, /^"Lexend for the Web", Georgia/);
    assert.deepEqual(errors, []);
  }));

test("controls in a slot keep the font their component gives them", () => using(
  `<!doctype html><style>body{font-family:Georgia}</style><div><template shadowrootmode="open"><style>::slotted(button){font-family:"Material Icons"}::slotted(input){font:inherit}</style><slot></slot></template><button>close</button><input><select></select></div>
   <section data-lexend-ignore style="font-family:Tahoma"><p><template shadowrootmode="open"><style>::slotted(button){font:inherit}</style><slot></slot></template><button>Save</button></p></section>`, {}, async (page) => {
    await own(page, { "section button": "Tahoma" });
    assert.match(await page.evaluate(() => __family("button")), /^"Material Icons"/);
    assert.match(await page.evaluate(() => __family("input")), /^"Lexend for the Web", Georgia/);
    assert.match(await page.evaluate(() => __family("select")), /^"Lexend for the Web", (?!Georgia)/);
    await page.evaluate(() => __update({ enabled: false }));
    await page.waitForFunction(() => !document.querySelector("#lexend-the-web-styles"));
    assert.equal(await page.evaluate(() => document.querySelector("div").shadowRoot.styleSheets[0].cssRules[0].cssText), '::slotted(button) { font-family: "Material Icons"; }');
  }));

test("a stylesheet that changes while no component uses it is converted when one takes it again", () => using(
  `<!doctype html><style>body{font-family:Arial}</style><main></main>`, {}, async (page) => {
    assert.deepEqual(await page.evaluate(async () => {
      const wait = () => new Promise((resolve) => setTimeout(resolve, 100)), sheet = new CSSStyleSheet(), other = new CSSStyleSheet(), seen = [];
      sheet.replaceSync("p{font-family:Georgia}");
      other.replaceSync("p{font-family:Verdana}");
      const add = () => { const root = document.querySelector("main").appendChild(document.createElement("div")).attachShadow({ mode: "open" }); root.innerHTML = "<p>Text</p>"; return root; };
      const look = async (root) => { await wait(); seen.push(/^"Lexend for the Web", (\w+)/.exec(__family("p", root))?.[1]); };
      const first = add(), second = add();
      first.adoptedStyleSheets = [sheet];
      await look(first);
      first.adoptedStyleSheets = [];
      await wait();
      sheet.replaceSync("p{font-family:Tahoma}");
      await wait();
      second.adoptedStyleSheets = [sheet];
      await look(second);
      const { host } = second, parent = host.parentNode;
      host.remove();
      await wait();
      sheet.replaceSync("p{font-family:Cambria}");
      await wait();
      parent.append(host);
      await look(second);
      first.adoptedStyleSheets = [other];
      await look(first);
      first.adoptedStyleSheets[0] = sheet;
      await look(first);
      return seen;
    }), ["Georgia", "Tahoma", "Cambria", "Verdana", "Cambria"]);
  }));

test("a part of a component that gets an ignore mark later keeps its font", () => using(
  `<!doctype html><style>body{font-family:Arial}</style><div id="host"><template shadowrootmode="open"><p>Text</p></template></div>`, {}, async (page) => {
    assert.doesNotMatch(await page.evaluate(async () => {
      const root = document.getElementById("host").shadowRoot;
      root.querySelector("p").setAttribute("data-lexend-ignore", "");
      await new Promise((resolve) => setTimeout(resolve, 100));
      return __family("p", root);
    }), /Lexend/);
  }));

test("a component that attaches itself is read once", () => using(
  `<!doctype html><main></main>`, {}, async (page) => {
    const [searches, family] = await page.evaluate(async () => {
      const search = ShadowRoot.prototype.querySelectorAll;
      let searches = 0;
      customElements.define("x-card", class extends HTMLElement {
        connectedCallback() {
          const root = this.attachShadow({ mode: "open" });
          root.innerHTML = "<style>p{font-family:Georgia}</style><p>Text</p>";
          root.querySelectorAll = (...values) => { if (values[0].includes("font[face]")) searches++; return search.apply(root, values); };
        }
      });
      document.querySelector("main").innerHTML = "<x-card></x-card>";
      await new Promise((done) => setTimeout(done, 100));
      return [searches, __family("p", document.querySelector("x-card").shadowRoot)];
    });
    assert.equal(searches, 1);
    assert.match(family, LEXEND);
  }));

test("formulas of KaTeX and MathJax keep their fonts, also after a reset", async () => {
  const html = `<!doctype html><style>span{font:inherit}body{font-family:Georgia}.katex{font:1.2em KaTeX_Main,serif}.mathnormal{font-family:KaTeX_Math}</style>
    <p>Text <span class="katex"><span class="mord">2</span><span class="mathnormal">x</span></span> <span class="MathJax"><span id="jax" style="font-family:MathJax_Main">y</span></span></p>`;
  for (const engine of [undefined, "elements"]) await using(html, { engine }, async (page) => {
    await lexend(page, "p");
    await own(page, { ".katex": "KaTeX_Main, serif", ".mord": "KaTeX_Main, serif", ".mathnormal": "KaTeX_Math", "#jax": "MathJax_Main" });
  });
});

test("a stylesheet of a font service does not count as one that looks at what surrounds a change", () => using(
  `<!doctype html><style>body{font-family:Georgia}</style><p>Text</p>`, { before: (page) => page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ contentType: "text/css", body: "@font-face{font-family:Site;src:local(Arial)}" })) }, async (page) => {
    assert.deepEqual(await page.evaluate(async () => {
      const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "https://fonts.googleapis.com/css2?family=Site" });
      await new Promise((resolve) => { link.onload = resolve; document.head.append(link); });
      let readable = true;
      try { void link.sheet.cssRules; } catch { readable = false; }
      const { relational, focusWithin } = LexendRules.survey([...document.styleSheets]);
      return { readable, relational, focusWithin };
    }), { readable: false, relational: false, focusWithin: false });
    await lexend(page, "p");
  }));

test("a stylesheet that gets many texts at once is read once", () => using(
  `<!doctype html><style id="site">body{font-family:Arial}</style><p>Text</p>`, {}, async (page) => {
    const [reads, family] = await page.evaluate(async () => {
      const style = document.querySelector("#site"), { get } = Object.getOwnPropertyDescriptor(CSSStyleRule.prototype, "style");
      let reads = 0;
      for (let index = 0; index < 100; index++) style.append(`${index ? `.c${index}` : "p"}{font-family:Georgia}`);
      Object.defineProperty(CSSStyleRule.prototype, "style", { configurable: true, get() { reads++; return get.call(this); } });
      await new Promise((done) => setTimeout(done, 100));
      return [reads, __family("p")];
    });
    assert.ok(reads < 1000, `${reads} rules were read`);
    assert.match(family, /^"Lexend for the Web", Georgia/);
  }));

test("rules that a script adds to a group one by one do not make it read the others each time", () => using(
  `<!doctype html><style>body{font-family:Arial}</style><style>@media{}</style><p>Text</p>`, {}, async (page) => {
    const [reads, family] = await page.evaluate(async () => {
      const group = document.styleSheets[1].cssRules[0], { get } = Object.getOwnPropertyDescriptor(CSSStyleRule.prototype, "style");
      let reads = 0;
      Object.defineProperty(CSSStyleRule.prototype, "style", { configurable: true, get() { reads++; return get.call(this); } });
      for (let index = 0; index < 100; index++) group.insertRule(`${index ? `.c${index}` : "p"}{font-family:Georgia}`, index);
      await new Promise((done) => setTimeout(done, 100));
      return [reads, __family("p")];
    });
    assert.ok(reads < 1000, `${reads} rules were read`);
    assert.match(family, /^"Lexend for the Web", Georgia/);
  }));

test("rules with variables that a script adds one by one cost no look at the page", () => using(
  `<!doctype html><style>body{font-family:Georgia}</style><main><h2>Title</h2></main>`, {}, async (page) => {
    const [reads, family] = await page.evaluate(async () => {
      const read = getComputedStyle, style = document.head.appendChild(document.createElement("style"));
      let reads = 0;
      globalThis.getComputedStyle = (...values) => { reads++; return read(...values); };
      for (let index = 0; index < 50; index++) {
        style.sheet.insertRule(`.c${index}{font-family:var(--face,inherit)}`, index);
        document.querySelector("main").append(Object.assign(document.createElement("p"), { className: `c${index}`, textContent: "Text" }));
      }
      await new Promise((done) => setTimeout(done, 100));
      globalThis.getComputedStyle = read;
      return [reads, __family(".c49")];
    });
    assert.equal(reads, 0);
    assert.match(family, LEXEND);
  }));

test("variables that frameworks leave empty and names of their code fonts need no second conversion", () => using(
  `<!doctype html><style>:root{--mono:'__Geist_Mono_9a8899'}body{font-family:Georgia}.btn{--btn: ;font-family:var(--btn)}code{font-family:var(--mono,monospace)}.mono{font-family:var(--mono)}</style>
   <button class="btn"><svg><path/></svg> Save</button><code>code</code><p class="mono">code</p>`, {}, async (page) => {
    await settled(page);
    await lexend(page, ".btn");
    await own(page, { code: "__Geist_Mono_9a8899", ".mono": "__Geist_Mono_9a8899" });
    assert.equal(await page.evaluate(() => document.querySelectorAll("[data-lexend]").length), 0);
  }));

test("an editor with an inline font, a text field and old markup keep what the page gives them", () => using(
  `<!doctype html><style>body{font-family:Georgia}.content{font-family:inherit}#old{font-family:monospace}#icon{font-family:SiteIcons}@scope (.card){font-family:Verdana}</style>
   <div class="cm-editor" style="font-family:Arial"><div class="content">Draft</div><h2>Title</h2></div><textarea data-lexend-ignore>Text</textarea>
   <font face="Arial" id="old">Text</font><p style="font-family:Arial">Text</p><i id="icon">&#xf007; Profile</i><div class="card">Text</div>
   <svg font-family="Arial"><svg><text role="heading">x</text></svg></svg>`, { settings: { scope: "body" } }, async (page) => {
    await own(page, { ".content": "Arial", h2: "Arial", textarea: "monospace", "#old": "monospace", text: "Arial" });
    await lexend(page, "p", ".card");
    assert.match((await fonts(page, "#icon"))[0], /^SiteIcons, "Lexend for the Web"/);
    await page.evaluate(async () => {
      document.body.insertAdjacentHTML("beforeend", '<section style="font-family:Arial"><h1>Title</h1></section>');
      await new Promise((done) => setTimeout(done, 50));
      document.querySelector("section").contentEditable = "true";
      await new Promise((done) => setTimeout(done, 50));
    });
    await own(page, { h1: "Arial" });
  }));

test("fonts of drawings, icon fonts that fill gaps and names like our own stay as the page has them", () => using(
  `<!doctype html><style>:root{--icons:SiteIcons;--lexend-font:"Lexend",Arial}body{font-family:Georgia}.gap{font-family:Arial,var(--icons)}.named{font-family:var(--lexend-font)}</style>
   <svg font-family="Arial"><text>Data</text></svg><p class="gap">Text</p><p class="gap" id="kept" data-lexend-ignore>Text</p><p class="named">Text</p><p id="inline" style="--lexend-font:Arial;font-family:var(--lexend-font)">Text</p>`, {}, async (page) => {
    await own(page, { text: "Arial", ".gap": '"Lexend for the Web", Arial, SiteIcons, "Lexend Nerd Symbols"', "#kept": "Arial, SiteIcons" });
    await lexend(page, ".named", "#inline");
    await page.evaluate(() => __update({ enabled: false }));
    await settled(page);
    await own(page, { ".named": "Lexend, Arial", "#inline": "Arial" });
    assert.equal(await page.evaluate(() => document.querySelector("#inline").getAttribute("style")), "--lexend-font:Arial;font-family:var(--lexend-font)");
  }));

test("stylesheets that import others are read once more when those are in", () => using(
  `<!doctype html><style>b{color:red}</style><p>Text</p>`, {}, async (page) => {
    await page.route("**/import/*", async (route) => {
      if (route.request().url().endsWith("blocked")) return route.abort();
      await new Promise((done) => setTimeout(done, 100));
      await route.fulfill({ contentType: "text/css", body: "p{font-family:Georgia}" });
    });
    await page.evaluate(() => document.head.insertAdjacentHTML("beforeend", '<style>@import "/import/blocked";@import "/import/late";</style>'));
    await page.waitForFunction(() => /^"Lexend for the Web", Georgia/.test(__family("p")));
  }));

test("a rewritten document still announces its rules, and a component in an editor gets its own back", () => using(
  `<!doctype html><p>Text</p>`, {}, async (page) => {
    await page.evaluate(() => { document.open(); document.write('<style>body{font:16px Arial}</style><p>Text</p><section><div id="host"></div></section>'); document.close(); });
    await page.waitForFunction(() => /^"Lexend/.test(__family("p")));
    await page.evaluate(() => {
      [...document.styleSheets].find((sheet) => sheet.cssRules[0].selectorText === "body").insertRule("p{font-family:Georgia}", 1);
      document.querySelector("#host").attachShadow({ mode: "open" }).innerHTML = "<style>p{font-family:Georgia}</style><p>Text</p>";
    });
    await page.waitForFunction(() => [__family("p"), __family("p", document.querySelector("#host").shadowRoot)].every((family) => /^"Lexend for the Web", Georgia/.test(family)));
    await page.evaluate(() => { document.querySelector("section").className = "cm-editor"; });
    await page.waitForFunction(() => { const root = document.querySelector("#host").shadowRoot; return !/lexend/.test(root.innerHTML + root.styleSheets[0].cssRules[0].cssText); });
    const again = await page.evaluate(async () => {
      const root = document.querySelector("#host").shadowRoot;
      root.innerHTML = "<style>p{font-family:inherit}</style><p>Text</p>";
      await new Promise((done) => setTimeout(done, 50));
      return root.innerHTML + root.styleSheets[0].cssRules[0].cssText;
    });
    assert.doesNotMatch(again, /lexend/);
  }));

// Measuring means laying the page out in its own font as well.
const measuring = (page) => page.evaluate(() => {
  globalThis.__measured = 0;
  new MutationObserver((records) => { __measured += records.length; }).observe(document, { subtree: true, attributeFilter: ["data-lexend-native"] });
});
const repairing = async (html, check) => {
  const page = await openPage(browser, html, { settings: { layoutRepair: true } });
  try { await page.waitForTimeout(400); await settled(page); await check(page); } finally { await page.close(); }
};

test("text that streams into ordinary flow is not measured in the page's own font", () => repairing(
  `<!doctype html><style>body{font:16px/24px Arial;width:600px}</style><main><section><p>Reply <b>so far</b> and <a href="#">a link</a></p><ul><li>One</li></ul></section></main>`, async (page) => {
    await measuring(page);
    await page.evaluate(async () => {
      for (let i = 0; i < 60; i++) {
        document.querySelector("p").firstChild.data += "more words ";
        if (i % 20 === 0) document.querySelector("ul").insertAdjacentHTML("beforeend", "<li>Another <i>point</i></li>");
        await new Promise(requestAnimationFrame);
      }
    });
    await settled(page);
    assert.equal(await page.evaluate(() => __measured), 0);
  }));

test("text in a component that needs none of our stylesheet is repaired", () => repairing(
  `<!doctype html><style>body{font:16px/20px Arial}</style><div id="host"><template shadowrootmode="open"><style>p{margin:0}section{width:176px;height:20px;max-height:20px;overflow:hidden}</style>${"<section><p>Readable label with text</p></section>".repeat(120)}</template></div>`, async (page) => {
    assert.ok(await page.evaluate(() => {
      const section = document.getElementById("host").shadowRoot.querySelector("section");
      return section.firstChild.getBoundingClientRect().bottom <= section.getBoundingClientRect().bottom + 2;
    }));
  }));

test("text that streams into a box it no longer fits is repaired", () => repairing(
  `<!doctype html><style>body{font:16px/24px Arial;width:400px}.box{height:48px;overflow:hidden;width:235px}p{margin:0}</style>
   <main><section><div class="box"><p>Reply</p></div></section></main>`, async (page) => {
    await page.evaluate(() => { document.querySelector("p").firstChild.data = "MMMM MMMM MMMM MMMM MMMM MMMM MMMM MMMM"; });
    await page.waitForFunction(() => document.querySelector(".box").clientHeight >= document.querySelector("p").offsetHeight && document.querySelector("p").offsetHeight > 48, null, { timeout: 5000 });
  }));

test("text that streams into the padding of its box is repaired", () => repairing(
  `<!doctype html><style>body{width:600px;font:16px/24px Arial}.box{width:172px;height:24px;padding:32px}.next{margin:-26px 0 0 32px}</style>
   <div class="box">MMMM MMMM</div><div class="next">Read more</div><div style="height:80px">End</div>`, async (page) => {
    await page.evaluate(() => document.querySelector(".box").firstChild.appendData(" MMMM"));
    await page.waitForFunction(() => document.querySelector(".box").offsetHeight > 88, null, { timeout: 5000 });
  }));

test("a paragraph that streams into the padding around it is repaired", () => repairing(
  `<!doctype html><style>body{width:600px;font:16px/18px Arial}</style><section><div style="width:172px;height:30px;padding-bottom:16px"><p style="margin:0">Hi</p></div></section><div style="height:1500px">End</div>`, async (page) => {
    await page.evaluate(() => document.querySelector("p").firstChild.appendData(" MMMM MMMM MMMM"));
    await page.waitForFunction(() => document.querySelector("section div").offsetHeight > 46, null, { timeout: 5000 });
  }));

test("a theme that puts a picture behind longer text gives it a backdrop", () => repairing(
  `<!doctype html><style>body{width:600px;font:16px/24px Arial}.dark{color:#fff;background:#111 url(data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=)}</style><main><section style="width:229px"><p>MMMM MMMM MMMM MMMM</p></section><div style="height:1500px">End</div></main>`, async (page) => {
    await page.evaluate(() => { document.body.className = "dark"; });
    await page.waitForFunction(() => getComputedStyle(document.querySelector("p")).backgroundColor !== "rgba(0, 0, 0, 0)", null, { timeout: 5000 });
  }));

test("words that stream into a narrow block stay whole", () => repairing(
  `<!doctype html><style>body{width:600px;font:16px/24px Arial}</style><main><p style="width:140px;word-break:break-all;margin:0">Read the nice </p></main><div style="height:1500px">End</div>`, async (page) => {
    await page.evaluate(() => document.querySelector("p").insertAdjacentHTML("beforeend", '<a href="#">details</a> now'));
    await page.waitForFunction(() => document.querySelector("a").getClientRects().length === 1, null, { timeout: 5000 });
  }));

test("new text on a surface of its own colour stays readable", () => repairing(
  `<!doctype html><style>body{font:16px/24px Arial;background:#fff;color:#000}.pale{color:#fefefe}</style><main><section><p>Reply</p><ul><li>One</li></ul></section></main>`, async (page) => {
    await page.evaluate(() => document.querySelector("ul").insertAdjacentHTML("beforeend", '<li class="pale">Pale</li>'));
    await page.waitForFunction(() => getComputedStyle(document.querySelector(".pale")).color === "rgb(0, 0, 0)");
  }));

test("a change is measured where a selector, a sibling or a script carries it", () => repairing(
  `<!doctype html><style id="css">body{font:16px/24px Arial;width:400px}.box{width:235px}.open + .box,.list:has(.mark) .tight{height:48px;overflow:hidden}p{margin:0}</style>
   <main><div id="switch">Switch</div><div class="box" id="sibling"><p>MMMM MMMM MMMM MMMM MMMM MMMM MMMM MMMM</p></div>
   <div class="list"><div class="items"><p>Item</p></div><div class="box tight" id="has"><p>MMMM MMMM MMMM MMMM MMMM MMMM MMMM MMMM</p></div></div>
   <div class="box" id="script"><p>MMMM MMMM MMMM MMMM MMMM MMMM MMMM MMMM</p></div></main>`, async (page) => {
    const whole = (id) => page.waitForFunction((id) => document.getElementById(id).hasAttribute("data-lexend-layout-repair")
      && document.getElementById(id).clientHeight >= document.querySelector(`#${id} p`).offsetHeight, id, { timeout: 5000 });
    await page.evaluate(() => { document.querySelector("#switch").className = "open"; });
    await whole("sibling");
    await page.evaluate(() => document.querySelector(".items").insertAdjacentHTML("beforeend", '<p class="mark">New</p>'));
    await whole("has");
    await page.evaluate(() => { document.querySelector("#css").sheet.insertRule("#script{height:48px;overflow:hidden}", 0); document.querySelector("#switch").firstChild.data += "!"; });
    await whole("script");
  }));

test("what moves into view when something above it goes away is repaired", () => repairing(
  `<!doctype html><style>body{margin:0;font:16px/24px Arial}#top div{height:950px}p{margin:0}.box{width:235px;height:48px;overflow:hidden}#tail{height:2000px}</style>
   <section id="top"><div>A</div><div>B</div></section><div class="box"><p>${"MMMM ".repeat(8)}</p></div><div id="tail">x</div>`, async (page) => {
    await page.evaluate(() => document.querySelector("#top").remove());
    await page.waitForFunction(() => { const box = document.querySelector(".box"); return box.clientHeight >= box.scrollHeight; }, null, { timeout: 5000 });
  }));
