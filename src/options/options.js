import { formatCompactNumber, formatLogTime } from "../shared/utils.js";

const els = {
  toast: document.getElementById("toast"),
  statNetworkToday: document.getElementById("statNetworkToday"),
  statCosmeticToday: document.getElementById("statCosmeticToday"),
  statHijackToday: document.getElementById("statHijackToday"),
  statTotal: document.getElementById("statTotal"),
  allowlistForm: document.getElementById("allowlistForm"),
  allowlistInput: document.getElementById("allowlistInput"),
  allowlistItems: document.getElementById("allowlistItems"),
  blocklistForm: document.getElementById("blocklistForm"),
  blocklistInput: document.getElementById("blocklistInput"),
  blocklistItems: document.getElementById("blocklistItems"),
  cosmeticItems: document.getElementById("cosmeticItems"),
  logsTableBody: document.getElementById("logsTableBody"),
  clearLogsBtn: document.getElementById("clearLogsBtn"),
  exportBtn: document.getElementById("exportBtn"),
  importInput: document.getElementById("importInput"),
  resetAllBtn: document.getElementById("resetAllBtn")
};

let currentState = null;
let toastTimer = null;

function showToast(text, isError = false) {
  els.toast.textContent = text;
  els.toast.className = isError ? "toast error" : "toast";
  els.toast.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 3000);
}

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

function createEmptyItem(text) {
  const li = document.createElement("li");
  li.className = "item-empty";
  li.textContent = text;
  return li;
}

function renderList(container, items, emptyText, onRemove) {
  container.textContent = "";
  if (!items || items.length === 0) {
    container.appendChild(createEmptyItem(emptyText));
    return;
  }

  for (const item of items) {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = item;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn secondary small";
    btn.textContent = "Remove";
    btn.addEventListener("click", () => onRemove(item));
    li.append(span, btn);
    container.appendChild(li);
  }
}

function renderCosmeticRules(cosmeticMap) {
  els.cosmeticItems.textContent = "";
  let rendered = 0;

  for (const [domain, selectors] of Object.entries(cosmeticMap || {})) {
    for (const selector of selectors) {
      rendered += 1;
      const li = document.createElement("li");
      const wrap = document.createElement("div");

      const domainEl = document.createElement("strong");
      domainEl.textContent = `${domain}: `;
      const selEl = document.createElement("span");
      selEl.className = "code-chip";
      selEl.textContent = selector;
      wrap.append(domainEl, selEl);

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn secondary small";
      btn.textContent = "Delete";
      btn.addEventListener("click", async () => {
        const res = await sendMessage({ type: "REMOVE_COSMETIC_SELECTOR", domain, selector });
        if (res.ok) {
          showToast("Deleted selector");
          await loadState();
        }
      });

      li.append(wrap, btn);
      els.cosmeticItems.appendChild(li);
    }
  }

  if (rendered === 0) {
    els.cosmeticItems.appendChild(createEmptyItem("No saved selectors yet."));
  }
}

function renderLogs(logs) {
  els.logsTableBody.textContent = "";
  if (!logs || logs.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 4;
    td.textContent = "No events logged yet.";
    td.style.color = "#94a3b8";
    tr.appendChild(td);
    els.logsTableBody.appendChild(tr);
    return;
  }

  for (const entry of logs) {
    const tr = document.createElement("tr");
    const timeTd = document.createElement("td");
    timeTd.textContent = formatLogTime(entry.timestamp);

    const typeTd = document.createElement("td");
    const badge = document.createElement("span");
    const safeCat = ["network", "cosmetic", "hijack"].includes(entry.category) ? entry.category : "network";
    badge.className = `badge ${safeCat}`;
    badge.textContent = safeCat;
    typeTd.appendChild(badge);

    const domainTd = document.createElement("td");
    domainTd.textContent = entry.domain;

    const detailTd = document.createElement("td");
    detailTd.textContent = entry.detail;

    tr.append(timeTd, typeTd, domainTd, detailTd);
    els.logsTableBody.appendChild(tr);
  }
}

async function loadState() {
  const res = await sendMessage({ type: "GET_FULL_STATE" });
  if (!res.ok) {
    showToast(res.error || "Failed to load settings", true);
    return;
  }

  currentState = res.state;
  els.statNetworkToday.textContent = formatCompactNumber(currentState.stats.networkToday);
  els.statCosmeticToday.textContent = formatCompactNumber(currentState.stats.cosmeticToday);
  els.statHijackToday.textContent = formatCompactNumber(currentState.stats.hijackToday);
  els.statTotal.textContent = formatCompactNumber(currentState.stats.totalAllTime);

  renderList(els.allowlistItems, currentState.allowlist, "No paused sites.", async (domain) => {
    await sendMessage({ type: "REMOVE_ALLOWLIST_DOMAIN", domain });
    showToast(`Resumed blocking on ${domain}`);
    await loadState();
  });

  renderList(els.blocklistItems, currentState.customBlockedDomains, "No custom domains.", async (domain) => {
    await sendMessage({ type: "REMOVE_CUSTOM_BLOCK_DOMAIN", domain });
    showToast(`Removed ${domain}`);
    await loadState();
  });

  renderCosmeticRules(currentState.customCosmeticRules);
  renderLogs(currentState.recentLogs);
}

els.allowlistForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const domain = els.allowlistInput.value.trim();
  const res = await sendMessage({ type: "ADD_ALLOWLIST_DOMAIN", domain });
  if (res.ok) {
    els.allowlistInput.value = "";
    showToast(`Paused ${domain}`);
    await loadState();
  } else {
    showToast(res.error || "Invalid domain", true);
  }
});

els.blocklistForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const domain = els.blocklistInput.value.trim();
  const res = await sendMessage({ type: "ADD_CUSTOM_BLOCK_DOMAIN", domain });
  if (res.ok) {
    els.blocklistInput.value = "";
    showToast(`Blocked ${domain}`);
    await loadState();
  } else {
    showToast(res.error || "Invalid domain", true);
  }
});

els.clearLogsBtn.addEventListener("click", async () => {
  await sendMessage({ type: "CLEAR_LOGS" });
  showToast("Log cleared");
  await loadState();
});

els.exportBtn.addEventListener("click", () => {
  if (!currentState) return;
  const blob = new Blob([JSON.stringify(currentState, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "fyltrex-mv3-backup.json";
  a.click();
  URL.revokeObjectURL(url);
  showToast("Exported JSON backup");
});

els.importInput.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const res = await sendMessage({ type: "IMPORT_STATE", payload: parsed });
    if (res.ok) {
      showToast("Imported settings");
      await loadState();
    } else {
      showToast(res.error || "Import failed", true);
    }
  } catch {
    showToast("Invalid JSON file", true);
  } finally {
    els.importInput.value = "";
  }
});

els.resetAllBtn.addEventListener("click", async () => {
  if (!window.confirm("Reset all Fyltrex MV3 rules and stats?")) return;
  await sendMessage({ type: "RESET_ALL_SETTINGS" });
  showToast("Reset to defaults");
  await loadState();
});

loadState();
