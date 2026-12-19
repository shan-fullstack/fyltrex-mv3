# Fyltrex MV3

Chrome Manifest V3 ad and tracker blocker with no external packages. It uses static and dynamic `declarativeNetRequest` rules for network blocking, CSS injection for cosmetic hiding, and a MAIN-world guard for `window.open` popups and transparent click overlays.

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

- Static rulesets in `rules/ads_trackers.json` (enabled by default) and `rules/annoyances.json` (toggleable in the popup).
- Per-site allowlist using dynamic `allowAllRequests` rules, plus custom blocked domains from the settings page.
- Popup element picker to save CSS selectors per domain.
- Export and import for settings as JSON.
- Node scripts to generate PNG icons and validate `manifest.json` and rule files.

## Limitations

- Network block counts rely on `onRuleMatchedDebug`, which Chrome only exposes for unpacked extensions loaded in Developer mode.
- Sites rotate ad domains and popup scripts regularly, so you may still need the element picker or custom domain list on some pages.

## Maintainer

Zeeshan Ali (Shan), [@shan-fullstack](https://github.com/shan-fullstack), shan.fullstack@gmail.com

## License

MIT. See [LICENSE](LICENSE).
