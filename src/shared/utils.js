export const STORAGE_KEY = "fyltrex_state_v1";
export const SESSION_CSS_KEY = "fyltrex_css_cache_v1";
export const ALLOWLIST_RULE_BASE_ID = 10000;
export const CUSTOM_RULE_BASE_ID = 20000;
export const MAX_DYNAMIC_RULES_PER_BUCKET = 5000;
export const MAX_LOG_ENTRIES = 60;

export const RULESET_ADS = "ads_trackers";
export const RULESET_ANNOYANCES = "annoyances";
export const RULESET_YOUTUBE = "youtube";

export const DEFAULT_COSMETIC_SELECTORS = [
  "ins.adsbygoogle",
  "[id^='google_ads_iframe']",
  "[id^='div-gpt-ad']",
  "[data-ad-slot]",
  "[data-ad-client]",
  "[data-ad-unit-path]",
  ".adsbygoogle",
  ".taboola-widget",
  "#taboola-below-article-thumbnails",
  ".OUTBRAIN",
  ".ob-widget",
  ".mgbox",
  ".revcontent-widget",
  "iframe[src*='doubleclick.net']",
  "iframe[src*='googlesyndication.com']",
  "iframe[src*='adsterra.com']",
  "iframe[src*='exoclick.com']"
];

export const YOUTUBE_COSMETIC_SELECTORS = [
  "ytd-ad-slot-renderer",
  "ytd-in-feed-ad-layout-renderer",
  "ytd-banner-promo-renderer",
  "ytd-promoted-sparkles-web-renderer",
  "ytd-promoted-video-renderer",
  "ytd-display-ad-renderer",
  "ytd-companion-slot-renderer",
  "ytd-statement-banner-renderer",
  "ytd-player-legacy-desktop-watch-ads-renderer",
  "ytd-video-masthead-ad-v3-renderer",
  "ytd-engagement-panel-section-list-renderer[target-id='engagement-panel-ads']",
  "ytm-promoted-sparkles-web-renderer",
  "#masthead-ad",
  "#player-ads"
];

export function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function createDefaultState() {
  return {
    version: 1,
    globalEnabled: true,
    cosmeticEnabled: true,
    antiHijackEnabled: true,
    youtubeEnabled: true,
    annoyancesEnabled: false,
    allowlist: [],
    customBlockedDomains: [],
    customCosmeticRules: {},
    stats: {
      date: getTodayKey(),
      networkToday: 0,
      cosmeticToday: 0,
      totalAllTime: 0
    },
    recentLogs: []
  };
}

export function normalizeDomain(rawInput) {
  if (typeof rawInput !== "string") return null;
  let value = rawInput.trim().toLowerCase();
  if (!value) return null;

  // Handle filter-list syntax like ||example.com^ or *.example.com
  value = value.replace(/^\|\|/, "").replace(/\^.*$/, "").replace(/^\*\./, "").replace(/^\.+/, "");
  if (!value.includes("://")) value = `https://${value}`;

  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const host = parsed.hostname.replace(/^www\./, "");
    if (!host || !host.includes(".") || host.length > 253) return null;
    if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith("-") || host.endsWith("-") || host.includes("..")) {
      return null;
    }
    return host;
  } catch {
    return null;
  }
}

