import {
  STORAGE_KEY,
  SESSION_CSS_KEY,
  ALLOWLIST_RULE_BASE_ID,
  CUSTOM_RULE_BASE_ID,
  MAX_DYNAMIC_RULES_PER_BUCKET,
  MAX_LOG_ENTRIES,
  RULESET_ADS,
  RULESET_ANNOYANCES,
  RULESET_YOUTUBE,
  createDefaultState,
  getTodayKey,
  normalizeDomain,
  extractTabHostname,
  isDomainMatched,
  sanitizeCssSelector,
  getSelectorsForHost,
  buildCssFromSelectors,
  mergeWithDefaults,
  formatCompactNumber
} from "../shared/utils.js";

const SCRIPT_IDS = ["fyltrex-main-guard", "fyltrex-cosmetic", "fyltrex-youtube-guard"];
const tabCounts = new Map();
let cachedState = null;
let cssCache = null;
let dnrQueue = Promise.resolve();
let scriptQueue = Promise.resolve();
let saveTimer = null;

function enqueueDnrTask(task) {
  dnrQueue = dnrQueue.then(task).catch((err) => {
    console.error("[fyltrex] dnr error:", err);
  });
  return dnrQueue;
}

function enqueueScriptTask(task) {
  scriptQueue = scriptQueue.then(task).catch((err) => {
    console.error("[fyltrex] scripting error:", err);
  });
  return scriptQueue;
}

async function getState() {
  if (cachedState) {
    const today = getTodayKey();
    if (cachedState.stats.date !== today) {
      cachedState.stats.date = today;
      cachedState.stats.networkToday = 0;
      cachedState.stats.cosmeticToday = 0;
      scheduleSaveState();
    }
    return cachedState;
  }

  const stored = await chrome.storage.local.get(STORAGE_KEY);
  cachedState = mergeWithDefaults(stored[STORAGE_KEY]);
  return cachedState;
}

async function saveStateImmediate(state) {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  cachedState = state;
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
}

function scheduleSaveState() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    if (cachedState) await chrome.storage.local.set({ [STORAGE_KEY]: cachedState });
  }, 600);
}

async function getCssCache() {
  if (cssCache) return cssCache;
  try {
    const stored = await chrome.storage.session.get(SESSION_CSS_KEY);
    cssCache = stored[SESSION_CSS_KEY] && typeof stored[SESSION_CSS_KEY] === "object"
      ? stored[SESSION_CSS_KEY]
      : {};
  } catch {
    cssCache = {};
  }
  return cssCache;
}

async function saveCssCache(cache) {
  cssCache = cache;
  try {
    await chrome.storage.session.set({ [SESSION_CSS_KEY]: cache });
  } catch {
    // Session storage is optional if unavailable
  }
}

function appendLog(state, category, domain, detail) {
  state.recentLogs.unshift({
    timestamp: Date.now(),
    category,
    domain: domain || "unknown",
    detail: String(detail || "").slice(0, 140)
  });
  if (state.recentLogs.length > MAX_LOG_ENTRIES) {
    state.recentLogs.length = MAX_LOG_ENTRIES;
  }
}

function incrementTabStats(tabId, type, count = 1) {
  if (typeof tabId !== "number" || tabId < 0) return;
  const current = tabCounts.get(tabId) || { network: 0, cosmetic: 0 };
  if (type === "network") current.network += count;
  if (type === "cosmetic") current.cosmetic += count;
  tabCounts.set(tabId, current);
  updateBadgeForTab(tabId);
}

async function updateBadgeForTab(tabId) {
  if (typeof tabId !== "number" || tabId < 0) return;
  const state = await getState();
  try {
    if (!state.globalEnabled) {
      await chrome.action.setBadgeText({ tabId, text: "OFF" });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#64748b" });
      return;
    }

    const tab = await chrome.tabs.get(tabId);
    const host = extractTabHostname(tab.url);
    if (host && isDomainMatched(host, state.allowlist)) {
      await chrome.action.setBadgeText({ tabId, text: "II" });
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#d97706" });
      return;
    }

    const entry = tabCounts.get(tabId);
    const total = entry ? entry.network + entry.cosmetic : 0;
    await chrome.action.setBadgeText({ tabId, text: total > 0 ? formatCompactNumber(total) : "" });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#059669" });
  } catch {
    // Tab closed before badge updated
  }
}

