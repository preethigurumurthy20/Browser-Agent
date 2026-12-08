# On-Device Perception Agent (Chrome extension, v0.1.0)

A single task-driven browser assistant Chrome extension. Enter one typed or spoken task, and the agent routes it automatically to the active tab or target site, observes visible DOM + on-device CV controls, runs verified actions with approval before irreversible steps, and always reports a visible result in **Output**.

## Windows Startup & Extension Setup
1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select this folder (or the extracted release ZIP directory containing `manifest.json`). Pin **On-Device Perception Agent** to the Chrome toolbar.
2. Start the local demo server in PowerShell from the extension folder (for the local Train & Shop demos):
   ```powershell
   py -m http.server 8000 --bind localhost -d demo
   ```
   (Fallback: `python3 -m http.server 8000 -d demo` or `npm run demo`.)

## How to Use
Click the extension icon on the Chrome toolbar to open the side panel, enter or speak one task, and click **Run**:
- **YouTube**: `"Play Blinding Lights by The Weeknd on YouTube."` — uses the active YouTube tab or opens `https://www.youtube.com/`, searches via the visible search box, inspects titles and channels, asks you to choose if several results are plausible, verifies playback, or prompts **Click Play to continue**.
- **Train demo**: `"Book a train ticket from Chennai to Bangalore for 2 passengers on 15 December 2026, preferably AC 3-tier. Fastest train."` — opens or uses `http://localhost:8000/`, searches trains, asks approval for train selection, reveals the passenger prompt only at the Traveller details step (`Asha Test, 30, Female` / `Ravi Test, 32, Male`), and asks approval before final confirmation (`PNR: TEST-...`).
- **Shop demo**: `"Find the cheapest laptop under ₹60000, add it to cart, and place order."` — opens or uses `http://localhost:8000/shop.html`, compares prices/specs, verifies cart, and asks approval before `Place test order`.
- **General web pages**: `"Summarize this page"`, `"Search for <topic>"`, `"Click <button/link>"`, or `"Scroll down"` on any ordinary `http://` or `https://` tab.
- **Voice input**: Click the microphone button (**Speak task**), dictate in English, review the transcript in the task box, and click **Run**.

## Architecture
| Stage | File | What it does |
|---|---|---|
| DOM observation | src/content/content.js | Controls, labels, boxes, visibility, occlusion, headings, media state |
| Screenshot + CV | src/perception/vision.js | Edge and connected-component control detection, screen change |
| ONNX / OCR adapters | src/perception/models.js | Optional detector (WebGPU, WASM fallback); Chrome `TextDetector` OCR |
| Fusion + ambiguity | src/perception/fusion.js | Semantic UI state, confidence, unclear elements |
| Privacy | src/perception/privacy.js | Masks sensitive fields and number/email/PAN/card patterns |
| Task understanding | src/agent/parser.js | Intent routing (`understandTask`), passenger validation, domain parsers |
| Planning + safety | src/agent/planner.js | Planners, rankers, safety `gate()`, stage verifier, output formatting |
| Side panel UI | src/panel/panel.js | Single-task UI, Voice (`SpeechRecognition`), contextual prompts, Output |

## Permissions & Limits
- Uses `<all_urls>` + `scripting`, `sidePanel`, `tabs`, `activeTab` so observation and screenshots work across ordinary `http://` and `https://` pages; Chrome still restricts `chrome://` internal pages and the Chrome Web Store.
- Voice dictation uses browser `SpeechRecognition` (which may send audio to a remote speech service); typed input works offline, and unavailable/denied microphone access falls back to typing.
- Login, credentials, OTP, CAPTCHA, and real payments always remain user-controlled.

## Tests
For a fresh checkout:
1. `npm ci`
2. `npx playwright install chromium` (if behind a local root CA, run `NODE_OPTIONS=--use-system-ca npx playwright install chromium`)

Run checks:
- `npm test`: unit tests (Node 20+)
- `npm run e2e`: Playwright Chromium E2E suite (single-task routing, YouTube empty-pax fix, late passenger validation, Train/Shop demos, general web pages, Voice UI, Stop, and 320 px / 480 px layouts)