export function extractTabHostname(tabUrl) {
  if (typeof tabUrl !== "string") return null;
  try {
    const parsed = new URL(tabUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

export function isDomainMatched(hostname, domainList) {
  if (!hostname || !Array.isArray(domainList)) return false;
  return domainList.some((entry) => hostname === entry || hostname.endsWith(`.${entry}`));
}

export function isYouTubeHost(hostname) {
  return Boolean(hostname && (hostname === "youtube.com" || hostname.endsWith(".youtube.com")));
}

export function sanitizeCssSelector(selector) {
  if (typeof selector !== "string") return null;
  const trimmed = selector.trim();
  if (!trimmed || trimmed.length > 300) return null;
  const lower = trimmed.toLowerCase();
  if (["html", "body", "*", "head", "main", "#root", "#app"].includes(lower)) return null;
  return trimmed;
}

export function getSelectorsForHost(state, hostname) {
  const host = normalizeDomain(hostname);
  if (!state.globalEnabled || !state.cosmeticEnabled) return [];
  if (host && isDomainMatched(host, state.allowlist)) return [];

  const list = [...DEFAULT_COSMETIC_SELECTORS];
  if (state.youtubeEnabled && isYouTubeHost(host)) {
    list.push(...YOUTUBE_COSMETIC_SELECTORS);
  }
  if (host && Array.isArray(state.customCosmeticRules[host])) {
    list.push(...state.customCosmeticRules[host]);
  }
  return [...new Set(list)];
}

export function buildCssFromSelectors(selectors) {
  if (!Array.isArray(selectors) || selectors.length === 0) return "";
  return `${selectors.join(",\n")} {\n  display: none !important;\n  visibility: hidden !important;\n}`;
}

export function mergeWithDefaults(rawState) {
  const defaults = createDefaultState();
  if (!rawState || typeof rawState !== "object") return defaults;

  const today = getTodayKey();
  const stats = rawState.stats && typeof rawState.stats === "object" ? rawState.stats : {};
  const sameDay = stats.date === today;

  const allowlist = Array.isArray(rawState.allowlist)
    ? [...new Set(rawState.allowlist.map(normalizeDomain).filter(Boolean))]
    : [];

  const customBlockedDomains = Array.isArray(rawState.customBlockedDomains)
    ? [...new Set(rawState.customBlockedDomains.map(normalizeDomain).filter(Boolean))]
    : [];

  const customCosmeticRules = {};
  if (rawState.customCosmeticRules && typeof rawState.customCosmeticRules === "object") {
    for (const [rawDomain, selectors] of Object.entries(rawState.customCosmeticRules)) {
      const domain = normalizeDomain(rawDomain);
      if (!domain || !Array.isArray(selectors)) continue;
      const clean = [...new Set(selectors.map(sanitizeCssSelector).filter(Boolean))];
      if (clean.length > 0) customCosmeticRules[domain] = clean.slice(0, 100);
    }
  }

  return {
    version: 1,
    globalEnabled: typeof rawState.globalEnabled === "boolean" ? rawState.globalEnabled : defaults.globalEnabled,
    cosmeticEnabled: typeof rawState.cosmeticEnabled === "boolean" ? rawState.cosmeticEnabled : defaults.cosmeticEnabled,
    antiHijackEnabled: typeof rawState.antiHijackEnabled === "boolean" ? rawState.antiHijackEnabled : defaults.antiHijackEnabled,
    youtubeEnabled: typeof rawState.youtubeEnabled === "boolean" ? rawState.youtubeEnabled : defaults.youtubeEnabled,
    annoyancesEnabled: typeof rawState.annoyancesEnabled === "boolean" ? rawState.annoyancesEnabled : defaults.annoyancesEnabled,
    allowlist,
    customBlockedDomains,
    customCosmeticRules,
    stats: {
      date: today,
      networkToday: sameDay ? Number(stats.networkToday) || 0 : 0,
      cosmeticToday: sameDay ? Number(stats.cosmeticToday) || 0 : 0,
      totalAllTime: Number(stats.totalAllTime) || 0
    },
    recentLogs: Array.isArray(rawState.recentLogs) ? rawState.recentLogs.slice(0, MAX_LOG_ENTRIES) : []
  };
}

export function formatCompactNumber(value) {
  const num = Number(value) || 0;
  if (num >= 1000000) return `${(num / 1000000).toFixed(1)}M`;
  if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
  return String(num);
}

export function formatLogTime(timestamp) {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    });
  } catch {
    return "";
  }
}