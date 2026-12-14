// app.js
// The screens of the web app: Scan (home), History, Settings, Result and Chat.
//
// Everything the AI returns is added to the page as plain text (never as
// HTML), so an odd answer can't inject anything into the page.

import { identifyMedicine, askAboutMedicine, AIError, hasProxy } from "./gemini.js";
import { MAX_CHAT_QUESTIONS } from "./prompt.js";
import { preparePhoto } from "./image.js";
import { icon, hydrateIcons } from "./icons.js";
import * as store from "./storage.js";

const $ = (id) => document.getElementById(id);

const views = {
  home: $("view-home"),
  history: $("view-history"),
  settings: $("view-settings"),
  result: $("view-result"),
  chat: $("view-chat"),
};
const TABS = ["home", "history", "settings"];

let currentView = "home";
let lastTab = "home";       // where "Back" from a result returns to
let currentRequest = null;  // lets us cancel a scan if the user goes back
let lastInput = null;       // { text, photo } so "Try again" can resend it
let shownInfo = null;       // the medicine on the result screen
let shownImage = null;      // its photo, if any
let chat = null;            // { info, image, messages, busy, request }

// MARK: - Navigation

function show(name, { push = true } = {}) {
  if (currentView === name) return;
  if (currentView === "result" && name !== "chat") currentRequest?.abort();
  if (currentView === "chat") chat?.request?.abort();

  for (const [key, section] of Object.entries(views)) section.hidden = key !== name;
  const isResult = name === "result";
  const isChat = name === "chat";
  $("tabbar").hidden = isResult || isChat;
  $("disclaimer").hidden = !isResult;
  $("chatForm").hidden = !isChat;

  if (TABS.includes(name)) {
    lastTab = name;
    for (const tab of document.querySelectorAll(".tab")) {
      const active = tab.dataset.tab === name;
      tab.classList.toggle("active", active);
      if (active) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    }
  }
  if (name === "home") renderHome();
  if (name === "history") renderHistory();

  // Let the phone's back gesture / Android back button leave a result or chat.
  if (push && (isResult || isChat)) history.pushState({ view: name }, "");
  currentView = name;
  window.scrollTo(0, 0);
}

function goBack() {
  if (history.state?.view) history.back(); // → popstate
  else show(currentView === "chat" ? "result" : lastTab, { push: false });
}

window.addEventListener("popstate", (event) => {
  if (currentView !== "result" && currentView !== "chat") return;
  show(event.state?.view === "result" ? "result" : lastTab, { push: false });
});

for (const tab of document.querySelectorAll(".tab")) {
  tab.addEventListener("click", () => (tab.dataset.tab === "settings" ? openSettings() : show(tab.dataset.tab)));
}
$("backBtn").addEventListener("click", goBack);
$("chatBackBtn").addEventListener("click", goBack);
$("setupBtn").addEventListener("click", openSettings);
$("seeAllBtn").addEventListener("click", () => show("history"));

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
  renderLoading(photo?.preview, text);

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

/** "Not right? Rescan": back, then straight into the camera. */
function rescan() {
  goBack();
  $("cameraInput").click(); // allowed because it happens inside a tap
}

// MARK: - Scan (home) and History

function renderHome() {
  // No setup needed when the proxy holds the key.
  $("setupCard").hidden = hasProxy || Boolean(store.getApiKey());
  const items = store.loadHistory();
  $("recentList").replaceChildren(...items.slice(0, 3).map((r) => historyItem(r, { deletable: false })));
  $("recentEmpty").hidden = items.length > 0;
  $("seeAllBtn").hidden = items.length <= 3;
}

function renderHistory() {
  const items = store.loadHistory();
  $("historyList").replaceChildren(...items.map((r) => historyItem(r, { deletable: true })));
  $("historyEmpty").hidden = items.length > 0;
}

