import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { chromium } from "playwright";
import "../src/settings.js";
import "../src/preferences.js";
import { openPage, settled } from "./helpers/page.mjs";

let browser;
test.before(async () => { browser = await chromium.launch({ headless: true }); });
test.after(async () => { await browser?.close(); });

// ---- What the background script registers ---------------------------------

const source = await readFile(new URL("../src/background.js", import.meta.url), "utf8");
const createBackground = (stored, { refuses = false } = {}) => {
  const event = () => ({ addListener(listener) { this.listener = listener; } });
  const registered = new Map(), calls = [];
  const scripting = {
    getRegisteredContentScripts: async ({ ids }) => ids.map((id) => registered.get(id)).filter(Boolean),
    registerContentScripts: async ([script]) => { calls.push("register"); if (refuses) throw new Error("Invalid pattern"); registered.set(script.id, JSON.parse(JSON.stringify(script))); },
    unregisterContentScripts: async ({ ids }) => { calls.push("unregister"); ids.forEach((id) => registered.delete(id)); }
  };
  const extension = {
    scripting, action: { setIcon: async () => {}, setTitle: async () => {} },
    tabs: { query: async () => [], sendMessage: async () => {}, onUpdated: event(), onRemoved: event() },
    storage: { sync: { get: async () => ({ ...stored }), set: async () => {}, remove: async () => {} }, onChanged: event() },
    runtime: { id: "x", getURL: (path) => `extension://x/${path}`, onMessage: event(), onConnect: event(), onInstalled: event(), onStartup: event() }
  };
  runInNewContext(source, { browser: extension, LexendSettings, LexendPreferences, console: { warn() {} }, URL });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  return { calls, script: () => [...registered.values()][0],
    install: async () => { extension.runtime.onInstalled.listener(); await settle(); },
    change: async (values) => { Object.assign(stored, values); extension.storage.onChanged.listener(Object.fromEntries(Object.keys(values).map((key) => [key, {}])), "sync"); await settle(); } };
};

test("registered files follow the settings", async () => {
  const background = createBackground({});
  await background.install();
  assert.deepEqual(background.script().js, ["src/early/ready.js"]);
  assert.equal(background.script().persistAcrossSessions, true);
  await background.change({ scope: "all", layoutRepair: true });
  assert.deepEqual(background.script().js, ["src/early/headings.js", "src/early/repair.js", "src/early/ready.js"]);
  const before = background.calls.length;
  await background.change({ theme: "dark" });
  assert.equal(background.calls.length, before, "an unrelated setting registers nothing again");
  await background.change({ textScale: 120 });
  assert.equal(background.script(), undefined, "sizes cannot be said with files");
  await background.change({ textScale: 100, enabled: false });
  assert.equal(background.script(), undefined, "a paused extension announces nothing");
});

test("sites with rules of their own wait for the settings", async () => {
  const background = createBackground({ disabledSites: ["paused.test"] });
  await background.install();
  assert.deepEqual(background.script().excludeMatches, ["*://paused.test/*"]);
  await background.change({ siteRules: [{ hostname: "example.com", includeSubdomains: true, enabled: false }, { hostname: "other.test", includeSubdomains: false, scope: "all" }] });
  assert.deepEqual(background.script().excludeMatches, ["*://*.example.com/*", "*://other.test/*"]);
  await background.change({ siteRules: [{ hostname: "[::1]", includeSubdomains: true, enabled: false }] });
  assert.deepEqual(background.script().excludeMatches, ["*://[::1]/*"], "browsers refuse subdomains of an address");
});

test("nothing outdated stays registered when the browser refuses a rule", async () => {
  const background = createBackground({}, { refuses: true });
  await background.install();
  assert.equal(background.script(), undefined);
  assert.equal(background.calls.at(-1), "unregister");
});

// ---- What a page does with it ----------------------------------------------

const html = "<!doctype html><style>body{font:16px Arial}h1{font-family:Georgia}</style><h1>Title</h1><p style=\"font-family:Georgia\">Text</p>";
// The saved settings only arrive when the test says so.
const open = async (saved, files, after = false, beforeScripts) => {
  const page = await browser.newPage();
  await page.route("http://early.test/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    await route.fulfill(path === "/" ? { body: html, contentType: "text/html" } : { body: await readFile(/^\/[\w-]+\.js$/.test(path) ? `src${path}` : `.${path}`), contentType: path.endsWith(".js") ? "text/javascript" : "font/woff2" });
  });
  await page.goto("http://early.test/");
  await page.evaluate((saved) => {
    const runtime = [];
    globalThis.__changes = [];
    globalThis.chrome = {
      runtime: { id: "lexend", getURL: (path) => `${location.origin}/${path}`, sendMessage: async () => {}, onMessage: { addListener: (fn) => runtime.push(fn) } },
      storage: { sync: { get: () => new Promise((resolve, reject) => { globalThis.__answer = () => saved ? resolve(saved) : reject(new Error("no storage")); }) },
        onChanged: { addListener: (fn) => __changes.push(fn) } }
    };
    globalThis.__state = () => { let reply; runtime.forEach((fn) => fn({ type: "LEXEND_GET_STATE" }, {}, (value) => { reply = value; })); return reply; };
  }, saved);
  await beforeScripts?.(page);
  const content = ["settings", "protection", "font", "rules", "content"].map((name) => `src/${name}.js`);
  for (const path of after ? [...content, ...files] : [...files, ...content]) await page.evaluate(`${await readFile(path, "utf8")};0`);
  return page;
};
const family = (page, selector) => page.evaluate((selector) => getComputedStyle(document.querySelector(selector)).fontFamily, selector);
const LEXEND = /^"Lexend for the Web"/;
const sources = (page) => page.evaluate(() => [...document.styleSheets].filter((sheet) => !sheet.ownerNode.id).map((sheet) => [...sheet.cssRules].map((rule) => rule.cssText).join()).join());

