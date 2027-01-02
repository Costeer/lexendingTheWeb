(() => {
  "use strict";

  // How conversion works, and why it is cheap:
  //
  // Where the page's stylesheets can be read, their font rules are converted
  // and the browser does everything else: see rules.js. This script then only
  // looks at new stylesheets, inline fonts and components.
  //
  // The rest of this file is for pages where that is not possible: when text
  // is resized, which depends on every element's own size, and when rules come
  // from another origin. There, elements are converted one by one.
  //
  // font-family inherits. Marking <body> once converts everything that does not
  // choose its own font, and the browser keeps doing so for later content. Only
  // elements whose computed family is still not ours need a mark of their own,
  // and headings, code and icons that inherited Lexend need one to undo it.
  //
  // A mark is one attribute naming a shared stylesheet rule. Nothing is written
  // to inline styles, so there is no authored state to save, restore or merge,
  // and an element that has been checked is never looked at again unless
  // something that could change its font happens to it.
  const extension = globalThis.browser ?? globalThis.chrome;
  const settingsApi = globalThis.LexendSettings;
  const { editorSelector, semanticSelector, editorDocument, editorOwned, rolling, counters } = globalThis.LexendProtection;
  const { iconFont, codeFont, convertedFont, ownVariable, LEXEND, SYMBOLS, NATIVE, authored, priorityOf, hidesFont } = globalThis.LexendRules;

  const FAMILY = "data-lexend";
  const METRICS = "data-lexend-text";
  // Editors serialize themselves, so nothing is ever written to one. A mark on
  // the element around it names the rule that gives its own font back.
  const AROUND = { [FAMILY]: "data-lexend-editor", [METRICS]: "data-lexend-editor-text" };
  const MARKS = [FAMILY, METRICS, ...Object.values(AROUND)];
  const FONT_STYLE_ID = "lexend-the-web-fonts";
  const STYLE_IDS = { [FAMILY]: "lexend-the-web-styles", [METRICS]: "lexend-the-web-metrics" };

  // ---- Settings ----------------------------------------------------------

  let settings = settingsApi.normalizeSettings();
  let effective = null;
  let settingsLoaded = false;
  // Converted from what the background script registered, until the saved
  // settings are here to confirm it.
  let early = false;
  let settingsLoadError = null;
  let rawSettings = {};
  let startupChanges = {};
  let restoringChanges = null;
  let settingsReadGeneration = 0;
  let initializing = true;
  let lastError = null;
  let warnedError = null;
  let refreshRevision = 0;
  let converted = false;
  let editing = editorDocument();

  const getHostname = () => {
    // Parsing an address costs more than the browser's own answer.
    if (location.hostname) return location.hostname.toLowerCase();
    for (const candidate of [location.href, location.origin, document.referrer]) {
      try {
        const hostname = new URL(candidate).hostname.toLowerCase();
        if (hostname) return hostname;
      } catch {}
    }
    return "";
  };
  const isActive = () => settingsLoaded && effective.active;
  const isRepairActive = () => isActive() && effective.layoutRepair === true;
  // Sizes and spacing only need per-element work when the reader changed them.
  const usesMetrics = () => settings.textScale !== 100 || settings.lineHeight > 0 || settings.letterSpacing > 0;
  // Converting rules instead of elements. Once a page turned out to have rules
  // that cannot be read or expressed, it stays with elements.
  let unsupported = null;
  const usesRules = () => !usesMetrics() && unsupported === null;

  // ---- Stylesheets -------------------------------------------------------

  // Exact, disjoint cmap coverage of the bundled subsets. Unsupported scripts
  // stay with the original family instead of matching an empty declared range.
  const fontFaces = [
    ["lexend-vietnamese-wght-normal.woff2", "U+1EA0-1EF1"],
    ["lexend-latin-ext-wght-normal.woff2", "U+0100-0101,U+0103-0130,U+0132-0151,U+0154-017E,U+018F,U+0192,U+019D,U+01A0-01A1,U+01AF-01B0,U+01C4-01D4,U+01E6-01E7,U+01EA-01EB,U+01F1-01F2,U+01FA-021B,U+022A-022D,U+0230-0233,U+0237,U+0259,U+0272,U+02BE-02BF,U+02C7-02C8,U+02CC,U+02DD,U+1E08-1E09,U+1E0C-1E0F,U+1E14-1E17,U+1E1C-1E1D,U+1E20-1E21,U+1E24-1E25,U+1E2A-1E2B,U+1E2E-1E2F,U+1E36-1E37,U+1E3A-1E3B,U+1E42-1E49,U+1E4C-1E53,U+1E5A-1E5B,U+1E5E-1E69,U+1E6C-1E6F,U+1E78-1E7B,U+1E80-1E85,U+1E8E-1E8F,U+1E92-1E93,U+1E97,U+1E9E,U+1EF2-1EF9,U+2020,U+20A1,U+20A3-20A4,U+20A6-20A7,U+20A9,U+20AB,U+20AD,U+20B1-20B2,U+20B5,U+20B9-20BA,U+20BC-20BD,U+2113"],
    ["lexend-latin-wght-normal.woff2", "U+0020-007E,U+00A0-00FF,U+0102,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0300-0301,U+0303-0304,U+0308-0309,U+0323,U+2009,U+200B,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2033,U+2039-203A,U+2044,U+20AC,U+2122,U+2212,U+2215"]
  ];
  const symbolsRange = "U+23FB-23FE,U+2630,U+2665,U+26A1,U+276C-2771,U+2B58,U+E000-F8FF,U+F0000-FFFFD,U+100000-10FFFD";
  const fontFace = (family, file, format, weight, range) => `@font-face{font-family:${family};src:url("${
    extension.runtime.getURL(`assets/fonts/${file}`)}") format("${format}");font-style:normal;font-weight:${weight};font-display:swap;unicode-range:${range}}`;
  // The lowest weight is 400, which light text gets as well.
  const readingWeights = "400 900";
  const getFontCss = (faces) => faces.map(([file, range]) => fontFace(LEXEND, file, "woff2-variations", readingWeights, range)
  ).concat(fontFace(SYMBOLS, "nerd-fonts-symbols.woff2", "woff2", "100 900", symbolsRange)).join("\n");

  // Shadow trees see the document's font faces, so one copy serves every root.
  const installFonts = () => {
    if (document.getElementById(FONT_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = FONT_STYLE_ID;
    const embedded = installEmbeddedFont();
    style.textContent = getFontCss(embedded ? fontFaces.slice(0, -1) : fontFaces);
    document.documentElement.append(style);
    // Start the download now instead of after the first styled layout.
    if (!embedded) document.fonts?.load?.(`400 16px ${LEXEND}`).catch(() => {});
  };
  // The letters almost every page needs come with this script. They are there
  // before the first layout, so no text is laid out twice or seen to change.
  // Bytes are not a request either, which a site's policy could turn down.
  let embeddedFont = null;
  const installEmbeddedFont = () => {
    if (!globalThis.LexendFont || !document.fonts?.add) return false;
    try {
      if (!embeddedFont) {
        const bytes = Uint8Array.fromBase64?.(globalThis.LexendFont) ?? Uint8Array.from(atob(globalThis.LexendFont), (char) => char.charCodeAt(0));
        embeddedFont = new FontFace("Lexend for the Web", bytes, { weight: readingWeights, style: "normal", display: "swap", unicodeRange: fontFaces.at(-1)[1] });
      }
      document.fonts.add(embeddedFont);
      return embeddedFont.status !== "error";
    } catch { return false; }
  };

  let rootSheets = new WeakMap();
  let rootReferences = [];
  const liveRoots = () => rootReferences.map((reference) => reference.deref()).filter(Boolean);
  const allRoots = () => new Set([document, ...liveRoots()]);
  const registerRoot = (root) => {
    if (rootSheets.has(root)) return false;
    rootSheets.set(root, {});
    if (rootReferences.length % 256 === 255) rootReferences = rootReferences.filter((reference) => reference.deref());
    rootReferences.push(new WeakRef(root));
    return true;
  };
  // Important declarations in a cascade layer outrank every unlayered author
  // declaration, whatever its specificity.
  const createSheet = (root, attribute) => {
    const style = document.createElement("style");
    style.id = STYLE_IDS[attribute];
    style.textContent = "@layer lexend{}";
    if (root === document) document.documentElement.append(style);
    else root.prepend(style);
    return { style, sheet: style.sheet, rules: new Set() };
  };
  // Kinds: "" for the element itself, "s" for text slotted into this root, and
  // "e" or "n" for the editors inside it. "n" yields to an explicit site font.
  // "N" and "S" give the marked and slotted text of a native branch its own
  // typography back, and "B" does so for what inherits from around the branch.
  const ensureRule = (root, attribute, id, kind = "") => {
    registerRoot(root);
    const sheets = rootSheets.get(root), key = kind + id;
    let entry = sheets[attribute];
    if (!entry?.style.sheet) {
      // The page removed our stylesheet; existing marks still need its rules.
      if (rules && attribute === FAMILY) installBoundaries(root, null);
      else {
        sheets[attribute] = createSheet(root, attribute);
        entry?.style.remove();
        for (const rule of entry?.rules ?? []) { sheets[attribute].rules.add(rule); insertRule(sheets[attribute], attribute, rule); }
      }
      entry = sheets[attribute];
    }
    if (entry.style.sheet !== entry.sheet) renewRules(root);
    if (entry.rules.has(key)) return;
    entry.rules.add(key);
    insertRule(entry, attribute, key);
  };
  // A component that is moved or put back gets new, empty stylesheets.
  const renewRules = (root) => {
    for (const [attribute, entry] of Object.entries(rootSheets.get(root) ?? {})) {
      if (!entry.style.sheet || entry.style.sheet === entry.sheet) continue;
      entry.sheet = entry.style.sheet;
      if (entry.own) entry.own = [...entry.sheet.cssRules];
      entry.layer = null;
      for (const key of entry.rules) insertRule(entry, attribute, key);
    }
  };
  const layerOf = ({ sheet }) => [...sheet.cssRules].find((rule) => rule.type === 0 && rule.cssRules);
  const insertRule = (entry, attribute, key) => {
    const id = key.replace(/^\D/, ""), kind = key.match(/^\D/)?.[0] ?? "", layer = entry.layer ??= layerOf(entry);
    // Repair overrides a slotted label through these variables, because an
    // outer tree's inline style cannot outrank an inner important rule.
    const declarations = (/[NS]/.test(kind) ? nativeDeclarations(attribute, id) : declarationsById.get(id)).map(([name, value]) => {
      const variable = { "font-family": "family", "font-size": "size", "line-height": "line", "letter-spacing": "spacing" }[name];
      return `${name}:${kind === "s" ? `var(--lexend-${variable},${value})` : value}${kind === "n" || kind === "f" ? "" : "!important"}`;
    }).join(";");
    const own = `[${attribute}="${kind === "f" ? key : id}"]`, around = `[${AROUND[attribute]}="${id}"]`;
    const selector = kind === "" || kind === "f" ? own : kind === "s" ? `::slotted(${own})`
      : kind === "N" ? `[${NATIVE}] ${own},[${NATIVE}]${own}` : kind === "S" ? `::slotted([${NATIVE}]${own})` : kind === "B" ? `[${NATIVE}="${id}"]` : `:is(${around},:host(${around}))>:is(${editorSelector})`;
    layer.insertRule(`${selector}{${declarations}}`, layer.cssRules.length);
  };
  const declarationsById = new Map();
  const idsByDeclarations = new Map();
  const nativeMetrics = new Map();
  const nativeDeclarations = (attribute, id) => attribute === METRICS ? nativeMetrics.get(id)
    : [["font-family", describe(declarationsById.get(id)[0][1]).base]];
  const ruleId = (declarations, native = null) => {
    const key = `${declarations.join(";")}|${native?.join(";") ?? ""}`;
    let id = idsByDeclarations.get(key);
    if (!id) {
      id = String(idsByDeclarations.size + 1);
      idsByDeclarations.set(key, id);
      declarationsById.set(id, declarations);
      if (native) nativeMetrics.set(id, native);
    }
    return id;
  };

  // ---- Classification ----------------------------------------------------

  const privateGlyph = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]/u;
  const onlyGlyphs = /^[\s\uE000-\uF8FF\u{F0000}-\u{FFFFD}\u{100000}-\u{10FFFD}]+$/u;
  // A page uses few distinct families, so each is analysed once.
  const families = new Map();
  const describe = (family) => {
    let info = families.get(family);
    if (!info) {
      const ours = /^"?Lexend for the Web"?(?:,|$)/.test(family), symbols = /,?\s*"?Lexend Nerd Symbols"?$/;
      const base = family.replace(/^"?Lexend for the Web"?,?\s*/, "").replace(symbols, "");
      info = {
        base, state: ours ? "lexend" : symbols.test(family) ? "symbols" : "original",
        code: codeFont.test(base), icon: iconFont.test(base.split(",")[0].replace(/["']/g, "").trim()),
        original: ruleId([["font-family", base]]),
        symbols: ruleId([["font-family", `${base}, ${SYMBOLS}`]]),
        lexend: ruleId([["font-family", `${LEXEND}, ${base}, ${SYMBOLS}`]])
      };
      families.set(family, info);
    }
    return info;
  };

  // Icon fonts stay. Icons they fail to draw can fall back to bundled symbols,
  // and a caption that merely contains an icon is still text to convert.
  const wanted = (element, info, keep) => {
    if (keep || info.code) return "original";
    if (!info.icon && info.state === "lexend") return "lexend";
    const text = ownText(element);
    if (!privateGlyph.test(text)) return info.icon ? "original" : "lexend";
    return onlyGlyphs.test(text) ? "symbols" : "lexend";
  };
  const satisfies = (info, want) => want === "original" ? info.state !== "lexend" : info.state === want;

  const SKIP = 1, KEEP = 2, HEADING = 3, CONTROL = 4;
  const tagKinds = new Map([
    ...["script", "style", "template", "noscript", "link", "head"].map((name) => [name, SKIP]),
    ...["pre", "code", "kbd", "samp", "math", "svg"].map((name) => [name, KEEP]),
    ...["h1", "h2", "h3", "h4", "h5", "h6"].map((name) => [name, HEADING]),
    // Controls do not inherit fonts, and a slot decides its label's font.
    ...["button", "input", "select", "textarea", "slot"].map((name) => [name, CONTROL])
  ]);
  const headingSelector = "h1,h2,h3,h4,h5,h6,[role='heading']";
  const attributeSelector = `[data-lexend-ignore],[role='img'],[role='heading'],${editorSelector}`;
  const boundarySelector = `script,style,template,noscript,${semanticSelector},${editorSelector}`;
  const composedParent = (node) => node.parentElement ?? node.getRootNode().host ?? null;
  // null: inside a boundary that keeps its own typography. Otherwise whether
  // the position is inside a heading that the current scope leaves alone.
  const contextOf = (element) => {
    let keep = false;
    for (let current = element; current; current = current.getRootNode().host) {
      if (current.closest(boundarySelector)) return null;
      keep ||= effective.scope !== "all" && current.closest(headingSelector) !== null;
    }
    return keep;
  };

  // ---- Conversion --------------------------------------------------------

  // Elements whose own text has been checked.
  let checked = new WeakSet();
  const inlineOverrides = new Map();
  let batch = null;

  const inspect = (element, keep, ignoreChecked) => {
    if (checked.has(element) && !ignoreChecked) {
      if (element === document.body) bodyText();
      return;
    }
    checked.add(element);
    const style = getComputedStyle(element), family = style.fontFamily, info = describe(family);
    const rolls = rolling(element, batch.windows);
    // Rows as high as their font keep that font; others only keep their height.
    const want = wanted(element, info, keep || rolls && style.lineHeight === "normal");
    const text = batch.metrics && element.localName !== "slot" ? ownText(element) : null;
    // Resizing a body without text would resize the page's spacing instead.
    if (element === document.body) sizedBody = text !== null && /\S/.test(text) ? element : null;
    if (text !== null && (element !== document.body || sizedBody)) {
      batch.metrics.push({ element, protect: want !== "lexend" || rolls || text !== "" && onlyGlyphs.test(text), size: style.fontSize, line: style.lineHeight,
        spacing: style.letterSpacing, untracked: settings.letterSpacing > 0 && /\p{Script=Arabic}/u.test(text) });
    }
    if (satisfies(info, want)) {
      // Code that inherits its paragraph's font is about to inherit ours.
      if (want !== "lexend" && batch.cover?.want === "lexend" && batch.cover.family === family) batch.later.push({ element, want });
      return;
    }
    // This element probably inherits from one marked moments ago, whose rule is
    // not applied yet. Look again after writing rather than mark every child.
    if (batch.cover?.family === family && batch.cover.want === want) {
      batch.later.push({ element, want });
      return;
    }
    batch.marks.push(element, info[want]);
    batch.cover = { element, family, want, outer: batch.cover };
  };
  // The body is marked before anyone knows whether it holds text itself.
  let sizedBody = null;
  const bodyText = () => {
    if (!usesMetrics() || sizedBody === document.body) return;
    reconvert.add(document.body);
    scheduleFrame();
  };
  const ownText = (element) => {
    let text = "";
    for (let node = element.firstChild; node; node = node.nextSibling) if (node.nodeType === 3) text += node.data;
    return text;
  };

  // One pass over a subtree in document order. Only elements that paint text
  // themselves are measured; protected subtrees are not entered at all.
  const walk = (top, keep, ignoreChecked = false) => {
    const marked = top.querySelectorAll(attributeSelector);
    const special = marked.length || top.matches?.(attributeSelector) ? new Set(marked).add(top.matches?.(attributeSelector) ? top : null) : null;
    let node = top, heading = null, textParent = null;
    batch.cover = null;
    for (;;) {
      let next = null;
      const type = node.nodeType;
      if (type === 3) {
        const parent = node.parentNode;
        if (parent !== textParent && parent.nodeType === 1 && /\S/.test(node.data)) {
          textParent = parent;
          inspect(parent, keep, ignoreChecked);
        }
      } else if (type === 1) {
        let kind = tagKinds.get(node.localName);
        if (special?.has(node) && kind !== SKIP) kind = node.matches(boundarySelector) ? KEEP : HEADING;
        if (kind === KEEP) {
          // Vector artwork without text has no font to preserve.
          if (node.localName !== "svg" || node.querySelector("text,foreignObject")) inspect(node, true, ignoreChecked);
        } else if (kind !== SKIP) {
          if (kind === HEADING && !keep && effective.scope !== "all") {
            heading = node;
            keep = true;
            inspect(node, true, ignoreChecked);
          } else if (kind === CONTROL) inspect(node, keep, ignoreChecked);
          if (node.shadowRoot) batch.roots.push({ root: node.shadowRoot, keep, again: ignoreChecked && batch.metrics !== null });
          next = node.firstChild;
        }
      } else if (type === 11) next = node.firstChild;
      while (!next) {
        if (node === heading) { heading = null; keep = false; }
        while (batch.cover?.element === node) batch.cover = batch.cover.outer;
        if (node === top) return;
        next = node.nextSibling;
        if (!next) node = node.parentNode;
      }
      node = next;
    }
  };

  const holderOf = (element) => element.parentElement ?? element.getRootNode().host ?? null;
  const editorsIn = (holder) => [holder, holder.shadowRoot].flatMap((parent) => [...parent?.children ?? []].filter((child) => child.matches(editorSelector)));
  const mark = (element, attribute, id) => {
    if (element.matches(editorSelector)) {
      const holder = holderOf(element);
      if (!holder) return;
      ensureRule(element.getRootNode(), attribute, id, editorsIn(holder).length > 1 ? "n" : "e");
      holder.setAttribute(AROUND[attribute], id);
      return;
    }
    ensureRule(element.getRootNode(), attribute, id);
    // Slotted text answers to the inner tree's important rules first.
    if (element.assignedSlot) ensureRule(element.assignedSlot.getRootNode(), attribute, id, "s");
    element.setAttribute(attribute, id);
    unproven.add(element);
    if (!element.hasAttribute("style")) return;
    // An inline important declaration outranks our layer.
    for (const [name, value] of declarationsById.get(id)) {
      if (element.style.getPropertyPriority(name) === "important") override(element, name, value);
    }
  };
  const override = (element, name, value, level = "important") => {
    if (!inlineOverrides.has(element)) inlineOverrides.set(element, new Map());
    const properties = inlineOverrides.get(element), own = properties.get(name);
    // Below `all`, even variables that nobody set have a value.
    const authored = { value: name.startsWith("--lexend-") ? "" : element.style.getPropertyValue(name), priority: element.style.getPropertyPriority(name), bare: !element.hasAttribute("style") };
    ownStyles.add(element);
    element.style.setProperty(name, value, level);
    properties.set(name, { ...own && authored.value === own.applied ? own : authored, written: value + level, level, applied: element.style.getPropertyValue(name) });
  };
  const giveBack = (element, name, { value, priority, bare }) => {
    if (value) element.style.setProperty(name, value, priority);
    else element.style.removeProperty(name);
    if (bare && !element.getAttribute("style")) element.removeAttribute("style");
  };
  // So does an important rule in one of the page's own layers. That is rare
  // enough to look for afterwards, when the browser has nothing else to do.
  let unproven = new Set();
  const prove = (element) => {
    unproven.delete(element);
    if (!element.isConnected) return;
    const family = declarationsById.get(element.getAttribute(FAMILY))?.[0][1];
    const metrics = declarationsById.get(element.getAttribute(METRICS)) ?? [];
    const css = family || metrics.length ? getComputedStyle(element) : null;
    if (family?.startsWith(LEXEND) && describe(css.fontFamily).state !== "lexend") override(element, "font-family", family);
    const size = metrics.find(([name]) => name === "font-size")?.[1];
    // A size fitted by layout repair is already inline, and meant to differ.
    if (size && element.style.getPropertyPriority("font-size") !== "important" && Math.abs(parseFloat(size) - parseFloat(css.fontSize)) > 0.05) for (const [name, value] of metrics) override(element, name, value);
  };
  const unmark = (element, attribute) => {
    element.removeAttribute(attribute);
    if (attribute !== FAMILY && attribute !== METRICS) return;
    const properties = inlineOverrides.get(element);
    if (!properties) return;
    ownStyles.add(element);
    for (const [name, property] of properties) {
      if (metricTransitions.has(name) === (attribute === FAMILY)) continue;
      // The page may have changed the priority alone.
      const priority = element.style.getPropertyPriority(name);
      if (element.style.getPropertyValue(name) === property.applied) giveBack(element, name, priority === property.level ? property : { ...property, priority });
      properties.delete(name);
    }
    if (!properties.size) inlineOverrides.delete(element);
  };
  const markedSelector = MARKS.map((attribute) => `[${attribute}]`).join(",");
  const releaseCopy = (copy) => {
    for (const [source, properties] of inlineOverrides) {
      if (source === copy || source.style.cssText !== copy.style.cssText) continue;
      ownStyles.add(copy);
      for (const [name, property] of properties) giveBack(copy, name, property);
      return;
    }
  };
  const strip = (top) => {
    for (const element of repair?.release(top) ?? []) ownStyles.add(element);
    const elements = [...top.querySelectorAll(markedSelector)];
    if (top.matches?.(markedSelector)) elements.push(top);
    for (const element of elements) for (const attribute of MARKS) if (element.hasAttribute(attribute)) unmark(element, attribute);
  };
  const releaseRoot = (root) => {
    strip(root);
    rules?.restore(root.styleSheets);
    for (const type of sheetEvents) root.removeEventListener(type, sheetLoaded, true);
    for (const name of [...Object.values(STYLE_IDS), "lexend-the-web-repair"]) root.querySelector(`#${name}`)?.remove();
    rootSheets.delete(root);
    observedRoots.delete(root);
    rootReferences = rootReferences.filter((reference) => reference.deref() !== root);
  };
  const rootsWithin = (element) => liveRoots().filter((root) => {
    for (let host = root.host; host; host = host.getRootNode().host) if (element.contains(host)) return true;
    return false;
  });
  // This branch became part of an editor, together with any shadow trees.
  const surrender = (element) => {
    strip(element);
    for (const counter of rules ? [element, ...element.querySelectorAll(`[${NATIVE}]`)] : []) counter.removeAttribute(NATIVE);
    rootsWithin(element).forEach(releaseRoot);
  };

  // Author transitions such as `all .3s` would animate our size changes and
  // turn a half-finished size into the next measurement.
  const metricTransitions = new Set(["font-size", "line-height", "letter-spacing"]);
  const finishTransitions = () => {
    for (const root of allRoots()) for (const animation of root.getAnimations?.() ?? []) {
      if (metricTransitions.has(animation.transitionProperty)) animation.finish();
    }
  };
  const metricsRule = ({ protect, size, line, spacing, untracked }) => {
    const scale = settings.textScale / 100;
    const scaled = (value) => value.endsWith("px") ? `${parseFloat(value) * (protect ? 1 : scale)}px` : value;
    const declarations = [];
    if (scale !== 1) declarations.push(["font-size", scaled(size)]);
    // Computed line heights arrive in pixels. Scale them with the letters
    // instead of squeezing enlarged glyphs into the old line box.
    if (scale !== 1 || settings.lineHeight > 0) {
      declarations.push(["line-height", !protect && settings.lineHeight > 0 ? String(settings.lineHeight) : scaled(line)]);
    }
    // Tracking breaks joined Arabic glyphs apart.
    if (scale !== 1 || settings.letterSpacing > 0) {
      declarations.push(["letter-spacing", protect || settings.letterSpacing === 0 ? scaled(spacing)
        : untracked ? "0px" : `${settings.letterSpacing}em`]);
    }
    const native = { "font-size": size, "line-height": line, "letter-spacing": spacing };
    return ruleId(declarations, declarations.map(([name]) => [name, native[name]]));
  };
  const hasMetricsAncestor = (element) => {
    for (let current = composedParent(element); current; current = current.getRootNode().host) {
      if (current.closest(`[${METRICS}]`)) return true;
    }
    return false;
  };

  // Every read happens before the first write, so the browser resolves styles
  // once per batch however many elements it holds.
  const convert = (measure) => {
    batch = { marks: [], later: [], roots: [], metrics: usesMetrics() ? [] : null, cover: null, suspended: [], windows: new WeakMap() };
    try {
      const body = document.body;
      if (body && !checked.has(body) && contextOf(body) !== null) {
        inspect(body, false, false);
        for (let i = 0; i < batch.marks.length; i += 2) mark(batch.marks[i], FAMILY, batch.marks[i + 1]);
        batch.marks = [];
        batch.cover = null;
      }
      measure();
      // Walking one shadow tree can add the trees inside it to this list.
      for (const { root, keep, again } of batch.roots) {
        const fresh = registerRoot(root);
        if (!fresh) renewRules(root);
        observe(root);
        walk(root, keep, fresh || again);
      }
      for (const [element, id] of batch.suspended) if (!element.hasAttribute(METRICS)) mark(element, METRICS, id);
      for (let i = 0; i < batch.marks.length; i += 2) mark(batch.marks[i], FAMILY, batch.marks[i + 1]);
      if (batch.metrics) {
        for (const entry of batch.metrics) if (!entry.protect) mark(entry.element, METRICS, metricsRule(entry));
        // Protected text only needs pinning when it sits inside resized text.
        for (const entry of batch.metrics) if (entry.protect && hasMetricsAncestor(entry.element)) mark(entry.element, METRICS, metricsRule(entry));
      }
      const wrong = [];
      for (const { element, want } of batch.later) {
        const info = describe(getComputedStyle(element).fontFamily);
        if (!satisfies(info, want)) wrong.push(element, info[want]);
      }
      for (let i = 0; i < wrong.length; i += 2) mark(wrong[i], FAMILY, wrong[i + 1]);
      if (batch.metrics?.length) finishTransitions();
      if (unproven.size) scheduleIdle();
    } finally {
      batch = null;
      keepForeignRecords();
    }
  };
  // New text inside resized text would report an already scaled size.
  const suspendMetrics = (element) => {
    if (!batch.metrics) return;
    for (let current = element; current; current = current.getRootNode().host) {
      for (let owner = current.closest(`[${METRICS}]`); owner; owner = owner.parentElement?.closest(`[${METRICS}]`)) {
        batch.suspended.push([owner, owner.getAttribute(METRICS)]);
        unmark(owner, METRICS);
      }
    }
  };

  const guarded = (callback) => {
    try {
      callback();
      if (lastError !== null && repairError === null) lastError = warnedError = null;
    } catch (error) { reportError(error); }
  };
  const reportError = (error) => {
    lastError = error instanceof Error ? error.message : String(error);
    if (warnedError !== lastError) console.warn("Lexend for the Web could not refresh the page.", error);
    warnedError = lastError;
  };

  const release = () => {
    observer.disconnect();
    parser?.stop();
    observedRoots = new WeakSet();
    noticedSheets = new WeakSet();
    cancelWork();
    releaseRules();
    for (const root of allRoots()) {
      strip(root);
      for (const entry of Object.values(rootSheets.get(root) ?? {})) removeSheet(entry);
    }
    if (usesMetrics() || converted) finishTransitions();
    document.getElementById(FONT_STYLE_ID)?.remove();
    if (embeddedFont) document.fonts.delete(embeddedFont);
    rootSheets = new WeakMap();
    rootReferences = [];
    inlineOverrides.clear();
    checked = new WeakSet();
    unproven = new Set();
    seenStates = new WeakMap();
    converted = false;
  };
  // Start from the page's own typography. Needed for new settings, new
  // stylesheets and, when text is resized, a new viewport.
  const convertAll = () => {
    if (converted && (rules !== null) !== usesRules()) release();
    if (usesRules()) { convertByRules(); return; }
    cancelWork();
    if (document.readyState === "loading") { watchParser(); return; }
    guarded(() => {
      installFonts();
      if (converted) for (const root of allRoots()) strip(root);
      if (converted && usesMetrics()) finishTransitions();
      checked = new WeakSet();
      unproven = new Set();
      converted = true;
      for (const sheet of document.styleSheets) noticedSheets.add(sheet);
      observe(document);
      convert(walkBody);
    });
    settledTypography();
  };

  // ---- Conversion by rules -----------------------------------------------

  let rules = null;
  // The browser's own fonts, for text and controls that no rule gives one.
  // Asking is cheapest now, while the document is still empty.
  let defaults = null;
  const readDefaults = () => {
    const root = document.documentElement;
    if (root?.localName !== "html") return;
    const probe = document.createElement("button"), text = document.createElement("i");
    for (const element of [probe, text]) element.style.cssText = "all:revert;font-family:revert!important;display:none!important";
    text.style.setProperty("font-family", "initial", "important");
    root.append(probe, text);
    defaults = { text: getComputedStyle(text).fontFamily || "serif", control: getComputedStyle(probe).fontFamily || "sans-serif" };
    probe.remove();
    text.remove();
  };
  const codeSelector = "pre,code,kbd,samp";
  const ignoredSelector = semanticSelector.split(",").filter((name) => !["math", ...codeSelector.split(",")].includes(name)).join();
  // Some scripts put their rules into the first or last stylesheet of a page,
  // which can be ours. They stay when it goes.
  const removeSheet = ({ style, own }) => {
    const foreign = own && style.sheet ? [...style.sheet.cssRules].filter((rule) => !own.includes(rule)) : [];
    if (foreign.length) {
      const kept = document.createElement("style");
      kept.textContent = foreign.map((rule) => rule.cssText).join("\n");
      style.before(kept);
    }
    style.remove();
  };
  const layeredRoots = new WeakSet();
  const noteSheet = (root, sheet) => {
    if (rules.layered(sheet) && !layeredRoots.has(root)) layeredRoots.add(root);
    else if (!rules.generates() || rootSheets.get(root)[FAMILY]) return;
    installBoundaries(root);
  };
  const boundaries = () => ({ headings: effective.scope === "all" ? "" : headingSelector, selectors: { code: codeSelector, ignored: ignoredSelector, editors: editorSelector } });
  // Most components have nothing in them that needs our stylesheet, and some
  // take whatever they find in their root for their own. `part` is what is new.
  const needsBoundaries = (root, part) => {
    const selector = globalThis.LexendRules.staticSelector(boundaries());
    return part.matches?.(selector) || part.querySelector(selector) || rules.generates() && sheetsOf(root).length;
  };
  const needBoundaries = (part, root = part.getRootNode()) => { if (root !== document && rootSheets.has(root) && !rootSheets.get(root)[FAMILY]) installBoundaries(root, part); };
  const installBoundaries = (root, part = root) => {
    const id = STYLE_IDS[FAMILY], previous = rootSheets.get(root)?.[FAMILY], left = root.querySelector(`#${id}`);
    registerRoot(root);
    // A component that is put away has no stylesheets. Coming back is news.
    if (!root.isConnected) {
      previous?.style.remove();
      delete rootSheets.get(root)[FAMILY];
      return;
    }
    // Firefox runs a new version of this script beside what the last one did.
    if (left && left !== previous?.style) {
      left.remove();
      for (const element of root.querySelectorAll(`[${FAMILY}]`)) element.removeAttribute(FAMILY);
    }
    if (root !== document && part && !previous?.style.isConnected && !previous?.rules.size && !needsBoundaries(root, part)) { delete rootSheets.get(root)[FAMILY]; return; }
    const style = document.createElement("style");
    style.id = id;
    style.textContent = globalThis.LexendRules.staticCss({ ...boundaries(), ...defaults, extra: rules.extra() });
    // Its layer has to come before any of the page's own. Otherwise it goes
    // behind them: scripts take the first stylesheet for one of the page's.
    const first = root === document ? document.head : [...root.children].find((element) => element.localName === "style" && element.id !== id);
    // Where the parser is still at work, the end is in the middle.
    if (layeredRoots.has(root) || !first && root.host && document.readyState === "loading" && !root.host.nextSibling) (root.documentElement ?? root).prepend(style);
    else if (first) first.after(style);
    else (root.documentElement ?? root).append(style);
    if (previous) removeSheet(previous);
    const own = [...style.sheet.cssRules], entry = { style, sheet: style.sheet, own, rules: new Set(), layer: own[0] };
    for (const key of previous?.rules ?? []) { entry.rules.add(key); insertRule(entry, FAMILY, key); }
    rootSheets.get(root)[FAMILY] = entry;
  };
  const noExtra = '{"pseudo":"","reverts":false,"edited":false}';
  let installedExtra = noExtra, inlineRevision = "";
  const sheetsOf = (root) => {
    const adopted = root.adoptedStyleSheets;
    return adopted?.length ? [...root.styleSheets, ...adopted] : root.styleSheets;
  };
  // Adopted stylesheets that cannot have changed since they were read.
  let current = new WeakSet();
  // Firefox only shows a change of such a stylesheet where it has not yet, or
  // everywhere it has. So everything has to be shown before we change one.
  const firefox = CSS.supports("-moz-appearance", "none");
  const showAll = () => { if (firefox && document.documentElement) getComputedStyle(document.documentElement).color; };
  // Converts what is new in the stylesheets of these roots.
  const convertSheets = (roots = allRoots()) => {
    const read = new Set();
    let found = false, shown = false;
    for (const root of roots) for (const sheet of sheetsOf(root)) {
      // Any number of components can share an adopted stylesheet.
      if (!read.has(sheet)) {
        const unread = !sheet.ownerNode && !current.has(sheet);
        if (unread && !shown) { shown = true; showAll(); }
        if (rules.convertSheet(sheet, unread)) { found = true; if (unread) current.add(sheet); }
        read.add(sheet);
      }
      noteSheet(root, sheet);
    }
    if (found) sheetsConverted();
  };
  const convertSheet = (root, sheet, again) => {
    if (!rules.convertSheet(sheet, again)) return;
    noteSheet(root, sheet);
    sheetsConverted();
  };
  const allSheets = () => [...new Set([...allRoots()].flatMap((root) => [...sheetsOf(root)]))];
  const sheetsConverted = () => {
    rules.resolveVariables(allSheets);
    // What a stylesheet says can decide what an inline font means.
    if (rules.revision() !== inlineRevision) {
      inlineRevision = rules.revision();
      if (observedRoots.has(document)) for (const root of allRoots()) convertInline(inlineFonts(root));
    }
    const extra = JSON.stringify(rules.extra());
    if (extra === installedExtra) return;
    installedExtra = extra;
    for (const root of allRoots()) installBoundaries(root);
  };
  // Fonts that no stylesheet sets: inline styles and <font face>.
  const namesFont = (style) => /font|\ball\s*:/i.test(style) || [...rules.names].some((name) => style.includes(name));
  const inlineSelector = () => ['[style*="font" i]', '[style*="all" i]', ...[...rules.names].map((name) => `[style*="${name.replace(/["\\]/g, "\\$&")}"]`)].join();
  const inlineFonts = (root) => {
    const styled = root.querySelectorAll("[style]"), fonts = root.querySelectorAll("font");
    // Reading an attribute costs more here than in the browser's own search.
    return [...styled.length > 50 ? root.querySelectorAll(inlineSelector()) : [...styled].filter((element) => namesFont(element.getAttribute("style"))), ...fonts];
  };
  // All reads come before the first write.
  const convertInline = (elements) => {
    for (const [element, declarations, priority, weak] of elements.map(readInline).filter(Boolean)) {
      if (!declarations.length) { if (element.hasAttribute(FAMILY)) unmark(element, FAMILY); continue; }
      const root = element.getRootNode();
      if (!rootSheets.has(root) || !root.isConnected) continue;
      watchEditors();
      // Important declarations of ours would outrank those of the page. Where
      // either has any, the page's own declaration says what is needed.
      if (!weak && (priority || rules.important() || declarations.some(([, , level]) => level))) {
        element.setAttribute(FAMILY, "inline");
        const known = inlineOverrides.get(element) ?? new Map();
        for (const [name, before] of known) if (!declarations.some(([kept]) => kept === name)) { ownStyles.add(element); giveBack(element, name, before); known.delete(name); }
        for (const [name, value, level = priority] of declarations) {
          const before = known.get(name);
          if (before?.written !== value + level || before.applied !== element.style.getPropertyValue(name)) override(element, name, value, level);
        }
        continue;
      }
      const kind = weak ? "f" : "", id = kind + ruleId(declarations);
      if (inlineOverrides.has(element)) unmark(element, FAMILY);
      ensureRule(root, FAMILY, id);
      if (element.getAttribute(FAMILY) !== id) element.setAttribute(FAMILY, id);
    }
    if (rules.unsettled() || JSON.stringify(rules.extra()) !== installedExtra) sheetsConverted();
  };
  const readInline = (element) => {
    const text = element.getAttribute("style") ?? "", font = element.localName === "font";
    if (!font && !namesFont(text) && !element.hasAttribute(FAMILY)) return null;
    const style = element.style, before = inlineOverrides.get(element)?.get("font-family");
    // The page set another font since we changed the one it had.
    if (before && (style.fontFamily !== before.applied || style.getPropertyPriority("font-family") !== before.level)) unmark(element, FAMILY);
    const own = inlineOverrides.get(element)?.get("font-family");
    if (!inlineOverrides.has(element) && text.includes("--lexend-")) {
      // A copy of an element whose inline style we had to change.
      ownStyles.add(element);
      if (convertedFont.test(style.fontFamily)) style.setProperty("font-family", authored(style), priorityOf(style));
      for (const name of [...style]) if (ownVariable.test(name)) style.removeProperty(name);
    }
    // Editors save what is inside them, so nothing is written there.
    if (editorOwned(element)) {
      watchEditors();
      if (style.fontFamily || hidesFont(style) || element.hasAttribute("face")) rules.edit();
      // One that takes the font around it gets ours with it.
      if ((style.fontFamily ? /^(?:inherit|unset|revert)|var\(/.test(style.fontFamily) : hidesFont(style)) && getComputedStyle(element).fontFamily.includes(LEXEND)) giveUp("editor font");
      return element.hasAttribute(FAMILY) ? [element, []] : null;
    }
    const inline = own?.value ?? style?.fontFamily ?? "", priority = own?.priority ?? (style ? priorityOf(style) : "");
    if (!inline && style && hidesFont(style)) { giveUp("font shorthand"); return null; }
    let family = inline || (font ? element.getAttribute("face") ?? "" : "");
    if (!inline && !CSS.supports("font-family", family)) family = "";
    const offs = rules.names.size && text.includes("--") ? rules.offsFor(style) : [];
    return [element, [...family ? rules.declare(family) ?? [] : [], ...offs], priority, !inline && font];
  };
  // Only where we marked something does it matter which elements are editors.
  // Most pages set no fonts inline, and their classes change all the time.
  let watching = false;
  const boundaryAttributes = ["role", "contenteditable", "aria-multiline", "data-lexend-ignore"];
  const ruleAttributes = ["style", "face", FAMILY, ...boundaryAttributes];
  const watchRoot = (root) => observer.observe(root, { childList: true, subtree: true, ...watching && { attributeOldValue: true }, attributeFilter: watching ? [...ruleAttributes, "class"] : ruleAttributes });
  const watchEditors = () => {
    if (watching) return;
    watching = true;
    if (!isRepairActive()) for (const root of allRoots()) if (observedRoots.has(root)) watchRoot(root);
  };
  // A script that starts late has missed what the page announced.
  let components = document.readyState !== "loading";
  // What a new part of the page contains that its stylesheets do not cover.
  const convertPart = (top) => {
    const styles = [], fonts = [], hosts = [];
    const sort = (element) => {
      if (element.localName === "style") styles.push(element);
      else if (element.hasAttribute("style") || element.localName === "font" || element.hasAttribute(FAMILY)) fonts.push(element);
    };
    if (top.nodeType === 1) { sort(top); if (top.shadowRoot) hosts.push(top); }
    if (top.firstElementChild) {
      for (const element of top.querySelectorAll(`${inlineSelector()},font[face],style,[${FAMILY}]`)) sort(element);
      if (components) for (const element of top.querySelectorAll("*")) if (element.shadowRoot) hosts.push(element);
      protectCounters(counters(top));
    }
    for (const style of styles) convertSheet(style.getRootNode(), style.sheet);
    if (fonts.length) convertInline(fonts);
    for (const host of hosts) convertRoot(host.shadowRoot);
  };
  const convertRoot = (root) => {
    components = true;
    if (editorOwned(root.host)) { watchEditors(); if (rootSheets.has(root)) surrender(root.host); return; }
    // A component that is moved or put back gets new, unconverted stylesheets.
    if (!registerRoot(root) && rootSheets.get(root)[FAMILY]?.style.sheet) renewRules(root);
    else installBoundaries(root);
    for (const type of sheetEvents) root.addEventListener(type, sheetLoaded, true);
    convertSheets([root]);
    convertPart(root);
    watchEditors();
    observe(root);
  };
  // A stylesheet is told to have failed when one of those it imports did.
  const sheetEvents = ["load", "error"];
  const sheetLoaded = (event) => {
    if (!rules || !/^(?:link|style)$/.test(event.target.localName)) return;
    // Imported stylesheets arrive last, and only this tells.
    const sheet = event.target.sheet;
    convertSheet(event.target.getRootNode(), sheet, Boolean(sheet) && rules.imports(sheet));
    settleRecords();
  };
  const giveUp = (reason) => {
    if (unsupported !== null) return;
    unsupported = reason;
    queueMicrotask(() => {
      if (!isActive() || editing || !rules) return;
      convertAll();
      notifyState();
    });
  };
  const rooted = () => document.head || document.documentElement && (document.documentElement.localName !== "html" || document.readyState !== "loading");
  const convertByRules = () => {
    cancelWork();
    listen();
    guarded(() => {
      if (!rooted()) { awaitRoot(); return; }
      if (document.documentElement.localName !== "html") return;
      if (!defaults) readDefaults();
      installFonts();
      converted = true;
      const fresh = rules === null;
      rules ??= globalThis.LexendRules.create({ initial: defaults.text, unsupported: giveUp });
      if (fresh || !rootSheets.get(document)?.[FAMILY]?.style.sheet) installBoundaries(document);
      else for (const root of allRoots()) installBoundaries(root);
      convertSheets();
      if (document.readyState === "loading") { if (!parser) followParser(); }
      else finishRules();
    });
    if (!parser) settledTypography();
  };
  // Scripts can start before the document has a head, or an element at all.
  const awaitRoot = () => {
    parser?.stop();
    const start = () => {
      if (!rooted()) return;
      parser.stop();
      if (isActive() && !editing && usesRules()) { convertByRules(); notifyState(); }
    };
    const root = new MutationObserver(start);
    root.observe(document, { childList: true, subtree: true });
    parser = { stop: () => { root.disconnect(); parser = null; }, finish: start };
  };
  const intact = () => Boolean(rootSheets.get(document)?.[FAMILY]?.style.isConnected && document.getElementById(FONT_STYLE_ID));
  // Some frameworks build the whole document anew, even while it loads.
  const putBack = () => { if (document.documentElement && !intact()) { installFonts(); installBoundaries(document); } };
  const finishRules = () => {
    putBack();
    convertSheets();
    observe(document);
    // An inline font can be gone again since it was marked.
    convertInline([...new Set([...inlineFonts(document), ...document.querySelectorAll(`[${FAMILY}]`)])]);
    protectCounters(counters(document));
    // Scripts that define or attach a component announce it, and markup shows
    // it in names and slots. Without either, one can only be a plain element
    // that came with a shadow tree, which is rare enough to look for later.
    if (components || document.querySelector(":not(:defined),[slot]")) convertComponents();
    else if (looking === null) {
      looking = (globalThis.requestIdleCallback ?? setTimeout)(() => {
        looking = null;
        if (rules) guarded(() => convertComponents(components ? "*" : plainHosts));
        notifyState();
      }, globalThis.requestIdleCallback ? { timeout: 1000 } : 0);
    }
    settleRecords();
  };
  let looking = null;
  const plainHosts = "article,aside,blockquote,div,footer,h1,h2,h3,h4,h5,h6,header,main,nav,p,section,span";
  const convertComponents = (hosts = "*") => {
    for (const element of document.querySelectorAll(hosts)) if (element.shadowRoot && !rootSheets.has(element.shadowRoot)) convertRoot(element.shadowRoot);
    settleRecords();
  };
  const protectCounters = (found) => { if (found.size) watchEditors(); for (const counter of found) if (!editorOwned(counter)) { counter.setAttribute(NATIVE, "counter"); needBoundaries(counter); } };
  // While the document loads, stylesheets are converted before a frame can
  // show text in them. Records for every parsed node would cost more than
  // that, so the document is only observed afterwards.
  const followParser = () => {
    let frameId = null, resting = 0;
    const head = new MutationObserver(() => guarded(() => convertSheets([document])));
    for (const element of [document.documentElement, document.head]) head.observe(element, { childList: true });
    const pass = () => {
      frameId = null;
      // `document.open()` also removes the listener for the end of loading.
      if (document.readyState !== "loading") { parser.finish(); return; }
      guarded(() => {
        putBack();
        convertSheets([document]);
        const started = performance.now();
        if (started < resting) return;
        convertInline(inlineFonts(document));
        if (components || document.querySelector(":not(:defined)")) convertComponents();
        // Never spend more than about a tenth of the loading time looking.
        const ended = performance.now();
        resting = ended + (ended - started) * 10;
      });
      if (parser) frameId = requestAnimationFrame(pass);
    };
    frameId = requestAnimationFrame(pass);
    const stop = () => {
      head.disconnect();
      if (frameId !== null) cancelAnimationFrame(frameId);
      parser = null;
    };
    parser = { stop, finish: () => {
      stop();
      guarded(finishRules);
      settledTypography();
      notifyState();
    } };
  };
  const releaseRules = () => {
    if (looking !== null) (globalThis.cancelIdleCallback ?? clearTimeout)(looking);
    looking = null;
    if (!rules) return;
    rules.restore([...allSheets(), ...rules.constructed()]);
    rules = null;
    current = new WeakSet();
    installedExtra = noExtra;
    inlineRevision = "";
    watching = false;
    for (const root of allRoots()) {
      for (const type of sheetEvents) root.removeEventListener(type, sheetLoaded, true);
      for (const counter of root.querySelectorAll(`[${NATIVE}]`)) counter.removeAttribute(NATIVE);
    }
  };
  const receiveRules = (records) => {
    guarded(() => {
      const styled = new Set();
      let removed = false;
      for (const { type, target, addedNodes, removedNodes, attributeName, oldValue } of records) {
        if (type === "attributes") {
          if (attributeName === "style" || attributeName === "face") styled.add(target);
          else if (attributeName === FAMILY) {
            // Some libraries drop attributes they do not know, and some pages
            // every time. That argument goes on once per frame at most.
            if (!target.hasAttribute(FAMILY)) { reconvert.add(target); scheduleFrame(); }
          } else if (attributeName === "class" ? editorClasses.test(`${target.getAttribute("class")} ${oldValue}`) : boundaryAttributes.includes(attributeName)) {
            needBoundaries(target);
            if (!editorOwned(target)) convertPart(target);
            else { surrender(target); styled.delete(target); convertInline([target, ...inlineFonts(target)]); }
          }
          continue;
        }
        if (type !== "childList") continue;
        removed ||= removedNodes.length > 0;
        // An editor has its components to itself.
        const root = target.getRootNode();
        if (!rootSheets.has(root)) continue;
        // A component that renders again takes our stylesheet out with the rest.
        for (const node of removedNodes) if (node.id === STYLE_IDS[FAMILY] && rootSheets.has(target) && target.isConnected && !rootSheets.get(target)[FAMILY]?.style.isConnected) installBoundaries(target);
        if (target.localName === "style") { convertSheet(root, target.sheet, true); continue; }
        for (const node of addedNodes) if (node.nodeType === 1 && node.isConnected) { needBoundaries(node, root); convertPart(node); }
        if (addedNodes.length && target.childElementCount >= 5) protectCounters(counters(target, true));
      }
      // The page removed our stylesheets, or everything.
      if (removed && !intact()) convertByRules();
      if (styled.size) {
        // So does one about inline styles that we had to change.
        for (const element of styled) if (inlineOverrides.has(element)) { styled.delete(element); reconvert.add(element); scheduleFrame(); }
        convertInline([...styled]);
      }
      if (removed && inlineOverrides.size) dropDetached();
      if (repair) for (const { addedNodes } of records) for (const node of addedNodes) {
        if (node.nodeType === 1) for (const copy of repair.releaseCopies(node)) ownStyles.add(copy);
      }
    });
    repair?.received(records);
    settleRecords();
  };
  // Custom elements can answer our marks while we are still writing, and
  // pages can have changed something just before we wrote.
  const settleRecords = () => {
    const foreign = observer.takeRecords().filter(({ type, attributeName, target, addedNodes, removedNodes }) => type === "attributes"
      ? attributeName !== FAMILY && !(attributeName === "style" && ownStyles.has(target))
      : ![...addedNodes, ...removedNodes].every((node) => node.id?.startsWith("lexend-the-web-")) || type === "characterData");
    ownStyles = new Set();
    if (foreign.length) receiveRules(foreign);
  };

  // Reading the viewport forces a layout. That costs nothing before the page
  // has content, and resize events keep it current from then on.
  let viewport = null, convertedViewport = null;
  // With repair on, a refresh is only complete once the layout was measured.
  const settledTypography = () => {
    if (usesMetrics()) viewport ??= { width: innerWidth, height: innerHeight };
    convertedViewport = viewport;
    if (!isRepairActive()) refreshRevision++;
    repair?.refresh();
  };
  const walkBody = () => {
    if (document.body && contextOf(document.body) !== null) walk(document.body, false);
  };

  // A mutation record for every parsed node would cost more than converting
  // them. While the document loads, mark the body as soon as it exists, so its
  // content is styled correctly the first time, then look for elements with
  // fonts of their own before each paint. Observation starts after parsing.
  let parser = null;
  const stylesReady = () => [...document.querySelectorAll("link[rel~='stylesheet']")].every((link) => link.sheet || link.disabled);
  const watchParser = () => {
    if (parser) { if (converted) for (const root of allRoots()) strip(root); checked = new WeakSet(); }
    parser?.stop();
    listen();
    let frameId = null, timer = null;
    const pass = () => {
      frameId = timer = null;
      if (document.readyState !== "loading") { parser.finish(); return; }
      if (!document.documentElement) { schedule(0); return; }
      const started = performance.now();
      guarded(() => {
        installFonts();
        converted = true;
        noticeStylesheets();
        if (reconvert.size) flushChanges();
        convert(walkBody);
      });
      schedule(performance.now() - started);
    };
    const schedule = (cost) => {
      // Never spend more than about a tenth of the loading time looking.
      if (cost > 1.6) timer = setTimeout(() => { timer = null; request(); }, cost * 10 - 16);
      else request();
    };
    const request = () => {
      if (document.hidden) timer = setTimeout(pass, 250);
      else frameId = requestAnimationFrame(pass);
    };
    const bodyObserver = new MutationObserver(() => {
      if (!document.body) { if (document.documentElement) bodyObserver.observe(document.documentElement, { childList: true }); return; }
      bodyObserver.disconnect();
      if (!stylesReady()) return;
      guarded(() => {
        installFonts();
        converted = true;
        convert(() => {});
      });
    });
    parser = { stop: () => {
      bodyObserver.disconnect();
      if (frameId !== null) cancelAnimationFrame(frameId);
      if (timer !== null) clearTimeout(timer);
      parser = null;
    }, finish: () => {
      parser.stop();
      guarded(() => {
        installFonts();
        converted = true;
        noticeStylesheets();
        observe(document);
        if (reconvert.size) flushChanges();
        convert(walkBody);
      });
      settledTypography();
      notifyState();
    } };
    if (document.documentElement) installFonts();
    bodyObserver.observe(document.documentElement ?? document, { childList: true });
    request();
  };

  // ---- Changes made by the page ------------------------------------------

  let observedRoots = new WeakSet();
  let incoming = new Set();
  let changedText = new Set();
  let reconvert = new Set();
  let recheck = new Map();
  let seenStates = new WeakMap();
  let refreshAll = false;
  let patient = false;
  let frame = null, frameTimer = null, idle = null;
  let spent = 0, spentSince = 0;

  const stateAttributes = ["open", "aria-expanded", "aria-selected", "aria-pressed", "aria-hidden", "data-state"];
  const observe = (root) => {
    if (observedRoots.has(root)) return;
    observedRoots.add(root);
    // Nothing else can take a converted page out of Lexend.
    if (rules && !isRepairActive()) { watchRoot(root); return; }
    observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeOldValue: true,
      attributeFilter: ["class", "style", "face", ...boundaryAttributes, ...stateAttributes, ...MARKS, ...(isRepairActive() ? ["hidden"] : [])] });
  };
  const discardOwnRecords = () => { observer.takeRecords(); };
  // Custom elements can answer our marks while we are still writing. Their
  // changes arrive among ours, and are the page's own news.
  let ownStyles = new Set();
  const keepForeignRecords = () => {
    const foreign = observer.takeRecords().filter(({ type, attributeName, target, addedNodes, removedNodes }) =>
      type === "attributes" ? !MARKS.includes(attributeName) && !(attributeName === "style" && ownStyles.has(target))
        : ![...addedNodes, ...removedNodes].every((node) => node.id?.startsWith("lexend-the-web-")) || type === "characterData");
    ownStyles = new Set();
    if (!foreign.length) return;
    collect(foreign);
    if (hasWork()) scheduleFrame();
  };
  const hasWork = () => incoming.size + changedText.size + reconvert.size > 0 || refreshAll;
  const cancelWork = () => {
    incoming = new Set(); changedText = new Set(); reconvert = new Set(); recheck = new Map();
    sweep = null; reconvertBody = false;
    refreshAll = patient = false;
    if (frame !== null) cancelAnimationFrame(frame);
    if (frameTimer !== null) clearTimeout(frameTimer);
    if (idle !== null) (globalThis.cancelIdleCallback ?? clearTimeout)(idle);
    if (relationTimer !== null) clearTimeout(relationTimer);
    clearTimeout(resizeTimer);
    frame = frameTimer = idle = relationTimer = null;
  };

  const flush = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    if (frameTimer !== null) clearTimeout(frameTimer);
    frame = frameTimer = null;
    patient = false;
    if (rules) {
      const records = observer.takeRecords(), again = [...reconvert].filter((element) => element.isConnected);
      reconvert = new Set();
      if (again.length) guarded(() => convertInline(again));
      if (records.length) receiveRules(records);
      else if (again.length) settleRecords();
      return;
    }
    // Changes the observer has not delivered yet would be mistaken for ours.
    collect(observer.takeRecords());
    if (!isActive() || editing || !hasWork()) return;
    if (refreshAll) { convertAll(); notifyState(); return; }
    const started = performance.now();
    guarded(flushChanges);
    dropDetached();
    if (started - spentSince > 16) { spent = 0; spentSince = started; }
    spent += performance.now() - started;
    notifyState();
  };
  const flushChanges = () => {
    const added = incoming, texts = changedText, changed = reconvert;
    incoming = new Set(); changedText = new Set(); reconvert = new Set();
    // New direct text gives an element a size of its own, which every size
    // already measured below it has to be taken against.
    if (usesMetrics()) for (const element of texts) if (element.firstElementChild) { texts.delete(element); changed.add(element); }
    convert(() => {
      let parent = null, context = null;
      for (const element of changed) {
        if (!element.isConnected) continue;
        suspendMetrics(composedParent(element));
        strip(element);
        // Text in a component inherits the sizes around it.
        if (batch.metrics && rootReferences.length > 1) rootsWithin(element).forEach(strip);
        // Neighbouring editors share one mark on the element around them.
        const holder = holderOf(element), around = Object.values(AROUND).filter((attribute) => holder?.hasAttribute(attribute));
        if (!around.length) continue;
        for (const attribute of around) holder.removeAttribute(attribute);
        for (const editor of editorsIn(holder)) changed.add(editor);
      }
      if (batch.metrics && changed.size) finishTransitions();
      for (const element of changed) {
        if (!element.isConnected) continue;
        const position = composedParent(element);
        const keep = position ? contextOf(position) : false;
        if (keep === null || element.matches(editorSelector)) surrender(element);
        if (keep !== null) walk(element, keep, true);
      }
      for (const element of added) {
        if (!element.isConnected) continue;
        // Parsers and frameworks report a branch and then its children.
        let nested = false;
        if (added.size > 1) for (let current = element.parentNode; current; current = current.parentNode) {
          if (added.has(current)) { nested = true; break; }
        }
        if (nested) continue;
        const position = composedParent(element);
        if (position !== parent) {
          parent = position;
          context = position ? contextOf(position) : false;
          if (context !== null) suspendMetrics(position);
        }
        if (context === null) {
          if (element.matches(markedSelector) || element.querySelector(markedSelector) || liveRoots().length > 1) surrender(element);
          continue;
        }
        // A new editor can arrive around text that was already converted.
        if (element.matches(editorSelector)) surrender(element);
        else for (const editor of element.querySelectorAll(editorSelector)) surrender(editor);
        // Copied elements carry the original's size as if it were authored.
        for (const copy of batch.metrics || inlineOverrides.size ? [element, ...element.querySelectorAll(`[${FAMILY}],[${METRICS}]`)] : []) {
          if (checked.has(copy)) continue;
          if (copy.hasAttribute("style")) releaseCopy(copy);
          if (batch.metrics && copy.hasAttribute(METRICS)) unmark(copy, METRICS);
        }
        for (const copy of repair?.releaseCopies(element) ?? []) ownStyles.add(copy);
        walk(element, context);
      }
      for (const element of texts) {
        if (!element.isConnected || checked.has(element)) continue;
        const keep = contextOf(element);
        if (keep === null) continue;
        suspendMetrics(composedParent(element));
        const marks = batch.marks.length;
        batch.cover = null;
        inspect(element, keep, false);
        // What is already inside inherits whatever this element just became.
        if (element.firstElementChild && batch.marks.length > marks) {
          batch.marks.length = marks;
          walk(element, keep, true);
        }
      }
    });
  };
  const scheduleFrame = () => {
    if (frame !== null || frameTimer !== null) return;
    // Hidden tabs get no frames, and must not collect work without bound.
    if (document.hidden) frameTimer = setTimeout(flush, 250);
    else frame = requestAnimationFrame(flush);
  };

  // A class or state can only change a font through a rule that mentions it,
  // or through a rule setting a variable that some font rule reads.
  const sheetEntries = new WeakMap();
  const variablesIn = (value) => [...value.matchAll(/var\(\s*(--[^\s,)]+)/g)].map(([, name]) => name);
  const tokensIn = (selector, tokens) => {
    for (const [, name] of selector.matchAll(/\.((?:\\.|[\w-]|[^\x00-\x7f])+)/g)) tokens.add(`.${name.replace(/\\(.)/g, "$1")}`);
    for (const [, name] of selector.matchAll(/\[\s*([\w-]+)/g)) tokens.add(`[${name.toLowerCase()}`);
  };
  const readRules = (rules, outer, entry) => {
    for (const rule of rules) {
      let selectors = outer;
      const style = rule.style;
      if (rule.styleSheet) { readRules(rule.styleSheet.cssRules, outer, entry); continue; }
      if (style && rule.selectorText) {
        selectors = `${outer} ${rule.selectorText}`;
        const sizes = style.fontSize + style.lineHeight + style.letterSpacing;
        const pending = style.fontFamily === "" && sizes === "" ? style.font : "";
        if (style.fontFamily || pending) tokensIn(selectors, entry.families);
        if (sizes || pending) {
          tokensIn(selectors, entry.sizes);
          entry.has ||= selectors.includes(":has(");
        }
        for (const name of variablesIn(style.fontFamily + sizes + pending)) entry.variables.add(name);
        for (let i = 0; i < style.length; i++) if (style[i].startsWith("--")) {
          let setters = entry.setters.get(style[i]);
          if (!setters) entry.setters.set(style[i], setters = { selectors: new Set(), variables: new Set() });
          setters.selectors.add(selectors);
          for (const name of variablesIn(style.getPropertyValue(style[i]))) setters.variables.add(name);
        }
      }
      if (rule.cssRules?.length) readRules(rule.cssRules, selectors, entry);
    }
  };
  // Null means some rules cannot be read, so any change might matter.
  let fontRules;
  const readFontRules = () => {
    try {
      const entries = [];
      for (const sheet of new Set([...allRoots()].flatMap((root) => [...root.styleSheets, ...root.adoptedStyleSheets ?? []]))) {
        if (sheet.disabled || sheet.ownerNode?.id?.startsWith("lexend-the-web-")) continue;
        let entry = sheetEntries.get(sheet);
        if (entry?.length !== sheet.cssRules.length) {
          entry = { length: sheet.cssRules.length, families: new Set(), sizes: new Set(), variables: new Set(), setters: new Map(), has: false };
          readRules(sheet.cssRules, "", entry);
          sheetEntries.set(sheet, entry);
        }
        entries.push(entry);
      }
      const variables = new Set(entries.flatMap((entry) => [...entry.variables])), shared = new Set();
      for (const name of variables) for (const { setters } of entries) {
        const found = setters.get(name);
        for (const selector of found?.selectors ?? []) tokensIn(selector, shared);
        for (const next of found?.variables ?? []) variables.add(next);
      }
      return { entries, shared, variables };
    } catch { return null; }
  };
  const currentFontRules = () => {
    if (fontRules === undefined) {
      fontRules = readFontRules();
      // One answer serves a whole batch of changes.
      queueMicrotask(() => { fontRules = undefined; });
    }
    return fontRules;
  };
  const mattersToFonts = (tokens) => {
    if (currentFontRules() === null) return true;
    const relevant = [fontRules.shared, ...fontRules.entries.flatMap(({ families, sizes }) => usesMetrics() ? [families, sizes] : [families])];
    return tokens.some((token) => relevant.some((names) => names.has(token)));
  };
  // Look for text that fell out of Lexend, a slice of idle time at a time, and
  // at most once for every combination of classes and states an element takes.
  let sweep = null;
  const scheduleIdle = () => {
    idle ??= globalThis.requestIdleCallback ? requestIdleCallback(runIdle, { timeout: 1000 })
      : setTimeout(() => runIdle({ timeRemaining: () => 8 }), 200);
  };
  const runIdle = (deadline) => {
    idle = null;
    flush();
    if (!isActive() || editing) return;
    if (!sweep) {
      const candidates = new Set();
      for (const [element, names] of recheck) {
        if (!element.isConnected || element.getRootNode() === document && !mattersToFonts([...names])) continue;
        // Nothing below an unchanged body mark reveals a new body font.
        if (element === document.documentElement || element === document.body) reconvertBody = true;
        const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = texts.nextNode(), last = null; node; node = texts.nextNode()) {
          if (node.parentNode !== last) candidates.add(last = node.parentNode);
        }
        for (const control of element.querySelectorAll("button,input,select,textarea")) candidates.add(control);
      }
      recheck = new Map();
      sweep = candidates.values();
    }
    if (reconvertBody) refreshBody();
    for (const element of unproven) {
      prove(element);
      if (deadline.timeRemaining() < 2) break;
    }
    if (ownStyles.size) keepForeignRecords();
    for (let count = 1, next = sweep.next(); ; next = sweep.next(), count++) {
      if (next.done) { sweep = null; break; }
      const element = next.value;
      if (checked.has(element) && element.isConnected) {
        const info = describe(getComputedStyle(element).fontFamily);
        if (info.state !== "lexend") {
          const keep = contextOf(element);
          if (keep !== null && !satisfies(info, wanted(element, info, keep))) reconvert.add(element);
        }
      }
      if (count % 64 === 0 && deadline.timeRemaining() < 2) break;
    }
    if (reconvert.size) flush();
    if (sweep || recheck.size || unproven.size) scheduleIdle();
  };
  // `fonts-loaded` and similar classes change what the body mark falls back to.
  let reconvertBody = false;
  const refreshBody = () => {
    reconvertBody = false;
    const body = document.body;
    if (!body?.hasAttribute(FAMILY)) return;
    const previous = describe(getComputedStyle(body).fontFamily).base;
    unmark(body, FAMILY);
    const current = getComputedStyle(body).fontFamily;
    if (current !== previous) { refreshAll = true; flush(); }
    else {
      mark(body, FAMILY, describe(current).lexend);
      discardOwnRecords();
    }
  };
  const classTokens = (before, after) => {
    const old = new Set((before ?? "").split(/\s+/)), now = new Set(after.split(/\s+/));
    return [...old].filter((name) => !now.has(name)).concat([...now].filter((name) => !old.has(name))).filter(Boolean).map((name) => `.${name}`);
  };
  const stateChanged = (element, attribute, before) => {
    const value = element.getAttribute(attribute) ?? "";
    if (value === (before ?? "") && element.hasAttribute(attribute) === (before !== null)) return;
    if (attribute === "class" && editorClasses.test(`${value} ${before}`)) { reconvert.add(element); return; }
    const tokens = [`[${attribute}`, ...attribute === "class" ? classTokens(before, value) : []];
    // A marked or resized element would hold on to its previous font.
    if (usesMetrics() || element.hasAttribute(FAMILY) && element !== document.body) {
      if (!usesMetrics() || mattersToFonts(tokens)) reconvert.add(element);
      return;
    }
    let seen = seenStates.get(element);
    if (!seen) seenStates.set(element, seen = new Set([`${attribute}=${before ?? ""}`]));
    if (seen.has(`${attribute}=${value}`) || seen.size > 15) return;
    seen.add(`${attribute}=${value}`);
    let names = recheck.get(element);
    if (!names) recheck.set(element, names = new Set());
    for (const token of tokens) names.add(token);
    scheduleIdle();
  };
  const editorClasses = /(?:^|\s)(?:CodeMirror|cm-editor|monaco-editor|ace_editor|code-editor)(?:\s|$)/;
  // Inline styles animate constantly, but seldom touch the font.
  const inlineFont = /font|line-height|letter-spacing/i, inlineVariable = /(?:^|[;\s])--/;
  // A variable set inline can feed a size anywhere below the element.
  const variableChanged = (element, before) => {
    const style = element.style;
    scratch.style.cssText = before ?? "";
    const names = new Set([...style, ...scratch.style].filter((name) => name.startsWith("--")
      && style.getPropertyValue(name) !== scratch.style.getPropertyValue(name)));
    if (!names.size) return false;
    const rules = currentFontRules();
    return rules === null || [...names].some((name) => rules.variables.has(name));
  };
  const scratch = document.createElement("i");
  let rewrites = new WeakMap();
  const styleChanged = (element, before) => {
    const style = element.style;
    if (!style) return;
    const after = element.getAttribute("style") ?? "";
    if (usesMetrics() && (inlineVariable.test(after) || inlineVariable.test(before ?? "")) && variableChanged(element, before)) {
      reconvert.add(element);
      return;
    }
    if (!inlineFont.test(before ?? "") && !inlineFont.test(after)) return;
    const applied = inlineOverrides.get(element), read = (from, name) => `${from.getPropertyValue(name)} ${from.getPropertyPriority(name)}`;
    scratch.style.cssText = before ?? "";
    if (!["font-family", ...usesMetrics() ? metricTransitions : []].some((name) => {
      const own = applied?.get(name);
      return read(style, name) !== (own ? `${own.applied} important` : read(scratch.style, name));
    })) return;
    // A page that insists on its own inline font gets a bounded argument: a
    // few answers per frame, and none once it has kept on for seconds.
    const now = performance.now(), rewrite = rewrites.get(element) ?? { frame: 0, inFrame: 0, last: 0, total: 0 };
    if (now - rewrite.last > 1000) rewrite.total = 0;
    if (now - rewrite.frame > 16) Object.assign(rewrite, { frame: now, inFrame: 0 });
    rewrite.last = now;
    rewrites.set(element, rewrite);
    if (++rewrite.total > 150) return;
    if (++rewrite.inFrame > 4) patient = true;
    reconvert.add(element);
  };
  // `:has()` lets any edit resize text elsewhere. Only pages with such a rule
  // pay for it, and only after the edits pause.
  let relationTimer = null;
  let resizeTimer = null;
  const contentChanged = () => {
    if (!usesMetrics() || relationTimer !== null) return;
    relationTimer = setTimeout(() => {
      relationTimer = null;
      if (!isActive() || editing || !usesMetrics()) return;
      if (!currentFontRules()?.entries.some(({ has }) => has)) return;
      refreshAll = true;
      scheduleFrame();
    }, 500);
  };
  // A late stylesheet matters only where its font rules match text that was
  // already converted. Most of them style content that does not exist yet.
  let noticedSheets = new WeakSet();
  const matchFontRules = (rules, elements) => {
    for (const rule of rules) {
      if (rule.type === 1) {
        const family = rule.style.fontFamily;
        if (family && family !== "inherit" && describe(family).state !== "lexend") {
          for (const element of document.querySelectorAll(rule.selectorText)) elements.add(element);
          if (elements.size > 400) return;
        }
      }
      if (rule.cssRules?.length) matchFontRules(rule.cssRules, elements);
    }
  };
  const stylesheetChanged = (sheet) => {
    const owner = sheet?.ownerNode;
    if (!owner || owner.id.startsWith("lexend-the-web-")) return;
    noticedSheets.add(sheet);
    if (usesMetrics()) { refreshAll = true; return; }
    const elements = new Set();
    // Another origin's rules are unreadable, so check everything.
    try { matchFontRules(sheet.cssRules, elements); }
    catch { refreshAll = true; return; }
    if (elements.size > 400 || elements.has(document.documentElement) || elements.has(document.body)) refreshAll = true;
    else for (const element of elements) reconvert.add(element);
  };
  const noticeStylesheets = () => {
    const started = document.body && checked.has(document.body);
    for (const sheet of document.styleSheets) if (!noticedSheets.has(sheet)) {
      if (started) stylesheetChanged(sheet);
      else noticedSheets.add(sheet);
    }
    if (!refreshAll) return;
    refreshAll = false;
    reconvert = new Set();
    for (const root of allRoots()) strip(root);
    if (usesMetrics()) finishTransitions();
    checked = new WeakSet();
  };

  // Overridden elements are held with their authored values. Give those back
  // when the page discards one, and start over if it returns.
  const dropDetached = () => {
    for (const element of inlineOverrides.keys()) if (!element.isConnected) {
      unmark(element, FAMILY);
      unmark(element, METRICS);
      inlineOverrides.delete(element);
      checked.delete(element);
    }
  };

  const newText = (element) => {
    if (element.nodeType !== 1) return;
    if (!checked.has(element)) changedText.add(element);
    else if (element === document.body) bodyText();
  };
  // Without text of its own, an element goes back to the size it was given.
  const lostText = (element) => {
    if (element.nodeType !== 1 || !element.hasAttribute(METRICS) || !element.isConnected
        || [...element.childNodes].some((node) => node.nodeType === 3 && /\S/.test(node.data))) return;
    checked.delete(element);
    reconvert.add(element);
  };
  const collect = (records) => {
    if (!isActive() || editing || !records.length) return;
    if (records.some(({ type }) => type !== "attributes")) contentChanged();
    for (const record of records) {
      const target = record.target;
      if (record.type === "childList") {
        if (target.localName === "style") { if (target.isConnected) stylesheetChanged(target.sheet); continue; }
        if (target === document) listen();
        for (const node of record.addedNodes) {
          if (node.nodeType === 1) {
            incoming.add(node);
            if (node.localName === "style") stylesheetChanged(node.sheet);
            else if (node.firstElementChild) for (const style of node.querySelectorAll("style")) stylesheetChanged(style.sheet);
          } else if (node.nodeType === 3 && target.nodeType === 1 && /\S/.test(node.data)) newText(target);
        }
        for (const node of record.removedNodes) {
          if (node.nodeType === 1 && node.id?.startsWith("lexend-the-web-") && !node.isConnected) refreshAll = true;
          else if (node.nodeType === 3) lostText(target);
        }
      } else if (record.type === "characterData") {
        const parent = target.parentNode;
        if (parent && /\S/.test(target.data)) newText(parent);
        else if (parent) lostText(parent);
      } else if (record.attributeName === "style") styleChanged(target, record.oldValue);
      else if (MARKS.includes(record.attributeName)) {
        // A DOM-morphing library dropped an attribute it does not know.
        if (target.hasAttribute(record.attributeName) || !target.isConnected) continue;
        if (record.attributeName === FAMILY || record.attributeName === METRICS) reconvert.add(target);
        else for (const editor of editorsIn(target)) reconvert.add(editor);
      } else if (boundaryAttributes.includes(record.attributeName)) reconvert.add(target);
      else if (record.attributeName === "class" || stateAttributes.includes(record.attributeName)) stateChanged(target, record.attributeName, record.oldValue);
    }
    repair?.received(records);
  };
  const receive = (records) => {
    if (rules) { if (isActive() && !editing) receiveRules(records); return; }
    collect(records);
    if (!hasWork()) { dropDetached(); return; }
    // Changes are converted at once, so no frame shows the old font, unless
    // the page is already asking for more than a frame can spare.
    if (refreshAll || patient || spent > 4 && performance.now() - spentSince < 16) {
      scheduleFrame();
      notifyState();
    } else flush();
  };
  const observer = new MutationObserver(receive);

  // ---- Layout repair -----------------------------------------------------

  // Off by default, and a few times larger than everything above. It is only
  // loaded into pages where the reader turned it on.
  let repair = null;
  let repairLoading = false;
  let repairError = null;
  const engine = Object.freeze({
    isActive: isRepairActive,
    resizes: usesMetrics,
    rules: () => globalThis.LexendRules.survey([...allRoots()].flatMap((root) => [...sheetsOf(root)])),
    roots: () => [document.documentElement, ...liveRoots().filter((root) => root !== document && root.isConnected)],
    // Run a callback with some branches in the page's own typography, without
    // repainting. Everything around them keeps its styles and its layout, so
    // the cost follows the branches and not the document.
    native: (callback, { branches, nested, contains }) => {
      if (rules) {
        const kept = new Map([...branches].filter((branch) => branch.hasAttribute(NATIVE)).map((branch) => [branch, branch.getAttribute(NATIVE)]));
        for (const branch of branches) { branch.setAttribute(NATIVE, ""); needBoundaries(branch); }
        try { callback(); }
        finally { for (const branch of branches) if (kept.has(branch)) branch.setAttribute(NATIVE, kept.get(branch)); else branch.removeAttribute(NATIVE); }
        return;
      }
      // Small shadow trees inside a branch simply lose their rules meanwhile.
      const layers = [...nested].flatMap((root) => Object.values(rootSheets.get(root) ?? {}))
        .map(({ style }) => style.sheet?.cssRules[0]).filter(Boolean).map((layer) => ({ layer, rules: [...layer.cssRules].map((rule) => rule.cssText) }));
      const overrides = [...inlineOverrides].filter(([element]) => contains(element));
      const swap = (native) => overrides.forEach(([element, properties]) => properties.forEach((property, name) => {
        if (native) giveBack(element, name, property);
        else element.style.setProperty(name, property.applied, "important");
      }));
      const inherited = new Map(), prepared = new Set();
      for (const branch of branches) {
        const root = branch.getRootNode(), info = describe(getComputedStyle(branch).fontFamily);
        const id = info.state === "lexend" && !branch.hasAttribute(FAMILY) ? info.original : "";
        inherited.set(branch, id);
        for (const owner of [root, branch.assignedSlot?.getRootNode()]) if (owner && !prepared.has(owner)) {
          prepared.add(owner);
          for (const [attribute, { rules }] of Object.entries(rootSheets.get(owner) ?? {})) for (const key of [...rules]) {
            if (/^[\ds]/.test(key)) ensureRule(owner, attribute, key.replace(/^\D/, ""), key.startsWith("s") ? "S" : "N");
          }
        }
        if (id) ensureRule(root, FAMILY, id, "B");
      }
      for (const { layer } of layers) while (layer.cssRules.length) layer.deleteRule(layer.cssRules.length - 1);
      for (const [branch, id] of inherited) branch.setAttribute(NATIVE, id);
      swap(true);
      if (usesMetrics()) finishTransitions();
      try { callback(); }
      finally {
        for (const branch of inherited.keys()) branch.removeAttribute(NATIVE);
        for (const { layer, rules } of layers) rules.forEach((rule, index) => layer.insertRule(rule, index));
        swap(false);
        if (usesMetrics()) finishTransitions();
      }
    },
    // Repair writes to the page too; its own changes are not news.
    drain: flush,
    discard: discardOwnRecords,
    send: (message) => { extension.runtime.sendMessage(message).catch(() => {}); },
    completed: (error, measured = true) => {
      if (!measured) { notifyState(); return; }
      repairError = error ?? null;
      if (error) reportError(error);
      else { lastError = warnedError = null; refreshRevision++; }
      notifyState();
    }
  });
  const updateRepair = () => {
    if (!isRepairActive() || editing) {
      repair?.dispose();
      repair = repairError = null;
      return;
    }
    if (repair || repairLoading) return;
    repairLoading = true;
    loadRepair().catch(reportError).finally(() => {
      repairLoading = false;
      notifyState();
    });
  };
  const loadRepair = async () => {
    // Firefox loads these with this script: there, a relative import would
    // look on the website instead of in the extension.
    if (!globalThis.LexendRepair) {
      await import("./adaptive-controls.js");
      await import("./adaptive-layout.js");
      await import("./repair.js");
    }
    // Measuring with fallback glyphs would only have to be repeated.
    let deadline;
    await Promise.race([
      Promise.allSettled([400, 700].map((weight) => document.fonts.load(`${weight} 16px ${LEXEND}`))),
      new Promise((resolve) => { deadline = setTimeout(resolve, 50); })
    ]);
    clearTimeout(deadline);
    if (!isRepairActive() || editing) return;
    repair = globalThis.LexendRepair.create(engine);
    repair.refresh();
  };

  // ---- State and settings updates ----------------------------------------

  const pageState = () => ({
    ready: settingsLoaded && !early && settingsLoadError === null,
    pending: initializing || parser !== null || looking !== null || restoringChanges !== null || hasWork() || repairLoading || repair?.pending() === true,
    refreshRevision,
    healthy: settingsLoaded && !early && settingsLoadError === null && lastError === null,
    error: settingsLoadError ?? lastError,
    active: isActive(),
    layoutRepair: isRepairActive(),
    hostname: getHostname(),
    scope: effective?.scope ?? settings.scope
  });
  let lastNotifiedState;
  const notifyState = () => {
    if (window.top !== window) return;
    const state = pageState();
    const key = [state.ready, state.pending, state.healthy, state.error, state.active, state.layoutRepair].join(";");
    if (key === lastNotifiedState) return;
    lastNotifiedState = key;
    extension.runtime.sendMessage({ type: "LEXEND_STATE", ...state }).catch(() => {});
  };

  const resized = () => {
    // Fonts do not depend on the viewport, but authored sizes can.
    viewport = { width: innerWidth, height: innerHeight };
    if (!isActive() || editing || parser) return;
    clearTimeout(resizeTimer);
    // Browsers also announce sizes that did not change.
    resizeTimer = setTimeout(() => {
      // Nor does a phone's address bar sliding away change any font size.
      if (!isActive() || !usesMetrics() || editing
          || viewport.width === convertedViewport?.width && Math.abs(viewport.height - convertedViewport.height) < 120) return;
      refreshAll = true;
      scheduleFrame();
    }, 100);
  };
  // A window that nothing here depends on should not wake this script.
  let followsWindow = false;
  const followWindow = () => {
    if (followsWindow === usesMetrics()) return;
    followsWindow = !followsWindow;
    viewport = null;
    if (followsWindow) window.addEventListener("resize", resized, { passive: true });
    else window.removeEventListener("resize", resized);
  };

  const startEarly = ({ scope, layoutRepair }) => {
    if (settingsLoaded || settingsLoadError !== null || !location.hostname) return;
    early = true;
    applySettings({ ...settings, enabled: true, scope, layoutRepair });
  };
  // Nobody knows whether the page should be converted after all.
  const takeBackEarly = () => {
    if (!early) return;
    early = false;
    applySettings({ ...settings, enabled: false });
    settingsLoaded = false;
  };

  const applySettings = (nextSettings) => {
    const previous = effective, typography = settings;
    settings = settingsApi.normalizeSettings(nextSettings);
    effective = settingsApi.resolveSite(settings, getHostname());
    settingsLoaded = true;
    followWindow();
    editing = editorDocument();
    const active = isActive() && !editing;
    const unchanged = previous?.scope === effective.scope
      && ["textScale", "lineHeight", "letterSpacing"].every((key) => typography[key] === settings[key]);
    if (!active) {
      repair?.dispose();
      repair = null;
      // A page can be waiting for its body without anything converted yet.
      if (converted || parser) {
        release();
        refreshRevision++;
      }
    } else {
      if (previous?.layoutRepair !== effective.layoutRepair) {
        // Repair also needs to hear about disclosure and visibility changes.
        observer.disconnect();
        observedRoots = new WeakSet();
        for (const root of converted && !parser ? [...allRoots()] : []) observe(root);
        if (!effective.layoutRepair) updateRepair();
      }
      if (!converted || !unchanged || lastError !== null) convertAll();
      updateRepair();
    }
    notifyState();
  };

  let listen = () => {};
  const start = async () => {
    window.addEventListener("pageshow", async (event) => {
      if (!event.persisted || initializing) return;
      // Cached documents may miss storage events while frozen. Read current
      // preferences before reusing their typography, without letting a stale
      // read replace a newer storage event or overlapping restoration.
      const generation = ++settingsReadGeneration;
      restoringChanges = {};
      notifyState();
      try {
        const saved = await extension.storage.sync.get(null);
        if (generation === settingsReadGeneration) {
          const reconciled = mergeStorageChanges(saved, restoringChanges);
          const confirmed = settingsApi.decodeSettings(reconciled);
          rawSettings = reconciled;
          startupChanges = {};
          settingsLoadError = null;
          applySettings(confirmed);
        }
      } catch (error) {
        console.warn("Lexend for the Web could not reload settings after navigation.", error);
      } finally {
        if (generation === settingsReadGeneration) restoringChanges = null;
      }
      notifyState();
    });
    // The native setter bridge dispatches synchronously, so the page's own
    // markup is back before it serializes its new editor.
    const designModeChanged = () => {
      if (editorDocument() === editing || !settingsLoaded) return;
      editing = editorDocument();
      if (!isActive()) return;
      if (editing) { updateRepair(); release(); }
      else { convertAll(); updateRepair(); }
      notifyState();
    };
    // The page-world bridge is only a discovery hint, never authority. Ignore
    // payloads and validate the actual open root.
    const rootAttached = (event) => {
      components = true;
      if (!isActive() || editing || !converted || parser) return;
      const host = event.composedPath()[0];
      if (rules) {
        if (host instanceof Element && host.isConnected && host.shadowRoot && !observedRoots.has(host.shadowRoot)) {
          guarded(() => convertRoot(host.shadowRoot));
          settleRecords();
        }
        return;
      }
      if (!(host instanceof Element) || host.ownerDocument !== document || !host.isConnected
          || !host.shadowRoot || observedRoots.has(host.shadowRoot)) return;
      incoming.add(host);
      flush();
    };
    // Rules that scripts add to a stylesheet leave no trace in the document.
    const ruleAdded = (event) => {
      if (event.detail === "component") components = true;
      const owner = event.composedPath()[0], known = owner === document || owner instanceof ShadowRoot;
      const [, place, index] = String(event.detail).split(" ");
      // Components in an editor keep their stylesheets as they are.
      if (rules && place && owner instanceof ShadowRoot && !rootSheets.has(owner) && editorOwned(owner.host)) { current.delete(owner.adoptedStyleSheets[place]); return; }
      if (known) event.preventDefault();
      if (owner?.sheet) globalThis.LexendRules.noteScripted(owner.sheet);
      if (!rules || event.detail === "component") return;
      guarded(() => {
        if (event.detail === "unused") { current = new WeakSet(); return; }
        if (known && event.detail === "adopted") { if (rootSheets.has(owner)) convertSheets([owner]); return; }
        if (known) {
          // Any number of components can share it, so it says which one to read.
          const sheet = owner.adoptedStyleSheets[place], layered = rules.layered(sheet);
          showAll();
          if (!(current.has(sheet) ? rules.convertInserted(sheet, index) : rules.convertSheet(sheet, true))) return;
          current.add(sheet);
          if (!layered && rules.layered(sheet)) convertSheets();
          else if (rootSheets.has(owner)) noteSheet(owner, sheet);
          sheetsConverted();
          return;
        }
        // One inside a closed component seems to come from its host.
        if (!owner?.sheet) return;
        const root = owner.getRootNode();
        if (rootSheets.has(root) && rules.convertInserted(owner.sheet, event.detail)) { noteSheet(root, owner.sheet); sheetsConverted(); }
      });
    };
    const loaded = (event) => {
      if (rules) { guarded(() => sheetLoaded(event)); return; }
      // Sheets that arrive during loading are noticed by the next pass.
      if (isActive() && converted && !parser && event.target.localName === "link" && event.target.sheet) {
        stylesheetChanged(event.target.sheet);
        if (hasWork()) scheduleFrame();
      }
    };
    const readyStateChanged = () => { parser?.finish(); };
    // `document.open()` removes every listener from the document and its window.
    // Adding one that is still there does nothing.
    listen = () => {
      document.addEventListener("lexend-design-mode", designModeChanged, true);
      document.addEventListener("lexend-open-shadow-root", rootAttached, true);
      window.addEventListener("lexend-rule", ruleAdded, true);
      for (const type of sheetEvents) document.addEventListener(type, loaded, true);
      document.addEventListener("readystatechange", readyStateChanged);
    };
    listen();

    try {
      const reconciled = mergeStorageChanges(await extension.storage.sync.get(null), startupChanges);
      const confirmed = settingsApi.decodeSettings(reconciled);
      rawSettings = reconciled;
      startupChanges = {};
      settingsLoadError = null;
      early = false;
      applySettings(confirmed);
    } catch (error) {
      takeBackEarly();
      // An incomplete event stream cannot stand in for a saved snapshot. Stay
      // passive until a successful reload establishes the user's preferences.
      settingsLoadError = "SETTINGS_LOAD_FAILED";
      console.warn("Lexend for the Web could not load settings; reload the page to retry.", error);
    }
  };
  const mergeStorageChanges = (raw, changes) => {
    const next = { ...raw };
    for (const [key, change] of Object.entries(changes)) {
      if (change.newValue === undefined) delete next[key];
      else next[key] = change.newValue;
    }
    return next;
  };

  if (document.readyState === "loading") readDefaults();
  extension.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "sync") return;
    if (restoringChanges) Object.assign(restoringChanges, changes);
    if (!settingsLoaded || early) {
      Object.assign(startupChanges, changes);
      return;
    }
    rawSettings = mergeStorageChanges(rawSettings, changes);
    try {
      const confirmed = settingsApi.decodeSettings(rawSettings);
      settingsLoadError = null;
      applySettings(confirmed);
    } catch (error) {
      // Preserve confirmed preferences if a sync event is malformed/incomplete.
      settingsLoadError = "SETTINGS_LOAD_FAILED";
      console.warn("Lexend for the Web could not read updated settings.", error);
      notifyState();
    }
  });

  extension.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "LEXEND_GET_STATE") sendResponse(pageState());
    else if (message?.type === "LEXEND_APPLY_FRAME_REQUIREMENT") {
      repair?.applyFrameMessage(message, sender, extension.runtime);
      sendResponse({ received: true });
    } else if (message?.type === "LEXEND_RECHECK_FRAME_REQUIREMENT") repair?.recheckFrame(sender, extension.runtime);
    return undefined;
  });

  globalThis.LexendStartEarly = startEarly;
  if (globalThis.LexendEarly) startEarly(globalThis.LexendEarly);
  start().finally(() => {
    initializing = false;
    notifyState();
  });
})();
