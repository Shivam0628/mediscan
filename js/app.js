// app.js
// The screens of the web app: Home, Result and Settings.
//
// Everything the AI returns is added to the page as plain text (never as
// HTML), so an odd answer can't inject anything into the page.

import { identifyMedicine, AIError } from "./gemini.js";
import { preparePhoto } from "./image.js";
import * as store from "./storage.js";

const $ = (id) => document.getElementById(id);

const views = { home: $("view-home"), result: $("view-result"), settings: $("view-settings") };
const titles = { home: "MediScan", result: "Result", settings: "Settings" };

let currentView = "home";
let currentRequest = null; // lets us cancel a scan if the user goes back
let lastInput = null;      // { text, photo } so "Try again" can resend it

// MARK: - Navigation

function show(name, { push = true } = {}) {
  if (currentView === name) return;
  if (name === "home") {
    currentRequest?.abort();
    renderHome();
  }
  for (const [key, section] of Object.entries(views)) section.hidden = key !== name;
  $("title").textContent = titles[name];
  $("backBtn").hidden = name === "home";
  $("settingsBtn").hidden = name !== "home";
  $("disclaimer").hidden = name !== "result";
  // Let the phone's back gesture / Android back button return home.
  if (push && name !== "home") history.pushState({ view: name }, "");
  currentView = name;
  window.scrollTo(0, 0);
}

function goHome() {
  if (history.state?.view) history.back(); // triggers popstate → home
  else show("home", { push: false });
}

window.addEventListener("popstate", () => show("home", { push: false }));
$("backBtn").addEventListener("click", goHome);
$("settingsBtn").addEventListener("click", openSettings);
$("bannerSettingsBtn").addEventListener("click", openSettings);

// MARK: - Starting a scan

function onPhotoPicked(event) {
  const file = event.target.files?.[0];
  event.target.value = ""; // so picking the same photo again still works
  if (file) startScan({ file });
}
$("cameraInput").addEventListener("change", onPhotoPicked);
$("libraryInput").addEventListener("change", onPhotoPicked);

$("typeForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("typeInput").value.trim();
  if (!text) return;
  $("typeInput").value = "";
  $("typeInput").blur();
  startScan({ text });
});

async function startScan({ file = null, text = "" }) {
  show("result");
  renderLoading(null);
  let photo = null;
  if (file) {
    try {
      photo = await preparePhoto(file);
    } catch (err) {
      renderError(err.message, { canRetry: false });
      return;
    }
  }
  lastInput = { text, photo };
  await runAnalysis();
}

async function runAnalysis() {
  const { text, photo } = lastInput;
  currentRequest?.abort();
  const request = new AbortController();
  currentRequest = request;
  renderLoading(photo?.preview);

  try {
    const info = await identifyMedicine({
      text,
      imageBase64: photo?.base64,
      apiKey: store.getApiKey(),
      model: store.getModel(),
      signal: request.signal,
    });
    if (request.signal.aborted) return;
    store.saveScan(info, photo?.thumbnail);
    renderResult(info, photo?.preview);
  } catch (err) {
    if (request.signal.aborted) return; // the user went back; nothing to show
    const message = err instanceof AIError ? err.message : "Something went wrong. Please try again.";
    renderError(message, { canRetry: true });
  } finally {
    if (currentRequest === request) currentRequest = null;
  }
}

/** "Not right? Rescan": back home and straight into the camera. */
function rescan() {
  goHome();
  $("cameraInput").click(); // allowed because it happens inside a tap
}

// MARK: - Home

function renderHome() {
  $("keyBanner").hidden = Boolean(store.getApiKey());

  const items = store.loadHistory();
  const list = $("historyList");
  list.replaceChildren();
  $("historyEmpty").hidden = items.length > 0;

  for (const record of items) {
    const info = record.info || {};
    const open = el("button", { className: "row", type: "button" },
      thumbnail(record.thumbnail),
      el("div", { className: "row-main" },
        el("div", { className: "row-title" }, info.identified && info.brandName ? info.brandName : "Not identified"),
        el("div", { className: "row-sub" }, info.identified ? ingredientsSummary(info) : info.notes || ""),
        el("div", { className: "row-meta" },
          info.identified ? badge(info.confidence) : null,
          el("span", {}, relativeTime(record.date)),
        ),
      ),
    );
    open.addEventListener("click", () => {
      show("result");
      renderResult(info, record.thumbnail);
    });

    const remove = el("button", { className: "delete-btn", type: "button", ariaLabel: `Delete ${info.brandName || "scan"}` }, "×");
    remove.addEventListener("click", () => {
      store.deleteScan(record.id);
      renderHome();
    });

    list.append(el("li", { className: "row-item" }, open, remove));
  }
}

// MARK: - Result screen

function renderLoading(previewURL) {
  $("resultBody").replaceChildren(
    el("div", { className: "loading" },
      previewURL ? el("img", { src: previewURL, alt: "" }) : null,
      el("div", { className: "spinner", role: "progressbar", ariaLabel: "Loading" }),
      el("h2", {}, "Reading the pack…"),
      el("p", {}, "Gemini is identifying the medicine. This can take up to a minute."),
    ),
  );
}

