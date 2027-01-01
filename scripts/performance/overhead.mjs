// What Lexend itself costs a page's main thread. The built extensions of a
// base commit and of the working tree run in real Chromium, next to the same
// browser without an extension, and only the difference is reported.
//
// Usage: node scripts/performance/overhead.mjs [--base REF | --skip-base] [--rounds 5] [--only name]
//   [--settings '{"layoutRepair":true}'] [--workers 4] [--json] [--profile]
//
// added  thread time with the extension minus without it: everything, including
//        styles and layout that only exist because of it, but no more exact
//        than `noise`, which is the same difference between two runs without.
// own    time inside the extension's scripts, with any style and layout they
//        force, taken from a trace. Exact to a few microseconds.
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: {
  base: { type: 'string', default: 'HEAD' }, rounds: { type: 'string', default: '5' }, workers: { type: 'string', default: '4' },
  only: { type: 'string' }, settings: { type: 'string', default: '{}' }, json: { type: 'boolean', default: false },
  profile: { type: 'boolean', default: false }, 'skip-base': { type: 'boolean', default: false }
} });
const settings = JSON.parse(values.settings);

// ---- Pages ---------------------------------------------------------------

const lorem = 'Careful typography makes everyday pages easier to read, and patient spacing helps. ';
const article = (i) => `<article class="card c${i % 7}"><h2>Chapter ${i}</h2><div class="meta"><span class="who">Author ${i}</span>
  <time>1 May</time></div><p>${lorem.repeat(2)}<a href="#">Follow the details</a> and <em>keep</em> reading.</p>
  <ul><li>First point</li><li>Second point</li></ul><div class="row"><button class="btn">Read</button><i class="icon">home</i><input value="x"></div></article>`;
const styles = `*{box-sizing:border-box} body{font:16px/1.5 Inter,Arial,sans-serif;margin:0} h2{font-family:Georgia,serif;font-size:1.4em}
  .who,.btn{font-family:Roboto,Arial,sans-serif} .icon{font-family:"Material Icons"} pre{font:14px monospace}
  .card{padding:12px} .row{display:flex;gap:8px} .c3 .meta{color:#555} body.dark{background:#111;color:#eee}`;
// Rules for components this page does not use, as on most large sites.
const unused = Array.from({ length: 5000 }, (_, i) => `.u${i} .v${i % 90}:hover{color:#${100 + i % 900};margin:${i % 40}px;padding:2px${i % 25 ? '' : ';font-family:Roboto,sans-serif'}}`).join('\n');
const head = { inline: `<style>${styles}</style>`, large: `<style>${unused}</style><style>${styles}</style>`,
  foreign: (port) => `<link rel="stylesheet" href="http://localhost:${port}/styles.css">` };
const page = ({ cards, css = 'inline' }, port) => [`<!doctype html><html><head>${typeof head[css] === 'function' ? head[css](port) : head[css]}</head>`,
  `<body><main id="feed">${Array.from({ length: cards }, (_, i) => article(i)).join('')}</main>
<pre>${Array.from({ length: 400 }, (_, i) => `<span>const v${i} = ${i};</span>\n`).join('')}</pre></body></html>`];

// Each action runs after the page settles. Its whole cost, including any work
// the extension postpones, is collected over the settling period that follows.
const actions = {
  'theme class toggle': () => document.body.classList.toggle('dark', true),
  'one card added': () => document.querySelector('#feed').append(document.querySelector('.card').cloneNode(true)),
  'text streamed': async () => {
    const text = document.querySelector('#feed p').firstChild;
    for (let i = 0; i < 60; i++) { text.data += 'word '; await new Promise(requestAnimationFrame); }
  },
  'elements streamed': async () => {
    const list = document.querySelector('#feed ul');
    for (let i = 0; i < 60; i++) { const item = document.createElement('li'); item.textContent = 'One more point'; list.append(item); await new Promise(requestAnimationFrame); }
  },
  'class changes on 60 frames': async () => {
    const card = document.querySelectorAll('.card')[3];
    // Ends on another class than it began with: a change that is taken back needs no work.
    for (let i = 1; i <= 60; i++) { card.className = `card c${i % 7}`; await new Promise(requestAnimationFrame); }
  },
  'scroll five screens': async () => {
    for (let i = 0; i < 50; i++) { scrollBy(0, 80); await new Promise(requestAnimationFrame); }
  },
  'window resize': null,
  'keyboard focus move': () => { const all = document.querySelectorAll('.btn'); all[1].focus(); all[2].focus(); }
};
const cases = [
  // Stylesheets and text arrive one after the other, as over a network.
  { name: 'page load, 2k elements', cards: 130, arrives: 40 },
  { name: 'page load, 12k elements', cards: 800, arrives: 40 },
  // All at once, faster than any extension can read its settings.
  { name: 'instant load, 2k elements', cards: 130 },
  { name: 'instant load, 12k elements', cards: 800 },
  { name: 'page load, 5k more rules', cards: 130, css: 'large', arrives: 40 },
  // Rules that no script is allowed to read.
  { name: 'page load, foreign CSS', cards: 130, css: 'foreign', arrives: 40 },
  ...Object.keys(actions).map((name) => ({ name, cards: 800, action: name }))
].filter(({ name }) => !values.only || values.only.split(',').some((part) => name.includes(part)));