function historyItem(record, { deletable }) {
  const info = record.info || {};
  const name = info.identified && info.brandName ? info.brandName : "Not identified";

  const open = el("button", { className: "row", type: "button" },
    avatar(record.thumbnail, info.identified ? name : ""),
    el("div", { className: "row-main" },
      el("div", { className: "row-title" }, name),
      el("div", { className: "row-sub" }, info.identified ? ingredientsSummary(info) : info.notes || ""),
      el("div", { className: "row-meta" },
        info.identified ? badge(info.confidence) : null,
        el("span", {}, relativeTime(record.date)),
      ),
    ),
    deletable ? null : icon("chevron", "icon row-chevron"),
  );
  open.addEventListener("click", () => {
    show("result");
    renderResult(info, record.thumbnail);
  });

  const item = el("li", { className: "card-item" }, open);
  if (deletable) {
    const remove = el("button", { className: "delete-btn", type: "button", ariaLabel: `Delete ${name}` }, icon("trash"));
    remove.addEventListener("click", () => {
      store.deleteScan(record.id);
      renderHistory();
    });
    item.append(remove);
  }
  return item;
}

// MARK: - Result screen

function renderLoading(previewURL, text = "") {
  const frame = el("div", { className: `scan-frame${previewURL ? " has-photo" : ""}` },
    previewURL ? el("img", { src: previewURL, alt: "" }) : icon("pill"),
    el("span", { className: "corner tl" }), el("span", { className: "corner tr" }),
    el("span", { className: "corner bl" }), el("span", { className: "corner br" }),
    el("div", { className: "scan-line" }),
  );
  $("resultBody").replaceChildren(
    el("div", { className: "loading" },
      frame,
      el("h2", { className: "dots" }, previewURL ? "Reading the pack" : text ? "Looking it up" : "Preparing photo"),
      el("p", {}, "Gemini is identifying the medicine. This usually takes a few seconds."),
    ),
  );
}

function renderError(message, { canRetry }) {
  const offline = /offline/i.test(message);
  const buttons = el("div", { className: "button-stack" });
  if (!store.getApiKey() && !hasProxy) buttons.append(button("Open Settings", "btn btn-primary", openSettings, "sliders"));
  else if (canRetry) buttons.append(button("Try again", "btn btn-primary", runAnalysis, "refresh"));
  buttons.append(button("Rescan", "btn btn-secondary", rescan, "camera"));

  $("resultBody").replaceChildren(
    el("div", { className: "error-state" },
      el("div", { className: "tinted-circle orange" }, icon(offline ? "wifi" : "alert")),
      el("h2", {}, "Couldn't get a result"),
      el("p", {}, message),
      buttons,
    ),
  );
}