function syncRulesetsAndDynamicRules(state) {
  return enqueueDnrTask(async () => {
    const enableRulesetIds = [];
    const disableRulesetIds = [];

    if (state.globalEnabled) {
      enableRulesetIds.push(RULESET_ADS);
      if (state.annoyancesEnabled) enableRulesetIds.push(RULESET_ANNOYANCES);
      else disableRulesetIds.push(RULESET_ANNOYANCES);
      if (state.youtubeEnabled) enableRulesetIds.push(RULESET_YOUTUBE);
      else disableRulesetIds.push(RULESET_YOUTUBE);
    } else {
      disableRulesetIds.push(RULESET_ADS, RULESET_ANNOYANCES, RULESET_YOUTUBE);
    }

    await chrome.declarativeNetRequest.updateEnabledRulesets({
      enableRulesetIds,
      disableRulesetIds
    });

    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    const removeRuleIds = existing
      .filter((r) => r.id >= ALLOWLIST_RULE_BASE_ID && r.id < CUSTOM_RULE_BASE_ID + MAX_DYNAMIC_RULES_PER_BUCKET)
      .map((r) => r.id);

    const addRules = [];
    if (state.globalEnabled) {
      // allowAllRequests overrides static and custom block rules for paused sites
      state.allowlist.slice(0, MAX_DYNAMIC_RULES_PER_BUCKET).forEach((domain, idx) => {
        addRules.push({
          id: ALLOWLIST_RULE_BASE_ID + idx,
          priority: 10000,
          action: { type: "allowAllRequests" },
          condition: {
            urlFilter: `||${domain}^`,
            resourceTypes: ["main_frame", "sub_frame"]
          }
        });
      });

      state.customBlockedDomains.slice(0, MAX_DYNAMIC_RULES_PER_BUCKET).forEach((domain, idx) => {
        addRules.push({
          id: CUSTOM_RULE_BASE_ID + idx,
          priority: 500,
          action: { type: "block" },
          condition: {
            urlFilter: `||${domain}^`,
            resourceTypes: ["script", "image", "sub_frame", "xmlhttprequest", "ping", "other"]
          }
        });
      });
    }

    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
  });
}

function syncDynamicContentScripts(state) {
  return enqueueScriptTask(async () => {
    const existing = await chrome.scripting.getRegisteredContentScripts();
    const idsToRemove = existing.map((s) => s.id).filter((id) => SCRIPT_IDS.includes(id));
    if (idsToRemove.length > 0) {
      await chrome.scripting.unregisterContentScripts({ ids: idsToRemove });
    }

    if (!state.globalEnabled) return;

    const excludeMatches = state.allowlist.map((d) => `*://*.${d}/*`);
    const excludeProp = excludeMatches.length > 0 ? { excludeMatches } : {};
    const scripts = [
      {
        id: "fyltrex-cosmetic",
        matches: ["http://*/*", "https://*/*"],
        ...excludeProp,
        js: ["src/content/cosmetic_filter.js"],
        runAt: "document_start",
        allFrames: true,
        world: "ISOLATED",
        persistAcrossSessions: true
      }
    ];

    if (state.antiHijackEnabled) {
      scripts.push({
        id: "fyltrex-main-guard",
        matches: ["http://*/*", "https://*/*"],
        ...excludeProp,
        js: ["src/content/main_world_guard.js"],
        runAt: "document_start",
        allFrames: true,
        world: "MAIN",
        persistAcrossSessions: true
      });
    }

    if (state.youtubeEnabled && !isDomainMatched("youtube.com", state.allowlist)) {
      scripts.push({
        id: "fyltrex-youtube-guard",
        matches: ["*://*.youtube.com/*"],
        ...excludeProp,
        js: ["src/content/youtube_guard.js"],
        runAt: "document_start",
        allFrames: false,
        world: "MAIN",
        persistAcrossSessions: true
      });
    }

    await chrome.scripting.registerContentScripts(scripts);
  });
}