function renderError(message, { canRetry }) {
  const box = el("div", { className: "error" },
    el("h2", {}, "Couldn't get a result"),
    el("p", {}, message),
  );
  const buttons = el("div", { className: "button-stack" });
  if (canRetry) buttons.append(button("Try again", "btn primary", runAnalysis));
  if (!store.getApiKey()) buttons.append(button("Open Settings", "btn primary", openSettings));
  buttons.append(button("Rescan", "btn", rescan));
  box.append(buttons);
  $("resultBody").replaceChildren(box);
}

function renderResult(info, imageURL) {
  const body = $("resultBody");
  body.replaceChildren();

  // "Detected: Dolo 650 – Paracetamol 650 mg" + confidence
  const head = el("div", { className: "card" },
    el("div", { className: "result-head" },
      imageURL ? el("img", { src: imageURL, alt: "" }) : null,
      info.identified
        ? el("div", {},
            el("p", { className: "detected-label" }, "Detected:"),
            el("h2", { className: "detected" }, detectedLine(info)),
            badge(info.confidence),
          )
        : el("div", {}, el("h2", { className: "detected" }, "Couldn't identify this medicine")),
    ),
  );
  if (info.identified && info.confidence !== "high") {
    head.append(el("p", { className: "check-note" },
      "Check that this matches the name and strength printed on your pack."));
  }
  body.append(head);

  if (info.identified) {
    body.append(
      listCard("Uses", info.uses),
      listCard("Common side effects", info.commonSideEffects),
      listCard("Important warnings", info.warnings, "warn"),
    );
  }

  const details = [["Manufacturer", info.manufacturer], ["Batch", info.batch], ["Expiry", info.expiry]]
    .filter(([, value]) => value);
  if (details.length) {
    body.append(el("div", { className: "card" },
      el("h3", { className: "card-title" }, "From the pack"),
      el("dl", { className: "details" },
        ...details.flatMap(([label, value]) => [el("dt", {}, label), el("dd", {}, value)])),
    ));
  }

  if (info.notes) {
    body.append(el("div", { className: "card" },
      el("h3", { className: "card-title" }, "Notes"),
      el("p", {}, info.notes)));
  }

  body.append(button("Not right? Rescan", "btn", rescan));
}

// MARK: - Settings

function openSettings() {
  $("apiKeyInput").value = store.getApiKey();
  $("apiKeyInput").type = "password";
  $("toggleKeyBtn").textContent = "Show";
  $("modelInput").value = store.getModel();
  $("settingsSaved").hidden = true;
  show("settings");
}

$("toggleKeyBtn").addEventListener("click", () => {
  const input = $("apiKeyInput");
  const hidden = input.type === "password";
  input.type = hidden ? "text" : "password";
  $("toggleKeyBtn").textContent = hidden ? "Hide" : "Show";
});

$("settingsForm").addEventListener("submit", (event) => {
  event.preventDefault();
  store.setApiKey($("apiKeyInput").value);
  store.setModel($("modelInput").value);
  $("modelInput").value = store.getModel();
  $("settingsSaved").hidden = false;
});

$("clearHistoryBtn").addEventListener("click", () => {
  if (confirm("Delete all saved scans from this phone?")) {
    store.clearHistory();
    $("settingsSaved").hidden = true;
  }
});

// MARK: - Small helpers

/** Creates an element. Children that are strings become plain text. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "ariaLabel") node.setAttribute("aria-label", value);
    else if (key === "role") node.setAttribute("role", value);
    else node[key] = value;
  }
  for (const child of children) {
    if (child == null) continue;
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

function button(label, className, onClick) {
  const b = el("button", { className, type: "button" }, label);
  b.addEventListener("click", onClick);
  return b;
}

function listCard(title, items, extraClass = "") {
  if (!items?.length) return document.createTextNode("");
  return el("div", { className: "card" },
    el("h3", { className: `card-title ${extraClass}` }, title),
    el("ul", {}, ...items.map((item) => el("li", {}, item))));
}

function badge(confidence) {
  const level = ["high", "medium", "low"].includes(confidence) ? confidence : "low";
  const label = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" }[level];
  return el("span", { className: `badge ${level}` }, label);
}

function thumbnail(url) {
  return url ? el("img", { className: "thumb", src: url, alt: "" }) : el("div", { className: "thumb" });
}

function ingredientsSummary(info) {
  return (info.activeIngredients || [])
    .map((i) => [i.name, i.strength].filter(Boolean).join(" "))
    .filter(Boolean)
    .join(" + ");
}

function detectedLine(info) {
  const name = info.brandName || "Unknown brand";
  const ingredients = ingredientsSummary(info);
  return ingredients ? `${name} – ${ingredients}` : name;
}

function relativeTime(iso) {
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  const units = [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]];
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

// MARK: - Start

renderHome();

// Offline support + "Add to Home Screen". Not available when opened as a file.
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