function renderResult(info, imageURL) {
  shownInfo = info;
  shownImage = imageURL || null;
  const body = $("resultBody");
  body.replaceChildren();

  // Hero: "Detected: Dolo 650" + ingredient chips + confidence
  if (info.identified) {
    const ingredients = (info.activeIngredients || [])
      .map((i) => [i.name, i.strength].filter(Boolean).join(" "))
      .filter(Boolean);
    body.append(el("div", { className: "result-hero" },
      el("div", { className: "result-hero-top" },
        el("div", { className: "result-hero-text" },
          el("p", { className: "eyebrow" }, "Detected"),
          el("h2", {}, info.brandName || "Unknown brand"),
        ),
        imageURL ? el("img", { className: "result-photo", src: imageURL, alt: "" }) : null,
      ),
      ingredients.length ? el("div", { className: "chips" }, ...ingredients.map((t) => el("span", { className: "chip" }, t))) : null,
      badge(info.confidence, "on-hero"),
    ));
    if (info.confidence !== "high") {
      body.append(el("div", { className: "callout" },
        icon("eye"),
        el("span", {}, "Check that this matches the name and strength printed on your pack.")));
    }
    body.append(button(`Ask about ${info.brandName || "this medicine"}`, "btn btn-primary btn-ask", openChat, "chat"));
    body.append(
      section("Uses", "check", "green", info.uses),
      section("Common side effects", "activity", "purple", info.commonSideEffects),
      section("Important warnings", "alert", "orange", info.warnings),
    );
  } else {
    body.append(el("div", { className: "result-hero unknown" },
      el("div", { className: "result-hero-top" },
        el("div", { className: "result-hero-text" },
          el("p", { className: "eyebrow" }, "No match"),
          el("h2", {}, "Couldn't identify this medicine"),
        ),
        imageURL ? el("img", { className: "result-photo", src: imageURL, alt: "" }) : null,
      ),
    ));
  }

  // Pack details as tiles
  const details = [["Manufacturer", info.manufacturer, "factory"], ["Batch", info.batch, "hash"], ["Expiry", info.expiry, "calendar"]]
    .filter(([, value]) => value);
  if (details.length) {
    body.append(el("div", { className: "card" },
      cardHead("From the pack", "box", ""),
      el("div", { className: "tiles" }, ...details.map(([label, value, iconName]) =>
        el("div", { className: "tile" }, icon(iconName), el("div", { className: "tile-label" }, label), el("div", { className: "tile-value" }, value)))),
    ));
  }

  if (info.notes) {
    body.append(el("div", { className: "card" }, cardHead("Notes", "info", ""), el("p", {}, info.notes)));
  }

  body.append(button("Not right? Rescan", "btn btn-secondary", rescan, "refresh"));
}

function section(title, iconName, color, items) {
  if (!items?.length) return document.createTextNode("");
  return el("div", { className: "card" },
    cardHead(title, iconName, color),
    el("ul", { className: `bullets ${color}` }, ...items.map((item) => el("li", {}, item))),
  );
}

function cardHead(title, iconName, color) {
  return el("div", { className: "card-head" },
    el("span", { className: `tinted-circle small ${color}` }, icon(iconName)),
    el("h3", {}, title));
}

// MARK: - Chat

const SUGGESTIONS = [
  "Can I drink alcohol with it?",
  "Is it safe in pregnancy?",
  "What are the serious side effects?",
  "Can I take it with other medicines?",
  "How should I store it?",
];

function openChat() {
  // Keep the conversation if it's the same medicine; start fresh otherwise.
  if (!chat || chat.info !== shownInfo) {
    chat?.request?.abort();
    chat = { info: shownInfo, image: shownImage, messages: [], busy: false, request: null };
  }
  renderChat();
  show("chat");
  scrollChatToEnd();
}

function questionsAsked() {
  return chat.messages.filter((m) => m.role === "user").length;
}

function renderChat() {
  const info = chat.info;
  const name = info.brandName || "this medicine";

  $("chatContext").replaceChildren(
    avatar(chat.image, name),
    el("div", {},
      el("div", { className: "chat-context-name" }, name),
      el("div", { className: "chat-context-sub" }, ingredientsSummary(info))),
  );

  const list = $("chatMessages");
  list.replaceChildren(
    el("div", { className: "bubble assistant" },
      `Hi! Ask me anything about ${name}: side effects, alcohol, pregnancy, storage and more. ` +
      "I can't tell you how much to take, so follow the label or ask a pharmacist for that."),
    el("p", { className: "chat-note" }, "General information, not medical advice. In an emergency, call 112."),
  );
  for (const m of chat.messages) {
    list.append(el("div", { className: `bubble ${m.role}` }, m.text));
  }
  if (chat.busy) {
    list.append(el("div", { className: "bubble assistant typing", ariaLabel: "MediScan is typing" },
      el("span"), el("span"), el("span")));
  }
  if (chat.error) list.append(el("div", { className: "bubble error" }, chat.error));

  const left = MAX_CHAT_QUESTIONS - questionsAsked();
  if (left <= 0) {
    list.append(el("p", { className: "chat-limit" }, "That's the limit for this medicine. For more help, ask a pharmacist."));
  } else if (left <= 3 && chat.messages.length) {
    list.append(el("p", { className: "chat-limit" }, `${left} question${left === 1 ? "" : "s"} left`));
  }

  // Suggested questions until the first one is asked
  $("chatSuggestions").replaceChildren(...(chat.messages.length ? [] : SUGGESTIONS.map((q) => {
    const chip = el("button", { className: "suggestion", type: "button" }, q);
    chip.addEventListener("click", () => sendQuestion(q));
    return chip;
  })));

  const disabled = chat.busy || left <= 0;
  $("chatInput").disabled = left <= 0;
  $("chatInput").placeholder = left <= 0 ? "Question limit reached" : `Ask about ${name}…`;
  $("chatSendBtn").disabled = disabled;
}