async function applyCssToFrame(state, tabId, frameId, hostname, force = false) {
  if (typeof tabId !== "number" || tabId < 0) return [];
  const safeFrameId = typeof frameId === "number" ? frameId : 0;
  const selectors = getSelectorsForHost(state, hostname);
  const nextCss = buildCssFromSelectors(selectors);

  const cache = await getCssCache();
  const key = `${tabId}:${safeFrameId}`;
  const prev = cache[key];

  if (!force && prev && prev.css === nextCss) return selectors;

  if (prev && prev.css) {
    await chrome.scripting.removeCSS({
      target: { tabId, frameIds: [safeFrameId] },
      css: prev.css,
      origin: "USER"
    }).catch(() => {});
  }

  if (nextCss) {
    let inserted = true;
    await chrome.scripting.insertCSS({
      target: { tabId, frameIds: [safeFrameId] },
      css: nextCss,
      origin: "USER"
    }).catch(() => {
      inserted = false;
    });
    if (inserted) {
      cache[key] = { tabId, frameId: safeFrameId, host: hostname || "", css: nextCss };
    } else {
      delete cache[key];
    }
  } else {
    delete cache[key];
  }

  await saveCssCache(cache);
  return selectors;
}

async function clearTabCssCache(tabId) {
  const cache = await getCssCache();
  const prefix = `${tabId}:`;
  let changed = false;
  for (const key of Object.keys(cache)) {
    if (key.startsWith(prefix)) {
      delete cache[key];
      changed = true;
    }
  }
  if (changed) await saveCssCache(cache);
}

async function broadcastConfigToOpenTabs() {
  const state = await getState();
  const cache = await getCssCache();
  const updatedTabIds = new Set();

  for (const entry of Object.values(cache)) {
    if (entry && typeof entry.tabId === "number") {
      updatedTabIds.add(entry.tabId);
      await applyCssToFrame(state, entry.tabId, entry.frameId, entry.host, false);
    }
  }

  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (typeof tab.id !== "number" || !tab.url || !/^https?:\/\//.test(tab.url)) continue;
    const host = extractTabHostname(tab.url);
    const selectors = updatedTabIds.has(tab.id)
      ? getSelectorsForHost(state, host)
      : await applyCssToFrame(state, tab.id, 0, host, false);

    chrome.tabs.sendMessage(tab.id, {
      type: "CONFIG_UPDATED",
      payload: {
        cosmeticEnabled: selectors.length > 0,
        selectors
      }
    }).catch(() => {});
    updateBadgeForTab(tab.id);
  }
}

function countCustomSelectors(state) {
  let total = 0;
  for (const list of Object.values(state.customCosmeticRules || {})) {
    if (Array.isArray(list)) total += list.length;
  }
  return total;
}