test("a registered page is converted before its settings arrive, and then left alone", async () => {
  for (const after of [false, true]) {
    const page = await open({ enabled: true }, ["src/early/ready.js"], after);
    try {
      assert.match(await family(page, "p"), LEXEND);
      assert.equal(await family(page, "h1"), "Georgia");
      const state = await page.evaluate(() => __state());
      assert.deepEqual([state.ready, state.healthy, state.pending], [false, false, true], "nothing is confirmed yet");
      const writes = await page.evaluate(async () => {
        let count = 0;
        const observer = new MutationObserver((records) => { count += records.length; });
        observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
        __answer();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return count + observer.takeRecords().length;
      });
      assert.equal(writes, 0, "confirming the settings changes nothing");
      await settled(page);
      assert.match(await family(page, "p"), LEXEND);
    } finally { await page.close(); }
  }
});

test("scope and repair come with the registered files", async () => {
  const page = await open({ enabled: true, scope: "all", layoutRepair: true }, ["src/early/headings.js", "src/early/repair.js", "src/early/ready.js"]);
  try {
    assert.match(await family(page, "h1"), LEXEND);
    assert.equal((await page.evaluate(() => __state())).layoutRepair, true);
  } finally { await page.close(); }
});

test("saved settings overrule an outdated registration", async () => {
  for (const [saved, heading, text] of [[{ enabled: false }, /^Georgia$/, /^Georgia$/], [{ disabledSites: ["early.test"] }, /^Georgia$/, /^Georgia$/],
    [null, /^Georgia$/, /^Georgia$/], [{ enabled: true, scope: "all" }, LEXEND, LEXEND]]) {
    const page = await open(saved, ["src/early/ready.js"]);
    try {
      assert.match(await family(page, "p"), LEXEND);
      await page.evaluate(async () => { __answer(); await new Promise((resolve) => setTimeout(resolve, 50)); });
      const name = JSON.stringify(saved);
      assert.match(await family(page, "h1"), heading, name);
      assert.match(await family(page, "p"), text, name);
      if (!saved || text !== LEXEND) {
        assert.doesNotMatch(await sources(page), /--lexend/, name);
        assert.equal(await page.locator("p").getAttribute("style"), "font-family:Georgia", name);
      }
      assert.equal((await page.evaluate(() => __state())).ready, saved !== null, name);
    } finally { await page.close(); }
  }
});

test("a paused site stays as it is when its page was still waiting for its body", async () => {
  // Only elements can be converted here, and there are none of them yet.
  const page = await open({ enabled: false }, ["src/early/ready.js"], false, (page) => page.evaluate(() => {
    document.querySelector("style").append("i{font:var(--none)}");
    globalThis.__body = document.body;
    document.body.remove();
    Object.defineProperty(document, "readyState", { value: "loading", configurable: true });
    // The settings arrive before the first frame.
    chrome.storage.sync.get = async () => ({ enabled: false });
  }));
  try {
    await page.evaluate(async () => {
      document.documentElement.append(__body);
      await new Promise((resolve) => setTimeout(resolve, 50));
      delete document.readyState;
      document.dispatchEvent(new Event("DOMContentLoaded"));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    assert.equal(await family(page, "h1"), "Georgia");
    assert.equal(await family(page, "p"), "Georgia");
  } finally { await page.close(); }
});

test("a page that waits for its head is converted once, at the latest when it has loaded", async () => {
  for (const arrives of [true, false]) {
    const page = await open({ enabled: true }, ["src/early/ready.js"], false, (page) => page.evaluate(() => {
      globalThis.__head = document.head;
      document.body.append(document.querySelector("style"));
      document.head.remove();
      Object.defineProperty(document, "readyState", { value: "loading", configurable: true });
    }));
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.evaluate(async (arrives) => {
        const wait = () => new Promise((resolve) => setTimeout(resolve, 50));
        __answer();
        await wait();
        if (arrives) document.documentElement.prepend(__head);
        await wait();
        delete document.readyState;
        document.dispatchEvent(new Event("readystatechange"));
        await wait();
      }, arrives);
      assert.match(await family(page, "p"), LEXEND, `head: ${arrives}`);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  }
});

test("a change that overtakes the first read is not lost", async () => {
  const page = await open({ enabled: true }, ["src/early/ready.js"]);
  try {
    await page.evaluate(async () => {
      __changes.forEach((fn) => fn({ enabled: { newValue: false } }, "sync"));
      __answer();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    assert.equal(await family(page, "p"), "Georgia");
  } finally { await page.close(); }
});

test("without a registration the page waits for its settings", async () => {
  const page = await openPage(browser, html);
  try { assert.match(await family(page, "p"), LEXEND); } finally { await page.close(); }
});