async function sendQuestion(question) {
  const text = question.trim();
  if (!text || chat.busy || questionsAsked() >= MAX_CHAT_QUESTIONS) return;

  const current = chat; // in case the user switches medicine meanwhile
  current.messages.push({ role: "user", text });
  current.busy = true;
  current.error = null;
  current.request = new AbortController();
  renderChat();
  scrollChatToEnd();

  try {
    const answer = await askAboutMedicine({
      info: current.info,
      messages: current.messages,
      apiKey: store.getApiKey(),
      model: store.getModel(),
      signal: current.request.signal,
    });
    current.messages.push({ role: "assistant", text: answer });
  } catch (err) {
    if (current.request.signal.aborted) {
      current.messages.pop(); // the user left before the answer arrived
    } else {
      // Take the question back so it can be sent again.
      current.messages.pop();
      current.error = err instanceof AIError ? err.message : "Something went wrong. Please try again.";
      if (chat === current) $("chatInput").value = text;
    }
  } finally {
    current.busy = false;
    current.request = null;
  }
  if (chat === current && currentView === "chat") {
    renderChat();
    scrollChatToEnd();
  }
}

$("chatForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = $("chatInput").value;
  $("chatInput").value = "";
  sendQuestion(text);
});

function scrollChatToEnd() {
  requestAnimationFrame(() => window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" }));
}

// MARK: - Settings

function openSettings() {
  // With the proxy, a personal key is optional.
  $("keyGroupTitle").textContent = hasProxy ? "Your own Gemini key (optional)" : "Gemini";
  $("keyHelp").hidden = !hasProxy;
  $("apiKeyInput").value = store.getApiKey();
  $("apiKeyInput").type = "password";
  $("toggleKeyBtn").textContent = "Show";
  $("modelInput").value = store.getModel();
  $("settingsSaved").hidden = true;
  if (currentView === "result") history.replaceState(null, "");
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
  $("apiKeyInput").blur();
  $("settingsSaved").hidden = false;
});

$("clearHistoryBtn").addEventListener("click", () => {
  if (confirm("Delete all saved scans from this phone?")) store.clearHistory();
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

function button(label, className, onClick, iconName) {
  const b = el("button", { className, type: "button" }, iconName ? icon(iconName) : null, label);
  b.addEventListener("click", onClick);
  return b;
}

function badge(confidence, extraClass = "") {
  const level = ["high", "medium", "low"].includes(confidence) ? confidence : "low";
  const label = { high: "High confidence", medium: "Medium confidence", low: "Low confidence" }[level];
  return el("span", { className: `badge ${level} ${extraClass}` }, label);
}

/** The photo thumbnail, or a coloured square with the first letter. */
function avatar(url, name) {
  if (url) return el("img", { className: "avatar", src: url, alt: "" });
  if (!name) return el("div", { className: "avatar av-unknown" }, "?");
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return el("div", { className: `avatar av-${hash % 6}` }, name.trim().charAt(0).toUpperCase());
}

function ingredientsSummary(info) {
  return (info.activeIngredients || [])
    .map((i) => [i.name, i.strength].filter(Boolean).join(" "))
    .filter(Boolean)
    .join(" + ");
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

hydrateIcons();
renderHome();

// Offline support + "Add to Home Screen". Only works over https.
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
