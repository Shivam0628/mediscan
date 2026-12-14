// storage.js
// Saves settings and scan history in this phone's browser (localStorage).
// Nothing here is sent anywhere.

const KEYS = {
  apiKey: "mediscan.geminiKey",
  model: "mediscan.geminiModel",
  history: "mediscan.history",
};

export const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const MAX_HISTORY = 40; // keeps storage small (each item has a tiny thumbnail)

// MARK: Settings

export function getApiKey() {
  return (localStorage.getItem(KEYS.apiKey) || "").trim();
}

export function setApiKey(value) {
  const key = (value || "").trim();
  if (key) localStorage.setItem(KEYS.apiKey, key);
  else localStorage.removeItem(KEYS.apiKey);
}

export function getModel() {
  return (localStorage.getItem(KEYS.model) || "").trim() || DEFAULT_MODEL;
}

export function setModel(value) {
  const model = (value || "").trim();
  if (model && model !== DEFAULT_MODEL) localStorage.setItem(KEYS.model, model);
  else localStorage.removeItem(KEYS.model);
}

/** Deletes a personal key and model saved by older versions of the app. */
export function forgetOldSettings() {
  localStorage.removeItem(KEYS.apiKey);
  localStorage.removeItem(KEYS.model);
}

// MARK: History

/** All saved scans, newest first. */
export function loadHistory() {
  try {
    const items = JSON.parse(localStorage.getItem(KEYS.history) || "[]");
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

/** Adds a result and returns the saved record. */
export function saveScan(info, thumbnail) {
  const record = {
    id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
    date: new Date().toISOString(),
    info,
    thumbnail: thumbnail || null,
  };
  const items = [record, ...loadHistory()].slice(0, MAX_HISTORY);
  writeHistory(items);
  return record;
}

export function deleteScan(id) {
  writeHistory(loadHistory().filter((item) => item.id !== id));
}

export function clearHistory() {
  localStorage.removeItem(KEYS.history);
}

function writeHistory(items) {
  // If storage is full, drop the oldest items until it fits.
  while (items.length) {
    try {
      localStorage.setItem(KEYS.history, JSON.stringify(items));
      return;
    } catch {
      items = items.slice(0, -1);
    }
  }
  localStorage.removeItem(KEYS.history);
}
