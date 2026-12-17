import {
  STORAGE_KEY,
  ALLOWLIST_RULE_BASE_ID,
  CUSTOM_RULE_BASE_ID,
  MAX_DYNAMIC_RULES_PER_BUCKET,
  MAX_LOG_ENTRIES,
  RULESET_ADS,
  RULESET_ANNOYANCES,
  createDefaultState,
  getTodayKey,
  normalizeDomain,
  extractTabHostname,
  isDomainMatched,
  sanitizeCssSelector,
  mergeWithDefaults,
  formatCompactNumber
} from "../shared/utils.js";

const tabCounts = new Map();
let cachedState = null;
let dnrQueue = Promise.resolve();
let saveTimer = null;

function enqueueDnrTask(task) {
  dnrQueue = dnrQueue.then(task).catch((err) => {
    console.error("[fyltrex] dnr error:", err);
  });
  return dnrQueue;
}

async function getState() {
  if (cachedState) {
    const today = getTodayKey();
    if (cachedState.stats.date !== today) {
      cachedState.stats.date = today;
      cachedState.stats.networkToday = 0;
      cachedState.stats.cosmeticToday = 0;
      cachedState.stats.hijackToday = 0;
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
  const current = tabCounts.get(tabId) || { network: 0, cosmetic: 0, hijack: 0 };
  if (type === "network") current.network += count;
  if (type === "cosmetic") current.cosmetic += count;
  if (type === "hijack") current.hijack += count;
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
    const total = entry ? entry.network + entry.cosmetic + entry.hijack : 0;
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
    } else {
      disableRulesetIds.push(RULESET_ADS, RULESET_ANNOYANCES);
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

async function getSiteConfig(hostname) {
  const state = await getState();
  const normalized = normalizeDomain(hostname);
  const paused = !state.globalEnabled || (normalized ? isDomainMatched(normalized, state.allowlist) : false);
  const customSelectors = normalized && Array.isArray(state.customCosmeticRules[normalized])
    ? state.customCosmeticRules[normalized]
    : [];

  return {
    globalEnabled: state.globalEnabled,
    paused,
    cosmeticEnabled: state.cosmeticEnabled && !paused,
    antiHijackEnabled: state.antiHijackEnabled && !paused,
    customSelectors
  };
}

async function broadcastConfigToOpenTabs() {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (typeof tab.id !== "number" || !tab.url || !/^https?:\/\//.test(tab.url)) continue;
    const host = extractTabHostname(tab.url);
    const config = await getSiteConfig(host);
    chrome.tabs.sendMessage(tab.id, { type: "CONFIG_UPDATED", payload: config }).catch(() => {});
    updateBadgeForTab(tab.id);
  }
}

async function handleMessage(message, sender) {
  if (!message || typeof message.type !== "string") {
    return { ok: false, error: "Invalid message" };
  }

  const state = await getState();

  switch (message.type) {
    case "GET_SITE_CONFIG": {
      const host = message.hostname || extractTabHostname(sender.tab?.url);
      return { ok: true, config: await getSiteConfig(host) };
    }

    case "GET_POPUP_STATE": {
      const tabId = message.tabId ?? sender.tab?.id;
      const host = extractTabHostname(message.tabUrl || sender.tab?.url);
      const counts = (typeof tabId === "number" && tabCounts.get(tabId)) || {
        network: 0,
        cosmetic: 0,
        hijack: 0
      };
      return {
        ok: true,
        state: {
          globalEnabled: state.globalEnabled,
          cosmeticEnabled: state.cosmeticEnabled,
          antiHijackEnabled: state.antiHijackEnabled,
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

    case "GET_FULL_STATE":
      return { ok: true, state };

    case "TOGGLE_GLOBAL": {
      state.globalEnabled = typeof message.value === "boolean" ? message.value : !state.globalEnabled;
      await saveStateImmediate(state);
      await syncRulesetsAndDynamicRules(state);
      await broadcastConfigToOpenTabs();
      return { ok: true, globalEnabled: state.globalEnabled };
    }

    case "UPDATE_FEATURE_FLAGS": {
      if (typeof message.cosmeticEnabled === "boolean") state.cosmeticEnabled = message.cosmeticEnabled;
      if (typeof message.antiHijackEnabled === "boolean") state.antiHijackEnabled = message.antiHijackEnabled;
      if (typeof message.annoyancesEnabled === "boolean") state.annoyancesEnabled = message.annoyancesEnabled;
      await saveStateImmediate(state);
      await syncRulesetsAndDynamicRules(state);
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
      return { ok: true, domain, selectors: state.customCosmeticRules[domain] };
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

    case "REPORT_HIJACK_BLOCK": {
      const host = extractTabHostname(sender.tab?.url) || "unknown";
      const reason = message.reason === "popup_blocked" ? "popup_blocked" : "overlay_neutralized";
      const detail = String(message.detail || reason).slice(0, 120);
      state.stats.hijackToday += 1;
      state.stats.totalAllTime += 1;
      incrementTabStats(sender.tab?.id, "hijack", 1);
      appendLog(state, "hijack", host, `${reason}: ${detail}`);
      scheduleSaveState();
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
      await broadcastConfigToOpenTabs();
      return { ok: true, state: imported };
    }

    case "RESET_ALL_SETTINGS": {
      const fresh = createDefaultState();
      await saveStateImmediate(fresh);
      await syncRulesetsAndDynamicRules(fresh);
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
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    tabCounts.set(tabId, { network: 0, cosmetic: 0, hijack: 0 });
    updateBadgeForTab(tabId);
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const state = await getState();
  await saveStateImmediate(state);
  await syncRulesetsAndDynamicRules(state);
});

chrome.runtime.onStartup.addListener(async () => {
  const state = await getState();
  await syncRulesetsAndDynamicRules(state);
});
