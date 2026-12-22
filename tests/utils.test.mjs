import test from "node:test";
import assert from "node:assert/strict";

import {
  createDefaultState,
  getTodayKey,
  normalizeDomain,
  extractTabHostname,
  isDomainMatched,
  isYouTubeHost,
  sanitizeCssSelector,
  getSelectorsForHost,
  buildCssFromSelectors,
  mergeWithDefaults,
  formatCompactNumber
} from "../src/shared/utils.js";

test("createDefaultState returns the expected defaults", () => {
  const state = createDefaultState();

  assert.equal(state.version, 1);
  assert.equal(state.globalEnabled, true);
  assert.equal(state.cosmeticEnabled, true);
  assert.equal(state.antiHijackEnabled, true);
  assert.equal(state.youtubeEnabled, true);
  assert.equal(state.annoyancesEnabled, false);
  assert.deepEqual(state.allowlist, []);
  assert.deepEqual(state.customBlockedDomains, []);
  assert.deepEqual(state.customCosmeticRules, {});
  assert.equal(state.stats.date, getTodayKey());
});

test("normalizeDomain handles URLs, www and filter-list syntax", () => {
  assert.equal(normalizeDomain("https://www.example.com/path"), "example.com");
  assert.equal(normalizeDomain("WWW.Example.COM"), "example.com");
  assert.equal(normalizeDomain("||example.com^"), "example.com");
  assert.equal(normalizeDomain("*.example.com"), "example.com");
});

test("normalizeDomain rejects invalid and unsupported inputs", () => {
  assert.equal(normalizeDomain(null), null);
  assert.equal(normalizeDomain(""), null);
  assert.equal(normalizeDomain("   "), null);
  assert.equal(normalizeDomain("javascript:alert(1)"), null);
  assert.equal(normalizeDomain("localhost"), null);
  assert.equal(normalizeDomain("-invalid.com"), null);
});

test("extractTabHostname accepts HTTP(S) URLs only", () => {
  assert.equal(extractTabHostname("https://www.example.com/page"), "example.com");
  assert.equal(extractTabHostname("http://sub.example.com"), "sub.example.com");
  assert.equal(extractTabHostname("chrome://extensions"), null);
  assert.equal(extractTabHostname("not-a-url"), null);
  assert.equal(extractTabHostname(null), null);
});

test("isDomainMatched matches exact domains and subdomains", () => {
  const domains = ["example.com"];

  assert.equal(isDomainMatched("example.com", domains), true);
  assert.equal(isDomainMatched("shop.example.com", domains), true);
  assert.equal(isDomainMatched("deep.shop.example.com", domains), true);
  assert.equal(isDomainMatched("notexample.com", domains), false);
  assert.equal(isDomainMatched("other.com", domains), false);
  assert.equal(isDomainMatched("example.com", null), false);
});

test("isYouTubeHost matches YouTube domains without matching lookalikes", () => {
  assert.equal(isYouTubeHost("youtube.com"), true);
  assert.equal(isYouTubeHost("www.youtube.com"), true);
  assert.equal(isYouTubeHost("music.youtube.com"), true);
  assert.equal(isYouTubeHost("notyoutube.com"), false);
  assert.equal(isYouTubeHost(null), false);
});

test("sanitizeCssSelector rejects unsafe or empty selectors", () => {
  assert.equal(sanitizeCssSelector(""), null);
  assert.equal(sanitizeCssSelector("   "), null);
  assert.equal(sanitizeCssSelector("body"), null);
  assert.equal(sanitizeCssSelector("#root"), null);
  assert.equal(sanitizeCssSelector("*"), null);
  assert.equal(sanitizeCssSelector("a".repeat(301)), null);
});

test("sanitizeCssSelector preserves valid selectors after trimming", () => {
  assert.equal(sanitizeCssSelector("  .ad-banner  "), ".ad-banner");
  assert.equal(sanitizeCssSelector("[data-ad-slot]"), "[data-ad-slot]");
});

