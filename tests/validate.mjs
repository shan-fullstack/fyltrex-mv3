import fs from "node:fs";
import path from "node:path";

const RESOURCE_TYPES = new Set([
  "main_frame", "sub_frame", "stylesheet", "script", "image", "font", "object",
  "xmlhttprequest", "ping", "csp_report", "media", "websocket", "webtransport",
  "webbundle", "other"
]);
const ACTION_TYPES = new Set(["block", "redirect", "allow", "upgradeScheme", "modifyHeaders", "allowAllRequests"]);
const DYNAMIC_SCRIPTS = [
  "src/content/main_world_guard.js",
  "src/content/cosmetic_filter.js",
  "src/content/youtube_guard.js"
];

const EXPECTED_RULE_COUNTS = {
  ads_trackers: 40,
  annoyances: 12,
  youtube: 7
};
const PAGE_LEAK_MARKERS = ["__fyltrex", "dataset.fyltrex", "postMessage", "fyltrex-cosmetic-style"];
const errors = [];

function check(ok, msg) {
  if (!ok) errors.push(msg);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
}

check(fs.existsSync(path.resolve("manifest.json")), "manifest.json missing");
const manifest = readJson("manifest.json");
check(manifest.manifest_version === 3, "manifest_version must be 3");
check(typeof manifest.name === "string" && manifest.name.length > 0, "name missing");
check(typeof manifest.version === "string" && /^\d+\.\d+\.\d+$/.test(manifest.version), "invalid version");
check(Array.isArray(manifest.permissions) && manifest.permissions.includes("scripting"), "missing scripting permission");
check(!manifest.content_scripts || manifest.content_scripts.length === 0, "static content_scripts should be empty");

const refs = [
  manifest.action?.default_popup,
  manifest.options_page,
  manifest.background?.service_worker,
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
  ...DYNAMIC_SCRIPTS
];
for (const ref of refs.filter(Boolean)) check(fs.existsSync(path.resolve(ref)), `missing file: ${ref}`);

for (const script of DYNAMIC_SCRIPTS) {
  if (!fs.existsSync(path.resolve(script))) continue;
  const code = fs.readFileSync(path.resolve(script), "utf8");
  for (const marker of PAGE_LEAK_MARKERS) {
    check(!code.includes(marker), `${script}: found leak marker${marker}`);
  }
}

const ruleResources = manifest.declarative_net_request?.rule_resources || [];
check(ruleResources.length > 0, "no DNR rule_resources found");

for (const [id, count] of Object.entries(EXPECTED_RULE_COUNTS)) {
  check(
    ruleResources.some((res) => res.id === id),
    `missing expected ruleset: ${id}`
  );
}

const rulesetIds = new Set();

for (const res of ruleResources) {
  const rulesetName = res?.id || res?.path || "unknown ruleset";

  check(
    typeof res?.id === "string" && res.id.length > 0,
    `invalid ruleset id: ${rulesetName}`
  );
  check(!rulesetIds.has(res?.id), `duplicate ruleset id: ${res?.id}`);
  rulesetIds.add(res?.id);

  const rulesPath = typeof res?.path === "string" ? res.path : "";

  check(rulesPath.length > 0, `${rulesetName}: missing ruleset path`);
  if (!rulesPath) continue;

  check(fs.existsSync(path.resolve(rulesPath)), `missing ruleset: ${rulesPath}`);
  if (!fs.existsSync(path.resolve(rulesPath))) continue;

  const rules = readJson(rulesPath);

  check(Array.isArray(rules) && rules.length > 0, `empty or invalid ruleset: ${rulesPath}`);
  if (!Array.isArray(rules)) continue;

  if (EXPECTED_RULE_COUNTS[res.id] !== undefined) {
    check(
      rules.length === EXPECTED_RULE_COUNTS[res.id],
      `${rulesPath}: expected ${EXPECTED_RULE_COUNTS[res.id]} rules, found ${rules.length}`
    );
  }

  const seen = new Set();

  for (const r of rules) {
    if (!r || typeof r !== "object" || Array.isArray(r)) {
      check(false, `${rulesPath}: invalid rule object`);
      continue;
    }

    check(Number.isInteger(r.id) && r.id >= 1, `${rulesPath}: bad id ${r.id}`);
    check(!seen.has(r.id), `${rulesPath}: duplicate id ${r.id}`);
    seen.add(r.id);

    check(
      Number.isInteger(r.priority) && r.priority >= 1,
      `${rulesPath} #${r.id}: bad priority`
    );

    check(
      r.action && typeof r.action === "object" && ACTION_TYPES.has(r.action.type),
      `${rulesPath} #${r.id}: bad action`
    );

    const cond = r.condition;
    const validCondition =
      cond && typeof cond === "object" && !Array.isArray(cond);

    check(validCondition, `${rulesPath} #${r.id}: invalid condition object`);
    if (!validCondition) continue;

    if (cond.urlFilter !== undefined) {
      check(
        typeof cond.urlFilter === "string" && cond.urlFilter.trim().length > 0,
        `${rulesPath} #${r.id}: invalid urlFilter`
      );
    }

    if (cond.requestDomains !== undefined) {
      check(
        Array.isArray(cond.requestDomains) &&
          cond.requestDomains.length > 0 &&
          cond.requestDomains.every(
            (domain) => typeof domain === "string" && domain.trim().length > 0
          ),
        `${rulesPath} #${r.id}: invalid requestDomains`
      );
    }

    const hasUrlFilter =
      typeof cond.urlFilter === "string" && cond.urlFilter.trim().length > 0;
    const hasRequestDomains =
      Array.isArray(cond.requestDomains) &&
      cond.requestDomains.length > 0 &&
      cond.requestDomains.every(
        (domain) => typeof domain === "string" && domain.trim().length > 0
      );

    check(
      hasUrlFilter || hasRequestDomains,
      `${rulesPath} #${r.id}: missing match condition`
    );

    if (cond.initiatorDomains !== undefined) {
      const validInitiators =
        Array.isArray(cond.initiatorDomains) &&
        cond.initiatorDomains.length > 0 &&
        cond.initiatorDomains.every(
          (domain) => typeof domain === "string" && domain.trim().length > 0
        );

      check(validInitiators, `${rulesPath} #${r.id}: invalid initiatorDomains`);

      if (res.id === "youtube" && validInitiators) {
        check(
          cond.initiatorDomains.includes("youtube.com"),
          `${rulesPath} #${r.id}: missing youtube.com initiatorDomain`
        );
      }
    } else if (res.id === "youtube") {
      check(false, `${rulesPath} #${r.id}: missing initiatorDomains`);
    }

    if (cond.resourceTypes !== undefined) {
      const validResourceTypes =
        Array.isArray(cond.resourceTypes) && cond.resourceTypes.length > 0;

      check(validResourceTypes, `${rulesPath} #${r.id}: invalid resourceTypes`);

      if (Array.isArray(cond.resourceTypes)) {
        check(
          new Set(cond.resourceTypes).size === cond.resourceTypes.length,
          `${rulesPath} #${r.id}: duplicate resourceTypes`
        );

        for (const rt of cond.resourceTypes) {
          check(
            typeof rt === "string" && RESOURCE_TYPES.has(rt),
            `${rulesPath} #${r.id}: bad resourceType ${rt}`
          );
        }
      }
    }
  }

  console.log(`${rulesPath}:${rules.length} rules ok`);
}
if (errors.length > 0) {
  console.error("validation failed:");
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log("all checks passed");