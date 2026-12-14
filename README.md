# MediScan (web app)

Scan a medicine pack with your phone's camera to see what it is, its uses, common side effects and warnings, then ask up to 10 follow-up questions about it in a chat ("Ask about …").

**Open on iPhone:** https://shivam0628.github.io/mediscan/ → Share → **Add to Home Screen**, and start scanning. No key needed: scans go through a small proxy that holds the key.

> For information only. Not medical advice. Always read the label and consult a doctor or pharmacist.

- The Gemini key lives only in the proxy (a Cloudflare Worker secret). It is never part of this repository. You can optionally use your own key in Settings.
- Photos are sent to Google Gemini. On the free tier, Google may use them to improve its products, so only scan your own packs.
- Personal prototype: the proxy only accepts requests from this site, but that check can be faked, so Google's free-tier quota is the real limit.