async function handleMessage(message, sender) {
  if (!message || typeof message.type !== "string") {
    return { ok: false, error: "Invalid message" };
  }

  const state = await getState();

  switch (message.type) {
    case "APPLY_COSMETIC_CSS": {
      const tabId = sender.tab?.id;
      const frameId = sender.frameId ?? 0;
      const host = normalizeDomain(message.hostname) || extractTabHostname(sender.url || sender.tab?.url);
      // Force re-insertion so reloaded documents always receive user-origin CSS
      const selectors = await applyCssToFrame(state, tabId, frameId, host, true);
      return { ok: true, cosmeticEnabled: selectors.length > 0, selectors };
    }

    case "GET_POPUP_STATE": {
      const tabId = message.tabId ?? sender.tab?.id;
      const host = extractTabHostname(message.tabUrl || sender.tab?.url);
      const counts = (typeof tabId === "number" && tabCounts.get(tabId)) || { network: 0, cosmetic: 0 };
      return {
        ok: true,
        state: {
          globalEnabled: state.globalEnabled,
          cosmeticEnabled: state.cosmeticEnabled,
          antiHijackEnabled: state.antiHijackEnabled,
          youtubeEnabled: state.youtubeEnabled,
          annoyancesEnabled: state.annoyancesEnabled,
          stats: state.stats
        },
        site: {
          hostname: host,
          isPaused: host ? isDomainMatched(host, state.allowlist) : false,
          customSelectorCount: host && state.customCosmeticRules[host] ? state.customCosmeticRules[host].length : 0,
          tabCounts: counts
        }
      };
    }

    case "GET_FULL_STATE": {
      return {
        ok: true,
        state,
        customRuleCount: state.customBlockedDomains.length + countCustomSelectors(state)
      };
    }

    case "TOGGLE_GLOBAL": {
      state.globalEnabled = typeof message.value === "boolean" ? message.value : !state.globalEnabled;
      await saveStateImmediate(state);
      await syncRulesetsAndDynamicRules(state);
      await syncDynamicContentScripts(state);
      await broadcastConfigToOpenTabs();
      return { ok: true, globalEnabled: state.globalEnabled };
    }

    case "UPDATE_FEATURE_FLAGS": {
      if (typeof message.cosmeticEnabled === "boolean") state.cosmeticEnabled = message.cosmeticEnabled;
      if (typeof message.antiHijackEnabled === "boolean") state.antiHijackEnabled = message.antiHijackEnabled;
      if (typeof message.youtubeEnabled === "boolean") state.youtubeEnabled = message.youtubeEnabled;
      if (typeof message.annoyancesEnabled === "boolean") state.annoyancesEnabled = message.annoyancesEnabled;
      await saveStateImmediate(state);
      await syncRulesetsAndDynamicRules(state);
      await syncDynamicContentScripts(state);
      await broadcastConfigToOpenTabs();
      return { ok: true, state };
    }

    case "TOGGLE_SITE_ALLOWLIST": {
      const domain = normalizeDomain(message.domain);
      if (!domain) return { ok: false, error: "Invalid domain" };
      const exists = state.allowlist.includes(domain);
      state.allowlist = exists ? state.allowlist.filter((d) => d !== domain) : [...state.allowlist, domain];
      await saveStateImmediate(state);
      await syncRulesetsAndDynamicRules(state);
      await syncDynamicContentScripts(state);
      await broadcastConfigToOpenTabs();
      return { ok: true, isPaused: !exists, allowlist: state.allowlist };
    }

    case "ADD_ALLOWLIST_DOMAIN": {
      const domain = normalizeDomain(message.domain);
      if (!domain) return { ok: false, error: "Enter a valid domain such as example.com" };
      if (!state.allowlist.includes(domain)) {
        state.allowlist.push(domain);
        await saveStateImmediate(state);
        await syncRulesetsAndDynamicRules(state);
        await syncDynamicContentScripts(state);
        await broadcastConfigToOpenTabs();
      }
      return { ok: true, allowlist: state.allowlist };
    }

    case "REMOVE_ALLOWLIST_DOMAIN": {
      const domain = normalizeDomain(message.domain);
      if (!domain) return { ok: false, error: "Invalid domain" };
      state.allowlist = state.allowlist.filter((d) => d !== domain);
      await saveStateImmediate(state);
      await syncRulesetsAndDynamicRules(state);
      await syncDynamicContentScripts(state);
      await broadcastConfigToOpenTabs();
      return { ok: true, allowlist: state.allowlist };
    }

    case "ADD_CUSTOM_BLOCK_DOMAIN": {
      const domain = normalizeDomain(message.domain);
      if (!domain) return { ok: false, error: "Enter a valid domain such as ads.example.com" };
      if (!state.customBlockedDomains.includes(domain)) {
        state.customBlockedDomains.push(domain);
        await saveStateImmediate(state);
        await syncRulesetsAndDynamicRules(state);
      }
      return { ok: true, customBlockedDomains: state.customBlockedDomains };
    }

    case "REMOVE_CUSTOM_BLOCK_DOMAIN": {
      const domain = normalizeDomain(message.domain);
      if (!domain) return { ok: false, error: "Invalid domain" };
      state.customBlockedDomains = state.customBlockedDomains.filter((d) => d !== domain);
      await saveStateImmediate(state);
      await syncRulesetsAndDynamicRules(state);
      return { ok: true, customBlockedDomains: state.customBlockedDomains };
    }

    case "ADD_COSMETIC_SELECTOR": {
      const domain = normalizeDomain(message.domain || extractTabHostname(sender.tab?.url));
      const selector = sanitizeCssSelector(message.selector);
      if (!domain || !selector) return { ok: false, error: "Invalid domain or selector" };
      const list = Array.isArray(state.customCosmeticRules[domain]) ? state.customCosmeticRules[domain] : [];
      if (!list.includes(selector)) {
        list.push(selector);
        state.customCosmeticRules[domain] = list.slice(0, 100);
        appendLog(state, "cosmetic", domain, `Saved: ${selector}`);
        await saveStateImmediate(state);
      }
      const selectors = await applyCssToFrame(state, sender.tab?.id, sender.frameId ?? 0, domain, false);
      return { ok: true, domain, selectors };
    }

    case "REMOVE_COSMETIC_SELECTOR": {
      const domain = normalizeDomain(message.domain);
      const selector = sanitizeCssSelector(message.selector);
      if (!domain || !selector) return { ok: false, error: "Invalid input" };
      if (Array.isArray(state.customCosmeticRules[domain])) {
        const next = state.customCosmeticRules[domain].filter((s) => s !== selector);
        if (next.length > 0) state.customCosmeticRules[domain] = next;
        else delete state.customCosmeticRules[domain];
        await saveStateImmediate(state);
        await broadcastConfigToOpenTabs();
      }
      return { ok: true, customCosmeticRules: state.customCosmeticRules };
    }

    case "RESET_SITE_RULES": {
      const domain = normalizeDomain(message.domain);
      if (!domain) return { ok: false, error: "Invalid domain" };
      state.allowlist = state.allowlist.filter((d) => d !== domain);
      delete state.customCosmeticRules[domain];
      await saveStateImmediate(state);
      await syncRulesetsAndDynamicRules(state);
      await syncDynamicContentScripts(state);
      await broadcastConfigToOpenTabs();
      return { ok: true };
    }

    case "REPORT_COSMETIC_BLOCK": {
      const count = Math.min(Math.max(Number(message.count) || 0, 0), 50);
      if (count > 0) {
        const host = extractTabHostname(sender.tab?.url) || "unknown";
        state.stats.cosmeticToday += count;
        state.stats.totalAllTime += count;
        incrementTabStats(sender.tab?.id, "cosmetic", count);
        appendLog(state, "cosmetic", host, `Hidden ${count} element(s)`);
        scheduleSaveState();
      }
      return { ok: true };
    }

    case "CLEAR_LOGS": {
      state.recentLogs = [];
      await saveStateImmediate(state);
      return { ok: true };
    }

    case "IMPORT_STATE": {
      const imported = mergeWithDefaults(message.payload);
      await saveStateImmediate(imported);
      await syncRulesetsAndDynamicRules(imported);
      await syncDynamicContentScripts(imported);
      await broadcastConfigToOpenTabs();
      return { ok: true, state: imported };
    }

    case "RESET_ALL_SETTINGS": {
      const fresh = createDefaultState();
      await saveStateImmediate(fresh);
      await syncRulesetsAndDynamicRules(fresh);
      await syncDynamicContentScripts(fresh);
      await broadcastConfigToOpenTabs();
      return { ok: true, state: fresh };
    }

    default:
      return { ok: false, error: `Unknown message type: ${message.type}` };
  }
}

