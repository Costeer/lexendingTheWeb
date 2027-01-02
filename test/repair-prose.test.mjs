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
  const label = () => Array.from({ length: 1 + Math.floor(next() * 3) }, () => pick("Read", "Save", "MMMM", "more", "incomprehensibilities")).join(" ");
  const look = (...styles) => `style="${styles.filter(Boolean).join(";")}"`;
  const control = () => chance(0.3) ? `<input ${pick("value", "placeholder")}="${label()}" ${look(chance(0.3) && `width:${pick(40, 70, 120)}px`)}>`
    : `<${pick("button", "button", 'a role="button" href="#"')} ${look(chance(0.2) && `width:${pick(50, 80, 120)}px`, chance(0.15) && `height:${pick(20, 30, 44)}px`, chance(0.15) && "white-space:nowrap", chance(0.1) && "overflow:hidden",
      chance(0.2) && `padding:${pick("0", "4px 12px", "10px 16px 2px")}`, chance(0.2) && `font:${pick("inherit", "14px Arial", "700 18px Georgia")}`, chance(0.1) && "display:flex", chance(0.1) && "line-height:1", chance(0.4) && "margin:0")}>${label()}</button>`.replace(/(<a [^]*)<\/button>$/, "$1</a>");
  const row = () => `<div ${look("display:flex", chance(0.5) && `gap:${pick(4, 8)}px`, chance(0.2) && "flex-wrap:wrap", chance(0.2) && `width:${pick(120, 200, 300)}px`, chance(0.15) && "justify-content:space-between", chance(0.2) && "align-items:center", chance(0.1) && `height:${pick(24, 32, 40)}px`)}>${
    Array.from({ length: 1 + Math.floor(next() * 4) }, () => chance(0.6) ? control() : pick(`<i>${label()}</i>`, `<span>${words()}</span>`, `<div><b>${label()}</b></div>`)).join("")}</div>`;
  const block = (depth) => {
    if (depth && chance(0.25)) return chance(0.6) ? row() : `<div>${control()} ${chance(0.5) ? control() : ""}</div>`;
    const plain = depth === 0 ? (calm = !chance(rough)) : calm, style = plain ? "" : [chance(0.15) && `width:${pick(90, 160, 240, 380)}px`, chance(0.08) && `height:${pick(20, 24, 48, 96)}px`, chance(0.08) && `overflow:${pick("hidden", "auto")}`,
      chance(0.06) && "white-space:nowrap", chance(0.05) && "text-overflow:ellipsis", chance(0.05) && `display:${pick("flex", "inline-block", "grid")}`, chance(0.06) && `max-height:${pick(30, 60)}px`,
      chance(0.1) && "overflow-wrap:anywhere", chance(0.1) && `font-size:${pick(12, 22, 30, 44)}px`, chance(0.12) && `line-height:${pick("20px", "1.1", "2")}`, chance(0.08) && `background:${pick("#fff", "#eee", "#111")}`,
      chance(0.06) && `color:${pick("#eee", "#222", "#fff")}`, chance(0.05) && `float:${pick("left", "right")}`, chance(0.04) && "position:absolute", chance(0.05) && `padding:${pick(4, 20, "4px 40")}px`, chance(0.06) && `letter-spacing:${pick(1, 4, 12)}px`, chance(0.05) && "text-transform:uppercase",
      chance(0.05) && pick("word-break:break-all", "hyphens:auto"), chance(0.05) && "border:4px solid"].filter(Boolean).join(";");
    const tag = depth > 2 ? "p" : pick("p", "p", "p", "h1", "h2", "h3", "ul", "div", "div", "blockquote", "section");
    const inside = tag === "ul" ? Array.from({ length: 1 + Math.floor(next() * 4) }, () => `<li>${words()} ${inline()}</li>`).join("")
      : /div|section|blockquote/.test(tag) ? Array.from({ length: 1 + Math.floor(next() * 3) }, () => block(depth + 1)).join("") : `${words()} ${inline()} ${words()}`;
    return `<${tag}${!plain && tag === "div" && chance(0.05) ? " role=dialog" : ""} style="${style}">${inside}</${tag}>`;
  };
  return `<!doctype html><style>body{font:${pick(14, 16, 18)}px/${pick("normal", "1.5", "24px")} ${pick("Arial", "Georgia", "Verdana", "Times New Roman")};width:${pick(200, 360, 700)}px;margin:${pick(0, 8)}px}</style>
    <main>${Array.from({ length: 10 }, () => block(0)).join("")}</main>`;
};

