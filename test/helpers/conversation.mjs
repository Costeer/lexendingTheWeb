// Synthetic conversation; this is not a saved ChatGPT DOM or evidence that
// ChatGPT uses this particular author observer.
export const conversationHtml = ({ turns = 120, feedback = true, containment = false } = {}) => `<!doctype html>
<style>
  body {font:16px/24px Arial} main {width:720px} article {padding:12px;${containment ? 'content-visibility:auto;contain-intrinsic-size:auto 250px;' : ''}}
  p {margin:0} pre {font:14px/20px monospace}
</style>
<span id="author-label" style="color:rgb(12, 34, 56)">Conversation actions</span>
<main>${Array.from({ length: turns }, (_, i) => `<article><h2>Reply ${i}</h2>
<p>Install the application and check its release settings. ${'Read the instructions carefully. '.repeat(8)}</p>
<pre><code>${'const value = true;\n'.repeat(8)}</code></pre><button>Copy response</button></article>`).join('')}</main>
<textarea aria-label="Message"></textarea>
<script>
  globalThis.__authorWrites = 0;
  const label = document.querySelector('#author-label');
  globalThis.__authorStyle = label.style.cssText;
  globalThis.__authorObserver = new MutationObserver(() => {
    // Idempotent without Lexend. This models a style-prop owner responding to
    // extension writes, including a whole-attribute replacement.
    if (label.style.cssText !== __authorStyle) {
      __authorWrites++;
      label.style.cssText = __authorStyle;
    }
  });
  ${feedback ? "__authorObserver.observe(label, {attributes:true, attributeFilter:['style']});" : ''}
</script>`;

// Exact source anchors deliberately fail closed when the runtime is refactored.
// An absent or ambiguous probe must never turn a zero-work assertion into a pass.
export const replaceExactlyOnce = (source, needle, replacement, label = needle) => {
  if (!needle) throw new Error('Instrumentation anchor must not be empty');
  const count = source.split(needle).length - 1;
  if (count !== 1) throw new Error(`Cannot instrument ${label}: expected exactly one match, found ${count}`);
  return source.replace(needle, () => replacement);
};

export const contentProbeAnchors = {
  inspected: '    checked.add(element);\n    const style = getComputedStyle(element)',
  conversions: '  const convertAll = () => {\n',
  flushes: '  const flushChanges = () => {\n',
  initialization: '  start().finally('
};

// Test/profiling instrumentation only: the production script exposes no DOM
// references or global counters.
export const instrumentContent = (source) => {
  const insert = (label, code, { before = false } = {}) => {
    const anchor = contentProbeAnchors[label];
    source = replaceExactlyOnce(source, anchor, before ? code + anchor : anchor + code, label);
  };
  insert('inspected', '    __probe.inspected++;\n', { before: true });
  insert('conversions', '    __probe.conversions++;\n');
  insert('flushes', '    __probe.flushes++;\n');
  insert('initialization', `  globalThis.__probe = { inspected: 0, conversions: 0, flushes: 0 };
  globalThis.__collections = () => ({
    roots: liveRoots().length,
    detachedRoots: liveRoots().filter(root => !root.isConnected).length,
    overrides: inlineOverrides.size,
    detachedOverrides: [...inlineOverrides.keys()].filter(element => !element.isConnected).length,
    queued: incoming.size + changedText.size + reconvert.size + recheck.size
  });
`, { before: true });
  return source;
};
