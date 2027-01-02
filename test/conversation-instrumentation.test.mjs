import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { chromium } from 'playwright';
import { contentProbeAnchors, instrumentContent, replaceExactlyOnce } from './helpers/conversation.mjs';
import { openPage } from './helpers/page.mjs';

const source = await readFile(new URL('../src/content.js', import.meta.url), 'utf8');

test('every content probe rejects absent and duplicate anchors', () => {
  assert.doesNotThrow(() => instrumentContent(source));
  for (const [name, needle] of Object.entries(contentProbeAnchors)) {
    assert.throws(() => instrumentContent(source.replace(needle, '/* removed anchor */')),
      new RegExp(`Cannot instrument ${name}: expected exactly one match, found 0`));
    assert.throws(() => instrumentContent(`${source}\n${needle}`),
      new RegExp(`Cannot instrument ${name}: expected exactly one match, found 2`));
  }
});

test('incoming counter detects a new branch and rejects repeated text scanning', async () => {
  const browser = await chromium.launch();
  try {
    const broken = replaceExactlyOnce(source,
      'if (parent && /\\S/.test(target.data)) newText(parent);',
      'if (parent) incoming.add(parent), checked = new WeakSet();', 'expensive text scanning');
    for (const [label, runtime] of [['current', source], ['expensive control', broken]]) {
      const page = await openPage(browser, '<!doctype html><style>body{font:16px Arial}</style><main>Streaming: '
        + '<p>Existing reply</p>'.repeat(200) + '</main>', { engine: 'elements', transform: () => instrumentContent(runtime) });
      try {
        const result = await page.evaluate(async () => {
          const main = document.querySelector('main'), before = __probe.inspected;
          for (let i = 0; i < 10; i++) { main.firstChild.data += 'word '; await Promise.resolve(); }
          const streaming = __probe.inspected - before, beforeBranch = __probe.inspected;
          main.insertAdjacentHTML('beforeend', '<p id="new-reply">New reply <code>const value = true;</code></p>');
          await Promise.resolve();
          return { streaming, branch: __probe.inspected - beforeBranch, family: __family('#new-reply'), code: __family('#new-reply code') };
        });
        assert.match(result.family, /Lexend/);
        assert.doesNotMatch(result.code, /Lexend/);
        if (label === 'current') {
          assert.equal(result.streaming, 0, 'existing text is never measured again');
          assert.equal(result.branch, 2, 'only the new elements are measured');
        } else assert.ok(result.streaming > 200, `the broken source really scans the replies: ${result.streaming}`);
      } finally { await page.close(); }
    }
  } finally { await browser.close(); }
});
