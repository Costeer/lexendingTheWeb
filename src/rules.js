(() => {
  "use strict";

  // Converts the page's font rules instead of its elements.
  //
  //   .who { font-family: Roboto, Arial }
  //
  // becomes
  //
  //   .who { font-family: var(--lexend-on,) Roboto, Arial var(--lexend-glyphs,);
  //          --lexend-own: Roboto, Arial; --lexend-kind: initial }
  //
  // From then on the browser does the work. New elements, classes, states,
  // media queries and themes get the right font from the page's own cascade,
  // without a script looking at them. Headings, code, icons and editors only
  // have to empty the two inherited variables, and what would have inherited
  // the page's font takes it from `--lexend-own`. `--lexend-kind` is empty
  // below code and icon fonts, where nothing that inherits is converted.
  const ON = "--lexend-on", GLYPHS = "--lexend-glyphs", OWN = "--lexend-own", KIND = "--lexend-kind", UA = "--lexend-ua", OFF = "--lexend-off";
  const LEXEND = '"Lexend for the Web"', SYMBOLS = '"Lexend Nerd Symbols"';
  const NATIVE = "data-lexend-native";

  const iconFont = /icomoon|glyph|pictogram|icon|symbol|awesome|dingbat|wingding|musescore|mscore|creative[\s-]*commons|fontello|entypo|octicon|ionicon|^cc$/i;
  const codeFont = /monospace|mono\b|menlo|monaco|consolas|courier|iosevka|fira[\s-]*code|source[\s-]*code/i;

  // ---- Font lists --------------------------------------------------------

  // Splits at top level: commas in quotes and brackets belong to their part.
  const split = (text, separator = ",") => {
    if (!text.includes(separator)) return [text.trim()];
    const parts = [];
    let depth = 0, quote = "", start = 0;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === "\\") i++;
      else if (quote) { if (char === quote) quote = ""; }
      else if (char === '"' || char === "'") quote = char;
      else if (char === "(" || char === "[") depth++;
      else if (char === ")" || char === "]") depth--;
      else if (char === separator && !depth) { parts.push(text.slice(start, i).trim()); start = i + 1; }
    }
    return [...parts, text.slice(start).trim()];
  };
  const variablesIn = (text) => text.includes("var(") ? [...text.matchAll(/var\(\s*(--[^\s,)]+)/g)].map(([, name]) => name) : [];
  // Fonts named outside variables, and in the fallbacks of variables.
  const named = (family) => family.replace(/var\(\s*--[^\s,)]+\s*,?/g, "").replace(/[()"']/g, "").trim();
  const kindOf = (family) => {
    const names = named(family);
    return !names ? "text" : codeFont.test(names) ? "code" : iconFont.test(names.split(",")[0].trim()) ? "icon" : "text";
  };
  // An icon font stays first, but words next to an icon are still text.
  const convertedFamily = (family, kind = kindOf(family), on = `var(${ON},)`) => {
    if (kind === "code") return family;
    if (kind === "text") return `${on} ${family} var(${GLYPHS},)`;
    const [icons, ...rest] = split(family);
    return rest.length ? `${icons}, ${on} ${rest.join(", ")} var(${GLYPHS},)` : `${icons} var(${GLYPHS},)`;
  };
  // What an element gets that takes the font around it. Inheriting the font
  // itself would bring Lexend into headings, and leave the root without one.
  const inherited = (initial) => `var(${KIND},var(${ON},)) var(${OWN},${initial}) var(${KIND},var(${GLYPHS},))`;
  const declarationsFor = (family, initial, known) => {
    const keyword = family.toLowerCase();
    if (keyword === "inherit" || keyword === "unset") return [["font-family", inherited(initial)], [OWN, "inherit"], [KIND, "inherit"]];
    if (keyword === "revert") return [["font-family", `var(${UA},${inherited(initial)})`], [OWN, "inherit"], [KIND, "inherit"]];
    if (keyword === "initial") family = initial;
    const kind = known ?? kindOf(family), names = variablesIn(family);
    if (known || kind !== "text" || !names.length) return [["font-family", convertedFamily(family, kind)], [OWN, family], [KIND, kind === "text" ? "initial" : " "]];
    return conditional(family, names);
  };
  // A variable can hold an icon or code font in one place and not in another.
  // The rule that sets it then says so in an empty variable of its own.
  const unless = (names, value) => names.reduceRight((rest, name) => `var(${OFF}${name}${rest === null ? "" : `,${rest}`})`, value);
  const conditional = (family, names) => [["font-family", `${unless(names, `var(${ON},)`)} ${family} ${unless(names, `var(${GLYPHS},)`)}`],
    [OWN, family], [KIND, unless(names, null)]];

  // ---- The static stylesheet ---------------------------------------------

  // A layer that comes before all others, so every rule of the page wins. The
  // boundaries read `--lexend-own`, which only the page's rules set on them.
  const controls = "button,input,select";
  const staticCss = ({ headings, text, control, extra, selectors: { code, ignored, editors } }) => {
    const off = `${ON}:;${GLYPHS}:`, lexend = (family) => `var(${ON},) ${family} var(${GLYPHS},)`;
    return `@layer lexend{html{${ON}:${LEXEND},;${GLYPHS}:,${SYMBOLS};font-family:${lexend(text)}}
${controls}{${OWN}:${control};${KIND}:initial;font-family:${lexend(control)}}
${code}{${off};${OWN}:monospace;${KIND}: }
math{${off};${OWN}:math;${KIND}: }
${headings ? `${headings},` : ""}${ignored},${editors},[${NATIVE}]{${off};font-family:var(${OWN},${text})}}
${extra.pseudo ? `${extra.pseudo}{${ON}:;${GLYPHS}:}` : ""}
${extra.reverts ? `@property ${UA}{syntax:"*";inherits:false}@layer lexend{${controls}{${UA}:${lexend(control)}}${code},textarea{${UA}:monospace}math{${UA}:math}}` : ""}`;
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
  const plainBody = /[^{}"'\\/(]*\}/y;
  const grouping = /^(?:\s|\/\*[^]*?\*\/)*@(?:media|supports|layer|container|scope|starting-style|(?:-\w+-)?keyframes|-moz-document)\b/i;
  const statement = /^(?:\s|\/\*[^]*?\*\/)*@(?:import|layer|namespace)\b/i;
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
    for (let start = 0; ;) {
      let at = end(prelude, text, start);
      const mark = text[at], isGroup = text.charCodeAt(start) !== 46 && grouping.test(text.slice(start, at));
      if (mark === undefined) break;
      if (mark === "}") {
        if (!outer.length) return null;
        close();
        start = at + 1;
        continue;
      }
      if (mark === ";") {
        const counts = statement.test(text.slice(start, at));
        start = at + 1;
        if (!counts) continue;
      } else if (mark === "{" && isGroup) {
        outer.push(node);
        node = { count: 0, hits: new Map() };
        start = at + 1;
        continue;
      } else if (mark !== "{") return null;
      else {
        const plain = end(plainBody, text, at + 1);
        if (plain > 0) start = plain;
        else for (let depth = 1, from = at + 1; depth;) {
          at = end(body, text, from);
          if (text[at] === "{") depth++;
          else if (text[at] === "}") depth--;
          else return null;
          start = from = at + 1;
        }
      }
      if (found[next] <= start) {
        node.hits.set(node.count, null);
        while (found[next] <= start) next++;
      }
      node.count++;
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
  const isOurs = (sheet) => Boolean(sheet.ownerNode?.id?.startsWith("lexend-the-web-"));
  // Stylesheets that scripts add rules to, which their text says nothing of.
  const scripted = new WeakSet();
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
      if (type < 2 || type === 8) { if (rule.style) visit(rule); }
      else if (type === 3) { visitImport(rule.styleSheet, rule); continue; }
      if (rule.cssRules?.length) everyRule(rule.cssRules, visit, visitImport);
    }
  };

  // ---- Converting stylesheets --------------------------------------------

  const pseudoElement = /::(?!slotted|part)[\w-]+|:(?:before|after|first-line|first-letter)\b/i;
  const selectorOf = (rule) => {
    for (let current = rule; current; current = current.parentRule) if (current.selectorText) return current.selectorText;
    return "";
  };
  const always = /(?:^|,)\s*(?::root|html|:host)\s*(?:,|$)/;
  // `var(--face, monospace)` is only code where nothing sets the variable.
  const fromFallback = (value) => value.startsWith("var(") && kindOf(value) !== "text"
    && kindOf(split(value).filter((part) => !part.startsWith("var(")).join()) === "text";
  const topVariables = (value) => split(value).filter((part) => part.startsWith("var(")).map((part) => variablesIn(part)[0]);
  const withoutFallbacks = (value) => split(value).map((part) => part.startsWith("var(") ? `var(${variablesIn(part)[0]})` : part).join(", ");
  // `unsupported` is told once when some rule cannot be expressed this way.
  const create = ({ initial, unsupported }) => {
    // Converted rules with what they said before, to take it all back. Pages
    // that keep replacing stylesheets must be able to forget the old ones.
    let converted = new WeakMap(), lengths = new WeakMap();
    // Imported stylesheets arrive later, and only the importing one tells.
    let importing = new WeakSet();
    let stopped = false, important = false, reverts = false;
    const stop = (reason) => { stopped = true; unsupported(reason); };
    // The page's own text for pseudo-elements keeps its font. Rules that style
    // elements as well switch the font off for the pseudo-elements alone.
    const generated = new Set();

    const convertRule = (rule, style, family) => {
      const selector = selectorOf(rule);
      if (pseudoElement.test(selector)) {
        const selectors = split(selector), pseudo = selectors.filter((item) => pseudoElement.test(item));
        if (pseudo.length === selectors.length) return;
        // What only inherits follows its element, as it would anyway.
        if (!/^(?:inherit|unset)$/i.test(family)) for (const item of pseudo) generated.add(item.match(pseudoElement)[0].replace(/^:(?!:)/, "::"));
      }
      // What the rules below it in the cascade say is only known per element.
      if (family === "revert-layer") { stop("revert-layer"); return; }
      reverts ||= family === "revert";
      const priority = style.getPropertyPriority("font-family"), names = variablesIn(family);
      important ||= priority === "important";
      for (const name of names) use(name);
      if (fromFallback(family)) doubt(names, family, rule);
      apply(rule, style, declarationsFor(family, initial), { family, priority });
    };
    const apply = (rule, style, declarations, { family, priority }) => {
      for (const [name, value] of declarations) style.setProperty(name, value, priority);
      converted.set(rule, { family, priority, applied: style.fontFamily });
    };
    const convertRules = (rules) => everyRule(rules, (rule) => {
      if (stopped) return;
      const style = rule.style;
      let family = style.fontFamily;
      // `font: var(--title)` hides its family in a list of other values.
      if (!family) { if (style.font) stop("font shorthand"); return; }
      if (converted.get(rule)?.applied === family) return;
      // Copied from a converted rule, or left by this extension's last version.
      if (family.includes("var(--lexend-")) family = style.getPropertyValue(OWN).trim() || "inherit";
      convertRule(rule, style, family);
    }, (sheet, rule) => { importing.add(rule.parentStyleSheet); convertSheet(sheet); });
    // Returns whether anything was new.
    const convertSheet = (sheet, again = false) => {
      if (!sheet || isOurs(sheet)) return false;
      let rules;
      try { rules = sheet.cssRules; }
      catch {
        // Font services only declare fonts, and classes for their icon fonts.
        if (!/^https:\/\/fonts\.(?:googleapis\.com|bunny\.net)\//.test(sheet.href ?? "")) stop("unreadable stylesheet");
        return false;
      }
      if (!again && lengths.get(sheet) === rules.length && !importing.has(sheet)) return false;
      visitRules(sheet, fontWords, convertRules);
      lengths.set(sheet, rules.length);
      unscanned.push(sheet);
      return true;
    };
    // One rule was inserted, and everything else is as it was. Ours can be the
    // first stylesheet of a page, which is where some scripts put theirs.
    const convertInserted = (sheet, index) => {
      const rules = sheet.cssRules, known = lengths.get(sheet);
      scripted.add(sheet);
      if (!rules[index] || !isOurs(sheet) && known !== rules.length - 1) return convertSheet(sheet, true);
      convertRules([rules[index]]);
      lengths.set(sheet, rules.length);
      unscanned.push(rules[index]);
      return true;
    };

    // ---- Variables -------------------------------------------------------

    // Variables that fonts are read from. Only when one of them holds a code
    // or icon font somewhere do the rules that set them have to say which.
    const names = new Set(), texts = new Set(), certain = new Set(), aliases = new Map();
    let grew = false, mixed = false, unscanned = [], doubtful = [], words = null;
    const use = (name) => { if (!names.has(name)) { names.add(name); grew = true; words = null; } };
    const doubt = (names, family, rule) => {
      if (doubtful.length % 256 === 255) doubtful = doubtful.filter(({ rule }) => !rule || rule.deref());
      doubtful.push({ names, family, rule: rule && new WeakRef(rule) });
    };
    const holdsText = (name, seen = new Set()) => !seen.has(name) && Boolean(seen.add(name)) && (texts.has(name) || [...aliases.get(name) ?? []].some((inner) => holdsText(inner, seen)));
    const offFor = (value) => {
      const inner = variablesIn(value);
      return kindOf(value) !== "text" ? " " : inner.length ? unless(inner, null) : "initial";
    };
    const notice = (name, value, everywhere) => {
      const inner = variablesIn(value), kind = kindOf(value);
      for (const other of inner) use(other);
      if (inner.length) aliases.set(name, new Set([...aliases.get(name) ?? [], ...inner]));
      if (fromFallback(value)) doubt(inner, value, null);
      if (kind !== "text") { if (!mixed) mixed = grew = true; }
      else if (named(value)) texts.add(name);
      if (everywhere) certain.add(name);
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
        words ??= new RegExp([...names].map((name) => name.replace(/[^\w-]/g, "\\$&")).join("|"), "g");
        const visit = (rules) => everyRule(rules, (rule) => {
          for (const name of names) {
            const value = rule.style.getPropertyValue(name);
            if (!value) continue;
            notice(name, value, always.test(selectorOf(rule)));
            setters.push({ rule, name, value });
          }
        });
        for (const target of targets) {
          if (target.cssText !== undefined) visit([target]);
          else { try { visitRules(target, words, visit); } catch { /* Unreadable, and already reported. */ } }
        }
      } while (grew && !stopped);
      grew = false;
      doubtful = doubtful.filter(({ names, family, rule }) => {
        if (stopped || !names.some((name) => holdsText(name))) return true;
        if (!rule || !topVariables(family).every((name) => certain.has(name))) { stop("variable fallback"); return true; }
        const style = rule.deref()?.style, simple = withoutFallbacks(family);
        if (style) apply(rule.deref(), style, conditional(simple, variablesIn(simple)), converted.get(rule.deref()));
        return false;
      });
      if (mixed) for (const { rule, name, value } of setters) {
        const style = rule.style, priority = style.getPropertyPriority(name), off = offFor(value);
        // An empty value reads the same as none.
        if (companions.get(rule)?.[name] === off + priority) continue;
        companions.set(rule, { ...companions.get(rule), [name]: off + priority });
        style.setProperty(OFF + name, off, priority);
      }
    };
    let companions = new WeakMap();
    // Inline styles set variables too. What has to be said beside one.
    const offsFor = (style) => {
      const offs = [];
      for (const name of names) {
        const value = style.getPropertyValue(name);
        if (!value) continue;
        notice(name, value, false);
        if (mixed) offs.push([OFF + name, offFor(value)]);
      }
      return offs;
    };

    // ---- Undoing ---------------------------------------------------------

    const restore = (sheets) => {
      for (const sheet of sheets) try {
        everyRule(sheet.cssRules, (rule) => {
          const before = converted.get(rule), style = rule.style;
          for (const name of Object.keys(companions.get(rule) ?? {})) style.removeProperty(OFF + name);
          if (!before) return;
          style.removeProperty(OWN);
          style.removeProperty(KIND);
          // The page may have set another font since.
          if (style.fontFamily === before.applied) style.setProperty("font-family", before.family, before.priority);
        });
      } catch { /* Unreadable, so never converted. */ }
    };
    return Object.freeze({ convertSheet, convertInserted, resolveVariables, offsFor, restore, names, unsettled: () => grew, revision: () => [names.size, mixed, important].join(),
      important: () => important, extra: () => ({ pseudo: [...generated].join(), reverts }) });
  };

  // Whether a change can reach back to what surrounds it. Sheets are only asked
  // once, and ones that cannot be read might do anything.
  const related = { ":has(": new WeakMap(), ":focus-within": new WeakMap() };
  const mentions = (sheets, selector) => sheets.some((sheet) => {
    if (isOurs(sheet)) return false;
    try {
      const rules = sheet.cssRules, known = related[selector].get(sheet);
      if (known?.length === rules.length) return known.answer;
      const search = (rules) => [...rules].some((rule) => rule.selectorText?.includes(selector) || rule.styleSheet && mentions([rule.styleSheet], selector) || rule.cssRules?.length && search(rule.cssRules));
      let answer = false;
      visitRules(sheet, selector === ":has(" ? /:has\(|@import/gi : /:focus-within|@import/gi, (rules) => { answer ||= search(rules); });
      related[selector].set(sheet, { length: rules.length, answer });
      return answer;
    } catch { return true; }
  });

  const survey = (sheets) => ({
    count: sheets.reduce((count, sheet) => { if (isOurs(sheet)) return count; try { return count + 1 + sheet.cssRules.length; } catch { return count + 1; } }, 0),
    get relational() { return mentions(sheets, ":has("); },
    get focusWithin() { return mentions(sheets, ":focus-within"); }
  });

  globalThis.LexendRules = Object.freeze({ create, survey, staticCss, declarationsFor, kindOf, iconFont, codeFont, LEXEND, SYMBOLS, NATIVE, OWN, KIND, ON, GLYPHS });
})();
