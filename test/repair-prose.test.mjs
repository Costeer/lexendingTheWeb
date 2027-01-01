import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { openPage, settled } from "./helpers/page.mjs";

// Repair does not measure plain prose in the page's own font, neither when it
// is first seen nor while more of it streams in. On many random pages, that
// has to end exactly as it does when everything is measured.
const random = (seed) => () => {
  let value = seed = seed + 0x6d2b79f5 | 0;
  value = Math.imul(value ^ value >>> 15, value | 1);
  value ^= value + Math.imul(value ^ value >>> 7, value | 61);
  return ((value ^ value >>> 14) >>> 0) / 2 ** 32;
};
const pageFor = (seed) => {
  const next = random(seed), pick = (...values) => values[Math.floor(next() * values.length)], chance = (share) => next() < share;
  const rough = pick(0, 0.1, 0.25, 0.5);
  let calm = true;
  const words = () => Array.from({ length: 1 + Math.floor(next() * pick(3, 12, 40)) }, () => pick("a", "word", "Reading", "MMMM", "incomprehensibilities", "of", chance(0.3) ? "WWWWWWWW" : "wide", "typography,", chance(0.05) ? "https://example.com/a/long/address" : "done.")).join(" ");
  const inline = () => chance(0.3) ? pick(`<b>${words()}</b>`, `<a href="#">${words()}</a>`, `<em>${words()}</em>`, `<code>${words()}</code>`, "<br>") : "";
  const block = (depth) => {
    const plain = depth === 0 ? (calm = !chance(rough)) : calm, style = plain ? "" : [chance(0.15) && `width:${pick(90, 160, 240, 380)}px`, chance(0.08) && `height:${pick(20, 24, 48, 96)}px`, chance(0.08) && `overflow:${pick("hidden", "auto")}`,
      chance(0.06) && "white-space:nowrap", chance(0.05) && "text-overflow:ellipsis", chance(0.05) && `display:${pick("flex", "inline-block", "grid")}`, chance(0.06) && `max-height:${pick(30, 60)}px`,
      chance(0.1) && "overflow-wrap:anywhere", chance(0.1) && `font-size:${pick(12, 22, 30, 44)}px`, chance(0.12) && `line-height:${pick("20px", "1.1", "2")}`, chance(0.08) && `background:${pick("#fff", "#eee", "#111")}`,
      chance(0.06) && `color:${pick("#eee", "#222", "#fff")}`, chance(0.05) && `float:${pick("left", "right")}`, chance(0.04) && "position:absolute", chance(0.05) && `padding:${pick(4, 20)}px`].filter(Boolean).join(";");
    const tag = depth > 2 ? "p" : pick("p", "p", "p", "h1", "h2", "h3", "ul", "div", "div", "blockquote", "section");
    const inside = tag === "ul" ? Array.from({ length: 1 + Math.floor(next() * 4) }, () => `<li>${words()} ${inline()}</li>`).join("")
      : /div|section|blockquote/.test(tag) ? Array.from({ length: 1 + Math.floor(next() * 3) }, () => block(depth + 1)).join("") : `${words()} ${inline()} ${words()}`;
    return `<${tag} style="${style}">${inside}</${tag}>`;
  };
  return `<!doctype html><style>body{font:${pick(14, 16, 18)}px/${pick("normal", "1.5", "24px")} ${pick("Arial", "Georgia", "Verdana", "Times New Roman")};width:${pick(200, 360, 700)}px;margin:${pick(0, 8)}px}</style>
    <main>${Array.from({ length: 10 }, () => block(0)).join("")}</main>`;
};

test("prose that is not measured needed no repair", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    let skipped = 0, streamed = 0, repaired = 0;
    const check = async (seed) => {
      const results = [];
      for (const measured of [false, true]) {
        const page = await openPage(browser, pageFor(seed), { settings: { layoutRepair: true }, eager: true, viewport: { width: 800, height: 500 }, beforeContent: (page) => page.evaluate((measured) => {
          const create = LexendLayout.create;
          globalThis.__skipped = globalThis.__streamed = 0;
          globalThis.LexendLayout = { create: (options) => {
            const layout = create(options);
            return { ...layout,
              isProse: (...values) => { const answer = !measured && layout.isProse(...values); __skipped += answer; return answer; },
              grewFreely: (...values) => { const answer = !measured && layout.grewFreely(...values); __streamed += answer; return answer; } };
          } };
        }, measured) });
        try {
          await page.waitForTimeout(150);
          await settled(page);
          // Three bursts of text and list items, each followed by a pass.
          for (let burst = 0; burst < 3; burst++) {
            await page.evaluate(({ seed, burst }) => {
              const pick = (selector) => { const all = [...document.querySelectorAll(selector)].slice(0, 12); return all[(seed * 7 + burst * 5) % all.length]; };
              pick("main p")?.append(" and some more words that arrived later");
              if (burst === 1) pick("main ul")?.insertAdjacentHTML("beforeend", "<li>Another <b>point</b> to make</li>");
            }, { seed, burst });
            await page.waitForTimeout(130);
            await settled(page);
          }
          results.push(await page.evaluate(() => [...document.querySelectorAll("main,main *")].map((element) => `${element.localName} ${element.getAttribute("style")} ${element.getAttribute("data-lexend-layout-repair")}`)));
          if (!measured) { skipped += await page.evaluate(() => __skipped); streamed += await page.evaluate(() => __streamed); }
        } finally { await page.close(); }
      }
      if (results[1].some((line) => !line.endsWith(" null"))) repaired++;
      assert.deepEqual(results[0], results[1], `seed ${seed}`);
    };
    const from = Number(process.env.PROSE_SEED ?? 1), count = Number(process.env.PROSE_PAGES ?? 60), queue = Array.from({ length: count }, (_, i) => from + i), failures = [];
    await Promise.all(Array.from({ length: 4 }, async () => { for (let seed; (seed = queue.shift()) !== undefined;) await check(seed).catch((error) => failures.push(error)); }));
    if (failures.length) { console.log(failures.length, "of", count, "pages differ"); throw failures[0]; }
    assert.ok(skipped > count / 5, `${skipped} branches were prose`);
    assert.ok(streamed > count / 20, `${streamed} times text grew freely`);
    assert.ok(repaired > count / 10, `${repaired} pages needed a repair`);
    if (process.env.PROSE_PAGES) console.log({ skipped, streamed, repaired });
  } finally { await browser.close(); }
});
