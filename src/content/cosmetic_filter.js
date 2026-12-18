(() => {
  "use strict";

  if (window.__fyltrexIsolatedInstalled) return;
  window.__fyltrexIsolatedInstalled = true;

  const DEFAULT_SELECTORS = [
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

  const STYLE_ID = "fyltrex-cosmetic-style";
  const HIGHLIGHT_ID = "fyltrex-picker-highlight";
  const BANNER_ID = "fyltrex-picker-banner";

  let currentConfig = {
    globalEnabled: true,
    paused: false,
    cosmeticEnabled: true,
    antiHijackEnabled: true,
    customSelectors: []
  };

  let observer = null;
  let pendingScan = false;
  const reportedElements = new WeakSet();
  let hijackWindowStart = Date.now();
  let hijackReports = 0;

  let pickerActive = false;
  let hoveredElement = null;

  function syncDatasetFlags() {
    const root = document.documentElement;
    if (!root) return;
    root.dataset.fyltrexPaused = currentConfig.paused ? "1" : "0";
    root.dataset.fyltrexAntiHijack = currentConfig.antiHijackEnabled ? "1" : "0";
  }

  function relayConfigToMainWorld() {
    syncDatasetFlags();
    try {
      window.postMessage(
        {
          source: "FYLTREX_ISOLATED",
          type: "CONFIG",
          payload: {
            paused: currentConfig.paused,
            antiHijackEnabled: currentConfig.antiHijackEnabled
          }
        },
        window.location.origin === "null" ? "*" : window.location.origin
      );
    } catch {
      // Ignore sandboxed frame restrictions
    }
  }

  function getActiveSelectors() {
    if (!currentConfig.cosmeticEnabled || currentConfig.paused) return [];
    const custom = Array.isArray(currentConfig.customSelectors) ? currentConfig.customSelectors : [];
    return [...new Set([...DEFAULT_SELECTORS, ...custom])];
  }

  function injectCosmeticStyles() {
    const existing = document.getElementById(STYLE_ID);
    const selectors = getActiveSelectors();

    if (selectors.length === 0) {
      if (existing) existing.remove();
      return;
    }

    const css = `${selectors.join(",\n")} {\n  display: none !important;\n  visibility: hidden !important;\n}`;
    if (existing) {
      if (existing.textContent !== css) existing.textContent = css;
      return;
    }

    const styleEl = document.createElement("style");
    styleEl.id = STYLE_ID;
    styleEl.textContent = css;
    const target = document.head || document.documentElement;
    if (target) target.appendChild(styleEl);
  }

  function scanHiddenElements() {
    pendingScan = false;
    if (!currentConfig.cosmeticEnabled || currentConfig.paused) return;

    let newlyFound = 0;
    for (const selector of getActiveSelectors()) {
      let nodes;
      try {
        nodes = document.querySelectorAll(selector);
      } catch {
        continue;
      }
      for (const node of nodes) {
        if (!reportedElements.has(node)) {
          reportedElements.add(node);
          newlyFound += 1;
        }
      }
    }

    if (newlyFound > 0) {
      chrome.runtime.sendMessage({
        type: "REPORT_COSMETIC_BLOCK",
        count: Math.min(newlyFound, 50)
      }).catch(() => {});
    }
  }

  function scheduleScan() {
    if (pendingScan) return;
    pendingScan = true;
    window.setTimeout(scanHiddenElements, 250);
  }

  function startObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(() => {
      if (!currentConfig.paused && currentConfig.cosmeticEnabled) scheduleScan();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function applyConfig(nextConfig) {
    if (!nextConfig || typeof nextConfig !== "object") return;
    currentConfig = { ...currentConfig, ...nextConfig };
    relayConfigToMainWorld();
    injectCosmeticStyles();
    if (!currentConfig.paused && currentConfig.cosmeticEnabled) scheduleScan();
  }

  function loadInitialConfig() {
    chrome.runtime.sendMessage(
      { type: "GET_SITE_CONFIG", hostname: window.location.hostname },
      (response) => {
        if (chrome.runtime.lastError || !response?.ok) return;
        applyConfig(response.config);
      }
    );
  }

  // Rate-limit hijack notifications coming from the MAIN world script
  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "FYLTREX_MAIN") return;
    if (event.data.type !== "HIJACK_BLOCKED") return;
    if (currentConfig.paused || !currentConfig.antiHijackEnabled) return;

    const now = Date.now();
    if (now - hijackWindowStart > 5000) {
      hijackWindowStart = now;
      hijackReports = 0;
    }
    if (hijackReports >= 20) return;
    hijackReports += 1;

    const reason = event.data.reason === "popup_blocked" ? "popup_blocked" : "overlay_neutralized";
    chrome.runtime.sendMessage({
      type: "REPORT_HIJACK_BLOCK",
      reason,
      detail: String(event.data.detail || "").slice(0, 120)
    }).catch(() => {});
  });

  function buildCssSelector(el) {
    if (!(el instanceof Element)) return null;
    if (el.id && !/^\d/.test(el.id) && el.id.length <= 48) {
      return `#${CSS.escape(el.id)}`;
    }

    const parts = [];
    let current = el;
    let depth = 0;

    while (current && current.nodeType === 1 && current !== document.body && current !== document.documentElement && depth < 4) {
      let segment = current.tagName.toLowerCase();
      if (current.id && !/^\d/.test(current.id) && current.id.length <= 48) {
        parts.unshift(`#${CSS.escape(current.id)}`);
        break;
      }

      const stableClasses = Array.from(current.classList)
        .filter((cls) => cls.length > 2 && cls.length <= 28 && !cls.includes(":") && !/^[0-9]/.test(cls))
        .slice(0, 2)
        .map((cls) => `.${CSS.escape(cls)}`);

      if (stableClasses.length > 0) {
        segment += stableClasses.join("");
      } else if (current.parentElement) {
        const siblings = Array.from(current.parentElement.children).filter((c) => c.tagName === current.tagName);
        if (siblings.length > 1) segment += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      }

      parts.unshift(segment);
      const candidate = parts.join(" > ");
      try {
        if (document.querySelectorAll(candidate).length === 1) return candidate;
      } catch {
        // Continue climbing DOM ancestors
      }
      current = current.parentElement;
      depth += 1;
    }

    return parts.length > 0 ? parts.join(" > ") : null;
  }

  function removePickerUi() {
    document.getElementById(HIGHLIGHT_ID)?.remove();
    document.getElementById(BANNER_ID)?.remove();
  }

  function ensurePickerUi() {
    let highlight = document.getElementById(HIGHLIGHT_ID);
    if (!highlight) {
      highlight = document.createElement("div");
      highlight.id = HIGHLIGHT_ID;
      Object.assign(highlight.style, {
        position: "fixed",
        zIndex: "2147483646",
        pointerEvents: "none",
        border: "2px solid #10b981",
        background: "rgba(16, 185, 129, 0.16)",
        borderRadius: "4px",
        transition: "all 60ms linear",
        display: "none"
      });
      document.documentElement.appendChild(highlight);
    }

    let banner = document.getElementById(BANNER_ID);
    if (!banner) {
      banner = document.createElement("div");
      banner.id = BANNER_ID;
      Object.assign(banner.style, {
        position: "fixed",
        bottom: "18px",
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: "2147483647",
        pointerEvents: "none",
        background: "#0f172a",
        color: "#f8fafc",
        border: "1px solid #334155",
        padding: "8px 14px",
        borderRadius: "8px",
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontSize: "12px",
        boxShadow: "0 10px 25px rgba(0, 0, 0, 0.35)"
      });
      banner.textContent = "Click an element to hide. Press Esc to cancel.";
      document.documentElement.appendChild(banner);
    }

    return { highlight, banner };
  }

  function onPickerMouseMove(event) {
    if (!pickerActive) return;
    const target = event.target;
    if (!(target instanceof Element) || target === document.body || target === document.documentElement) return;
    if (target.id === HIGHLIGHT_ID || target.id === BANNER_ID) return;

    hoveredElement = target;
    const rect = target.getBoundingClientRect();
    const { highlight, banner } = ensurePickerUi();
    Object.assign(highlight.style, {
      display: "block",
      top: `${rect.top}px`,
      left: `${rect.left}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`
    });
    banner.textContent = `Hide ${(buildCssSelector(target) || target.tagName.toLowerCase()).slice(0, 72)} (Esc to cancel)`;
  }

  function onPickerClick(event) {
    if (!pickerActive) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    const target = hoveredElement || event.target;
    stopElementPicker();
    if (!(target instanceof Element) || target === document.body || target === document.documentElement) return;

    const selector = buildCssSelector(target);
    if (!selector) return;

    chrome.runtime.sendMessage(
      { type: "ADD_COSMETIC_SELECTOR", domain: window.location.hostname, selector },
      (response) => {
        if (!chrome.runtime.lastError && response?.ok) {
          currentConfig.customSelectors = response.selectors;
          injectCosmeticStyles();
          scheduleScan();
        }
      }
    );
  }

  function onPickerKeyDown(event) {
    if (pickerActive && event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      stopElementPicker();
    }
  }

  function startElementPicker() {
    if (window !== window.top || pickerActive) return;
    pickerActive = true;
    hoveredElement = null;
    ensurePickerUi();
    document.addEventListener("mousemove", onPickerMouseMove, true);
    document.addEventListener("click", onPickerClick, true);
    document.addEventListener("keydown", onPickerKeyDown, true);
  }

  function stopElementPicker() {
    if (!pickerActive) return;
    pickerActive = false;
    hoveredElement = null;
    document.removeEventListener("mousemove", onPickerMouseMove, true);
    document.removeEventListener("click", onPickerClick, true);
    document.removeEventListener("keydown", onPickerKeyDown, true);
    removePickerUi();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== "string") return;
    if (message.type === "CONFIG_UPDATED") {
      applyConfig(message.payload);
      sendResponse({ ok: true });
      return;
    }
    if (message.type === "START_ELEMENT_PICKER") {
      if (window === window.top) startElementPicker();
      sendResponse({ ok: true });
    }
  });

  relayConfigToMainWorld();
  loadInitialConfig();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      injectCosmeticStyles();
      startObserver();
      scheduleScan();
    }, { once: true });
  } else {
    injectCosmeticStyles();
    startObserver();
    scheduleScan();
  }
})();