test("getSelectorsForHost respects global and cosmetic settings", () => {
  const state = createDefaultState();

  assert.ok(getSelectorsForHost(state, "example.com").length > 0);

  state.globalEnabled = false;
  assert.deepEqual(getSelectorsForHost(state, "example.com"), []);

  state.globalEnabled = true;
  state.cosmeticEnabled = false;
  assert.deepEqual(getSelectorsForHost(state, "example.com"), []);
});

test("getSelectorsForHost respects allowlist and YouTube settings", () => {
  const state = createDefaultState();

  state.allowlist = ["example.com"];
  assert.deepEqual(getSelectorsForHost(state, "shop.example.com"), []);

  state.allowlist = [];
  const youtubeSelectors = getSelectorsForHost(state, "www.youtube.com");
  assert.ok(youtubeSelectors.includes("#player-ads"));

  state.youtubeEnabled = false;
  assert.ok(!getSelectorsForHost(state, "youtube.com").includes("#player-ads"));
});

test("getSelectorsForHost includes custom selectors without duplicates", () => {
  const state = createDefaultState();
  state.customCosmeticRules["example.com"] = [".custom-ad", ".custom-ad"];

  const selectors = getSelectorsForHost(state, "example.com");

  assert.ok(selectors.includes(".custom-ad"));
  assert.equal(selectors.filter((selector) => selector === ".custom-ad").length, 1);
});

test("buildCssFromSelectors handles empty and populated lists", () => {
  assert.equal(buildCssFromSelectors([]), "");
  assert.equal(buildCssFromSelectors(null), "");

  assert.equal(
    buildCssFromSelectors([".ad", "#sponsor"]),
    ".ad,\n#sponsor {\n  display: none !important;\n  visibility: hidden !important;\n}"
  );
});

test("mergeWithDefaults returns defaults for invalid state", () => {
  assert.deepEqual(mergeWithDefaults(null), createDefaultState());
  assert.deepEqual(mergeWithDefaults(undefined), createDefaultState());
});

test("mergeWithDefaults normalizes domains and removes duplicates", () => {
  const state = mergeWithDefaults({
    allowlist: ["www.example.com", "example.com", "invalid"],
    customBlockedDomains: ["||blocked.com^", "blocked.com"]
  });

  assert.deepEqual(state.allowlist, ["example.com"]);
  assert.deepEqual(state.customBlockedDomains, ["blocked.com"]);
});

test("mergeWithDefaults sanitizes custom cosmetic rules", () => {
  const state = mergeWithDefaults({
    customCosmeticRules: {
      "www.example.com": [".ad", "body", ".ad", null],
      "invalid": [".ad"],
      "other.com": []
    }
  });

  assert.deepEqual(state.customCosmeticRules, {
    "example.com": [".ad"]
  });
});

test("mergeWithDefaults applies defaults to missing settings", () => {
  const state = mergeWithDefaults({
    globalEnabled: false,
    youtubeEnabled: "false",
    recentLogs: ["entry"]
  });

  assert.equal(state.globalEnabled, false);
  assert.equal(state.youtubeEnabled, true);
  assert.deepEqual(state.recentLogs, ["entry"]);
});

test("mergeWithDefaults resets daily stats when the date changes", () => {
  const state = mergeWithDefaults({
    stats: {
      date: "2000-01-01",
      networkToday: 25,
      cosmeticToday: 10,
      totalAllTime: 100
    }
  });

  assert.equal(state.stats.date, getTodayKey());
  assert.equal(state.stats.networkToday, 0);
  assert.equal(state.stats.cosmeticToday, 0);
  assert.equal(state.stats.totalAllTime, 100);
});

test("formatCompactNumber formats thousands and millions", () => {
  assert.equal(formatCompactNumber(999), "999");
  assert.equal(formatCompactNumber(1500), "1.5k");
  assert.equal(formatCompactNumber(2500000), "2.5M");
  assert.equal(formatCompactNumber(0), "0");
  assert.equal(formatCompactNumber("invalid"), "0");
});
