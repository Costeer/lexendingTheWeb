// What Lexend itself costs a page: every scenario runs without the extension
// and with each runtime, and only the difference is reported.
// Usage: node scripts/performance/overhead.mjs [--base REF | --skip-base] [--rounds 3] [--only name] [--settings '{}'] [--profile]
// With --without '{"layoutRepair":false}', the reference is the working tree with those settings instead of no extension.
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { values } = parseArgs({ options: {
  base: { type: 'string', default: 'HEAD' }, rounds: { type: 'string', default: '3' },
  only: { type: 'string' }, without: { type: 'string' }, settings: { type: 'string', default: '{}' }, json: { type: 'boolean', default: false },
  profile: { type: 'boolean', default: false }, 'skip-base': { type: 'boolean', default: false }
} });

const lorem = 'Careful typography makes everyday pages easier to read, and patient spacing helps. ';
const article = (i) => `<article class="card c${i % 7}"><h2>Chapter ${i}</h2><div class="meta"><span class="who">Author ${i}</span>
  <time>1 May</time></div><p>${lorem.repeat(2)}<a href="#">Follow the details</a> and <em>keep</em> reading.</p>
  <ul><li>First point</li><li>Second point</li></ul><div class="row"><button class="btn">Read</button><i class="icon">home</i><input value="x"></div></article>`;
const page = (count) => `<!doctype html><html><head><style>
  *{box-sizing:border-box} body{font:16px/1.5 Inter,Arial,sans-serif;margin:0} h2{font-family:Georgia,serif;font-size:1.4em}
  .who,.btn{font-family:Roboto,Arial,sans-serif} .icon{font-family:"Material Icons"} pre{font:14px monospace}
  .card{padding:12px} .row{display:flex;gap:8px} .c3 .meta{color:#555} body.dark{background:#111;color:#eee}
</style></head><body><main id="feed">${Array.from({ length: count }, (_, i) => article(i)).join('')}</main>
<pre>${Array.from({ length: 400 }, (_, i) => `<span>const v${i} = ${i};</span>\n`).join('')}</pre></body></html>`;

