# Lifeline

**When signal comes back for a moment, your call for help is already ready.**

Lifeline warns people before a cyclone reaches them, keeps guiding them on the device when the network dies, and makes sure their call for help is ready the moment any signal comes back. Coordinators get a live map of who is in danger, who didn't evacuate, and who is asking for rescue.

#BuildHybridAI 2026 entry — **Web · Android · iOS** on Firebase + Firestore + **Firebase AI Logic hybrid inference**. Full design: [`lifeline-plan.md`](lifeline-plan.md).

| Phase | What happens | Where it runs |
|---|---|---|
| 1 · Warn | Cyclone track → zones → personal level + **leave-by time** → push + risk pack cached on the phone | Cloud (deterministic) |
| 2 · Guide | GPS vs cached zones every 30 s, no network; on-device model explains risk (D4) and personalizes *vetted* cards (D5) | Device |
| 3 · Rescue | Voice/text → structured SOS (D1) → 160-char LL1 packet → Firestore queue / SMS / satellite copy → dedupe, urgency, map | Device → cloud |

## Where Firebase AI Logic is called (runtime)

| Platform | File | On-device model |
|---|---|---|
| Web (Chrome) | [`web/src/ai/hybrid.ts`](web/src/ai/hybrid.ts) — `getGenerativeModel(ai, { mode, inCloudParams, onDeviceParams })`, reads `response.inferenceSource` | Gemini Nano (Chrome built-in) |
| Android | [`android/app/src/main/java/app/lifeline/ai/HybridAi.kt`](android/app/src/main/java/app/lifeline/ai/HybridAi.kt) — `generativeModel(..., onDeviceConfig = OnDeviceConfig(mode))`, `FirebaseAIOnDevice.checkStatus()/download()` | Gemini Nano via AICore |
| iOS | [`ios/Lifeline/AI/HybridAI.swift`](ios/Lifeline/AI/HybridAI.swift) — `LanguageModelSession` over `SystemLanguageModel.default` (device) and `FirebaseAI.geminiLanguageModel(name:)` (cloud, iOS 27) / `GenerativeModel` (images, older iOS) | Apple Foundation Models |
| Backend | [`functions/src/ai.ts`](functions/src/ai.ts) — Google GenAI SDK (C1–C4) | — |

### Every AI task

| ID | Task | Mode | Fallback |
|---|---|---|---|
| D1 | Messy plea → `SosFields` JSON | `PREFER_ON_DEVICE` | keyword rules + tap form |
| D2 | Photo → water level | Web/Android on-device; iOS cloud (no on-device images) | tap pictures |
| D3 | Note → ≤ 40 ASCII for the SMS packet | `PREFER_ON_DEVICE` | sanitizer |
| D4 | Risk state → 2-sentence explanation | `PREFER_ON_DEVICE` | cloud-localized pack text |
| D5 | Pick + personalize vetted guidance cards (output must cite card ids) | `PREFER_ON_DEVICE` | first 4 cards |
| W1 / W2 | Coordinator digest / SMS reply draft | Chrome on-device | field summary / template |
| C1–C4 | Localize warnings si/ta, extract SMS text, translate, sitrep | Cloud Functions | English / rules / template |

Prompts and JSON schemas live once in [`shared/`](shared) and are served to all platforms through Remote Config (`npm run rc -w scripts` → `remoteconfig.template.json`), including per-task inference modes that can be switched live. **Safety-critical logic is code, not AI:** zones, levels, leave-by, urgency score, dedupe and packet encoding are deterministic and share fixture files across TypeScript, Kotlin and Swift.

## Repo

```
shared/     types, packet codec (LL1), risk engine, urgency/dedupe, AI contract, prompts, schemas,
            guidance cards (en/si/ta), UI strings, 30-message eval set, cross-platform fixtures
functions/  Cloud Functions: replay clock, zones (turf), risk packs + FCM, impact sweep, SOS pipeline,
            SMS gateway parser, sitreps, roles
web/        React + Vite PWA: citizen app (/me), coordinator dashboard (/ops), replay (/ops/replay), eval (/ops/eval)
android/    Kotlin + Compose (minSdk 26): onboarding, offline risk, SOS, SMS channels, WorkManager, gateway mode
ios/        SwiftUI (Xcode 27, SPM): same flows, Foundation Models on device
data/       simulated Ditwah replay track, shelters, illustrative hazard layers
scripts/    seed, Remote Config template, AI eval CLI, emulator end-to-end test
```

## Run it locally (Emulator Suite)

Requirements: Node 22+, JDK 21 (Firebase CLI), Android SDK (API 37.1 platform), Xcode 27.

```bash
npm install
npm run build -w functions
npx firebase-tools emulators:start --only auth,firestore,functions   # terminal 1
npm run seed:emu -w scripts                                         # shelters, hazard layers, demo accounts
npm run e2e -w scripts                                              # optional: full pipeline smoke test
VITE_USE_EMULATORS=true npm run dev -w web                          # http://localhost:5173
```

