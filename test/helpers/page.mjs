import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const origin = "http://lexend-page.test";

// Runs the unmodified content scripts in a controlled page. Repair is loaded
// the way the extension loads it, through a dynamic import, unless a test asks
// for `eager` to wrap or instrument its modules first. `engine: "elements"`
// tests the conversion of elements that pages get whose rules are unreadable.
export const openPage = async (browser, html, { settings = {}, before, beforeContent, viewport, eager, transform, engine = process.env.LEXEND_TEST_ENGINE } = {}) => {
  const page = await browser.newPage(viewport ? { viewport } : {});
  // Elements are converted one by one where rules cannot say it all.
  if (engine === "elements") html = html.replace("<style>", "<style>lexend-none{font:var(--none)}</style><style>");
  await page.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    if (!path) return route.fulfill({ body: html, contentType: "text/html" });
    const type = path.endsWith(".js") ? "text/javascript" : path.endsWith(".woff2") ? "font/woff2" : null;
    return type ? route.fulfill({ body: await readFile(resolve(path)), contentType: type }) : route.abort();
  });
  await page.goto(origin);
  await page.evaluate((settings) => {
    const storage = [], runtime = [];
    const saved = { enabled: true, layoutRepair: false, scope: "all", textScale: 100, ...settings };
    globalThis.__messages = [];
    globalThis.chrome = {
      runtime: { id: "lexend", getURL: (path) => `${location.origin}/${path}`, sendMessage: async (message) => { __messages.push(message); },
        onMessage: { addListener: (fn) => runtime.push(fn) } },
      storage: { sync: { get: async () => ({ ...saved }) }, onChanged: { addListener: (fn) => storage.push(fn) } }
    };
    globalThis.__send = (message, sender = {}) => { let reply; runtime.forEach((fn) => fn(message, sender, (value) => { reply = value; })); return reply; };
    globalThis.__state = () => __send({ type: "LEXEND_GET_STATE" });
    globalThis.__update = (values) => {
      Object.assign(saved, values);
      storage.forEach((fn) => fn(Object.fromEntries(Object.entries(values).map(([key, newValue]) => [key, { newValue }])), "sync"));
    };
    globalThis.__family = (selector, root = document, pseudo) => getComputedStyle(root.querySelector(selector), pseudo).fontFamily;
    globalThis.__size = (selector, root = document) => parseFloat(getComputedStyle(root.querySelector(selector)).fontSize);
  }, settings);
  await before?.(page);
  for (const name of ["shadow-discovery", "settings", "protection", "font", "rules", ...eager ? ["adaptive-controls", "adaptive-layout", "repair"] : [], "content"]) {
    if (name === "content") await beforeContent?.(page);
    // By URL, so relative imports resolve next to the script.
    await page.addScriptTag(name === "content" && transform
      ? { content: transform(await readFile(resolve(`src/${name}.js`), "utf8")) } : { url: `${origin}/src/${name}.js` });
  }
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
  return page;
};
export const settled = (page) => page.waitForFunction(() => __state()?.ready && !__state().pending);