// Chrome only exposes onRuleMatchedDebug for unpacked developer extensions
if (chrome.declarativeNetRequest.onRuleMatchedDebug) {
  chrome.declarativeNetRequest.onRuleMatchedDebug.addListener(async (info) => {
    const state = await getState();
    if (!state.globalEnabled) return;
    if (info.rule.rulesetId === "_dynamic" && info.rule.ruleId >= ALLOWLIST_RULE_BASE_ID && info.rule.ruleId < CUSTOM_RULE_BASE_ID) {
      return;
    }

    const reqHost = extractTabHostname(info.request.url) || info.request.url;
    state.stats.networkToday += 1;
    state.stats.totalAllTime += 1;
    incrementTabStats(info.request.tabId, "network", 1);
    appendLog(state, "network", reqHost, `Rule #${info.rule.ruleId} (${info.request.type})`);
    scheduleSaveState();
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(sendResponse)
    .catch((err) => {
      console.error("[fyltrex] message error:", err);
      sendResponse({ ok: false, error: err?.message || "Internal error" });
    });
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabCounts.delete(tabId);
  clearTabCssCache(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    tabCounts.set(tabId, { network: 0, cosmetic: 0 });
    clearTabCssCache(tabId);
    updateBadgeForTab(tabId);
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const state = await getState();
  await saveStateImmediate(state);
  await syncRulesetsAndDynamicRules(state);
  await syncDynamicContentScripts(state);
});

chrome.runtime.onStartup.addListener(async () => {
  const state = await getState();
  await syncRulesetsAndDynamicRules(state);
  await syncDynamicContentScripts(state);
});