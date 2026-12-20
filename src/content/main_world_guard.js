(() => {
  "use strict";

  const POPUP_PATTERNS = [
    "popunder",
    "popads",
    "popcash",
    "propellerads",
    "adsterra",
    "effectivegatecpm",
    "highperformanceformat",
    "exoclick",
    "clickunder",
    "doubleclick.net",
    "googlesyndication.com",
    "mgid.com",
    "taboola.com",
    "outbrain.com"
  ];

  // Track neutralized overlays in memory instead of setting DOM attributes
  const neutralized = new WeakSet();
  const nativeStrings = new WeakMap();
  const rawToString = Function.prototype.toString;

  function maskAsNative(wrapped, original) {
    nativeStrings.set(wrapped, rawToString.call(original));
    try {
      Object.defineProperty(wrapped, "name", { value: original.name, configurable: true });
      Object.defineProperty(wrapped, "length", { value: original.length, configurable: true });
    } catch {
      // Skip non-configurable descriptors
    }
    return wrapped;
  }

  const wrappedToString = function toString() {
    if (typeof this === "function" && nativeStrings.has(this)) {
      return nativeStrings.get(this);
    }
    return rawToString.apply(this, arguments);
  };
  maskAsNative(wrappedToString, rawToString);
  Function.prototype.toString = wrappedToString;

  function isSuspiciousUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    const lower = rawUrl.toLowerCase();
    return POPUP_PATTERNS.some((pattern) => lower.includes(pattern));
  }

  function isCrossOrigin(rawUrl) {
    try {
      return new URL(rawUrl, window.location.href).origin !== window.location.origin;
    } catch {
      return false;
    }
  }

  function hasActiveUserGesture() {
    return navigator.userActivation ? navigator.userActivation.isActive : true;
  }

  const originalWindowOpen = window.open;
  if (typeof originalWindowOpen === "function") {
    const guardedOpen = function open(url) {
      const urlStr = typeof url === "string" ? url : url ? String(url) : "";
      if (isSuspiciousUrl(urlStr)) return null;
      if (!hasActiveUserGesture() && (isCrossOrigin(urlStr) || urlStr === "" || urlStr === "about:blank")) {
        return null;
      }
      return originalWindowOpen.apply(this || window, arguments);
    };
    window.open = maskAsNative(guardedOpen, originalWindowOpen);
  }

  function isTransparentColor(cssColor) {
    if (!cssColor || cssColor === "transparent") return true;
    const match = cssColor.match(/rgba\(\s*\d+,\s*\d+,\s*\d+,\s*([0-9.]+)\s*\)/i);
    return match ? parseFloat(match[1]) <= 0.03 : false;
  }

  function isProtectedContainer(el) {
    if (!el || el.nodeType !== 1) return true;
    if (["HTML", "BODY", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "VIDEO", "CANVAS"].includes(el.tagName)) {
      return true;
    }
    return Boolean(el.closest("video, .html5-video-player, [role='dialog'], [role='menu'], header, nav, form"));
  }

  window.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted) return;
      const target = event.target;
      if (!(target instanceof Element) || isProtectedContainer(target) || neutralized.has(target)) return;

      const style = window.getComputedStyle(target);
      if (style.position !== "fixed" && style.position !== "absolute") return;

      const zIndex = parseInt(style.zIndex, 10);
      if (Number.isNaN(zIndex) || zIndex < 1000) return;

      const rect = target.getBoundingClientRect();
      if (rect.width < window.innerWidth * 0.6 || rect.height < window.innerHeight * 0.6) return;

      const opacity = parseFloat(style.opacity);
      const isInvisible = (!Number.isNaN(opacity) && opacity <= 0.05) || isTransparentColor(style.backgroundColor);
      const isExternalLink = target.tagName === "A" && target.getAttribute("href") && isCrossOrigin(target.href);
      const looksLikeTrap = (style.cursor === "pointer" && target.textContent.trim().length === 0) || isExternalLink;

      if (isInvisible && looksLikeTrap) {
        event.preventDefault();
        event.stopImmediatePropagation();
        target.style.pointerEvents = "none";
        neutralized.add(target);
      }
    },
    true
  );
})();