const server = createServer(async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://x');
  if (pathname === '/styles.css') { response.writeHead(200, { 'content-type': 'text/css' }); response.end(styles); return; }
  if (pathname !== '/') { response.writeHead(404); response.end(); return; }
  const item = cases[Number(searchParams.get('case'))], [start, rest] = page(item, server.address().port);
  response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  if (!item.arrives) { response.end(start + rest); return; }
  response.write(start + ' '.repeat(1100));
  await new Promise((resolve) => setTimeout(resolve, item.arrives));
  response.end(rest);
});

// ---- Browsers ------------------------------------------------------------

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const launch = async (directory) => {
  const profile = await mkdtemp(join(tmpdir(), 'lexend-overhead-'));
  const context = await chromium.launchPersistentContext(profile, { channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 },
    ...directory ? { args: [`--disable-extensions-except=${directory}`, `--load-extension=${directory}`], ignoreDefaultArgs: ['--disable-extensions'] } : {} });
  if (directory) {
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    await wait(300);
    await worker.evaluate((values) => chrome.storage.sync.set(values), settings);
  }
  const tab = await context.newPage(), client = await context.newCDPSession(tab);
  tab.on('pageerror', (error) => console.warn(error.stack));
  // CPU time of the page's thread: other programs on the machine do not count.
  await client.send('Performance.enable', { timeDomain: 'threadTicks' });
  return { tab, client, directory, close: async () => { await context.close(); await rm(profile, { recursive: true, force: true }); } };
};
// Counted from the start of the current document.
const read = async ({ client }) => {
  const { metrics } = await client.send('Performance.getMetrics');
  const get = (name) => metrics.find((entry) => entry.name === name).value * 1000;
  return { task: get('TaskDuration'), script: get('ScriptDuration'), style: get('RecalcStyleDuration'), layout: get('LayoutDuration') };
};
// Repair spreads its work over pauses of up to 800 ms. Every version waits for
// equally long, so that an idle page costs each of them the same.
const settling = settings.layoutRepair ? 1600 : 500;
const run = async (browser, item, around = (callback) => callback()) => {
  const { tab, directory } = browser;
  const load = async () => { await tab.goto(`http://127.0.0.1:${server.address().port}/?case=${cases.indexOf(item)}`); await wait(settling); };
  // An extension that does nothing would look infinitely fast.
  const verify = async () => {
    const wrong = await tab.evaluate((converted) => [['p', true], ['a', true], ['li', true], ['.who', true], ['.btn', true], ['input', true], ['h2', false], ['.icon', false], ['pre span', false]]
      .filter(([selector, expected]) => [...document.querySelectorAll(selector)].some((element) => getComputedStyle(element).fontFamily.startsWith('"Lexend for the Web"') !== (converted && expected)))
      .map(([selector]) => selector), Boolean(directory));
    if (wrong.length) throw new Error(`${item.name}: wrong typography on ${wrong.join(', ')}`);
  };
  if (!item.action) {
    await around(load);
    const cost = await read(browser);
    await verify();
    return cost;
  }
  await load();
  // Garbage from loading would be collected in the middle of some actions.
  await browser.client.send('HeapProfiler.collectGarbage');
  await wait(100);
  const before = await read(browser);
  await around(async () => {
    if (actions[item.action]) await tab.evaluate(`(${actions[item.action]})()`);
    else await tab.setViewportSize({ width: 1000, height: 800 });
    await wait(settling);
  });
  const after = await read(browser);
  await verify();
  if (!actions[item.action]) await tab.setViewportSize({ width: 1280, height: 800 });
  return Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));
};
// Time inside calls into the extension's scripts, and what was called longest.
const traceOwn = async (browser, item) => {
  const { client } = browser, events = [], collect = ({ value }) => events.push(...value);
  client.on('Tracing.dataCollected', collect);
  await run(browser, item, async (callback) => {
    await client.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'v8', 'extensions', 'blink'] } });
    await callback();
    const complete = new Promise((resolve) => client.once('Tracing.tracingComplete', resolve));
    await client.send('Tracing.end');
    await complete;
  });
  client.off('Tracing.dataCollected', collect);
  // Compiling and running, then every later callback. Calls do not overlap,
  // except where one of them is nested in another.
  const calls = events.filter((event) => event.ph === 'X' && /^(?:FunctionCall|EvaluateScript|v8\.compile|v8\.run|ScriptInjection::InjectJs)$/.test(event.name)
    && (event.name === 'ScriptInjection::InjectJs' || JSON.stringify(event.args).includes('chrome-extension://'))).sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  let total = 0;
  const ends = new Map(), names = new Map();
  for (const { pid, tid, ts, dur, tdur = dur, name, args } of calls) {
    const thread = `${pid}:${tid}`;
    if (ts < (ends.get(thread) ?? 0)) continue;
    ends.set(thread, ts + dur);
    total += tdur / 1000;
    const label = args.data?.functionName ? `${args.data.functionName}:${args.data.lineNumber}` : name;
    names.set(label, (names.get(label) ?? 0) + tdur / 1000);
  }
  return { total, calls: [...names].sort((a, b) => b[1] - a[1]).slice(0, 8) };
};

