(() => {
  "use strict";

  // This deliberately runs in MAIN, where the page calls attachShadow. An
  // isolated-world prototype patch cannot intercept those calls. The event is
  // only a discovery hint: the isolated runtime must verify the native host and
  // open root, and must never trust event data or use it for privileged work.
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, "attachShadow");
  if (typeof descriptor?.value !== "function") return;
  const original = descriptor.value;
  const apply = Reflect.apply;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const NativeEvent = Event;
  const enqueue = queueMicrotask;
  const connected = Object.getOwnPropertyDescriptor(Node.prototype, "isConnected").get;
  const rootMode = Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "mode").get;

  // Rules that scripts add to a stylesheet leave no trace in the document. Say
  // where one that can hold a font was added. Everything else passes through.
  const NativeCustomEvent = CustomEvent;
  const test = RegExp.prototype.test;
  const fonts = /font(?!-(?:size|weight|style|stretch|variant|feature|variation|optical|kerning|synthesis|smooth|display|palette)\b)|--[\w-]+\s*:|(?:^|[{;\s])all\s*:|@import|:has\(|:focus-within|\\/i;
  // Says whether the extension can look at that place itself.
  const announce = (target, detail) => {
    try { return !apply(dispatch, target, [new NativeCustomEvent("lexend-rule", { detail, bubbles: true, composed: true, cancelable: true })]); } catch { return false; }
  };
  const getter = (prototype, name) => Object.getOwnPropertyDescriptor(prototype, name)?.get;
  const ownerOf = getter(StyleSheet.prototype, "ownerNode"), sheetOf = getter(CSSRule.prototype, "parentStyleSheet");
  const adoptedOf = [getter(Document.prototype, "adoptedStyleSheets"), getter(ShadowRoot.prototype, "adoptedStyleSheets")];
  // Any number of trees can use a sheet without an element. Reading it in one
  // of them is enough. Where none is in the page, it is read when one comes.
  const { has: hasSheet, add: addSheet, delete: deleteSheet } = WeakSet.prototype, { get: lookUp, set: store } = WeakMap.prototype;
  const Roots = WeakSet, Found = Set, { add, forEach } = Set.prototype, Edits = Map, { has: hasEdit, set: setEdit, forEach: eachEdit } = Map.prototype, Reference = WeakRef, { deref } = WeakRef.prototype, users = new WeakMap();
  const rulesOf = getter(CSSStyleSheet.prototype, "cssRules"), hostOf = getter(ShadowRoot.prototype, "host"), { getRootNode } = Node.prototype;
  const placeIn = (root, sheet) => {
    if (!apply(connected, root, [])) return -1;
    // The extension cannot see into closed components or other documents.
    try { for (let at = root; at !== document; at = apply(getRootNode, apply(hostOf, at, []), [])) if (apply(rootMode, at, []) !== "open") return -1; }
    catch { return -1; }
    const sheets = apply(adoptedOf[root === document ? 0 : 1], root, []);
    for (let i = 0; i < sheets.length; i++) if (sheets[i] === sheet) return i;
    return -1;
  };
  const edited = (added, sheet) => {
    const { references } = apply(lookUp, users, [sheet]);
    let known = false, index = null;
    // What was inserted or deleted after that rule can have moved it.
    try { if (added && apply(rulesOf, sheet, [])[added.index] === added.rule) index = added.index; } catch { /* Firefox: still loading. */ }
    for (let i = references.length - 1; i >= 0; i--) {
      const reference = references[i], root = apply(deref, reference, []), last = references.length - 1;
      const place = root ? placeIn(root, sheet) : 0;
      if (place < 0) continue;
      if (root && !announce(root, `edited ${place} ${index}`)) { known = true; continue; }
      references[i] = references[last];
      if (root) { references[last] = reference; return; }
      references.length = last;
    }
    if (!known) announce(document, "unused");
  };
  let adopting = new Found(), edits = new Edits(), telling = false;
  const tell = () => {
    if (telling) return;
    telling = true;
    enqueue(() => {
      const roots = adopting, sheets = edits;
      adopting = new Found(); edits = new Edits(); telling = false;
      apply(eachEdit, sheets, [edited]);
      apply(forEach, roots, [(root) => announce(root, "adopted")]);
    });
  };
  const adopts = (root, sheets) => {
    if (root !== document && apply(rootMode, root, []) !== "open") return;
    for (let i = 0; i < sheets.length; i++) {
      let user = apply(lookUp, users, [sheets[i]]);
      if (!user) apply(store, users, [sheets[i], user = { roots: new Roots(), references: [] }]);
      if (apply(hasSheet, user.roots, [root])) continue;
      apply(addSheet, user.roots, [root]);
      const { references } = user;
      if (references.length % 256 === 255) {
        let kept = 0;
        for (let j = 0; j < references.length; j++) if (apply(deref, references[j], [])) references[kept++] = references[j];
        references.length = kept;
      }
      references[references.length] = new Reference(root);
    }
    apply(add, adopting, [root]);
    tell();
  };
  // Where all that happened is one new rule, only that one has to be read.
  const changed = (sheet, index) => { if (apply(lookUp, users, [sheet])) { apply(setEdit, edits, [sheet, index === null || apply(hasEdit, edits, [sheet]) ? null : { index, rule: apply(rulesOf, sheet, [])[index] }]); tell(); } };
  // What a script does with something it was given shows when it is done.
  let waiting = [];
  const later = (look) => {
    if (!waiting.length) enqueue(() => { const looks = waiting; waiting = []; for (let i = 0; i < looks.length; i++) { try { looks[i](); } catch { /* Only a hint. */ } } });
    waiting[waiting.length] = look;
  };
  const patch = (prototype, name, after) => {
    const descriptor = prototype && Object.getOwnPropertyDescriptor(prototype, name);
    if (typeof descriptor?.value !== "function") return;
    const native = descriptor.value;
    Object.defineProperty(prototype, name, { ...descriptor, value: { [name](...values) {
      const result = apply(native, this, values);
      try { after(this, values, result); } catch { /* The page's own call has succeeded. */ }
      return result;
    } }[name] });
  };
  const inserted = (sheet, index) => {
    const owner = sheet && apply(ownerOf, sheet, []);
    if (owner) announce(owner, index);
    else if (sheet) changed(sheet, index);
  };
  patch(CSSStyleSheet.prototype, "insertRule", (sheet, [text], index) => { if (apply(test, fonts, [text])) inserted(sheet, index); });
  patch(CSSStyleSheet.prototype, "addRule", (sheet, [selector, text, index]) => { if (apply(test, fonts, [`${selector}{${text}}`])) inserted(sheet, index ?? apply(rulesOf, sheet, []).length - 1); });
  // One answer is enough for everything that was changed in a stylesheet.
  const styled = new WeakSet();
  const reread = (sheet) => {
    if (!sheet || apply(hasSheet, styled, [sheet])) return;
    apply(addSheet, styled, [sheet]);
    enqueue(() => { apply(deleteSheet, styled, [sheet]); inserted(sheet, null); });
  };
  for (const prototype of [CSSGroupingRule.prototype, CSSStyleRule.prototype]) {
    patch(prototype, "insertRule", (rule, [text]) => { if (apply(test, fonts, [text])) reread(apply(sheetOf, rule, [])); });
  }
  patch(CSSStyleSheet.prototype, "replaceSync", (sheet) => changed(sheet, null));
  patch(CSSStyleSheet.prototype, "replace", (sheet, values, done) => { done.then(() => changed(sheet, null), () => {}); });
  const asked = new WeakSet();
  for (const prototype of [Document.prototype, ShadowRoot.prototype]) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "adoptedStyleSheets");
    if (typeof descriptor?.set !== "function") continue;
    Object.defineProperty(prototype, "adoptedStyleSheets", { ...descriptor, get() {
      const sheets = apply(descriptor.get, this, []), before = [];
      // Some ask for the list again and again.
      if (apply(hasSheet, asked, [this])) return sheets;
      apply(addSheet, asked, [this]);
      for (let i = 0; i < sheets.length; i++) before[i] = sheets[i];
      // Most libraries push to the list, which passes no setter.
      later(() => {
        apply(deleteSheet, asked, [this]);
        let same = sheets.length === before.length;
        for (let i = 0; same && i < before.length; i++) same = sheets[i] === before[i];
        if (!same) adopts(this, sheets);
      });
      return sheets;
    }, set(value) {
      apply(descriptor.set, this, [value]);
      try { adopts(this, apply(descriptor.get, this, [])); } catch { /* The page's own call has succeeded. */ }
    } });
  }
  // Nor does a new font in a rule that exists. It can only come through here.
  const styleOf = Object.getOwnPropertyDescriptor(CSSStyleRule.prototype, "style"), readValue = CSSStyleDeclaration.prototype.getPropertyValue;
  if (styleOf?.get) Object.defineProperty(CSSStyleRule.prototype, "style", { ...styleOf, get() {
    const rule = this, style = apply(styleOf.get, rule, []), font = () => apply(readValue, style, ["font-family"]), before = font();
    later(() => {
      if (font() !== before) reread(apply(sheetOf, rule, []));
    });
    return style;
  } });
  let defined = false;
  patch(CustomElementRegistry.prototype, "define", () => { if (!defined) { defined = true; announce(document, "component"); } });
  // Markup with components in it is parsed into them without attachShadow.
  patch(Element.prototype, "setHTMLUnsafe", () => announce(document, "component"));
  patch(ShadowRoot.prototype, "setHTMLUnsafe", () => announce(document, "component"));
  patch(Document, "parseHTMLUnsafe", () => announce(document, "component"));

  Object.defineProperty(Element.prototype, "attachShadow", {
    ...descriptor,
    value: function attachShadow(options) {
      const root = apply(original, this, arguments);
      try {
        if (apply(rootMode, root, []) !== "open") return root;
        if (!apply(connected, this, [])) { announce(document, "component"); return root; }
        // Let the caller populate its new root in the same task. Hosts attached
        // while disconnected are already covered by ordinary insertion events.
        // No root/host collection survives this single microtask.
        const host = this;
        enqueue(() => {
          try {
            if (!apply(connected, host, [])) return;
            apply(dispatch, host, [new NativeEvent("lexend-open-shadow-root", {
              bubbles: true,
              composed: true
            })]);
          } catch { /* Discovery must never interrupt the page's component. */ }
        });
      } catch { /* Notification failure must not change a successful attach. */ }
      return root;
    }
  });

  // designMode is a DOM property without a corresponding attribute mutation.
  // Announce successful native setter calls synchronously so entering editing
  // mode can restore author markup before the caller serializes its document.
  // The isolated listener verifies the real mode and ignores unchanged hints.
  const designModeDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, "designMode");
  if (typeof designModeDescriptor?.set === "function") {
    Object.defineProperty(Document.prototype, "designMode", {
      ...designModeDescriptor,
      set: function designMode(value) {
        const result = apply(designModeDescriptor.set, this, arguments);
        try { apply(dispatch, this, [new NativeEvent("lexend-design-mode")]); }
        catch { /* Preserve the native setter even if discovery is unavailable. */ }
        return result;
      }
    });
  }
})();
