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
  const ON = "--lexend-on", GLYPHS = "--lexend-glyphs", OWN = "--lexend-own", INHERIT = "--lexend-inherit", UA = "--lexend-ua", OFF = "--lexend-off";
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
  const declarationsFor = (family) => {
    const keyword = family.toLowerCase();
    if (keyword === "inherit" || keyword === "unset") return [["font-family", `var(${INHERIT}, inherit)`], [OWN, "inherit"]];
    if (keyword === "revert" || keyword === "revert-layer") return [["font-family", `var(${UA}, inherit)`], [OWN, "inherit"]];
    return [["font-family", convertedFamily(family)], [OWN, family]];
  };

  // ---- The static stylesheet ---------------------------------------------

  // A layer that comes before all others, so every rule of the page wins. The
  // boundaries read `--lexend-own`, which only the page's rules set on them.
  const controls = "button,input,select";
  const staticCss = ({ headings, text, control, selectors: { code, ignored, editors } }) => {
    const off = `${ON}:;${GLYPHS}:;${INHERIT}:var(${OWN})`;
    const lexend = `var(${ON},) var(${OWN}) var(${GLYPHS},)`;
    return `@property ${INHERIT}{syntax:"*";inherits:false}@property ${UA}{syntax:"*";inherits:false}
@layer lexend{html{${ON}:${LEXEND},;${GLYPHS}:,${SYMBOLS};${OWN}:${text};font-family:${lexend}}
${controls}{${OWN}:${control};${UA}:${lexend};font-family:${lexend}}
${code}{${off};${OWN}:monospace;${UA}:monospace}
math{${off};${OWN}:math;${UA}:math}
${headings ? `${headings},` : ""}${ignored},${editors},[${NATIVE}]{${off};font-family:var(${OWN})}}`;
  };

  // ---- Finding rules -----------------------------------------------------

  // Asking a rule for its font makes the browser create objects for it and
  // parse what it had put off: about a microsecond, times thousands of rules
  // that style nothing here. The text of a <style> tells where to look for a
  // fifth of that. Nodes count the rules in a block and point at the hits.
  const tokens = (words) => new RegExp(`\\\\[^]|/\\*[^]*?\\*/|"(?:[^"\\\\]|\\\\[^])*"|'(?:[^'\\\\]|\\\\[^])*'|url\\([^)]*\\)|@(?:import|layer|namespace)\\b[^{};]*;|[{}]|${words}`, "gi");
  const fontWords = tokens("font(?:-family)?\\s*:|\\ball\\s*:");
  const indexText = (text, pattern) => {
    const top = { count: 0, own: false, hits: new Map() }, stack = [];
    let node = top;
    pattern.lastIndex = 0;
    for (let match; (match = pattern.exec(text));) {
      const token = match[0], first = token[0];
      if (first === "{") { stack.push(node); node = { count: 0, own: false, hits: new Map() }; }
      else if (first === "}") {
        const outer = stack.pop();
        if (!outer) return null;
        if (node.own || node.hits.size) outer.hits.set(outer.count, node);
        outer.count++;
        node = outer;
      } else if (first === "@") {
        if (/^@import/i.test(token)) node.hits.set(node.count, { count: 0, own: true, hits: new Map() });
        node.count++;
      } else if (first !== "\\" && first !== "/" && first !== '"' && first !== "'" && !/^url/i.test(token)) node.own = true;
    }
    return stack.length ? null : top;
  };
  // Visits the rules that a pattern was found in. Where the browser counts
  // other rules than the text has, as for invalid ones, it visits all of them.
  const visitIndexed = (node, rules, visit, visitAll) => {
    if (node.count !== rules.length) { visitAll(rules); return; }
    for (const [index, child] of node.hits) {
      const rule = rules[index];
      if (child.own && !child.count) visit(rule);
      else if (child.own) visitAll([rule]);
      else if (rule.cssRules) visitIndexed(child, rule.cssRules, visit, visitAll);
    }
  };
  const textOf = (sheet) => {
    const owner = sheet.ownerNode;
    return owner?.localName === "style" ? owner.textContent : "";
  };

  // ---- Converting stylesheets --------------------------------------------

  const pseudoElement = /::(?!slotted|part)[\w-]+|:(?:before|after|first-line|first-letter)\b/i;
  // `unsupported` is told once when some rule cannot be expressed this way.
  const create = ({ initial, unsupported }) => {
    // Converted rules with what they said before, to take it all back.
    let converted = new Map();
    let lengths = new WeakMap();
    // Imported stylesheets arrive later, and only the importing one tells.
    let importing = new WeakSet();
    // Variables that fonts are read from, and the values rules give them.
    const fontVariables = new Map();

    const set = (style, name, value, priority) => style.setProperty(name, value, priority);
    // The page's own text for pseudo-elements keeps its font. Rules that style
    // elements as well switch the font off for the pseudo-elements alone.
    const generated = new Set();
    const convertRule = (rule, style, family) => {
      const selector = rule.selectorText ?? "";
      if (pseudoElement.test(selector)) {
        const selectors = split(selector), pseudo = selectors.filter((item) => pseudoElement.test(item));
        // What only inherits follows its element, as it would anyway.
        if (pseudo.length === selectors.length || /^(?:inherit|unset)$/i.test(family)) { if (pseudo.length === selectors.length) return; }
        else for (const item of pseudo) generated.add(item.match(pseudoElement)[0].replace(/^:(?!:)/, "::"));
      }
      const priority = style.getPropertyPriority("font-family");
      if (family === "initial") family = initial;
      const names = variablesIn(family);
      let declarations = declarationsFor(family);
      for (const name of names) if (!fontVariables.has(name)) fontVariables.set(name, new Set());
      // A variable can hold an icon or code font in one place and not in
      // another. The rule that sets it then says so in a variable of its own.
      if (names.length && kindOf(family) === "text") {
        const on = names.reduceRight((rest, name) => `var(${OFF}${name},${rest})`, `var(${ON},)`);
        declarations = [["font-family", convertedFamily(family, "text", on)], [OWN, family]];
      }
      converted.set(rule, { family: style.fontFamily, priority });
      for (const [name, value] of declarations) set(style, name, value, priority);
    };
    let stopped = false;
    const convertRules = (rules) => {
      for (const rule of rules) {
        if (stopped) return;
        // Style rules, and declarations that follow a nested rule.
        const type = rule.type, style = type < 2 ? rule.style : null;
        if (style) {
          const family = style.fontFamily;
          if (family) { if (!family.includes(`var(${INHERIT}`) && !family.includes(`var(${UA}`) && !style.getPropertyValue(OWN)) convertRule(rule, style, family); }
          // `font: var(--title)` hides its family in a list of other values.
          else if (style.font) { stopped = true; unsupported("font shorthand"); return; }
        } else if (type === 3) { importing.add(rule.parentStyleSheet); if (rule.styleSheet) convertSheet(rule.styleSheet); continue; }
        if (rule.cssRules?.length) convertRules(rule.cssRules);
      }
    };
    // Returns whether anything was new.
    const convertSheet = (sheet, again = false) => {
      if (!sheet || sheet.ownerNode?.id?.startsWith("lexend-the-web-")) return false;
      let rules;
      try { rules = sheet.cssRules; }
      catch {
        // Font services only declare fonts, and classes for their icon fonts.
        if (!/^https:\/\/fonts\.(?:googleapis\.com|bunny\.net)\//.test(sheet.href ?? "")) unsupported("unreadable stylesheet");
        return false;
      }
      if (!again && lengths.get(sheet) === rules.length && !importing.has(sheet)) return false;
      const text = again ? "" : textOf(sheet), index = text && indexText(text, fontWords);
      if (index) visitIndexed(index, rules, (rule) => convertRules([rule]), convertRules);
      else convertRules(rules);
      lengths.set(sheet, rules.length);
      return true;
    };
    // One rule was inserted, and everything else is as it was.
    const convertInserted = (sheet, index) => {
      const rules = sheet.cssRules;
      if (lengths.get(sheet) !== rules.length - 1 || !Number.isInteger(index) || !rules[index]) return convertSheet(sheet, true);
      convertRules([rules[index]]);
      lengths.set(sheet, rules.length);
      return true;
    };

    // ---- Variables -------------------------------------------------------

    const everyRule = (rules, visit) => {
      for (const rule of rules) {
        if (rule.type < 2 && rule.style) visit(rule);
        else if (rule.styleSheet) { try { everyRule(rule.styleSheet.cssRules, visit); } catch {} continue; }
        if (rule.cssRules?.length) everyRule(rule.cssRules, visit);
      }
    };
    const special = (value, seen = new Set()) => {
      const kind = kindOf(value);
      if (kind !== "text") return true;
      return variablesIn(value).some((name) => {
        if (seen.has(name)) return false;
        seen.add(name);
        return [...fontVariables.get(name) ?? []].some((inner) => special(inner, seen));
      });
    };
    // Called after stylesheets changed. Most pages use no variables for fonts.
    const resolveVariables = (sheets) => {
      if (!fontVariables.size) return;
      const setters = [];
      for (let names = [...fontVariables.keys()]; names.length;) {
        const next = new Set();
        for (const sheet of sheets) {
          let rules;
          try { rules = sheet.cssRules; } catch { continue; }
          if (sheet.ownerNode?.id?.startsWith("lexend-the-web-")) continue;
          const text = textOf(sheet), index = text && indexText(text, tokens(names.map((name) => `${name.replace(/[^\w-]/g, "\\$&")}\\s*:`).join("|")));
          const visit = (rule) => {
            for (const name of names) {
              const value = rule.style.getPropertyValue(name);
              if (!value) continue;
              fontVariables.get(name).add(value);
              setters.push({ rule, name, value });
              for (const inner of variablesIn(value)) if (!fontVariables.has(inner)) { fontVariables.set(inner, new Set()); next.add(inner); }
            }
          };
          if (index) visitIndexed(index, rules, (rule) => everyRule([rule], visit), (all) => everyRule(all, visit));
          else everyRule(rules, visit);
        }
        names = [...next];
      }
      const mixed = new Set(setters.filter(({ value }) => special(value)).map(({ name }) => name));
      for (const { rule, name, value } of setters) {
        if (!mixed.has(name)) continue;
        const key = OFF + name, next = special(value) ? " " : "initial";
        // An empty value reads the same as none.
        if (rule.style.cssText.includes(`${key}:`) && rule.style.getPropertyValue(key).trim() === next.trim() && rule.style.getPropertyPriority(key) === rule.style.getPropertyPriority(name)) continue;
        if (!converted.has(rule)) converted.set(rule, null);
        set(rule.style, key, next, rule.style.getPropertyPriority(name));
      }
    };

    // ---- Undoing ---------------------------------------------------------

    const restore = () => {
      for (const [rule, before] of converted) {
        const style = rule.style;
        for (let i = style.length - 1; i >= 0; i--) if (style[i].startsWith(OFF)) style.removeProperty(style[i]);
        if (!before) continue;
        style.removeProperty(OWN);
        // The page may have set another font since.
        if (/var\(--lexend-/.test(style.fontFamily) || kindOf(before.family) === "code") style.setProperty("font-family", before.family, before.priority);
      }
      converted = new Map();
      lengths = new WeakMap();
      importing = new WeakSet();
      fontVariables.clear();
      generated.clear();
      stopped = false;
    };
    return Object.freeze({ convertSheet, convertInserted, resolveVariables, restore, generated: () => [...generated].join(), variables: () => fontVariables });
  };

  // Whether a change can reach back to what surrounds it. Sheets are only asked
  // once, and ones that cannot be read might do anything.
  const related = new WeakMap();
  const relational = (sheets) => sheets.some((sheet) => {
    if (sheet.ownerNode?.id?.startsWith("lexend-the-web-")) return false;
    try {
      const rules = sheet.cssRules, known = related.get(sheet);
      if (known?.length === rules.length) return known.answer;
      const text = textOf(sheet);
      const search = (rules) => [...rules].some((rule) => rule.selectorText?.includes(":has(") || rule.styleSheet && relational([rule.styleSheet]) || rule.cssRules?.length && search(rule.cssRules));
      const answer = text ? text.includes(":has(") || /@import/i.test(text) && search(rules) : search(rules);
      related.set(sheet, { length: rules.length, answer });
      return answer;
    } catch { return true; }
  });

  const survey = (sheets) => ({
    count: sheets.reduce((count, sheet) => { if (sheet.ownerNode?.id?.startsWith("lexend-the-web-")) return count; try { return count + 1 + sheet.cssRules.length; } catch { return count + 1; } }, 0),
    get relational() { return relational(sheets); }
  });

  globalThis.LexendRules = Object.freeze({ create, survey, staticCss, declarationsFor, kindOf, iconFont, codeFont, LEXEND, SYMBOLS, NATIVE, OWN, ON, GLYPHS, OFF });
})();
