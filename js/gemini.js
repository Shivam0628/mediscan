// gemini.js
// Sends scans and chat questions to Gemini and reads the answers.
//
// Two ways to reach Gemini:
// 1. Through the MediScan proxy (PROXY_BASE in config.js). The proxy holds
//    the key and the prompts, so nobody has to enter a key. This is the default.
// 2. Directly, with a key the user pasted in Settings.
//
// Free tier: Google may use what you send to improve its products, and human
// reviewers may read it. Only scan your own medicine packs.

import {
  SYSTEM_PROMPT, userMessage, RESPONSE_SCHEMA,
  chatSystemPrompt, chatInput, sanitizeInfo, sanitizeMessages,
} from "./prompt.js";
import { PROXY_BASE } from "./config.js";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const TIMEOUT_MS = 180_000; // the free tier can queue requests for a minute or more

/** An error with a message that's safe to show to the user. */
export class AIError extends Error {}

/** True if the app can work without the user entering a key. */
export const hasProxy = Boolean(PROXY_BASE);

// MARK: - Scanning

/**
 * Sends the photo and/or typed text and returns the medicine info.
 * @param {{text?: string, imageBase64?: string, apiKey?: string, model: string, signal?: AbortSignal}} options
 */
export async function identifyMedicine({ text = "", imageBase64 = null, apiKey = "", model, signal }) {
  if (!text.trim() && !imageBase64) {
    throw new AIError("Nothing to send. Take a photo of the pack or type the medicine name.");
  }

  let request;
  if (apiKey) {
    // Google recommends the text before a single image.
    const input = [{ type: "text", text: userMessage(text, Boolean(imageBase64)) }];
    if (imageBase64) input.push({ type: "image", data: imageBase64, mime_type: "image/jpeg" });
    request = direct(apiKey, {
      model,
      system_instruction: SYSTEM_PROMPT,
      input,
      // Structured output: the answer must match our JSON schema.
      response_format: { type: "text", mime_type: "application/json", schema: RESPONSE_SCHEMA },
      generation_config: { max_output_tokens: 8192, thinking_level: "low" },
      store: false, // don't keep it on Google's servers
    });
  } else {
    request = viaProxy("/identify", { text, imageBase64, model });
  }

  const { text: answer, finished } = outputText(await send(request, signal));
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

// MARK: - Chat

/**
 * Asks a follow-up question about a scanned medicine.
 * @param {{info: object, messages: {role: "user"|"assistant", text: string}[], apiKey?: string, model: string, signal?: AbortSignal}} options
 * @returns {Promise<string>} the answer, as plain text
 */
export async function askAboutMedicine({ info, messages, apiKey = "", model, signal }) {
  const medicine = sanitizeInfo(info);
  const checked = sanitizeMessages(messages);
  if (checked.error) throw new AIError(checked.error);

  const request = apiKey
    ? direct(apiKey, {
        model,
        system_instruction: chatSystemPrompt(medicine),
        input: chatInput(checked.messages),
        generation_config: { max_output_tokens: 2048, thinking_level: "low" },
        store: false,
      })
    : viaProxy("/chat", { info: medicine, messages: checked.messages, model });

  const { text } = outputText(await send(request, signal));
  if (!text.trim()) throw new AIError("No answer came back. Please try asking again.");
  return plainText(text);
}

// MARK: - Sending

function viaProxy(path, body) {
  if (!hasProxy) {
    throw new AIError("MediScan isn't connected to its server. Please try again later.");
  }
  return {
    url: PROXY_BASE + path,
    init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
  };
}

function direct(apiKey, body) {
  return {
    url: GEMINI_URL,
    init: {
      method: "POST",
      // (No "Api-Revision" header: browsers aren't allowed to send it to
      // Google, and Google always uses the current version anyway.)
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
    },
  };
}

/** Sends the request with a timeout and returns the parsed JSON reply. */
async function send({ url, init }, signal) {
  // Stop waiting after TIMEOUT_MS, or when the user leaves the screen.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  if (signal) signal.addEventListener("abort", () => timeout.abort());

  let response;
  try {
    response = await fetch(url, { ...init, signal: timeout.signal });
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

  if (!response.ok) throw new AIError(messageForStatus(response.status, json?.error?.message));
  if (!json) throw new AIError("Gemini's answer couldn't be read. Please try again.");
  return json;
}

/** The answer text from an Interactions reply ("thought" steps are skipped). */
function outputText(json) {
  const text = (json.steps || [])
    .filter((step) => step.type === "model_output")
    .flatMap((step) => step.content || [])
    .filter((part) => part.type === "text")
    .map((part) => part.text || "")
    .join("");
  const finished = (json.status || "completed").toLowerCase() === "completed";
  return { text, finished };
}

/** Removes markdown the model sometimes adds anyway (**bold**, # headings, - bullets). */
function plainText(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .trim();
}

// MARK: - Parsing the scan result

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
    howToTake: list(d.how_to_take).filter((line) => !mentionsDoseOrFrequency(line)),
    commonSideEffects: list(d.common_side_effects),
    warnings: list(d.warnings),
    manufacturer: str(d.manufacturer),
    batch: str(d.batch),
    expiry: str(d.expiry),
    notes: str(d.notes),
  };
}

/**
 * True if a line says how much or how often to take a medicine (for example
 * "once a day", "every 8 hours", "2 tablets", "500 mg"). Such lines are
 * removed from "How to take it": dosing must come from the label or a professional.
 */
export function mentionsDoseOrFrequency(line) {
  return /\b(once|twice|thrice|daily|nightly|weekly|hourly)\b|\b(\d+|one|two|three|four|several|many)\s*(times|x)\b|\bevery\s+\d|\bevery\s+(other|few)\b|\b\d+(\.\d+)?\s*(mg|mcg|g|ml|tablets?|tabs?|capsules?|caps?|drops?|puffs?|units?|doses?)\b|\b(one|two|three|four|half|1|2|3|4)\s+(tablets?|capsules?|teaspoons?|spoons?|drops?|puffs?)\b|\b(a|per)\s+day\b/i.test(line);
}

function messageForStatus(status, apiMessage) {
  switch (true) {
    case status === 401 || status === 403:
      return apiMessage && /MediScan/.test(apiMessage) ? apiMessage : "The API key was rejected. Check it in Settings.";
    case status === 429:
      return "Too many requests, or the free-tier limit was reached. Wait a minute and try again.";
    case status === 503:
      return "This Gemini model is overloaded right now. Try again shortly, or pick another model in Settings.";
    case status >= 500:
      return `Gemini is busy or unavailable right now (error ${status}). Please try again shortly.`;
    default:
      // e.g. 400 "API key not valid", 404 "model not found", or a proxy message
      return apiMessage ? apiMessage : `Request failed with error ${status}.`;
  }
}
