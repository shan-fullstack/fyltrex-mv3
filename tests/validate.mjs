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

for (const res of ruleResources) {
  check(fs.existsSync(path.resolve(res.path)), `missing ruleset: ${res.path}`);
  if (!fs.existsSync(path.resolve(res.path))) continue;
  const rules = readJson(res.path);
  check(Array.isArray(rules) && rules.length > 0, `empty ruleset: ${res.path}`);
  const seen = new Set();
  for (const r of rules) {
    check(Number.isInteger(r.id) && r.id >= 1, `${res.path}: bad id${r.id}`);
    check(!seen.has(r.id), `${res.path}: duplicate id${r.id}`);
    seen.add(r.id);
    check(Number.isInteger(r.priority) && r.priority >= 1, `${res.path} #${r.id}: bad priority`);
    check(ACTION_TYPES.has(r.action?.type), `${res.path} #${r.id}: bad action`);
    const cond = r.condition || {};
    check(typeof cond.urlFilter === "string" || Array.isArray(cond.requestDomains), `${res.path} #${r.id}: missing match condition`);
    if (cond.initiatorDomains !== undefined) {
      check(Array.isArray(cond.initiatorDomains) && cond.initiatorDomains.length > 0, `${res.path} #${r.id}: invalid initiatorDomains`);
    }
    for (const rt of cond.resourceTypes || []) check(RESOURCE_TYPES.has(rt), `${res.path} #${r.id}: bad resourceType${rt}`);
  }
  console.log(`${res.path}:${rules.length} rules ok`);
}

if (errors.length > 0) {
  console.error("validation failed:");
  for (const e of errors) console.error(`  ${e}`);
  process.exit(1);
}
console.log("all checks passed");