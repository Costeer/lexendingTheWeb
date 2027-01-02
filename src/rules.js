(() => {
  "use strict";

  // Converts the page's font rules instead of its elements.
  //
  //   .who { font-family: Roboto, Arial }
  //
  // becomes
  //
  //   .who { font-family: var(--lexend-on,) Roboto, Arial var(--lexend-glyphs,);
  //          --lexend-own: Roboto, Arial }
  //
  // From then on the browser does the work. New elements, classes, states,
  // media queries and themes get the right font from the page's own cascade,
  // without a script looking at them. Headings, code, icons and editors only
  // have to empty the two inherited variables, and what would have inherited
  // the page's font takes it from `--lexend-own`.
  const ON = "--lexend-on", GLYPHS = "--lexend-glyphs", OWN = "--lexend-own", SAID = "--lexend-said", PLAIN = "--lexend-plain", UA = "--lexend-ua", OFF = "--lexend-off", ICON = "--lexend-icon", GENERATED = "--lexend-generated", EDITED = "--lexend-edited", SLOTTED = "--lexend-slotted";
  const LEXEND = '"Lexend for the Web"', SYMBOLS = '"Lexend Nerd Symbols"';
  const NATIVE = "data-lexend-native";
  const firefox = CSS.supports("-moz-appearance", "none");

  const iconFont = /icomoon|glyph|pictogram|icon|symbol|awesome|dingbat|wingding|musescore|mscore|creative[\s-]*commons|fontello|entypo|octicon|ionicon|woocommerce|^star$|^cc$/i;
  const codeFont = /monospace|mjx|mathjax|katex|mono(?![a-z])|menlo|monaco|consolas|courier|iosevka|fira[\s_-]*code|source[\s_-]*code/i;

  // ---- Font lists --------------------------------------------------------

  // Splits at top level: commas in quotes and brackets belong to their part.
  const split = (text) => {
    if (!text.includes(",")) return [text.trim()];
    const parts = [];
    let depth = 0, quote = "", start = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === "\\") i++;
      else if (quote) { if (char === quote) quote = ""; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === "(" || char === "[") depth++;
      else if (char === ")" || char === "]") depth--;
      else if (char === "," && !depth) { parts.push(text.slice(start, i).trim()); start = i + 1; }
    }
    return [...parts, text.slice(start).trim()];
  };
  // What variables fall back to, as pairs of a name and its fallback.
  const fallbacksIn = (text) => {
    const found = [];
    for (let at = text.indexOf("var("); at >= 0; at = text.indexOf("var(", at + 4)) {
      let end = at + 4;
      for (let depth = 1; end < text.length && depth; end++) depth += text[end] === "(" ? 1 : text[end] === ")" ? -1 : 0;
      const [name, ...fallback] = split(text.slice(at + 4, end - 1));
      if (fallback.length) found.push([name, fallback.join()]);
    }
    return found;
  };
  const variablesIn = (text) => text.includes("var(") ? [...text.matchAll(/var\(\s*(--[^\s,)]+)/g)].map(([, name]) => name) : [];
  // Fonts named outside variables, and in the fallbacks of variables.
  const named = (family) => family.replace(/var\(\s*--[^\s,)]+\s*,?/g, "").replace(/[()"']/g, "").trim();
  const kindOf = (family) => {
    const names = named(family);
    return !names ? "text" : codeFont.test(names) ? "code" : iconFont.test(names.split(",")[0].trim()) ? "icon" : "text";
  };
  // An icon font stays first, but words next to an icon are still text.
  const convertedFamily = (family, kind, initial) => {
    const on = `var(${ON},)`;
    if (kind === "code") return family;
    if (kind === "text") return `${on} ${family} var(${GLYPHS},)`;
    const [icons, ...rest] = split(family);
    return `${icons}, ${on} ${rest.join(", ") || initial} var(${GLYPHS},)`;
  };
  // What an element gets that takes the font around it. Inheriting the font
  // itself would bring Lexend into headings, and leave the root without one.
  // Everywhere else it is right, as it is inside an editor with fonts of its
  // own, and `--lexend-plain` and `--lexend-edited` make this invalid there,
  // which means the same.
  const around = (initial) => `var(${OWN},${initial}) var(${PLAIN},) var(${EDITED},)`;
  const inherited = (initial) => `var(${ON},) ${around(initial)} var(${GLYPHS},)`;
  const declarationsFor = (family, initial) => {
    const keyword = family.toLowerCase();
    if (keyword === "inherit" || keyword === "unset") return [["font-family", inherited(initial)], [OWN, "inherit"]];
    // What the browser gives an element is in our own layer, if anywhere.
    if (keyword === "revert") return [["font-family", `var(${UA},${inherited(initial)})`], [OWN, `var(${UA}-own,inherit)`]];
    if (keyword === "initial") family = initial;
    const kind = kindOf(family), names = variablesIn(family);
    if (kind === "icon" || !names.length) return [["font-family", convertedFamily(family, kind, initial)], [OWN, family]];
    // Where a variable is missing, the font is the one around the element.
    const said = `var(${SAID},${around(initial)})`;
    return [["font-family", kind === "code" ? said : `${iconsIn(family)} ${unless(names, `var(${ON},)`)} ${said} ${unless(names, `var(${GLYPHS},)`)}`],
      [SAID, family.replace(/,\s*(?:inherit|unset)\s*\)/gi, ")")], [OWN, `var(${SAID},inherit)`]];
  };
  // What a converted style said before, as read from its copy.
  const authored = (style) => {
    const own = style.getPropertyValue(OWN).trim();
    return own.startsWith(`var(${UA}`) ? "revert" : own.startsWith(`var(${SAID}`) ? style.getPropertyValue(SAID).trim() : own || "inherit";
  };
  // A variable can hold an icon or code font in one place and not in another.
  // The rule that sets it then says so in variables of its own: an empty one
  // for a code font, and the name of an icon font.
  const unless = (names, value) => names.reduceRight((rest, name) => `var(${OFF}${name}${rest === null ? "" : `,${rest}`})`, value);
  // Only an icon font that comes first is one. After others it fills gaps.
  const iconsIn = (family) => variablesIn(split(family)[0]).map((name) => `var(${ICON}${name},)`).join(" ");
  // Pages have variables that start with `--lexend-` too.
  const convertedFont = /var\(--lexend-(?:on|glyphs|said),/, ownVariable = /^--lexend-(?:own$|said$|(?:off|icon)--)/;
  // `all` hides the priority of what it sets from Chrome.
  const priorityOf = (style) => style.getPropertyPriority("font-family") || style.getPropertyPriority("all");
  // `font: var(--title)` hides its family in a list of other values, and the
  // whole list as soon as the rule sets one of them again.
  const hidesFont = (style) => Boolean(style.font) || style.length > 6 && [...style].includes("font-family");

  // ---- The static stylesheet ---------------------------------------------

  // A layer that comes before all others, so every rule of the page wins. The
  // boundaries read `--lexend-own`, which only the page's rules set on them.
  const controls = "button,input,select";
  // Everything that stylesheet has rules for, apart from generated text.
  const staticSelector = ({ headings, selectors: { code, ignored, editors } }) => `${headings ? `${headings},` : ""}${controls},${code},math,textarea,${ignored},${editors},[${NATIVE}]`;
  const staticCss = ({ headings, text, control, extra, selectors: { code, ignored, editors } }) => {
    const off = `${ON}:;${GLYPHS}:;${PLAIN}:`, lexend = (family) => `var(${ON},) ${family} var(${GLYPHS},)`;
    return `@layer lexend{html{${ON}:${LEXEND},;${GLYPHS}:,${SYMBOLS};font-family:${lexend(text)}}body{${PLAIN}:0}
${controls}{${OWN}:${control};font-family:var(${SLOTTED},${lexend(control)})}
${code}{${off};${OWN}:monospace}
math{${off};${OWN}:math}textarea{${OWN}:monospace}
${headings ? `${headings},` : ""}${ignored},${editors},[${NATIVE}]{${off};font-family:var(${OWN},${text}) var(${EDITED},)}svg[font-family]{font-family:revert-layer}svg>*{${PLAIN}:0}svg :is(${headings ? `${headings},` : ""}${ignored}){font-family:revert-layer;${PLAIN}:0}${extra.edited ? `:is(${editors})>*{${EDITED}:0}` : ""}}
@property ${SLOTTED}{syntax:"*";inherits:false}
${extra.pseudo ? `@property ${GENERATED}{syntax:"*";inherits:false}${extra.pseudo.split(",").map((name) => `${name}{${GENERATED}: }`).join("")}` : ""}
${extra.reverts ? `@property ${UA}{syntax:"*";inherits:false}@property ${UA}-own{syntax:"*";inherits:false}@layer lexend{${controls}{${UA}:${lexend(control)};${UA}-own:${control}}${code},textarea{${UA}:monospace;${UA}-own:monospace}math{${UA}:math;${UA}-own:math}}` : ""}`;
  };

  // ---- Finding rules -----------------------------------------------------

  // Asking a rule for its font makes the browser create objects for it and
  // parse what it had put off: about a microsecond, times thousands of rules
  // that style nothing here. The text of a <style> tells where to look for a
  // fraction of that. Rules that hold other rules become nodes, which count
  // them and point at the hits. All others are looked at as a whole.
  const fontWords = /font(?!-(?:size|weight|style|stretch|variant|feature|variation|optical|kerning|synthesis|smooth|display|face|palette)\b)|\ball\s*(?:\/\*[^]*?\*\/\s*)?:|@import|\\(?:0{0,4}(?:[46][16cef]|[57]4)(?![\da-f])|[ont])/gi;
  const skipped = String.raw`\\[^]|/\*[^]*?\*/|"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|url\(\s*(?!["'\s])[^)]*\)`;
  // Runs up to what ends a selector or statement, and to the next brace.
  const prelude = new RegExp(`(?:[^{};"'\\\\/u]+|${skipped}|[/u])*`, "iy"), body = new RegExp(`(?:[^{}"'\\\\/u]+|${skipped}|[/u])*`, "iy");
  // Most rules are as simple as this, and need only one look.
  const plainRule = /[^{}"'\\/@;]*\{[^{}"'\\/(]*\}/y;
  // There is only one way to match a run of comments. With more, every comment
  // would double the time it takes to find that something else follows.
  const gap = String.raw`^(?:\s|/\*[^*]*\*+(?:[^/*][^*]*\*+)*/)*`, blank = new RegExp(`${gap}$`);
  const grouping = new RegExp(`${gap}@(?:media|supports|layer|container|starting-style|(?:-\\w+-)?keyframes|-moz-document)\\b`, "i");
  const statement = new RegExp(`${gap}@(?:import|layer|namespace)\\b`, "i");
  const end = (pattern, text, from) => { pattern.lastIndex = from; return pattern.test(text) ? pattern.lastIndex : -1; };
  const indexText = (text, words) => {
    const found = [], outer = [];
    words.lastIndex = 0;
    while (words.test(text)) found.push(words.lastIndex);
    if (!found.length) return { count: 0, hits: new Map() };
    let node = { count: 0, hits: new Map() }, next = 0;
    const close = () => {
      const inner = node;
      node = outer.pop();
      if (inner.hits.size) node.hits.set(node.count, inner);
      node.count++;
    };
    const count = (upTo) => {
      if (found[next] <= upTo) {
        node.hits.set(node.count, null);
        while (found[next] <= upTo) next++;
      }
      node.count++;
      return upTo;
    };
    for (let start = 0; ;) {
      const plain = end(plainRule, text, start);
      if (plain > 0) { start = count(plain); continue; }
      let at = end(prelude, text, start);
      const mark = text[at];
      const before = text.slice(start, at);
      // A last statement that nothing ends may or may not count.
      if (mark === undefined) { if (blank.test(before)) break; return null; }
      start = at + 1;
      if (mark === "}") {
        if (!outer.length) return null;
        close();
      } else if (mark === ";") {
        if (statement.test(before)) count(start);
      } else if (mark !== "{") return null;
      else if (grouping.test(before)) {
        outer.push(node);
        node = { count: 0, hits: new Map() };
      } else {
        for (let depth = 1; depth; start = at + 1) {
          at = end(body, text, start);
          if (text[at] === "{") depth++;
          else if (text[at] === "}") depth--;
          else return null;
        }
        count(start);
      }
    }
    while (outer.length) close();
    return node;
  };
  // Visits the rules that a word was found in. Where the browser counts other
  // rules than the text has, as for invalid ones, it visits all of them.
  const visitIndexed = (node, rules, visit) => {
    if (node.count !== rules.length) { visit(rules); return; }
    for (const [index, inner] of node.hits) {
      if (inner && rules[index].cssRules) visitIndexed(inner, rules[index].cssRules, visit);
      else visit([rules[index]]);
    }
  };
  // Font services only declare fonts, and classes for their icon fonts.
  const fromFontService = (sheet) => /^https:\/\/fonts\.(?:googleapis\.com|bunny\.net)\//.test(sheet.href ?? "");
  const isOurs = (sheet) => Boolean(sheet.ownerNode?.id?.startsWith("lexend-the-web-"));
  // Stylesheets that scripts add rules to, which their text says nothing of.
  const scripted = new WeakSet();
  const noteScripted = (sheet) => {
    scripted.add(sheet);
    for (const known of Object.values(related)) known.delete(sheet);
  };
  const visitRules = (sheet, words, visit) => {
    const owner = sheet.ownerNode, text = owner?.localName === "style" && !scripted.has(sheet) ? owner.textContent : "";
    const index = text && indexText(text, words);
    if (!index) visit(sheet.cssRules);
    else if (index.count) visitIndexed(index, sheet.cssRules, visit);
  };
  // Everything with declarations: style rules, those that follow a nested
  // rule, and the steps of an animation.
  const everyRule = (rules, visit, visitImport = (sheet) => { try { if (sheet) everyRule(sheet.cssRules, visit); } catch { /* Still loading. */ } }) => {
    for (const rule of rules) {
      const type = rule.type;
      if (type < 2 || type === 8) { if (rule.style || rule.initialValue) visit(rule); }
      else if (type === 3) { visitImport(rule.styleSheet, rule); continue; }
      if (rule.cssRules?.length) everyRule(rule.cssRules, visit, visitImport);
    }
  };

  // ---- Converting stylesheets --------------------------------------------

  const pseudoElement = /::(?!slotted|part|picker\(|details-content)[\w-]+|:(?:before|after|first-line|first-letter)\b/i;
  const selectorOf = (rule) => {
    for (let current = rule; current; current = current.parentRule) if (current.selectorText) return current.selectorText;
    return "";
  };
  // `unsupported` is told once when some rule cannot be expressed this way.
  const create = ({ initial, unsupported }) => {
    // Converted rules with what they said before, to take it all back. Pages
    // that keep replacing stylesheets must be able to forget the old ones.
    let converted = new WeakMap(), lengths = new WeakMap(), constructed = [];
    // Imported stylesheets arrive later, and only the importing one tells.
    let importing = new WeakSet();
    let stopped = false, important = false, reverts = false, iconic = false, edited = false;
    const stop = (reason) => { stopped = true; unsupported(reason); };
    // The page's own text for pseudo-elements keeps its font. Rules that style
    // elements as well leave it out where a variable says they style those.
    const generated = new Set();

    // What has to be declared for a font, or null where only looking at the
    // elements can tell: what the rules below one in the cascade say.
    const declare = (family) => {
      if (family === "revert-layer" || /,\s*(?:initial|revert(?:-layer)?)\s*\)/i.test(family)) { stop("revert-layer"); return null; }
      reverts ||= family === "revert";
      for (const name of variablesIn(family)) use(name);
      if (family.includes("var(")) weigh(family);
      return declarationsFor(family, initial);
    };
    // Stylesheets with fonts in layers.
    const layers = new WeakSet();
    const noteLayer = (rule) => {
      if (layers.has(rule.parentStyleSheet)) return;
      for (let current = rule; current; current = current.parentRule) if (current instanceof CSSLayerBlockRule || current.layerName != null) {
        for (let sheet = rule.parentStyleSheet; sheet; sheet = sheet.parentStyleSheet) layers.add(sheet);
        return;
      }
    };
    // Firefox can leave a component that shares an adopted stylesheet with the
    // styles it had before a change. Another one after it has worked out all
    // styles reaches every component.
    const changed = new Set();
    const noteChange = ({ parentStyleSheet: sheet }) => {
      if (!firefox || !sheet || sheet.ownerNode || sheet.parentStyleSheet) return;
      // Once for all components that were added together.
      if (!changed.size) queueMicrotask(showChanges);
      changed.add(sheet);
    };
    const showChanges = () => {
      if (changed.size && document.documentElement) getComputedStyle(document.documentElement).color;
      for (const sheet of changed) {
        // The page can be replacing it. It is read again after that.
        try { sheet.deleteRule(sheet.insertRule("x-y{}", sheet.cssRules.length)); } catch {}
      }
      changed.clear();
    };
    const convertRule = (rule, style, family) => {
      const selector = selectorOf(rule);
      let both = false;
      if (pseudoElement.test(selector)) {
        const selectors = split(selector), pseudo = selectors.filter((item) => pseudoElement.test(item));
        if (pseudo.length === selectors.length) return;
        // What only inherits follows its element, as it would anyway.
        both = !/^(?:inherit|unset)$/i.test(family);
        if (both) for (const item of pseudo) generated.add(item.match(pseudoElement)[0].replace(/^:(?!:)/, "::"));
      }
      const declarations = declare(family), priority = priorityOf(style);
      if (!declarations) return;
      important ||= priority === "important";
      noteLayer(rule);
      if (both) declarations[0][1] = declarations[0][1].replace(/var\(--lexend-(?:on|glyphs|icon--[^,]+),\)/g, `var(${GENERATED},$&)`);
      // Our rule for controls is outside the component, and would win. It also
      // sets their own font, so what inherits has to be invalid to inherit.
      if (selector.includes("::slotted")) declarations.push([SLOTTED, declarations[0][1].replace(`var(${OWN},${initial})`, "0")]);
      for (const [name, value] of declarations) style.setProperty(name, value, priority);
      noteChange(rule);
      // Firefox ignores this for what stands directly in a nested at-rule.
      if (style.fontFamily === family && declarations[0][1] !== family) stop("nested declarations");
      converted.set(rule, { family, applied: style.fontFamily });
    };
    const convertRules = (rules) => everyRule(rules, (rule) => {
      const style = rule.style;
      if (stopped || !style) return;
      let family = style.fontFamily;
      if (!family) {
        if (hidesFont(style)) { if (!split(selectorOf(rule)).every((item) => pseudoElement.test(item))) stop("font shorthand"); }
        // A script took the font out again.
        else if (converted.delete(rule)) { noteChange(rule); for (const name of [OWN, SAID, SLOTTED]) style.removeProperty(name); }
        return;
      }
      if (converted.get(rule)?.applied === family) return;
      // Copied from a converted rule, or left by this extension's last version.
      if (convertedFont.test(family)) family = authored(style);
      convertRule(rule, style, family);
    }, (sheet, rule) => { importing.add(rule.parentStyleSheet); noteLayer(rule); convertSheet(sheet, true); });
    // Returns whether anything was new.
    const convertSheet = (sheet, again = false) => {
      if (!sheet || isOurs(sheet)) return false;
      let rules;
      try { rules = sheet.cssRules; }
      catch (error) {
        // Firefox: a script still fills it, and says when that is done.
        if (error.name === "InvalidAccessError") return false;
        if (!fromFontService(sheet)) stop("unreadable stylesheet");
        return false;
      }
      if (!again && lengths.get(sheet) === rules.length) return false;
      // Nothing in the document leads back to a sheet that a script puts away.
      if (!sheet.ownerNode && !sheet.parentStyleSheet && !lengths.has(sheet)) {
        if (constructed.length % 256 === 255) constructed = constructed.filter((reference) => reference.deref());
        constructed.push(new WeakRef(sheet));
      }
      visitRules(sheet, fontWords, convertRules);
      lengths.set(sheet, rules.length);
      unscanned.push(sheet);
      return true;
    };
    // One rule was inserted. Others may have been since the sheet was read, but
    // none with a font in it. Ours can be the first or last stylesheet of a
    // page, which is where some scripts put theirs.
    const convertInserted = (sheet, index) => {
      let rules;
      try { rules = sheet.cssRules; } catch { /* convertSheet knows why. */ }
      if (!rules?.[index] || !isOurs(sheet) && !lengths.has(sheet)) return convertSheet(sheet, true);
      convertRules([rules[index]]);
      lengths.set(sheet, rules.length);
      unscanned.push(rules[index]);
      return true;
    };

    // ---- Variables -------------------------------------------------------

    // Variables that fonts are read from. Only when one of them holds a code
    // or icon font somewhere do the rules that set them have to say which.
    const names = new Set(), texts = new Set(), codes = new Set(), aliases = new Map();
    let grew = false, mixed = false, unscanned = [], words = null;
    const use = (name) => { if (!names.has(name)) { names.add(name); grew = true; words = null; } };
    // Every distinct font with a variable in it. A companion cannot say that
    // its variable is unset, so where that decides between text and code, as
    // in `var(--face, monospace)`, only the elements can tell.
    const weighed = new Set();
    let unweighed = false;
    const weigh = (value) => { if (!weighed.has(value)) { weighed.add(value); unweighed = true; } };
    const holds = (kinds, name, seen = new Set()) => !seen.has(name) && Boolean(seen.add(name))
      && (kinds.has(name) || [...aliases.get(name) ?? []].some((inner) => holds(kinds, inner, seen)));
    const ambiguous = (value) => fallbacksIn(value).some(([name, fallback]) => holds(texts, name)
      && (kindOf(fallback) !== "text" || variablesIn(fallback).some((inner) => holds(codes, inner))));
    const companionsFor = (name, value) => {
      const inner = variablesIn(value), kind = kindOf(value), all = /^(?:inherit|unset|revert)$/.test(value) ? "inherit" : kind === "text" && inner.length ? null : "initial";
      const list = [[OFF + name, kind === "code" ? " " : all ?? unless(inner, null)]];
      if (iconic) list.push([ICON + name, kind === "icon" ? `${split(value)[0]},` : all ?? (iconsIn(value) || "initial")]);
      return list;
    };
    const notice = (name, value) => {
      if (/^(?:inherit|unset|revert|initial)$/.test(value)) return;
      if (value === "revert-layer") { stop("revert-layer"); return; }
      if (!CSS.supports("font-family", value)) { stop("invalid font"); return; }
      const inner = variablesIn(value), kinds = kindOf(value) !== "text" ? codes : named(value) ? texts : null;
      for (const other of inner) use(other);
      if (inner.length) { aliases.set(name, new Set([...aliases.get(name) ?? [], ...inner])); weigh(value); }
      if (kinds && !kinds.has(name)) { kinds.add(name); unweighed = true; }
      if (kinds === codes && !mixed) mixed = grew = true;
      if (kinds === codes && !iconic && kindOf(value) === "icon") iconic = grew = true;
    };
    // Called after stylesheets changed, with what gives all of them.
    const resolveVariables = (sheets) => {
      let targets = unscanned, setters;
      unscanned = [];
      if (!names.size) return;
      do {
        if (grew) targets = sheets();
        grew = false;
        setters = [];
        words ??= new RegExp(["@import", ...[...names].map((name) => name.replace(/[^\w-]/g, "\\$&"))].join("|"), "g");
        const visit = (rules) => everyRule(rules, (rule) => {
          const style = rule.style;
          // `@property` has no room to say what kind of font it sets.
          if (!style) { if (names.has(rule.name) && kindOf(rule.initialValue) !== "text") stop("registered font"); return; }
          // Design systems have hundreds of variables, and short rules.
          for (const name of names.size > style.length * 4 ? [...style].filter((name) => names.has(name)) : names) {
            const value = style.getPropertyValue(name);
            if (!value) continue;
            notice(name, value);
            setters.push({ rule, style, name, value });
          }
        });
        for (const target of targets) {
          if (target.cssText !== undefined) visit([target]);
          else { try { visitRules(target, words, visit); } catch { /* Unreadable, and already reported. */ } }
        }
      } while (grew && !stopped);
      grew = false;
      if (unweighed && !stopped && [...weighed].some(ambiguous)) stop("variable fallback");
      unweighed = false;
      if (mixed && !stopped) for (const { rule, style, name, value } of setters) {
        const priority = style.getPropertyPriority(name), known = companions.get(rule) ?? {};
        important ||= priority === "important";
        companions.set(rule, known);
        // An empty value reads the same as none.
        for (const [companion, said] of companionsFor(name, value)) if (known[companion] !== said + priority) {
          known[companion] = said + priority;
          style.setProperty(companion, said, priority);
          noteChange(rule);
        }
      }
    };
    let companions = new WeakMap();
    // Inline styles set variables too. What has to be said beside one.
    const offsFor = (style) => {
      const offs = [];
      for (const name of names) {
        const value = style.getPropertyValue(name);
        if (!value) continue;
        notice(name, value);
        if (mixed) for (const said of companionsFor(name, value)) offs.push([...said, style.getPropertyPriority(name)]);
      }
      return offs;
    };

    // ---- Undoing ---------------------------------------------------------

    const restore = (sheets) => {
      for (const sheet of new Set(sheets)) try {
        lengths.delete(sheet);
        everyRule(sheet.cssRules, (rule) => {
          const before = converted.get(rule), style = rule.style;
          if (before || companions.has(rule)) noteChange(rule);
          for (const name of Object.keys(companions.get(rule) ?? {})) style.removeProperty(name);
          companions.delete(rule);
          if (!converted.delete(rule)) return;
          style.removeProperty(OWN);
          style.removeProperty(SAID);
          style.removeProperty(SLOTTED);
          // The page may have set another font or priority since.
          if (style.fontFamily === before.applied) style.setProperty("font-family", before.family, priorityOf(style));
        });
      } catch { /* Unreadable, so never converted. */ }
    };
    return Object.freeze({ convertSheet, convertInserted, resolveVariables, offsFor, restore, showChanges, declare, names, edit: () => { edited = true; }, imports: (sheet) => importing.has(sheet), layered: (sheet) => layers.has(sheet), generates: () => generated.size > 0, constructed: () => constructed.map((sheet) => sheet.deref()).filter(Boolean), unsettled: () => grew || unweighed, revision: () => [names.size, mixed, iconic, important].join(),
      important: () => important, extra: () => ({ pseudo: [...generated].join(), reverts, edited }) });
  };

  // Whether a change can reach back to what surrounds it. Sheets are only asked
  // once, and ones that cannot be read might do anything.
  const related = { ":has(": new WeakMap(), ":focus-within": new WeakMap() };
  const mentions = (sheets, selector) => sheets.some((sheet) => {
    if (isOurs(sheet)) return false;
    try {
      const rules = sheet.cssRules, known = related[selector].get(sheet);
      if (known?.length === rules.length) return known.answer;
      const search = (rules) => [...rules].some((rule) => {
        imports ||= rule.type === 3;
        return rule.selectorText?.includes(selector) || rule.styleSheet && mentions([rule.styleSheet], selector) || rule.cssRules?.length && search(rule.cssRules);
      });
      let answer = false, imports = false;
      visitRules(sheet, selector === ":has(" ? /:has\(|@import/gi : /:focus-within|@import/gi, (rules) => { answer ||= search(rules); });
      // An imported stylesheet can still be on its way.
      if (!imports) related[selector].set(sheet, { length: rules.length, answer });
      return answer;
    } catch { return !fromFontService(sheet); }
  });

  const survey = (sheets) => ({
    count: sheets.reduce((count, sheet) => { if (isOurs(sheet)) return count; try { return count + 1 + sheet.cssRules.length; } catch { return count + 1; } }, 0),
    get relational() { return mentions(sheets, ":has("); },
    get focusWithin() { return mentions(sheets, ":focus-within"); }
  });

  globalThis.LexendRules = Object.freeze({ create, survey, noteScripted, authored, priorityOf, hidesFont, staticCss, staticSelector, iconFont, codeFont, convertedFont, ownVariable, LEXEND, SYMBOLS, NATIVE });
})();
