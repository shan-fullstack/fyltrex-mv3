(() => {
  "use strict";

  if (window.__fyltrexMainWorldInstalled) return;
  window.__fyltrexMainWorldInstalled = true;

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

  const config = {
    paused: false,
    antiHijackEnabled: true
  };

  function emitBlocked(reason, detail) {
    try {
      window.postMessage(
        {
          source: "FYLTREX_MAIN",
          type: "HIJACK_BLOCKED",
          reason,
          detail: String(detail || "").slice(0, 120)
        },
        window.location.origin === "null" ? "*" : window.location.origin
      );
    } catch {
      // Sandboxed frames can reject postMessage
    }
  }

  function isGuardActive() {
    const root = document.documentElement;
    if (root && root.dataset.fyltrexPaused === "1") return false;
    if (root && root.dataset.fyltrexAntiHijack === "0") return false;
    return !config.paused && config.antiHijackEnabled;
  }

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

  window.addEventListener("message", (event) => {
    if (event.source !== window || !event.data || event.data.source !== "FYLTREX_ISOLATED") return;
    if (event.data.type === "CONFIG" && event.data.payload) {
      config.paused = Boolean(event.data.payload.paused);
      config.antiHijackEnabled = Boolean(event.data.payload.antiHijackEnabled);
    }
  });

  const originalWindowOpen = window.open;
  window.open = function guardedOpen(url) {
    if (!isGuardActive()) return originalWindowOpen.apply(this, arguments);

    const urlStr = typeof url === "string" ? url : url ? String(url) : "";
    if (isSuspiciousUrl(urlStr)) {
      emitBlocked("popup_blocked", urlStr);
      return null;
    }

    if (!hasActiveUserGesture() && (isCrossOrigin(urlStr) || urlStr === "" || urlStr === "about:blank")) {
      emitBlocked("popup_blocked", urlStr || "about:blank (no gesture)");
      return null;
    }

    return originalWindowOpen.apply(this, arguments);
  };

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

  // Disable invisible full-screen click overlays injected by ad scripts
  window.addEventListener(
    "click",
    (event) => {
      if (!isGuardActive() || !event.isTrusted) return;
      const target = event.target;
      if (!(target instanceof Element) || isProtectedContainer(target)) return;
      if (target.dataset.fyltrexNeutralized === "1") return;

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
        target.dataset.fyltrexNeutralized = "1";
        emitBlocked("overlay_neutralized", isExternalLink ? target.href : target.tagName);
      }
    },
    true
  );
})();
