(() => {
  "use strict";

  const TARGET_PATHS = [
    "/youtubei/v1/player",
    "/youtubei/v1/get_watch",
    "/youtubei/v1/ad_break",
    "/youtubei/v1/reel/reel_item_watch",
    "/youtubei/v1/reel/reel_watch_sequence",
    "/youtubei/v1/next",
    "/youtubei/v1/browse",
    "/youtubei/v1/search"
  ];

  const AD_OBJECT_KEYS = new Set([
    "adSlotRenderer",
    "inFeedAdLayoutRenderer",
    "promotedSparklesWebRenderer",
    "promotedVideoRenderer",
    "displayAdRenderer",
    "bannerPromoRenderer"
  ]);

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

  function isTargetEndpoint(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return false;
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      const host = parsed.hostname;
      if (host !== "youtube.com" && !host.endsWith(".youtube.com")) return false;
      return TARGET_PATHS.some((prefix) => parsed.pathname.startsWith(prefix));
    } catch {
      return false;
    }
  }

  function hasAdKey(obj) {
    for (const key of AD_OBJECT_KEYS) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) return true;
    }
    return false;
  }

  function isAdItem(entry) {
    if (!entry || typeof entry !== "object") return false;
    if (hasAdKey(entry)) return true;
    const content = entry.richItemRenderer?.content;
    return Boolean(content && typeof content === "object" && hasAdKey(content));
  }

  // Strip ad fields in place across objects and streamed response arrays
  function pruneAdFields(node, seen = new WeakSet(), depth = 0) {
    if (!node || typeof node !== "object" || depth > 20 || seen.has(node)) return node;
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) {
        const item = node[i];
        if (isAdItem(item)) {
          node.splice(i, 1);
        } else {
          pruneAdFields(item, seen, depth + 1);
        }
      }
      return node;
    }

    if (Array.isArray(node.adPlacements)) node.adPlacements = [];
    if (Array.isArray(node.playerAds)) node.playerAds = [];
    if (Array.isArray(node.adSlots)) node.adSlots = [];
    if ("adBreakHeartbeatParams" in node) delete node.adBreakHeartbeatParams;

    for (const key of Object.keys(node)) {
      const val = node[key];
      if (val && typeof val === "object") {
        pruneAdFields(val, seen, depth + 1);
      }
    }
    return node;
  }

  function rewriteJsonText(rawText) {
    if (!rawText || typeof rawText !== "string") return rawText;
    let prefix = "";
    let body = rawText;
    if (body.startsWith(")]}'")) {
      const newlineIdx = body.indexOf("\n");
      if (newlineIdx !== -1) {
        prefix = body.slice(0, newlineIdx + 1);
        body = body.slice(newlineIdx + 1);
      }
    }
    try {
      const parsed = JSON.parse(body);
      pruneAdFields(parsed);
      return prefix + JSON.stringify(parsed);
    } catch {
      return rawText;
    }
  }

  function trapInitialGlobal(propName) {
    let value = window[propName];
    if (value && typeof value === "object") pruneAdFields(value);
    try {
      Object.defineProperty(window, propName, {
        configurable: true,
        enumerable: true,
        get() {
          return value;
        },
        set(next) {
          if (next && typeof next === "object") pruneAdFields(next);
          value = next;
        }
      });
    } catch {
      // Property may already be non-configurable
    }
  }

  trapInitialGlobal("ytInitialPlayerResponse");
  trapInitialGlobal("ytInitialData");

  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    const guardedFetch = async function fetch(input) {
      const reqUrl = typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input && typeof input.url === "string"
            ? input.url
            : "";

      const response = await originalFetch.apply(this || window, arguments);
      const finalUrl = response.url || reqUrl;
      if (
        !response.ok ||
        response.status === 204 ||
        response.status === 205 ||
        response.status === 304 ||
        !isTargetEndpoint(finalUrl)
      ) {
        return response;
      }

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("json")) return response;

      const rawText = await response.text();
      const rewritten = rewriteJsonText(rawText);
      const headers = new Headers(response.headers);
      headers.delete("content-length");
      headers.delete("content-encoding");

      return new Response(rewritten, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    };
    window.fetch = maskAsNative(guardedFetch, originalFetch);
  }

  const xhrUrls = new WeakMap();
  const originalXhrOpen = XMLHttpRequest.prototype.open;
  const originalXhrSend = XMLHttpRequest.prototype.send;

  const wrappedXhrOpen = function open(method, url) {
    xhrUrls.set(this, typeof url === "string" ? url : url ? String(url) : "");
    return originalXhrOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.open = maskAsNative(wrappedXhrOpen, originalXhrOpen);

  const wrappedXhrSend = function send() {
    const url = xhrUrls.get(this) || "";
    if (isTargetEndpoint(url)) {
      const xhr = this;
      const textDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, "responseText");
      const respDesc = Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype, "response");
      let cachedText = null;
      let cachedJson = null;

      if (textDesc && typeof textDesc.get === "function") {
        Object.defineProperty(xhr, "responseText", {
          configurable: true,
          get() {
            const raw = textDesc.get.call(xhr);
            if (xhr.readyState !== 4 || xhr.status < 200 || xhr.status >= 300) return raw;
            if (cachedText === null) cachedText = rewriteJsonText(raw);
            return cachedText;
          }
        });
      }

      if (respDesc && typeof respDesc.get === "function") {
        Object.defineProperty(xhr, "response", {
          configurable: true,
          get() {
            const raw = respDesc.get.call(xhr);
            if (xhr.readyState !== 4 || xhr.status < 200 || xhr.status >= 300) return raw;
            if (xhr.responseType === "json" && raw && typeof raw === "object") {
              if (cachedJson === null) {
                pruneAdFields(raw);
                cachedJson = raw;
              }
              return cachedJson;
            }
            if ((xhr.responseType === "" || xhr.responseType === "text") && typeof raw === "string") {
              if (cachedText === null) cachedText = rewriteJsonText(raw);
              return cachedText;
            }
            return raw;
          }
        });
      }
    }
    return originalXhrSend.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = maskAsNative(wrappedXhrSend, originalXhrSend);
})();