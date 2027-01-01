(() => {
  "use strict";
  // An editing surface owns its serialization, including read-only islands.
  // Native contenteditable inheritance stops at false; our ownership boundary
  // deliberately does not, because those islands are still saved by the editor.
  const editorSelector = "[contenteditable='true' i],[contenteditable=''],[contenteditable='plaintext-only' i],[role='textbox'][aria-multiline='true'],.CodeMirror,.cm-editor,.monaco-editor,.ace_editor,.code-editor";
  const semanticSelector = "pre,code,kbd,samp,math,svg,[data-lexend-ignore],[role='img']";
  const editorDocument = () => document.designMode?.toLowerCase() === "on";
  // While layout repair measures, nothing it asks about can change, and the
  // elements it asks about share most of their ancestors.
  let answers = null;
  const remembered = (element, selector) => {
    const known = answers[selector] ??= new WeakMap();
    let current = element, answer = false;
    const asked = [];
    for (; current; current = current.parentElement ?? current.getRootNode()?.host ?? null) {
      if (known.has(current)) { answer = known.get(current); break; }
      asked.push(current);
      if (current.matches?.(selector)) { answer = true; break; }
    }
    for (const item of asked) known.set(item, answer);
    return answer;
  };
  const during = (callback) => {
    const previous = answers;
    answers = {};
    try { return callback(); }
    finally { answers = previous; }
  };
  const within = (element, selector) => {
    if (editorDocument()) return true;
    if (answers) return remembered(element, selector);
    for (let current = element; current; current = current.getRootNode()?.host ?? null) {
      if (current.closest?.(selector)) return true;
    }
    return false;
  };
  // Rolling counters slide strips of digits behind a window one row high. The
  // site moves a strip by whole rows, so a row that is any taller shows the
  // wrong digit, and a window that opens shows all of them.
  const single = (element) => element.childNodes.length <= 1 && element.getElementsByTagName("*").length <= 2
    && element.textContent.length <= 3 && element.textContent.trim().length <= 1;
  const strip = (element) => {
    const rows = element.children;
    if (rows.length > 100 || !single(rows[0]) || !single(rows[1]) || ![...rows].every(single)) return false;
    const digits = [...rows].filter((row) => /\p{Nd}/u.test(row.textContent));
    if (digits.length < 5) return false;
    const css = getComputedStyle(element);
    return css.display.includes("flex") ? css.flexDirection.startsWith("column") : getComputedStyle(digits[0]).display === "block";
  };
  // Signs and units have a strip or a place of their own beside the digits.
  // `known` holds the answers for containers that were already looked at.
  const rolling = (element, known = new WeakMap()) => {
    const text = element.firstChild?.nodeType === 3 ? element.firstChild.data : "";
    if (!text || text.length > 12) return false;
    let current = element.parentElement;
    for (let depth = 0; current && depth < 3; current = current.parentElement, depth++) {
      if (!known.has(current)) known.set(current, holdsStrip(current) && windowed(current));
      if (known.get(current)) return true;
    }
    return false;
  };
  // Asked about most containers of a page, so it creates no lists.
  const holdsStrip = (element) => {
    let child = element.firstElementChild;
    for (let count = 0; child && count < 40; child = child.nextElementSibling, count++) if (child.childElementCount >= 5 && strip(child)) return true;
    return false;
  };
  const windowed = (element) => {
    for (let current = element, depth = 0; current && depth < 5; current = current.parentElement, depth++) {
      if (/hidden|clip/.test(getComputedStyle(current).overflowY)) return true;
    }
    return false;
  };
  // Strips whose rows are exactly as high as their font makes them, together
  // with the signs beside them. In another font they would show other digits.
  const counterAround = (list, found) => {
    if (!list?.parentElement || found.has(list) || !strip(list) || !windowed(list.parentElement)) return;
    const row = [...list.children].find((row) => /\p{Nd}/u.test(row.textContent));
    if (getComputedStyle(row).lineHeight !== "normal") return;
    for (const part of list.parentElement.children) if (part === list || part.textContent.length <= 12 || part.childElementCount >= 5 && strip(part)) found.add(part);
  };
  const counters = (root, itself = false) => {
    const found = new Set();
    if (itself) counterAround(root, found);
    // The browser rules out most of the page by itself.
    else for (const fifth of root.querySelectorAll(":nth-child(5):not(:has(> :nth-child(2)))")) {
      if (!fifth.firstChild?.nextSibling) counterAround(fifth.parentElement, found);
    }
    return found;
  };
  globalThis.LexendProtection = Object.freeze({ counters, editorSelector, semanticSelector, editorDocument, during, rolling,
    editorOwned: (element) => within(element, editorSelector),
    protected: (element) => within(element, `${semanticSelector},${editorSelector}`) });
})();