// Pages that look like plain prose, and need a repair all the same.
const traps = [
  '<h2 style="width:400px;font:700 48px/1.5 Arial;letter-spacing:10px;overflow-wrap:anywhere">COMMUNITY</h2>',
  '<h2 style="width:315px;font:700 32px/1.5 Arial;overflow-wrap:anywhere">WWWWWWWWWW</h2>',
  '<div style="width:140px"><p style="word-break:break-all">Read the nice <a href="#">details</a> now</p></div>',
  '<div style="height:24px;padding:20px;width:172px"><p style="margin:0">MMMM MMMM MMMM</p></div>',
  '<div style="display:flex;align-items:flex-end;height:24px;padding:20px;width:172px"><p style="margin:0">MMMM MMMM MMMM</p></div>',
  '<div role="dialog" style="position:relative;width:172px"><p>MMMM MMMM MMMM</p><button>OK</button></div>',
  '<div style="display:flex;align-items:center"><button style="font:18px Arial">Submit</button><button style="font:14px Arial;height:26px">More</button></div>',
  `<div style="width:262px;padding:0 52px"><p style="border:4px solid;margin:0">${"Careful typography makes everyday pages easier to read. ".repeat(4)}</p></div>`,
  '<section><div style="width:172px;height:24px;padding:20px;border-bottom:16px solid;line-height:16px">MMMM MMMM MMMM</div></section><div style="height:1500px">End</div>',
  '<div style="width:172px;height:30px;padding-bottom:16px;line-height:18px">MMMM MMMM MMMM</div><div style="height:1500px">End</div>',
  '<style>html body{color:#fff;background:#111 url(data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=)}</style><section style="width:220px"><p>MMMM MMMM MMMM MMMM</p></section><div style="height:1500px">End</div>'
].map((body) => `<!doctype html><style>body{width:600px;font:16px/24px Arial}</style><main>${body}</main>`);

test("prose that is not measured needed no repair", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    let skipped = 0, streamed = 0, repaired = 0;
    const check = async (seed) => {
      const results = [];
      for (const measured of [false, true]) {
        const page = await openPage(browser, (traps[-seed - 1] ?? pageFor(seed)).replace(/<\w+(?= style="[^"]*height:\d)/g, "$& data-height"), { settings: { layoutRepair: true }, eager: true, viewport: { width: 800, height: 500 }, beforeContent: (page) => page.evaluate((measured) => {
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
          // Freeing a box without a height of its own changes nothing, so only
          // its place and size count there.
          results.push(await page.evaluate(() => [...document.querySelectorAll("main,main *")].map((element) => {
            const box = element.getBoundingClientRect(), repair = element.getAttribute("data-lexend-layout-repair");
            const free = !element.hasAttribute("data-height"), style = (element.getAttribute("style") ?? "").replace(free ? /(?:max-)?height: (?:auto|none) !important;/g : /$^/, "").replace(/\s/g, "").replace(/;$/, "");
            return `${element.localName} ${[box.left, box.top, box.width, box.height].map((value) => Math.round(value * 4) / 4)} ${style} ${free && repair === "expand" ? null : repair}`;
          })));
          if (!measured) { skipped += await page.evaluate(() => __skipped); streamed += await page.evaluate(() => __streamed); }
        } finally { await page.close(); }
      }
      if (results[1].some((line) => !line.endsWith(" null"))) repaired++;
      assert.deepEqual(results[0], results[1], `seed ${seed}`);
    };
    const from = Number(process.env.PROSE_SEED ?? 1), count = Number(process.env.PROSE_PAGES ?? 60), queue = [...traps.map((_, i) => -i - 1), ...Array.from({ length: count }, (_, i) => from + i)], failures = [];
    await Promise.all(Array.from({ length: 4 }, async () => { for (let seed; (seed = queue.shift()) !== undefined;) await check(seed).catch((error) => failures.push(error)); }));
    if (failures.length) { console.log(failures.length, "of", count, "pages differ"); throw failures[0]; }
    assert.ok(skipped > count / 5, `${skipped} branches were prose`);
    assert.ok(streamed > count / 20, `${streamed} times text grew freely`);
    assert.ok(repaired > count / 10, `${repaired} pages needed a repair`);
    if (process.env.PROSE_PAGES) console.log({ skipped, streamed, repaired });
  } finally { await browser.close(); }
});
