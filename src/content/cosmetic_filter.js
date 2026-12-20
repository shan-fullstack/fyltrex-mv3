(() => {
  "use strict";

  const PICKER_HIGHLIGHT_ID = "fyltrex-picker-highlight";
  const PICKER_BANNER_ID = "fyltrex-picker-banner";

  let cosmeticEnabled = false;
  let activeSelectors = [];
  let observer = null;
  let pendingScan = false;
  const reportedElements = new WeakSet();

  let pickerActive = false;
  let hoveredElement = null;

  function scanHiddenElements() {
    pendingScan = false;
    if (!cosmeticEnabled || activeSelectors.length === 0) return;

    let newlyFound = 0;
    for (const selector of activeSelectors) {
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
      if (cosmeticEnabled && activeSelectors.length > 0) scheduleScan();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function applyState(payload) {
    if (!payload || typeof payload !== "object") return;
    cosmeticEnabled = Boolean(payload.cosmeticEnabled);
    activeSelectors = Array.isArray(payload.selectors) ? payload.selectors : [];
    if (cosmeticEnabled && activeSelectors.length > 0) scheduleScan();
  }

  function requestCssInjection() {
    chrome.runtime.sendMessage(
      { type: "APPLY_COSMETIC_CSS", hostname: window.location.hostname },
      (response) => {
        if (chrome.runtime.lastError || !response?.ok) return;
        applyState(response);
      }
    );
  }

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
        // Keep walking up DOM ancestors
      }
      current = current.parentElement;
      depth += 1;
    }

    return parts.length > 0 ? parts.join(" > ") : null;
  }

  function removePickerUi() {
    document.getElementById(PICKER_HIGHLIGHT_ID)?.remove();
    document.getElementById(PICKER_BANNER_ID)?.remove();
  }

  function ensurePickerUi() {
    let highlight = document.getElementById(PICKER_HIGHLIGHT_ID);
    if (!highlight) {
      highlight = document.createElement("div");
      highlight.id = PICKER_HIGHLIGHT_ID;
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

    let banner = document.getElementById(PICKER_BANNER_ID);
    if (!banner) {
      banner = document.createElement("div");
      banner.id = PICKER_BANNER_ID;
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
    if (target.id === PICKER_HIGHLIGHT_ID || target.id === PICKER_BANNER_ID) return;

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
          activeSelectors = Array.isArray(response.selectors) ? response.selectors : activeSelectors;
          cosmeticEnabled = activeSelectors.length > 0;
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
      applyState(message.payload);
      sendResponse({ ok: true });
      return;
    }
    if (message.type === "START_ELEMENT_PICKER") {
      if (window === window.top) startElementPicker();
      sendResponse({ ok: true });
    }
  });

  // Trigger user-origin CSS insertion immediately from the service worker
  requestCssInjection();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      startObserver();
      scheduleScan();
    }, { once: true });
  } else {
    startObserver();
    scheduleScan();
  }
})();