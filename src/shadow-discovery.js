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
  const announce = (target, detail) => {
    try { apply(dispatch, target, [new NativeCustomEvent("lexend-rule", { detail, bubbles: true, composed: true })]); } catch {}
  };
  const getter = (prototype, name) => Object.getOwnPropertyDescriptor(prototype, name)?.get;
  const ownerOf = getter(StyleSheet.prototype, "ownerNode"), sheetOf = getter(CSSRule.prototype, "parentStyleSheet");
  // A sheet without an element can be used by any number of trees. Where only
  // one tree got others, only that one has to be looked at.
  const { has: hasSheet, add: addSheet, delete: deleteSheet } = WeakSet.prototype, used = new WeakSet();
  let changedIn = null, edited = false;
  const adopted = (root) => {
    if (changedIn) { if (changedIn !== root) changedIn = document; return; }
    changedIn = root;
    enqueue(() => { const target = changedIn, detail = edited ? "edited" : "adopted"; changedIn = null; edited = false; announce(target, detail); });
  };
  const adopts = (root, sheets) => { for (let i = 0; i < sheets.length; i++) apply(addSheet, used, [sheets[i]]); adopted(root); };
  const changed = (sheet) => { if (apply(hasSheet, used, [sheet])) { edited = true; adopted(document); } };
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
    else if (sheet) changed(sheet);
  };
  patch(CSSStyleSheet.prototype, "insertRule", (sheet, [text], index) => { if (apply(test, fonts, [text])) inserted(sheet, index); });
  patch(CSSStyleSheet.prototype, "addRule", (sheet, [selector, text, index]) => { if (apply(test, fonts, [`${selector}{${text}}`])) inserted(sheet, index ?? sheet.cssRules.length - 1); });
  for (const prototype of [CSSGroupingRule.prototype, CSSStyleRule.prototype]) {
    patch(prototype, "insertRule", (rule, [text]) => { if (apply(test, fonts, [text])) inserted(apply(sheetOf, rule, []), null); });
  }
  patch(CSSStyleSheet.prototype, "replaceSync", changed);
  patch(CSSStyleSheet.prototype, "replace", (sheet, values, done) => { done.then(changed, () => {}); });
  for (const prototype of [Document.prototype, ShadowRoot.prototype]) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "adoptedStyleSheets");
    if (typeof descriptor?.set !== "function") continue;
    Object.defineProperty(prototype, "adoptedStyleSheets", { ...descriptor, get() {
      const sheets = apply(descriptor.get, this, []), length = sheets.length;
      // Most libraries push to the list, which passes no setter.
      later(() => { if (sheets.length !== length) adopts(this, sheets); });
      return sheets;
    }, set(value) {
      apply(descriptor.set, this, [value]);
      adopts(this, apply(descriptor.get, this, []));
    } });
  }
  // Nor does a new font in a rule that exists. It can only come through here.
  const styled = new WeakSet();
  const styleOf = Object.getOwnPropertyDescriptor(CSSStyleRule.prototype, "style"), readValue = CSSStyleDeclaration.prototype.getPropertyValue;
  if (styleOf?.get) Object.defineProperty(CSSStyleRule.prototype, "style", { ...styleOf, get() {
    const rule = this, style = apply(styleOf.get, rule, []), font = () => apply(readValue, style, ["font-family"]), before = font();
    later(() => {
      const sheet = apply(sheetOf, rule, []);
      // One answer is enough for everything that was changed in a stylesheet.
      if (font() !== before && sheet && !apply(hasSheet, styled, [sheet])) {
        apply(addSheet, styled, [sheet]);
        enqueue(() => { apply(deleteSheet, styled, [sheet]); inserted(sheet, null); });
      }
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