// ---- Comparison ----------------------------------------------------------

const sources = await mkdtemp(join(tmpdir(), 'lexend-overhead-builds-'));
const buildFrom = async (name) => {
  const directory = join(sources, name);
  if (name === 'base') {
    execFileSync('sh', ['-c', 'mkdir -p "$1" && git archive "$2" | tar -x -C "$1"', 'sh', directory, values.base], { cwd: root });
    execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: directory });
    return join(directory, 'dist/chrome');
  }
  execFileSync(process.execPath, ['scripts/build.mjs', '--ui-tests'], { cwd: root });
  await cp(join(root, 'dist/ui-tests/build/chrome'), directory, { recursive: true });
  return directory;
};
const median = (list) => { const sorted = [...list].sort((a, b) => a - b), middle = sorted.length >> 1; return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2; };
const versions = { none: null, control: null, ...values['skip-base'] ? {} : { base: await buildFrom('base') }, now: await buildFrom('now') };
const measure = async (item) => {
  const browsers = {}, samples = {}, own = {};
  try {
    for (const [name, directory] of Object.entries(versions)) { browsers[name] = await launch(directory); samples[name] = []; }
    for (const browser of Object.values(browsers)) await run(browser, item);
    for (let round = 0; round < Number(values.rounds); round++) for (const name of Object.keys(browsers)) samples[name].push(await run(browsers[name], item));
    for (const name of ['base', 'now']) if (browsers[name]) {
      const traces = [];
      for (let round = 0; round < 3; round++) traces.push(await traceOwn(browsers[name], item));
      own[name] = traces.sort((a, b) => a.total - b.total)[1];
    }
  } finally { await Promise.all(Object.values(browsers).map((browser) => browser.close())); }
  const at = (name, key) => median(samples[name].map((sample) => sample[key]));
  const cost = (name) => ({ ...Object.fromEntries(['task', 'script', 'style', 'layout'].map((key) => [key, at(name, key) - at('none', key)])), own: own[name]?.total, calls: own[name]?.calls });
  return { scenario: item.name, page: at('none', 'task'), noise: Math.abs(at('control', 'task') - at('none', 'task')), before: versions.base ? cost('base') : null, now: cost('now') };
};
await new Promise((resolve) => server.listen(0, resolve));
const rows = [], queue = [...cases];
try {
  await Promise.all(Array.from({ length: Number(values.workers) }, async () => {
    for (let item; (item = queue.shift());) rows[cases.indexOf(item)] = await measure(item);
  }));
} finally { server.close(); await rm(sources, { recursive: true, force: true }); }
if (values.json) console.log(JSON.stringify(rows, null, 1));
else for (const { scenario, page, noise, before, now } of rows) {
  const show = (cost) => `${cost.task.toFixed(1).padStart(7)} (style ${cost.style.toFixed(1)}, layout ${cost.layout.toFixed(1)}) own ${cost.own.toFixed(3).padStart(8)}`;
  console.log(`${scenario.padEnd(27)} page ${page.toFixed(0).padStart(4)} ms, noise ${noise.toFixed(1)} |${before ? ` before ${show(before)} |` : ''} now ${show(now)}${before ? ` | own ${(before.own / now.own).toFixed(0)}x less` : ''}`);
  if (values.profile) for (const [name, cost] of Object.entries({ before, now })) for (const [call, ms] of cost?.calls ?? []) console.log(`    ${name.padEnd(7)}${ms.toFixed(3).padStart(9)} ms ${call}`);
}