Demo accounts are created by [`scripts/seed.ts`](scripts/seed.ts) (coordinator + SMS gateway; override with `COORD_EMAIL` / `COORD_PASSWORD`).
Without credentials the backend skips cloud AI and uses its deterministic fallbacks; set `GEMINI_API_KEY` to enable C1–C4 in the emulator.

- **Android:** `cd android && ./gradlew testDebugUnitTest assembleDebug`. Without `app/google-services.json` the app targets the emulator (`lifeline.useEmulators=true` in `gradle.properties`, host `10.0.2.2`).
- **iOS:** open `ios/Lifeline.xcodeproj`. Without `GoogleService-Info.plist` the app targets the local emulator. Tests: `xcodebuild test -project ios/Lifeline.xcodeproj -scheme Lifeline -destination 'platform=iOS Simulator,name=iPhone 16 Pro' CODE_SIGNING_ALLOWED=NO`.

### Demo script
1. `/ops` → sign in → **Replay → Start replay** (×60) → **Jump to: Landfall −2h**.
2. Open `/me` (or a phone), pick **Kolonnawa** as the demo location → DANGER + leave-by countdown + shelter arrow.
3. Tap *I'm staying*; jump to **Colombo flood** → orange "didn't evacuate" marker.
4. Go offline (DevTools / airplane mode), send an SOS → "Queued"; go online → "Delivered", appears on the dashboard with urgency + digest.
5. `/ops/warn` → **Send warning** (level, area radius or everyone, message). Open `/me` / phones show it within a second as an in-app banner + system notification; risk escalations from the replay arrive the same way.

**How warnings reach users:** each one is written to `users/{uid}/alerts`. Every client holds a live Firestore listener on it (a persistent streaming connection), so open apps alert immediately and offline apps catch up on reconnect. Closed apps get FCM push (web push / Android / APNs). FCM has no emulator, so locally only the live channel runs (set `FCM_IN_EMULATOR=true` with real credentials to also push).

## Deploy

```bash
firebase use <project-id>
firebase functions:secrets:set GEMINI_API_KEY   # or rely on Vertex AI via the service account
npm run rc -w scripts && npm run build && firebase deploy
GOOGLE_APPLICATION_CREDENTIALS=sa.json GCLOUD_PROJECT=<project-id> npm run seed -w scripts
```
Web env: copy `web/.env.example` → `web/.env` (Firebase config, reCAPTCHA Enterprise key for App Check, VAPID key). Enable App Check (reCAPTCHA Enterprise / Play Integrity / App Attest; debug tokens in dev) and a TTL policy on `locations.expiresAt`.

## Testing status

| What | Result |
|---|---|
| `shared` (packet vectors + 2,000-case fuzz, risk fixtures, urgency, dedupe, AI contract) | 19/19 pass |
| `functions` (zone construction on the replay track, demo data) | 8/8 pass |
| Emulator end-to-end (`scripts/e2e-emulator.ts`): zones → risk pack → scripted SOS + SMS → dedupe → urgency → didn't-evacuate → clusters → sitrep | all checks pass |
| Android unit tests (same packet/risk fixture files) + debug APK | 3/3 pass, builds |
| iOS unit tests (same fixtures) on simulator | 2/2 pass, builds |
| Web in Chrome against emulators: dashboard, map, detail drawer, onboarding, risk card, SOS → delivered | verified; Chrome Gemini Nano answered D1 on-device |

Not yet verified: real FCM/APNs delivery, App Check enforcement in production, the Android gateway receiving real SMS, and the AI eval table (run `/ops/eval`, Android/iOS *Settings → Run eval*, and `GEMINI_API_KEY=… npm run eval -w scripts`, then paste the numbers here).

## Honesty notes
- The replay track is **simulated, based on Cyclone Ditwah** (Nov 2025) — not the official best track. Hazard layers and shelter capacities are **illustrative**.
- Sinhala and Tamil guidance/UI text are drafts and **need native-speaker review** before real use. On-device extraction is English-only by default (`ondevice_langs`); si/ta rely on cloud-localized packs, bundled strings and the tap form.
- Lifeline supports official warnings and emergency services; it does not replace them. No medical diagnosis; guidance only from vetted cards.
- Location is opt-in, shared only inside danger zones, coarse (geohash-6) for pack targeting, and deleted by TTL after the event.

## Deviations from the plan
- **iOS hybrid API:** Firebase Apple SDK 13.2 exposes Gemini as a Foundation Models `LanguageModel` (`geminiLanguageModel`) rather than a `HybridModel` type, so Lifeline orders on-device/cloud sessions itself per Remote Config mode.
- **Android** compiles against API 37.1 (required by the current Compose BOM); minSdk stays 26.
- **Urgency** adds +10 for `trapped`/`landslide` situations on top of the plan's formula.

## License
Apache-2.0 — see [LICENSE](LICENSE).