// Each action runs after the page settles. Its whole cost, including any work
// the runtime postpones, is collected over the settling period that follows.
const actions = {
  'theme class toggle': (n) => document.body.classList.toggle('dark', n % 2 === 0),
  'one card added': () => document.querySelector('#feed').append(document.querySelector('.card').cloneNode(true)),
  'text streamed': async () => {
    const text = document.querySelector('#feed p').firstChild;
    for (let i = 0; i < 60; i++) { text.data += 'word '; await new Promise(requestAnimationFrame); }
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
  { name: 'page load, 2k elements', cards: 130 },
  { name: 'page load, 12k elements', cards: 800 },
  ...Object.keys(actions).map((name) => ({ name, cards: 800, action: name }))
].filter(({ name }) => !values.only || name.includes(values.only));

const loadRuntime = async (source) => {
  const read = source === null ? (path) => readFile(resolve(root, path), 'utf8')
    : (path) => execFileSync('git', ['show', `${source}:${path}`], { cwd: root, encoding: 'utf8', maxBuffer: 2e7 });
  const manifest = JSON.parse(await read('manifests/manifest.chrome.json'));
  // Main-world discovery runs first in the browser too.
  const scripts = [...manifest.content_scripts].reverse().flatMap(({ js }) => js);
  return { read, script: (await Promise.all(scripts.map(read))).join('\n;\n') };
};
const mock = (settings) => {
  globalThis.__state = [];
  globalThis.chrome = {
    runtime: { id: 'x', getURL: (path) => `http://overhead.test/${path}`, sendMessage: async () => {},
      onMessage: { addListener: (fn) => __state.push(fn) } },
    storage: { sync: { get: async () => ({ ...settings }) }, onChanged: { addListener() {} } }
  };
};
const run = async (browser, runtime, { cards, action }, settings = values.settings) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const tab = await context.newPage();
    await tab.route('**/*', async (route) => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (!path) return route.fulfill({ body: page(cards), contentType: 'text/html' });
      if (/\.woff2$/.test(path)) return route.fulfill({ body: await readFile(resolve(root, path)), contentType: 'font/woff2' });
      // Relative imports resolve against this page instead of the extension.
      if (runtime && /\.js$/.test(path)) return route.fulfill({ body: await runtime.read(path.includes('/') ? path : `src/${path}`), contentType: 'text/javascript' });
      return route.abort();
    });
    if (runtime) {
      await tab.addInitScript(mock, JSON.parse(settings));
      await tab.addInitScript(runtime.script);
    }
    tab.on('console', (message) => { if (message.type() === 'warning') console.warn(message.text()); });
    tab.on('pageerror', (error) => console.warn(error.stack));
    const client = await context.newCDPSession(tab);
    // CPU time of the page's thread: other programs on the machine do not count.
    await client.send('Performance.enable', { timeDomain: 'threadTicks' });
    const read = async () => {
      const { metrics } = await client.send('Performance.getMetrics');
      const get = (name) => metrics.find((entry) => entry.name === name).value * 1000;
      return { task: get('TaskDuration'), script: get('ScriptDuration'), style: get('RecalcStyleDuration'), layout: get('LayoutDuration') };
    };
    // The runtime can postpone work behind a cooldown, so quiet is not enough:
    // it must also report that nothing is pending.
    const settle = async () => {
      let previous = await read(), quiet = 0;
      for (const end = Date.now() + 30000; Date.now() < end && quiet < 3;) {
        await tab.waitForTimeout(100);
        const now = await read(), pending = runtime && await tab.evaluate(() => {
          let state;
          __state.forEach((fn) => fn({ type: 'LEXEND_GET_STATE' }, null, (value) => { state = value; }));
          return state?.pending ?? false;
        });
        quiet = !pending && now.task - previous.task < 1.5 ? quiet + 1 : 0;
        previous = now;
      }
      return previous;
    };
    if (values.profile) { await client.send('Profiler.enable'); await client.send('Profiler.setSamplingInterval', { interval: 100 }); await client.send('Profiler.start'); }
    const start = await read();
    await tab.goto('http://overhead.test/');
    let before = await settle();
    // A runtime that does nothing would look infinitely fast.
    const verify = async () => {
      const wrong = await tab.evaluate((converted) => {
        const lexend = (element) => getComputedStyle(element).fontFamily.startsWith('"Lexend for the Web"');
        return [['p', true], ['a', true], ['li', true], ['.who', true], ['.btn', true], ['h2', false], ['.icon', false], ['pre span', false]]
          .filter(([selector, expected]) => [...document.querySelectorAll(selector)].some((element) => lexend(element) !== (converted && expected)))
          .map(([selector]) => {
            const all = [...document.querySelectorAll(selector)], first = all.findIndex((element) => getComputedStyle(element).fontFamily !== getComputedStyle(all.at(-1)).fontFamily);
            return `${selector} (differs from last at ${first} of ${all.length}; ${getComputedStyle(all[0]).fontFamily}; ${all.filter((element) => element.hasAttribute('data-lexend')).length} marked)`;
          });
      }, runtime !== null);
      if (wrong.length) throw new Error(`Wrong typography on: ${wrong.join(', ')}`);
    };
    await verify();
    if (values.profile && !action && runtime) await report(client);
    if (!action) return Object.fromEntries(Object.keys(before).map((key) => [key, before[key] - start[key]]));
    if (values.profile) { await client.send('Profiler.stop'); await client.send('Profiler.start'); }
    if (actions[action]) await tab.evaluate(`(${actions[action]})(0)`);
    else await tab.setViewportSize({ width: 1000, height: 800 });
    const after = await settle();
    if (values.profile && runtime) await report(client);
    await verify();
    return Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));
  } finally { await context.close(); }
};
// Self time per function, for finding out where a cost comes from.
const report = async (client) => {
  const { profile } = await client.send('Profiler.stop'), self = new Map();
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + profile.timeDeltas[i] / 1000));
  const totals = new Map();
  for (const { id, callFrame } of profile.nodes) {
    const name = `${callFrame.functionName || '(anonymous)'}:${callFrame.lineNumber + 1}`;
    if (!/^\((program|idle|root)/.test(name)) totals.set(name, (totals.get(name) ?? 0) + (self.get(id) ?? 0));
  }
  console.log([...totals].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([name, ms]) => `  ${ms.toFixed(1).padStart(7)} ms ${name}`).join('\n'));
};
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

const versions = { none: values.without ? await loadRuntime(null) : null, ...(values['skip-base'] ? {} : { base: await loadRuntime(values.base) }), now: await loadRuntime(null) };
const measure = async (item) => {
  // One browser per scenario; its versions run in turn, after a warm-up.
  const browser = await chromium.launch(), samples = { none: [], base: [], now: [] };
  try {
    await run(browser, null, item);
    for (let round = 0; round < Number(values.rounds); round++) {
      for (const [name, runtime] of Object.entries(versions)) samples[name].push(await run(browser, runtime, item, name === 'none' ? values.without : undefined));
    }
  } finally { await browser.close(); }
  const at = (name, key) => median(samples[name].map((sample) => sample[key]));
  const cost = (name) => Object.fromEntries(['task', 'script', 'style', 'layout'].map((key) => [key, at(name, key) - at('none', key)]));
  return { scenario: item.name, page: at('none', 'task'), before: versions.base ? cost('base') : null, now: cost('now') };
};
const rows = [], queue = [...cases];
await Promise.all(Array.from({ length: 2 }, async () => {
  for (let item; (item = queue.shift());) rows[cases.indexOf(item)] = await measure(item);
}));
if (values.json) console.log(JSON.stringify(rows, null, 1));
else for (const { scenario, page, before, now } of rows) {
  const show = (cost) => `${cost.task.toFixed(1).padStart(8)} ms (js ${cost.script.toFixed(1)}, style ${cost.style.toFixed(1)}, layout ${cost.layout.toFixed(1)})`;
  console.log(`${scenario.padEnd(27)} page ${page.toFixed(0).padStart(4)} ms |${before ? ` before +${show(before)} |` : ''} now +${show(now)}`);
}
