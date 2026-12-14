// gemini.js
// Sends a scan to Gemini and reads the answer.
//
// Two ways to reach Gemini:
// 1. Through the MediScan proxy (PROXY_URL in config.js). The proxy holds
//    the key, so nobody has to enter one. This is the default.
// 2. Directly, with a key the user pasted in Settings (if there's no proxy,
//    or the user prefers their own key).
//
// Free tier: Google may use what you send to improve its products, and human
// reviewers may read it. Only scan your own medicine packs.

import { SYSTEM_PROMPT, userMessage, RESPONSE_SCHEMA } from "./prompt.js";
import { PROXY_URL } from "./config.js";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const TIMEOUT_MS = 180_000; // the free tier can queue requests for a minute or more

/** An error with a message that's safe to show to the user. */
export class AIError extends Error {}

/** True if the app can scan without the user entering a key. */
export const hasProxy = Boolean(PROXY_URL);

/**
 * Sends the photo and/or typed text to Gemini and returns the medicine info.
 * @param {{text?: string, imageBase64?: string, apiKey?: string, model: string, signal?: AbortSignal}} options
 */
export async function identifyMedicine({ text = "", imageBase64 = null, apiKey = "", model, signal }) {
  if (!apiKey && !hasProxy) {
    throw new AIError("No Gemini API key yet. Tap Settings and paste your key from aistudio.google.com.");
  }
  if (!text.trim() && !imageBase64) {
    throw new AIError("Nothing to send. Take a photo of the pack or type the medicine name.");
  }

  // Use the user's own key if they set one; otherwise the proxy.
  const request = apiKey ? directRequest({ text, imageBase64, apiKey, model }) : proxyRequest({ text, imageBase64, model });

  // Stop waiting after TIMEOUT_MS, or when the user leaves the screen.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  if (signal) signal.addEventListener("abort", () => timeout.abort());

  let response;
  try {
    response = await fetch(request.url, { ...request.init, signal: timeout.signal });
  } catch (err) {
    if (signal?.aborted) throw err; // the user left; caller ignores this
    if (timeout.signal.aborted) throw new AIError("Gemini took too long to answer. Please try again.");
    if (!navigator.onLine) throw new AIError("You seem to be offline. Check your internet connection and try again.");
    throw new AIError("Couldn't reach Gemini. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }

  const raw = await response.text();
  let json = null;
  try { json = JSON.parse(raw); } catch { /* handled below */ }

  if (!response.ok) {
    throw new AIError(messageForStatus(response.status, json?.error?.message));
  }
  if (!json) throw new AIError("Gemini's answer couldn't be read. Please try again.");

  // The answer is in the "model_output" steps; "thought" steps are skipped.
  const answer = (json.steps || [])
    .filter((step) => step.type === "model_output")
    .flatMap((step) => step.content || [])
    .filter((part) => part.type === "text")
    .map((part) => part.text || "")
    .join("");

  const finished = (json.status || "completed").toLowerCase() === "completed";
  if (!answer) {
    throw new AIError(finished
      ? "Gemini didn't return an answer. Try again, or use a clearer photo of the pack."
      : "The answer was cut off. Please try again.");
  }
  try {
    return parseMedicineInfo(answer);
  } catch {
    throw new AIError(finished
      ? "Gemini's answer couldn't be read. Please try again."
      : "The answer was cut off. Please try again.");
  }
}

/** Via the proxy: it adds the key and the prompt on the server. */
function proxyRequest({ text, imageBase64, model }) {
  return {
    url: PROXY_URL,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, imageBase64, model }),
    },
  };
}

/** Directly to Gemini with the user's own key. */
function directRequest({ text, imageBase64, apiKey, model }) {
  // Google recommends the text before a single image.
  const input = [{ type: "text", text: userMessage(text, Boolean(imageBase64)) }];
  if (imageBase64) input.push({ type: "image", data: imageBase64, mime_type: "image/jpeg" });

  return {
    url: GEMINI_URL,
    init: {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
        // (No "Api-Revision" header: browsers aren't allowed to send it to
        // Google, and Google always uses the current version anyway.)
      },
      body: JSON.stringify({
        model,
        system_instruction: SYSTEM_PROMPT,
        input,
        // Structured output: the answer must match our JSON schema.
        response_format: { type: "text", mime_type: "application/json", schema: RESPONSE_SCHEMA },
        generation_config: { max_output_tokens: 8192, thinking_level: "low" },
        // Don't keep this interaction on Google's servers after answering.
        store: false,
      }),
    },
  };
}

/** Turns the AI's JSON text into a tidy object, filling in anything missing. */
export function parseMedicineInfo(text) {
  // Safety net in case the JSON ever comes wrapped in a ```json code fence.
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON");
  const d = JSON.parse(text.slice(start, end + 1));

  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const list = (v) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
  const confidence = ["high", "medium", "low"].includes(str(d.confidence).toLowerCase())
    ? str(d.confidence).toLowerCase() : "low";

  return {
    identified: d.identified === true,
    brandName: str(d.brand_name),
    activeIngredients: (Array.isArray(d.active_ingredients) ? d.active_ingredients : [])
      .map((i) => ({ name: str(i?.name), strength: str(i?.strength) }))
      .filter((i) => i.name || i.strength),
    confidence,
    uses: list(d.uses),
    commonSideEffects: list(d.common_side_effects),
    warnings: list(d.warnings),
    manufacturer: str(d.manufacturer),
    batch: str(d.batch),
    expiry: str(d.expiry),
    notes: str(d.notes),
  };
}

function messageForStatus(status, apiMessage) {
  switch (true) {
    case status === 401 || status === 403:
      return "The API key was rejected. Check it in Settings.";
    case status === 429:
      return "Too many requests, or the free-tier limit was reached. Wait a minute and try again.";
    case status === 503:
      return "This Gemini model is overloaded right now. Try again shortly, or pick another model in Settings.";
    case status >= 500:
      return `Gemini is busy or unavailable right now (error ${status}). Please try again shortly.`;
    default:
      // e.g. 400 "API key not valid" or 404 "model not found"
      return apiMessage ? `Request failed (${status}): ${apiMessage}` : `Request failed with error ${status}.`;
  }
}
