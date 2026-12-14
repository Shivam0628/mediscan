// config.js
// Where the app sends scans and chat questions.
//
// PROXY_BASE is the MediScan proxy (proxy/worker.js on Cloudflare). It holds
// the Gemini key, so nobody has to enter one. Leave it empty to make every
// phone paste its own key in Settings instead.
export const PROXY_BASE = "https://mediscan-proxy.shivam0628.workers.dev";
