import { formatCompactNumber } from "../shared/utils.js";

const els = {
  statusDot: document.getElementById("statusDot"),
  currentDomain: document.getElementById("currentDomain"),
  globalToggle: document.getElementById("globalToggle"),
  sitePowerBtn: document.getElementById("sitePowerBtn"),
  sitePowerLabel: document.getElementById("sitePowerLabel"),
  statusNote: document.getElementById("statusNote"),
  tabNetworkCount: document.getElementById("tabNetworkCount"),
  tabCosmeticCount: document.getElementById("tabCosmeticCount"),
  todayTotalCount: document.getElementById("todayTotalCount"),
  totalAllTimeCount: document.getElementById("totalAllTimeCount"),
  cosmeticToggle: document.getElementById("cosmeticToggle"),
  hijackToggle: document.getElementById("hijackToggle"),
  youtubeToggle: document.getElementById("youtubeToggle"),
  annoyancesToggle: document.getElementById("annoyancesToggle"),
  pickerBtn: document.getElementById("pickerBtn"),
  resetSiteBtn: document.getElementById("resetSiteBtn"),
  optionsBtn: document.getElementById("optionsBtn"),
  customRulesHint: document.getElementById("customRulesHint")
};

let activeTab = null;
let currentHostname = null;

function sendMessage(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(payload, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || { ok: false });
    });
  });
}

function renderPopup(data) {
  const { state, site } = data;
  currentHostname = site.hostname;

  els.globalToggle.checked = state.globalEnabled;
  els.cosmeticToggle.checked = state.cosmeticEnabled;
  els.hijackToggle.checked = state.antiHijackEnabled;
  els.youtubeToggle.checked = state.youtubeEnabled;
  els.annoyancesToggle.checked = state.annoyancesEnabled;

  els.tabNetworkCount.textContent = formatCompactNumber(site.tabCounts.network);
  els.tabCosmeticCount.textContent = formatCompactNumber(site.tabCounts.cosmetic);
  const todaySum = (Number(state.stats.networkToday) || 0) + (Number(state.stats.cosmeticToday) || 0);
  els.todayTotalCount.textContent = formatCompactNumber(todaySum);
  els.totalAllTimeCount.textContent = formatCompactNumber(state.stats.totalAllTime);

  els.statusDot.className = "dot";
  els.sitePowerBtn.className = "power-btn";

  if (!site.hostname) {
    els.currentDomain.textContent = "Unsupported page";
    els.statusDot.classList.add("off");
    els.sitePowerBtn.disabled = true;
    els.sitePowerBtn.classList.add("off");
    els.sitePowerLabel.textContent = "Unavailable";
    els.statusNote.textContent = "Only runs on http and https pages";
    els.pickerBtn.disabled = true;
    els.resetSiteBtn.disabled = true;
    els.customRulesHint.textContent = "Open a website to manage site rules";
    return;
  }

  els.currentDomain.textContent = site.hostname;
  els.sitePowerBtn.disabled = !state.globalEnabled;
  els.pickerBtn.disabled = !state.globalEnabled || site.isPaused;
  els.resetSiteBtn.disabled = false;

  if (!state.globalEnabled) {
    els.statusDot.classList.add("off");
    els.sitePowerBtn.classList.add("off");
    els.sitePowerLabel.textContent = "Turned off";
    els.statusNote.textContent = "Use the top switch to turn blocking back on";
  } else if (site.isPaused) {
    els.statusDot.classList.add("paused");
    els.sitePowerBtn.classList.add("paused");
    els.sitePowerLabel.textContent = "Paused on this site";
    els.statusNote.textContent = "Click above to resume blocking here";
  } else {
    els.sitePowerLabel.textContent = "Active";
    els.statusNote.textContent = "Network, user-origin CSS, and silent guards active";
  }

  const word = site.customSelectorCount === 1 ? "selector" : "selectors";
  els.customRulesHint.textContent = `${site.customSelectorCount} custom ${word} on ${site.hostname}`;
}

async function refresh() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab || null;

  const response = await sendMessage({
    type: "GET_POPUP_STATE",
    tabId: activeTab?.id,
    tabUrl: activeTab?.url
  });

  if (response.ok) renderPopup(response);
  else els.statusNote.textContent = response.error || "Could not load state";
}

els.globalToggle.addEventListener("change", async () => {
  await sendMessage({ type: "TOGGLE_GLOBAL", value: els.globalToggle.checked });
  await refresh();
});

els.sitePowerBtn.addEventListener("click", async () => {
  if (!currentHostname) return;
  await sendMessage({ type: "TOGGLE_SITE_ALLOWLIST", domain: currentHostname });
  await refresh();
});

async function onFlagChange() {
  await sendMessage({
    type: "UPDATE_FEATURE_FLAGS",
    cosmeticEnabled: els.cosmeticToggle.checked,
    antiHijackEnabled: els.hijackToggle.checked,
    youtubeEnabled: els.youtubeToggle.checked,
    annoyancesEnabled: els.annoyancesToggle.checked
  });
  await refresh();
}

els.cosmeticToggle.addEventListener("change", onFlagChange);
els.hijackToggle.addEventListener("change", onFlagChange);
els.youtubeToggle.addEventListener("change", onFlagChange);
els.annoyancesToggle.addEventListener("change", onFlagChange);

els.pickerBtn.addEventListener("click", () => {
  if (!activeTab?.id) return;
  chrome.tabs.sendMessage(activeTab.id, { type: "START_ELEMENT_PICKER" }, () => {
    if (chrome.runtime.lastError) {
      els.statusNote.textContent = "Reload this tab once to use the picker";
      return;
    }
    window.close();
  });
});

els.resetSiteBtn.addEventListener("click", async () => {
  if (!currentHostname) return;
  await sendMessage({ type: "RESET_SITE_RULES", domain: currentHostname });
  await refresh();
});

els.optionsBtn.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

refresh();