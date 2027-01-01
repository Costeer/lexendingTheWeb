(() => {
  "use strict";

  const extension = globalThis.browser ?? globalThis.chrome;
  if (!globalThis.LexendSettings && typeof importScripts === "function") {
    importScripts("settings.js", "preferences.js");
  }
  const settingsApi = globalThis.LexendSettings;
  const store = globalThis.LexendPreferences.createStore(extension.storage.sync);
  const iconSizes = [16, 32, 48, 128];

  const iconPaths = (active) => Object.fromEntries(
    iconSizes.map((size) => [
      size,
      `assets/icons/icon${active ? "" : "-off"}-${size}.png`
    ])
  );
  const icons = { active: iconPaths(true), paused: iconPaths(false) };
  const tabStates = new Map();
  const tabErrors = new Set();
  const tabRevisions = new Map();
  let refreshRevision = 0;
  const advanceTab = (tabId) => {
    const revision = (tabRevisions.get(tabId) ?? 0) + 1;
    tabRevisions.set(tabId, revision);
    return revision;
  };
  const isConfirmedActive = (state) => Boolean(state?.ready && state.healthy && !state.pending && state.active);
  const refreshTab = async (tabId) => {
    const revision = advanceTab(tabId);
    try {
      const state = await extension.tabs.sendMessage(tabId, { type: "LEXEND_GET_STATE" }, { frameId: 0 });
      if (tabRevisions.get(tabId) === revision) await setTabState(tabId, isConfirmedActive(state));
    } catch {
      if (tabRevisions.get(tabId) === revision) await setTabState(tabId, false);
    }
  };

  const setTabState = async (tabId, active) => {
    if (tabId === undefined) return;
    if (tabStates.get(tabId) === active && !tabErrors.has(tabId)) return;
    tabStates.set(tabId, active);
    const hadError = tabErrors.delete(tabId);

    await Promise.all([
      extension.action.setIcon({ tabId, path: icons[active ? "active" : "paused"] }),
      extension.action.setTitle({
        tabId,
        title: `Lexend for the Web: ${active ? "active" : "paused"}`
      }),
      ...(hadError ? [extension.action.setBadgeText?.({ tabId, text: "" })] : [])
    ]).catch(() => {
      if (tabStates.get(tabId) === active) tabStates.delete(tabId);
      if (hadError) tabErrors.add(tabId);
    });
  };
  const showTabError = async (tabId, error) => {
    tabErrors.add(tabId);
    await Promise.all([
      extension.action.setBadgeText?.({ tabId, text: "!" }),
      extension.action.setBadgeBackgroundColor?.({ tabId, color: "#D90000" }),
      extension.action.setBadgeTextColor?.({ tabId, color: "#FFFFFF" }),
      extension.action.setTitle({ tabId, title: `Lexend for the Web: ${error.message || "This site could not be toggled."}` })
    ]).catch(() => { tabErrors.delete(tabId); });
  };

  const updateAllTabs = async () => {
    const revision = ++refreshRevision;
    const settings = settingsApi.normalizeSettings(
      await extension.storage.sync.get(null)
    );
    if (revision !== refreshRevision) return;

    await Promise.all([
      extension.action.setIcon({ path: icons[settings.enabled ? "active" : "paused"] }),
      extension.action.setTitle({
        title: `Lexend for the Web: ${settings.enabled ? "active" : "paused"}`
      })
    ]);

    const tabs = await extension.tabs.query({});
    if (revision !== refreshRevision) return;
    await Promise.all(tabs.map(async (tab) => {
      if (tab.id === undefined) return;
      if (!settings.enabled) {
        advanceTab(tab.id);
        await setTabState(tab.id, false);
        return;
      }

      await refreshTab(tab.id);
    }));
  };

  // ---- Settings that are there before the page -----------------------------

  // Reading settings takes longer than some pages need to appear. A registered
  // script arrives with the page instead. It cannot carry data, so which files
  // are registered says it, and sites with rules of their own are left out.
  // Content scripts still read the settings, and correct what was out of date.
  const EARLY = "early-settings";
  // An IPv6 address has no subdomains, and browsers refuse a pattern with them.
  const sitePattern = ({ hostname, includeSubdomains }) => `*://${includeSubdomains && !hostname.startsWith("[") ? "*." : ""}${hostname}/*`;
  const earlyScript = (settings) => {
    if (!settings.enabled || settings.textScale !== 100 || settings.lineHeight > 0 || settings.letterSpacing > 0) return null;
    return {
      id: EARLY,
      js: [...settings.scope === "all" ? ["src/early/headings.js"] : [], ...settings.layoutRepair ? ["src/early/repair.js"] : [], "src/early/ready.js"],
      matches: ["http://*/*", "https://*/*"],
      excludeMatches: settings.siteRules.map(sitePattern).sort(),
      runAt: "document_start", allFrames: true, persistAcrossSessions: true
    };
  };
  const registerEarly = async () => {
    const { scripting } = extension;
    const wanted = earlyScript(settingsApi.decodeSettings(await extension.storage.sync.get(null)));
    const [current] = await scripting.getRegisteredContentScripts({ ids: [EARLY] });
    const key = (script) => script ? JSON.stringify([script.js.map((file) => file.replace(/^.*(?=src\/)/, "")), [...script.excludeMatches ?? []].sort()]) : "";
    if (key(wanted) === key(current)) return;
    // Without one, pages wait for their settings. An old one would be wrong.
    if (current) await scripting.unregisterContentScripts({ ids: [EARLY] });
    if (wanted) await scripting.registerContentScripts([wanted]);
  };
  // One at a time. Each run reads what is saved by then.
  let earlyUpdate = Promise.resolve();
  const updateEarly = () => {
    if (!extension.scripting?.registerContentScripts) return earlyUpdate;
    return earlyUpdate = earlyUpdate.then(registerEarly).catch(async (error) => {
      console.warn("Lexend for the Web will wait for its settings on every page.", error);
      await extension.scripting.unregisterContentScripts({ ids: [EARLY] }).catch(() => {});
    });
  };

  const toggleCurrentSite = async () => {
    const [tab] = await extension.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) return;

    let state;
    try {
      state = await extension.tabs.sendMessage(tab.id, {
        type: "LEXEND_GET_STATE"
      }, { frameId: 0 });
    } catch {
      return;
    }
    if (!state?.ready || !settingsApi.validHostname(state.hostname)) return;

    try {
      await store.mutate({ type: "toggleSite", hostname: state.hostname });
    } catch (error) {
      await showTabError(tab.id, error);
      throw error;
    }
  };

  const canMutate = (sender) => sender?.id === extension.runtime.id
    && sender.url?.startsWith(extension.runtime.getURL(""));
  const mutationResponse = (operation) => store.mutate(operation).then(
    (settings) => ({ ok: true, settings }),
    (error) => ({ ok: false, code: error.code ?? "SAVE_FAILED", message: error.message ?? "Changes could not be saved." })
  );
  const forbiddenResponse = { ok: false, code: "FORBIDDEN", message: "Settings changes must come from an extension page." };

  extension.runtime.onConnect?.addListener((port) => {
    if (port.name !== globalThis.LexendPreferences.connectionName) return;
    const allowed = canMutate(port.sender);
    let disconnected = false;
    port.onDisconnect.addListener(() => { disconnected = true; });
    port.onMessage.addListener((request) => {
      if (!Number.isSafeInteger(request?.id)) return;
      const response = allowed ? mutationResponse(request.operation) : Promise.resolve(forbiddenResponse);
      response.then((value) => {
        if (!disconnected) {
          try { port.postMessage({ id: request.id, ...value }); } catch {}
        }
      });
    });
  });

  extension.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === "LEXEND_RECHECK_FRAME_REQUIREMENTS") {
      if (sender.id !== extension.runtime.id || !Number.isInteger(sender.tab?.id)
          || !Number.isInteger(sender.frameId) || sender.frameId < 0) return undefined;
      try {
        if (!["http:", "https:", "about:", "blob:"].includes(new URL(sender.url).protocol)) return undefined;
      } catch { return undefined; }
      // Activation only: opted-in children resend their measured requirement;
      // paused/default-off children ignore this before reading any geometry.
      extension.tabs.sendMessage(sender.tab.id, {
        type: "LEXEND_RECHECK_FRAME_REQUIREMENT"
      }).then(() => sendResponse({ relayed: true }), () => sendResponse({ relayed: false }));
      return true;
    }
    if (message?.type === "LEXEND_FRAME_REQUIREMENT") {
      // Runtime sender metadata identifies the actual extension/frame. Page
      // postMessage events can lose their source in an isolated content world.
      if (sender.id !== extension.runtime.id || !Number.isInteger(sender.tab?.id)
          || !Number.isInteger(sender.frameId) || sender.frameId <= 0) return undefined;
      let frameUrl;
      try {
        frameUrl = new URL(sender.url);
        if (!["http:", "https:", "about:", "blob:"].includes(frameUrl.protocol)) return undefined;
      } catch { return undefined; }
      const requirement = message.requirement;
      if (requirement !== null && (!requirement || typeof requirement !== "object" || Array.isArray(requirement)
          || ![requirement.viewportHeight, requirement.requiredHeight, requirement.baselineHeight].every(Number.isFinite)
          || requirement.viewportHeight <= 0 || requirement.viewportHeight > 160
          || requirement.requiredHeight <= requirement.viewportHeight || requirement.requiredHeight > 320
          || requirement.baselineHeight <= 0 || requirement.baselineHeight > 160
          || requirement.baselineHeight > requirement.viewportHeight + 2)) return undefined;
      // Every parent checks only its own unique direct embedding. Broadcasting
      // supports nested frames without adding webNavigation or tabs permission.
      extension.tabs.sendMessage(sender.tab.id, {
        type: "LEXEND_APPLY_FRAME_REQUIREMENT", frameUrl: frameUrl.href,
        sourceFrameId: sender.frameId, requirement
      }).then(() => sendResponse({ relayed: true }), () => sendResponse({ relayed: false }));
      return true;
    }
    if (message?.type === globalThis.LexendPreferences.messageType) {
      // Only our extension pages can mutate settings. Content scripts, which
      // run in third-party tabs, may report state but cannot submit writes.
      if (!canMutate(sender)) {
        sendResponse(forbiddenResponse);
        return undefined;
      }
      mutationResponse(message.operation).then(sendResponse);
      return true;
    }
    if (message?.type === "LEXEND_STATE" && sender.frameId === 0) {
      advanceTab(sender.tab?.id);
      setTabState(sender.tab?.id, isConfirmedActive(message));
    }
  });

  extension.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.status === "loading") {
      advanceTab(tabId);
      setTabState(tabId, false);
    } else if (changeInfo.url || changeInfo.status === "complete") {
      refreshTab(tabId).catch(() => {});
    }
  });

  extension.tabs.onRemoved?.addListener((tabId) => {
    tabStates.delete(tabId);
    tabErrors.delete(tabId);
    tabRevisions.delete(tabId);
  });

  extension.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "sync" && (changes.enabled || changes.layoutRepair || changes.siteRules || changes.disabledSites)) {
      updateAllTabs().catch(() => {});
    }
    if (areaName === "sync") updateEarly();
  });

  extension.commands?.onCommand.addListener((command) => {
    if (command === "toggle-current-site") {
      return toggleCurrentSite().catch((error) => {
        console.warn("Lexend for the Web could not toggle the current site.", error);
      });
    }
  });

  extension.runtime.onInstalled.addListener(() => {
    updateEarly();
    updateAllTabs().catch(() => {});
  });

  extension.runtime.onStartup.addListener(() => {
    updateEarly();
    updateAllTabs().catch(() => {});
  });
})();
