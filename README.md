# Fyltrex MV3

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4285F4?logo=googlechrome&logoColor=white)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-10B981)
![Chromium](https://img.shields.io/badge/Browser-Chrome%20%7C%20Edge%20%7C%20Brave-0F172A)
![License](https://img.shields.io/badge/License-MIT-blue)

A lightweight, **zero-dependency Chrome Manifest V3** privacy extension that blocks ads, trackers, annoyances, YouTube ads, unwanted popups, and click-hijacking overlays—without slowing down page loads or relying on third-party runtime packages.

### Highlights

- **Network-layer blocking:** Static and dynamic `declarativeNetRequest` (DNR) rulesets for ads, trackers, annoyances, and YouTube.
- **Silent main-world guards:** Intercepts `window.open` popup traps and neutralizes transparent click-jacking overlays.
- **Cosmetic filtering:** User-origin CSS injection to hide leftover ad slots and page clutter cleanly.
- **Interactive element picker:** Point-and-click UI to create per-site custom hide rules right on the page.
- **Dashboard & controls:** Manage allowlists, custom domain blocks, blocked-request logs, and JSON backup/restore from one local UI.
- **Zero external dependencies:** Built directly on modern browser APIs, with included validation checks and an icon generator.

## Setup

```bash
git clone https://github.com/shan-fullstack/fyltrex-mv3.git
cd fyltrex-mv3
node scripts/generate-icons.mjs
node tests/validate.mjs
```

To load it in Chrome:

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Click Load unpacked and pick the `fyltrex-mv3` folder.

## What it includes

- Static rulesets in `rules/ads_trackers.json` (enabled by default), `rules/youtube.json` (scoped to `youtube.com`), and `rules/annoyances.json` (optional).
- Dynamic content-script registration via `chrome.scripting.registerContentScripts` so paused sites skip script injection.
- User-origin CSS injection (`chrome.scripting.insertCSS` with `origin: "USER"`) instead of DOM `<style>` tags.
- WeakMap-based `Function.prototype.toString` masking and WeakSet tracking in MAIN-world scripts without window globals, custom `dataset` attributes, or `window.postMessage` bridges.
- YouTube JSON pruning for `ytInitialPlayerResponse`, `ytInitialData`, and `/youtubei/v1/*` endpoints.
- Popup element picker, per-site allowlist, custom blocked domains, and JSON settings backup.

## Limitations

- Server-side ad insertion (SSAI) and updated anti-adblock checks on platforms like YouTube can still let ads or warnings appear until rules and scripts are updated.
- Deep runtime inspection (such as checking `Function.prototype.toString` from a fresh iframe or inspecting error stack traces) can still spot patched APIs.
- Network block counts rely on `onRuleMatchedDebug`, which Chrome only exposes for unpacked extensions loaded in Developer mode.
- Silent MAIN-world guards do not send blocked-event counts back to the popup or log.

## Maintainer

Zeeshan Ali (Shan), [@shan-fullstack](https://github.com/shan-fullstack), shan.fullstack@gmail.com

## License

MIT. See [LICENSE](LICENSE).