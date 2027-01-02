(() => {
  "use strict";

  // Optional layout repair, loaded only where the reader turned it on. It
  // compares the page's own geometry with the converted one and loosens the
  // constraints that no longer fit. Work follows what can be seen: only the
  // branches in or near the viewport are measured, and only when they no
  // longer look the way the last pass left them.
  const protection = globalThis.LexendProtection;
  const REPAIR = "data-lexend-layout-repair";
  const REPAIR_CSS = `
    [data-lexend-hide-fade-before]::before, [data-lexend-hide-fade-after]::after { display: none !important; }
    [data-lexend-fit-pseudo-before]::before { margin-left: var(--lexend-layout-before-margin-left) !important; }
    [data-lexend-fit-pseudo-after]::after { margin-left: var(--lexend-layout-after-margin-left) !important; }`;
  const STYLE_ID = "lexend-the-web-repair";

  const create = (engine) => {
    let timer = null;
    let due = 0;
    let nextRun = 0;
    let disposed = false;
    let covered = { top: 0, bottom: 0 };
    let forced = true;
    let travelling = false;
    let scrollTimer = null;
    let scrolled = new Set();
    let revealed = new WeakSet();
    let measuring = false;
    const settledFaces = new Set();
    // Loading events arrive late. Skip those for fonts already measured.
    const measuredFaces = new WeakSet();
    // Our stylesheets can recreate a face without giving it new metrics.
    const faceKey = (face) => /Lexend (?:for the Web|Nerd Symbols)/.test(face.family)
      ? [face.family, face.style, face.weight, face.stretch, face.unicodeRange].join(";") : null;
    const noteFace = (face) => {
      const key = faceKey(face);
      if (key ? settledFaces.has(key) : measuredFaces.has(face)) return false;
      if (key) settledFaces.add(key);
      else measuredFaces.add(face);
      return true;
    };
    const layout = globalThis.LexendLayout.create({ withStylesDisabled: engine.native });

    const now = () => performance.now();
    const changed = (urgent = false, tentative = false) => {
      if (disposed) return;
      if (!tentative) certain = wide = true;
      // Even urgent work lets the converted text paint first.
      const deadline = Math.max(nextRun, now() + (urgent ? 20 : 100));
      if (timer !== null && due <= deadline) return;
      clearTimeout(timer);
      due = deadline;
      timer = setTimeout(run, deadline - now());
    };

    // The page's typography changed underneath, whatever it looks like now.
    const refresh = () => {
      forced = requested = true;
      changed(true);
    };

    // Finds the branches that reach into a stretch of the page, from the top
    // down, so a section elsewhere costs one look however much it holds.
    // `branches` are measured whole; `around` are the larger elements that
    // contain them, and `nested` the shadow trees inside them.
    const findRegion = ({ top, bottom }, starts = null) => {
      const from = top - scrollY, to = bottom - scrollY;
      const branches = new Set(), around = new Set(), nested = new Set(), shown = new Set();
      // A box says nothing about content fixed to the viewport or positioned
      // far outside it. What is on the screen leads to those. One pass looks
      // only once, because every look has to bring the whole page up to date.
      const look = (root) => {
        for (let x = 1; x < 6; x += 2) for (let y = 1; y < 10; y += 2) {
          for (const element of root.elementsFromPoint?.(innerWidth * x / 6, innerHeight * y / 10) ?? []) {
            for (let current = element; current && !shown.has(current); current = current.parentElement) shown.add(current);
          }
        }
      };
      const descend = (parent) => {
        for (const child of parent.children) consider(child);
      };
      const open = (element) => {
        around.add(element);
        if (element.shadowRoot) {
          if (shown.has(element) && ![...element.shadowRoot.children].some((child) => shown.has(child))) look(element.shadowRoot);
          descend(element.shadowRoot);
        }
        descend(element);
      };
      const consider = (element) => {
        const box = element.getBoundingClientRect(), outside = box.bottom < from || box.top > to;
        // Most of a long page ends here, so ask for nothing else before.
        if (outside && box.width && box.height && !shown.has(element) && !(box.top < from && box.top + element.scrollHeight >= from)) return;
        if (element.matches(ignoredSelector)) return;
        // Portals and collapsed wrappers can hold content without having a size.
        if (!box.width || !box.height) {
          if (element.getClientRects().length || getComputedStyle(element).display === "contents") open(element);
          return;
        }
        const height = Math.max(box.height, element.scrollHeight);
        // Even a small box can hold a panel with a long conversation in it.
        const whole = (height <= innerHeight || box.top >= from && box.top + height <= to) && element.getElementsByTagName("*").length <= 100;
        if (whole || element.matches(wholeSelector) || !element.childElementCount && !element.shadowRoot || textual(element, height) || clipped(element, height)
            || element.hasAttribute(REPAIR) && height <= innerHeight * 4) branches.add(element);
        else open(element);
      };
      if (starts) {
        // New content says for itself whether any of it reaches the screen.
        const contents = [...starts].map((start) => start.getElementsByTagName("*"));
        if (contents.reduce((count, { length }) => count + length, 0) > 60) look(document);
        else for (const inside of contents) {
          for (const element of inside) {
            const box = element.getBoundingClientRect();
            if (box.width && box.height && box.bottom >= from && box.top <= to) for (let current = element; current && !shown.has(current); current = current.parentElement) shown.add(current);
          }
        }
        for (const start of starts) if (!protection.protected(start)) consider(start);
      } else {
        look(document);
        if (document.body && !protection.protected(document.body)) consider(document.body);
      }
      for (const root of engine.roots()) if (root.host) nested.add(root);
      return within({ branches, around, nested });
    };
    const within = ({ branches, around, nested, everything = null }) => {
      const region = { branches, around };
      region.owner = (node) => {
        for (let current = node; current; current = current.parentElement ?? current.getRootNode().host) if (region.branches.has(current)) return current;
        return null;
      };
      region.contains = (node) => region.owner(node) !== null;
      region.nested = new Set([...nested].filter((root) => region.contains(root.host)));
      region.everything = everything ?? [...region.branches, ...region.nested];
      return region;
    };
    // The region of the last pass, updated for changes that can only have
    // affected some of its branches. Null where a change could be anywhere.
    let last = null;
    let knownRules = -1;
    const sizes = new WeakMap();
    // How far down the page the branches inside each element reach.
    let reached = new Map();
    const lowest = (branches, before = []) => {
      const bottoms = new Map([...before].map(([parent]) => [parent, -Infinity]));
      for (const branch of branches) {
        const parent = branch.parentNode, bottom = layout.boxOf(branch).bottom + scrollY;
        if (!(bottoms.get(parent) >= bottom)) bottoms.set(parent, bottom);
      }
      return bottoms;
    };
    const updateRegion = () => {
      if (wide || forced || !last || touched.size > 100 || window !== window.top || viewportSize() !== viewport
          || scrollY < covered.top || scrollY + innerHeight > covered.bottom) return null;
      // Rules that scripts add leave no record either.
      const rules = engine.rules();
      if (rules.relational || rules.count !== knownRules) return null;
      const connected = (elements) => new Set([...elements].filter((element) => element.isConnected));
      const region = within({ branches: connected(last.branches), around: connected(last.around), nested: [] });
      const dirty = new Set(), starts = new Set(), grown = new Map();
      const parentOf = (element) => element.parentElement ?? element.getRootNode().host ?? null;
      // Rules can reach from an element to everything that follows it.
      const following = (element) => {
        for (let next = element.nextElementSibling; next; next = next.nextElementSibling) {
          if (region.branches.has(next)) dirty.add(next);
          else if (region.around.has(next)) return false;
        }
        return true;
      };
      for (const [target, change] of touched) {
        if (!target.isConnected) continue;
        if (target.nodeType === 1 && !document.body.contains(target) && target.getRootNode() === document) return null;
        const element = target.nodeType === 1 ? target : target.host ?? null;
        if (!element || element.localName === "style") return null;
        const owner = region.owner(element), surrounds = region.around.has(element);
        if (owner) {
          dirty.add(owner);
          // Only text and elements that were added can have made it grow.
          if (!grown.has(owner)) grown.set(owner, new Set());
          if (change.attributes || change.removed || target !== element) grown.set(owner, null);
          else grown.get(owner)?.add(element);
          if (owner === element && !following(element)) return null;
          continue;
        }
        if (surrounds) {
          if (change.attributes || change.text || !change.children || target !== element) return null;
          for (const node of change.added) if (node.isConnected && node.parentNode === element) starts.add(node);
          let middle = change.removed;
          for (const node of starts) if (node.parentNode === element) {
            const next = node.nextElementSibling;
            if (next && !starts.has(next)) middle = true;
            if (node.previousElementSibling && region.branches.has(node.previousElementSibling)) dirty.add(node.previousElementSibling);
          }
          if (middle) for (const branch of region.branches) if (branch.parentElement === element) dirty.add(branch);
          continue;
        }
        let top = element;
        while (top && !region.around.has(parentOf(top))) top = parentOf(top);
        if (!top || change.attributes && !following(element)) return null;
        starts.add(top);
      }
      for (const branch of region.branches) if (!dirty.has(branch) && layout.resized(branch)) dirty.add(branch);
      // What is gone or smaller makes room for content nobody looked at yet.
      for (const [parent, bottom] of lowest(region.branches, reached)) if (bottom < Math.min(reached.get(parent), covered.bottom) - 1) return null;
      for (const branch of dirty) if (branch.getElementsByTagName("*").length > (sizes.get(branch) ?? 0) * 2 + 20) return null;
      const added = starts.size ? findRegion(covered, starts) : null;
      const branches = new Set(region.branches), around = new Set(region.around);
      for (const branch of added?.branches ?? []) { branches.add(branch); dirty.add(branch); }
      for (const element of added?.around ?? []) around.add(element);
      const nested = engine.roots().filter((root) => root.host);
      const updated = within({ branches, around, nested });
      for (const [branch, targets] of grown) if (targets && dirty.has(branch) && layout.grewFreely(branch, updated, targets)) dirty.delete(branch);
      return { region: updated, dirty };
    };
    const ignoredSelector = `script,style,template,noscript,link,meta,br,${protection.semanticSelector},${protection.editorSelector}`;
    // Column widths follow every row of a table, so it cannot be split.
    const wholeSelector = "table,button,input,select,textarea,a[href],[role='button']";
    const textual = (element, height) => [...element.childNodes].some((node) => node.nodeType === 3 && /\S/.test(node.data))
      && (height <= innerHeight * 4 || element.getElementsByTagName("*").length < 500);
    // A box that already cuts off its content depends on all of it.
    const clipped = (element, height) => height > element.clientHeight + 2 && height <= innerHeight * 4
      && /hidden|clip/.test(getComputedStyle(element).overflowY);

    // Measuring the page's own layout can shorten it for a moment. Put back
    // the scroll positions and focus the browser would lose on the way.
    const withViewport = (callback) => {
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      const tableIn = (element) => element?.matches?.(`[${REPAIR}~='scroll-table']`)
        ? [...element.children].find((child) => child.tagName === "TABLE") ?? null : null;
      const focusedTable = tableIn(focused);
      const positions = [];
      for (const element of scrolled) {
        if (!element.isConnected || !element.scrollLeft && !element.scrollTop) scrolled.delete(element);
        else positions.push({ element, table: tableIn(element), left: element.scrollLeft, top: element.scrollTop });
      }
      const left = scrollX, top = scrollY;
      try { callback(); }
      finally {
        const target = focused?.isConnected ? focused : focusedTable?.parentElement;
        if (target && target !== document.activeElement && !target.matches("body,html") && !protection.editorOwned(target)
            && (!focusedTable || target.matches(`[${REPAIR}~='scroll-table']`))) target.focus({ preventScroll: true });
        for (const { element, table, left, top } of positions) {
          const current = element.isConnected ? element : table?.parentElement;
          if (!current?.isConnected || table && !current.matches(`[${REPAIR}~='scroll-table']`)) continue;
          if (Math.abs(current.scrollLeft - left) > 0.5 || Math.abs(current.scrollTop - top) > 0.5) current.scrollTo({ left, top, behavior: "instant" });
          scrolled.add(current);
        }
        if (Math.abs(scrollX - left) > 0.5 || Math.abs(scrollY - top) > 0.5) window.scrollTo({ left, top, behavior: "instant" });
        if (target?.isConnected && !protection.editorOwned(target)) globalThis.LexendControls?.revealFocused?.(target);
      }
    };

    const installStyles = (roots) => {
      for (const root of roots) if (!root.querySelector(`#${STYLE_ID}`)) {
        const style = document.createElement("style");
        style.id = STYLE_ID;
        style.textContent = REPAIR_CSS;
        root.append(style);
      }
    };

    const run = () => {
      timer = null;
      if (disposed || !engine.isActive()) return;
      engine.drain();
      // Draining can discover changes of its own; this pass covers them too.
      clearTimeout(timer);
      timer = null;
      if (!certain && !stateful()) { states = new Map(); engine.completed(null, false); return; }
      certain = false;
      for (const element of statesLeft()) touch(element).attributes = true;
      states = new Map();
      const started = now(), scrolling = beyond();
      let failure = null;
      measuring = true;
      try { layout.collecting(() => {
        const roots = engine.roots();
        attach(roots);
        for (const [frame, state] of resizedFrames) if (!framePainted(frame, state)) restoreFrame(frame);
        const update = updateRegion();
        viewport = viewportSize();
        // Repairs above the reader stay in place, so what counts is the text
        // still to come, and that only once the reader sets off towards it.
        if (!update) covered = { top: scrollY - innerHeight / 4, bottom: scrollY + innerHeight * (travelling ? 2.5 : 1.25) };
        let region = update?.region ?? findRegion(covered);
        last = region;
        if (!update) knownRules = engine.rules().count;
        touched = new Map();
        wide = false;
        // A frame's height depends on everything in it.
        if (forced || window !== window.top) layout.forget();
        forced = false;
        const part = (branches) => within({ branches, around: region.around, nested: region.nested, everything: region.everything });
        let difference = update && !update.dirty.size ? { changed: new Set(), repainted: new Set() } : layout.compare(update ? part(update.dirty) : region);
        // A colour behind everything concerns every branch.
        if (update && difference.around) { layout.forgetPaint(); difference = layout.compare(region); }
        const { repainted } = difference, whole = region;
        // A frame has to know how high its text was in the page's own font.
        if (window === window.top) layout.together(() => {
          for (const branch of difference.changed) if (layout.isProse(branch, region, !engine.resizes())) difference.changed.delete(branch);
        });
        if (difference.changed.size) {
          if (difference.changed.size < region.branches.size && !layout.entangled(region)) {
            region = part(difference.changed);
          }
          // Repair marks live in stylesheets of their own, before measuring.
          installStyles(roots);
          withViewport(() => {
            for (const face of document.fonts) if (face.status === "loaded") noteFace(face);
            layout.capture(roots, { preserveHidden: true, region });
            layout.repair(region, engine.resizes());
          });
        }
        reached = lowest(whole.branches);
        for (const branch of region.branches) sizes.set(branch, branch.getElementsByTagName("*").length);
        const painted = [...repainted].filter((branch) => branch.isConnected && (region === whole ? !difference.changed.size : !region.branches.has(branch)));
        if (painted.length) layout.repaint(within({ branches: new Set(painted), around: whole.around, nested: whole.nested, everything: whole.everything }));
        for (const element of scrolled) offsets.set(element, { left: element.scrollLeft, top: element.scrollTop });
        notifyFrameRequirement();
      }); } catch (error) { failure = error; wide = true; }
      finally {
        measuring = false;
        engine.discard();
      }
      rest(started, scrolling);
      engine.completed(failure);
    };
    // Every pass leaves the page four times as long to itself, and pages that
    // never stop changing are given longer pauses, though not while the reader
    // is scrolling. New settings are not such a change, and a pass that a busy
    // computer held up must not delay the next.
    let pause = 0;
    let requested = false;
    const rest = (started, scrolling) => {
      const longest = scrolling ? 400 : 800;
      pause = !requested && started - nextRun < 500 ? Math.min(longest, Math.max(longest / 2, pause * 2)) : 0;
      requested = false;
      nextRun = now() + Math.max(pause, Math.min(2000, (now() - started) * 4));
    };

    // States that flip and return before the next pass leave nothing to do.
    let certain = false;
    let states = new Map();
    // What the page changed since the last pass, unless that could be anything.
    let wide = true;
    let touched = new Map();
    const touch = (element) => {
      if (!touched.has(element)) touched.set(element, { attributes: false, text: false, children: false, removed: false, added: new Set() });
      return touched.get(element);
    };
    const received = (records) => {
      for (const { type, target, attributeName, oldValue, addedNodes, removedNodes } of records) {
        if (type === "characterData") { certain = true; if (target.parentNode) touch(target.parentNode).text = true; continue; }
        if (type !== "attributes") {
          certain = true;
          const change = touch(target);
          change.children = true;
          for (const node of addedNodes) { if (node.nodeType === 1) change.added.add(node); else if (node.nodeType === 3 && /\S/.test(node.data)) change.text = true; }
          for (const node of removedNodes) if (node.nodeType === 1) change.removed = true;
          continue;
        }
        if (!states.has(target)) states.set(target, new Map());
        if (!states.get(target).has(attributeName)) states.get(target).set(attributeName, oldValue);
      }
      // Incoming text is what the reader is waiting for.
      if (certain || stateful()) changed(records.some(({ addedNodes }) => [...addedNodes].some((node) => node.nodeType === 1)), true);
    };
    const differs = ([element, attributes]) => element.isConnected
      && [...attributes].some(([name, before]) => {
        const value = element.getAttribute(name);
        return value !== before && (value || before || !/^(?:class|style)$/.test(name));
      });
    const stateful = () => [...states].some(differs);
    const statesLeft = () => [...states].filter(differs).map(([element]) => element);

    // ---- Embedded frames -------------------------------------------------

    // A short announcement frame can only ask its parent for more height.
    // Requests travel through the extension, so a page cannot forge them.
    const resizedFrames = new Map();
    let initialHeight = window === window.top ? null : innerHeight;
    let requestedHeight = null;
    let lastRequest = null;
    const notifyFrameRequirement = () => {
      if (initialHeight === null) return;
      // An embed can still have its placeholder size at first. Follow native
      // viewport changes until our own request is reflected in them.
      if (innerHeight > 0 && (requestedHeight === null || Math.abs(innerHeight - requestedHeight) > 1)) initialHeight = innerHeight;
      const requirement = disposed ? null : layout.getFrameRequirement(initialHeight) ?? null;
      const serialized = JSON.stringify(requirement);
      if (lastRequest === serialized && (!requirement || Math.abs(innerHeight - requirement.requiredHeight) <= 1)) return;
      lastRequest = serialized;
      requestedHeight = requirement?.requiredHeight ?? null;
      engine.send({ type: "LEXEND_FRAME_REQUIREMENT", requirement });
    };
    const writeFrame = (state, element, name, value) => {
      if (protection.editorOwned(element)) return;
      let properties = state.get(element);
      if (!properties) state.set(element, properties = { hadStyle: element.hasAttribute("style"), values: new Map() });
      const current = { value: element.style.getPropertyValue(name), priority: element.style.getPropertyPriority(name) };
      const original = properties.values.get(name);
      const authored = original && current.value === original.applied ? original : current;
      element.style.setProperty(name, value, "important");
      properties.values.set(name, { value: authored.value, priority: authored.priority, applied: element.style.getPropertyValue(name) });
    };
    const restoreFrame = (frame) => {
      for (const [element, { hadStyle, values }] of resizedFrames.get(frame) ?? []) {
        for (const [name, { value, priority, applied }] of values) {
          if (element.style.getPropertyValue(name) !== applied || element.style.getPropertyPriority(name) !== "important") continue;
          if (value) element.style.setProperty(name, value, priority);
          else element.style.removeProperty(name);
        }
        if (!hadStyle && !element.getAttribute("style")) element.removeAttribute("style");
      }
      resizedFrames.delete(frame);
    };
    const framePainted = (frame, state) => {
      if (!frame.isConnected || !frame.getClientRects().length) return false;
      for (const element of state?.keys() ?? []) if (protection.editorOwned(element)) return false;
      for (let current = frame; current; current = current.parentElement) {
        const css = getComputedStyle(current);
        if (css.display === "none" || css.visibility === "hidden" || css.contentVisibility === "hidden" || Number(css.opacity) === 0) return false;
      }
      return true;
    };
    const applyRequirement = (frame, requirement) => {
      if (requirement === null || protection.editorOwned(frame)) { restoreFrame(frame); return; }
      if (!requirement || typeof requirement !== "object" || Array.isArray(requirement)) return;
      const { viewportHeight, requiredHeight, baselineHeight } = requirement;
      if (![viewportHeight, requiredHeight, baselineHeight].every(Number.isFinite)
          || viewportHeight <= 0 || viewportHeight > 160 || baselineHeight <= 0 || baselineHeight > 160
          || baselineHeight > viewportHeight + 2
          || requiredHeight <= viewportHeight || requiredHeight > Math.min(320, innerHeight * 0.5)) return;
      const box = frame.getBoundingClientRect(), css = getComputedStyle(frame);
      let state = resizedFrames.get(frame);
      if (box.width < 80 || box.height <= 0 || !framePainted(frame, state)) return;
      // A clipped caption can report before it scrolls into view, but a closed
      // portal must stay closed.
      let { left, right, top, bottom } = box;
      for (let parent = frame.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent), outer = parent.getBoundingClientRect();
        if (/hidden|clip/.test(style.overflowX)) { left = Math.max(left, outer.left); right = Math.min(right, outer.right); }
        if (/hidden|clip/.test(style.overflowY)) { top = Math.max(top, outer.top); bottom = Math.min(bottom, outer.bottom); }
        if (right <= left || bottom <= top) return;
      }
      if (!state && Math.abs(box.height - viewportHeight) > 4) return;
      if (!state) resizedFrames.set(frame, state = new Map());
      const wrappers = [];
      for (let parent = frame.parentElement; parent && parent !== document.body && wrappers.length < 4; parent = parent.parentElement) {
        const outer = parent.getBoundingClientRect();
        // A wrapper we already grew stays eligible past the native cutoff.
        if (outer.height > 160 && !state.has(parent) || outer.width + 2 < box.width) break;
        wrappers.push({ element: parent, box: outer, clips: /hidden|clip/.test(getComputedStyle(parent).overflowY) });
      }
      const oldBottom = wrappers.at(-1)?.box.bottom ?? box.bottom;
      const extra = css.boxSizing === "border-box"
        ? [css.borderTopWidth, css.borderBottomWidth, css.paddingTop, css.paddingBottom].reduce((total, value) => total + (parseFloat(value) || 0), 0) : 0;
      writeFrame(state, frame, "height", `${Math.ceil(requiredHeight + extra)}px`);
      writeFrame(state, frame, "max-height", "none");
      for (const wrapper of wrappers) {
        const inner = frame.getBoundingClientRect(), outer = wrapper.element.getBoundingClientRect();
        if (!wrapper.clips || inner.bottom <= outer.bottom) continue;
        const height = Math.ceil(outer.height + inner.bottom - outer.bottom);
        if (height > Math.min(320, innerHeight * 0.5)) continue;
        writeFrame(state, wrapper.element, "height", `${height}px`);
        writeFrame(state, wrapper.element, "max-height", "none");
      }
      const newBottom = (wrappers.at(-1)?.element ?? frame).getBoundingClientRect().bottom;
      if (newBottom <= oldBottom + 2) return;
      for (const bar of document.querySelectorAll("header,nav,[role='navigation']")) {
        if (bar.contains(frame) || wrappers.some(({ element }) => element.contains(bar))) continue;
        const style = getComputedStyle(bar), outer = bar.getBoundingClientRect();
        if (style.position !== "fixed" || outer.height <= 0 || outer.height > 160 || outer.top < oldBottom - 2 || outer.top >= newBottom
            || outer.right <= box.left || outer.left >= box.right || !Number.isFinite(parseFloat(style.top))) continue;
        writeFrame(state, bar, "top", `${parseFloat(style.top) + newBottom - outer.top}px`);
      }
    };
    const fromExtension = (sender, runtime) => {
      if (sender?.id !== runtime.id) return false;
      try {
        const own = new URL(runtime.getURL("")), url = new URL(sender.url);
        return url.protocol === own.protocol && url.host === own.host;
      } catch { return false; }
    };
    const applyFrameMessage = (message, sender, runtime) => {
      if (!fromExtension(sender, runtime) || !Number.isInteger(message.sourceFrameId) || message.sourceFrameId <= 0) return;
      const plain = (address) => {
        try {
          const url = new URL(address);
          url.hash = "";
          return /^https?:$/.test(url.protocol) ? url.href : null;
        } catch { return null; }
      };
      const source = plain(message.frameUrl);
      const frames = source ? [...document.querySelectorAll("iframe")].filter((frame) => plain(frame.src) === source) : [];
      if (frames.length !== 1) return;
      engine.drain();
      try { applyRequirement(frames[0], message.requirement); }
      finally { engine.discard(); }
    };
    const recheckFrame = (sender, runtime) => {
      if (window === window.top || !fromExtension(sender, runtime)) return;
      lastRequest = null;
      notifyFrameRequirement();
    };

    // ---- What makes another pass necessary -------------------------------

    const listeners = [];
    const listen = (target, type, handler, options) => {
      target?.addEventListener(type, handler, options);
      listeners.push(() => target?.removeEventListener(type, handler, options));
    };
    // Putting focus back after a pass is not the reader moving it.
    const ignored = (event) => measuring || !(event.target instanceof Element) || protection.editorOwned(event.target);
    let viewport = "";
    const viewportSize = () => `${innerWidth}x${innerHeight}`;
    listen(window, "resize", () => {
      // Browsers also announce sizes that did not change.
      if (viewportSize() === viewport) return;
      revealed = new WeakSet();
      forced = true;
      changed();
    }, { passive: true });
    // Several of these events never leave a shadow tree, so every root listens.
    const rootListeners = [];
    const listenInRoots = (type, handler) => {
      document.addEventListener(type, handler, { capture: true, passive: true });
      rootListeners.push([type, handler]);
    };
    const attached = new WeakSet([document.documentElement ?? document]);
    const attach = (roots) => {
      for (const root of roots) if (!attached.has(root)) {
        attached.add(root);
        for (const [type, handler] of rootListeners) root.addEventListener(type, handler, { capture: true, passive: true });
      }
    };
    const detach = () => {
      for (const root of [document, ...engine.roots()]) for (const [type, handler] of rootListeners) root.removeEventListener(type, handler, { capture: true });
    };
    // Panels scroll content into reach as well. How far they had moved when
    // they were last measured is known once they have scrolled at all.
    let offsets = new WeakMap();
    const beyond = () => {
      if (scrollY < covered.top || scrollY + innerHeight * 1.5 > covered.bottom) return true;
      for (const element of scrolled) {
        const from = offsets.get(element);
        if (!from || Math.abs(element.scrollTop - from.top) > innerHeight * 0.75 || Math.abs(element.scrollLeft - from.left) > innerWidth * 0.75) return true;
      }
      return false;
    };
    listenInRoots("scroll", (event) => {
      if (event.target instanceof Element) {
        if (measuring || protection.editorOwned(event.target)) return;
        scrolled.add(event.target);
      }
      // Focus moves a page a little, over content that is ready. Only a reader
      // who sets off needs what comes next.
      else if (!travelling && Math.abs(scrollY - covered.top - innerHeight / 4) < innerHeight / 10) return;
      if (!travelling) {
        travelling = true;
        changed(true);
      }
      // Keep ahead of a reader who scrolls on without stopping.
      if (scrollTimer === null && beyond()) scrollTimer = setTimeout(() => {
        scrollTimer = null;
        if (beyond()) changed(true);
      }, 100);
    });
    // Focus changes what the page's rules say about one element, and only
    // some rules carry that any further.
    const focusMoved = (element) => {
      if (engine.rules().focusWithin) { changed(); return; }
      touch(element).attributes = true;
      certain = true;
      changed(false, true);
    };
    listen(document, "focusin", (event) => {
      if (ignored(event)) return;
      focusMoved(event.target);
      requestAnimationFrame(() => { if (!disposed) globalThis.LexendControls?.revealFocused?.(event.target); });
    }, true);
    listen(document, "focusout", (event) => { if (!ignored(event)) focusMoved(event.target); }, true);
    listenInRoots("toggle", (event) => { if (!ignored(event) && event.oldState !== event.newState) changed(); });
    const moved = (event) => {
      if (!ignored(event) && /^(transform|translate|left|right|top|bottom|inset.*|width|height)$/.test(event.propertyName ?? "transform")) changed();
    };
    listenInRoots("transitionend", moved);
    listenInRoots("animationend", moved);
    listenInRoots("load", (event) => {
      if (event.target.matches?.("img,iframe,object,embed,input,link")) changed();
    });
    listenInRoots("contentvisibilityautostatechange", (event) => {
      // Measuring hides and shows these subtrees; each needs one pass only.
      if (event.skipped !== false || revealed.has(event.target)) return;
      revealed.add(event.target);
      changed();
    });
    listen(document.fonts, "loadingdone", (event) => {
      const fresh = event.fontfaces.filter(noteFace).length > 0;
      if (fresh) refresh();
    });
    // A child may have asked while repair was still off here.
    engine.send({ type: "LEXEND_RECHECK_FRAME_REQUIREMENTS" });

    const dispose = () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(scrollTimer);
      timer = null;
      listeners.forEach((remove) => remove());
      detach();
      try {
        withViewport(() => layout.dispose());
        for (const frame of [...resizedFrames.keys()]) restoreFrame(frame);
        for (const root of engine.roots()) root.querySelector(`#${STYLE_ID}`)?.remove();
        if (lastRequest !== null) notifyFrameRequirement();
      } finally { engine.discard(); }
    };
    return Object.freeze({ releaseCopies: layout.releaseCopies, release: layout.release, refresh, received, dispose, applyFrameMessage, recheckFrame, pending: () => timer !== null });
  };

  globalThis.LexendRepair = Object.freeze({ create });
})();
