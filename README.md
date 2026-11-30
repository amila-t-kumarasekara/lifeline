# Lifeline

**When signal comes back for a moment, your call for help is already ready.**

Lifeline is a cyclone and flood companion for **Web (Chrome), Android and iOS**. It warns people before a storm reaches them, keeps guiding them on the device when the network dies, and makes sure their call for help leaves the moment any signal returns. Coordinators get a live map of who is in danger, who didn't evacuate, and who is asking for rescue.

Built for **#BuildHybridAI 2026** with **Firebase AI Logic hybrid inference**: every AI task runs on-device when a local model is available (Gemini Nano in Chrome and on Android, Apple Foundation Models on iOS) and falls back to the cloud (Gemini) when it isn't. Every AI task also has a deterministic fallback, so nothing safety-critical depends on a model being present.

- [The problem](#the-problem)
- [What Lifeline does](#what-lifeline-does)
- [How Firebase AI Logic is used](#how-firebase-ai-logic-is-used)
- [Quick start (Docker)](#quick-start-docker)
- [Configuration](#configuration)
- [Running each platform](#running-each-platform)
- [Testing](#testing)
- [Troubleshooting](#troubleshooting)
- [Deploying to Firebase](#deploying-to-firebase)
- [Limitations and honesty notes](#limitations-and-honesty-notes)

---

## The problem

When a cyclone hits, three things fail together:

1. **Warnings arrive late or vague.** "Coastal areas should be alert" doesn't tell a family in Kolonnawa *when* they personally need to leave.
2. **The network dies right when people need guidance.** Towers go down; apps that need the cloud go blank.
3. **Calls for help get lost.** Panicked voice notes and texts flood in unstructured, duplicated, and impossible to triage, and many never send at all because there was no signal at the moment someone pressed send.

**Who it's for:** households in cyclone and flood zones (the demo replays a simulated Cyclone Ditwah over Sri Lanka, in English, Sinhala and Tamil), and the coordinators who dispatch rescue.

**Why hybrid AI matters here:** an on-device model works with zero signal, costs nothing per call and keeps a person's plea private. The cloud model covers phones without a local model and does the heavy coordinator work. Lifeline needs both, and Firebase AI Logic lets one code path choose per device and per task.

## What Lifeline does

| Phase | What happens | Where it runs |
|---|---|---|
| **1 · Warn** | Cyclone track → hazard zones → a personal level (SAFE / WATCH / WARNING / DANGER) and a **leave-by time** for your household → a *risk pack* is cached on the phone, plus live alert and push | Cloud (deterministic) |
| **2 · Guide** | The phone checks GPS against the cached zones every 30 s with **no network**. The on-device model explains the risk in plain words (D4) and personalizes *vetted* guidance cards (D5) | Device |
| **3 · Rescue** | Voice or text plea → structured SOS fields (D1) → a 160-character `LL1` packet, sent by internet (queued offline), SMS or a satellite-messenger copy → backend dedupes, scores urgency, clusters, and shows it on the coordinator map | Device → cloud |

**Coordinator dashboard (`/ops`):** live map with zones, cyclone track, SOS and didn't-evacuate layers; a triage queue sorted by urgency; an AI situation report; **Send warning** to everyone or a radius; replay controls; and an on-device vs cloud AI eval page.

## How Firebase AI Logic is used

### Where it is called at runtime

| Platform | File | Hybrid call | On-device model |
|---|---|---|---|
| Web (Chrome) | [`web/src/ai/hybrid.ts`](web/src/ai/hybrid.ts) | `getGenerativeModel(ai, { mode, inCloudParams, onDeviceParams })` from `firebase/ai`; reads `response.inferenceSource` to show "on-device" or "cloud" | Gemini Nano (Chrome built-in AI) |
| Android | [`android/.../ai/HybridAi.kt`](android/app/src/main/java/app/lifeline/ai/HybridAi.kt) | `generativeModel(..., onDeviceConfig = OnDeviceConfig(mode))`, `FirebaseAIOnDevice.checkStatus()` / `download()` | Gemini Nano via AICore |
| iOS | [`ios/Lifeline/AI/HybridAI.swift`](ios/Lifeline/AI/HybridAI.swift) | `LanguageModelSession` over `SystemLanguageModel.default` (device) and `FirebaseAI.geminiLanguageModel(name:)` (cloud), or `GenerativeModel` for images | Apple Foundation Models |
| Backend | [`functions/src/ai.ts`](functions/src/ai.ts) | Google GenAI SDK (C1–C4, server-side only) | n/a |

### Every AI task, and what happens without a model

| ID | Task | Inference mode | Deterministic fallback |
|---|---|---|---|
| D1 | Messy plea → `SosFields` JSON (people, water level, situation, injuries) | `PREFER_ON_DEVICE` | keyword rules + tap-to-answer form |
| D2 | Photo → water level | Web/Android on-device; iOS cloud (no on-device image input) | tap the matching picture |
| D3 | Free-text note → ≤ 40 ASCII chars for the SMS packet | `PREFER_ON_DEVICE` | sanitizer |
| D4 | Risk state → 2-sentence plain explanation | `PREFER_ON_DEVICE` | cloud-localized pack text |
| D5 | Pick and personalize *vetted* guidance cards (output must cite card ids) | `PREFER_ON_DEVICE` | first 4 cards |
| W1 / W2 | Coordinator digest / SMS reply draft | Chrome on-device | field summary / template |
| C1–C4 | Localize warnings to si/ta, extract SMS text, translate, situation report | Cloud Functions | English / rules / template |

Prompts and JSON schemas live once in [`shared/`](shared) and reach all three apps through **Remote Config**, including the inference mode per task, which can be switched live (for example, force `ONLY_IN_CLOUD` for a demo).

**Safety-critical logic is code, not AI.** Zones, levels, leave-by times, urgency scores, dedupe and packet encoding are deterministic. They are implemented in TypeScript, Kotlin and Swift and checked against the same fixture files.

### Other Firebase products

| Product | Used for |
|---|---|
| **App Check** | Required by Firebase AI Logic. reCAPTCHA Enterprise (web), Play Integrity (Android), App Attest (iOS); debug providers in development |
| **Remote Config** | Prompts, schemas, per-task inference modes, feature flags, cloud model name |
| **Firestore** | Risk packs, SOS reports, live alert inbox (`users/{uid}/alerts`), clusters, sitreps; offline persistence queues SOS writes on the device |
| **Authentication** | Anonymous sign-in for citizens; email/password + custom claims for coordinators and the SMS gateway |
| **Cloud Functions** | Replay clock, zones, risk packs, alert delivery, SOS pipeline, SMS parser, sitreps |
| **Cloud Messaging** | Push for closed apps (web push, Android, APNs) |

### Built during the submission period

This repository was started on 2026-11-24, during #BuildHybridAI 2026. Everything here was built for the hackathon.

---

## Repository layout

```
shared/     Types, LL1 packet codec, risk engine, urgency/dedupe, AI contract, prompts, schemas,
            guidance cards (en/si/ta), UI strings, 30-message AI eval set, cross-platform fixtures
functions/  Cloud Functions: replay clock, zones (turf), risk packs, alerts + FCM, impact sweep,
            SOS pipeline, SMS gateway parser, sitreps, roles, sendWarning
web/        React + Vite PWA: citizen app (/me) and coordinator dashboard (/ops, /ops/replay, /ops/warn, /ops/eval)
android/    Kotlin + Jetpack Compose (minSdk 26): onboarding, offline risk, SOS, SMS channels, push, gateway mode
ios/        SwiftUI (Xcode 27, Swift Package Manager): same flows, Foundation Models on device
data/       Simulated Ditwah replay track, shelters, illustrative hazard layers
scripts/    Seed data, Remote Config template, AI eval CLI, emulator end-to-end test
secrets/    (gitignored) service-account key for optional real push from the emulators
```

---

## Quick start (Docker)

The fastest way to run everything locally is the Firebase Emulator Suite in Docker. You need **Docker Desktop**; nothing else is required for the web app and backend.

```bash
git clone https://github.com/amila-t-kumarasekara/lifeline-disaster.git
cd lifeline-disaster
docker compose up --build
```

This starts three services:

| Service | What it does |
|---|---|
| `firebase` | Auth, Firestore and Functions emulators |
| `seed` | One-shot: loads shelters, hazard layers, Remote Config defaults and demo accounts, then exits |
| `web` | Vite dev server for the web app |

Then open:

| URL | What |
|---|---|
| http://localhost:5173 | Landing page |
| http://localhost:5173/me | Citizen app |
| http://localhost:5173/ops | Coordinator dashboard (sign in: `judge@lifeline.demo` / `lifeline-judge-2026`) |
| http://localhost:4000 | Emulator UI (inspect Firestore, Auth, function logs) |

These demo accounts exist only in your local emulator. Change them with `COORD_EMAIL` / `COORD_PASSWORD` in `.env`.

**Start the cyclone:** in `/ops` go to **Replay → Start replay**, then **Jump** forward (for example to landfall). Users in the storm's path, such as the Kolonnawa demo location, move to DANGER within seconds.

> Emulator data is not persisted. After `docker compose down` or recreating the `firebase` container, re-seed with `docker compose run --rm seed` and start the replay again.

---

## Configuration

Everything works with **no configuration**: the apps use placeholder Firebase settings against the local emulators, and the backend uses its deterministic fallbacks instead of Gemini. Add the pieces below to switch on more.

### Environment files

| File | Copy from | Read by |
|---|---|---|
| `.env` (repo root) | `.env.example` | Docker Compose (variable substitution) and the `firebase` container |
| `web/.env` | `web/.env.example` | The web app (Vite `VITE_*` variables) |
| `functions/.env.local` | (create) | Firebase CLI params when running the emulators without Docker |
| `android/local.properties` | (Android Studio creates it) | Per-developer Android overrides (`lifeline.*`) |

All of these are gitignored. Never commit keys.

### 1. Cloud AI on the backend (situation reports, si/ta translation)

In the root `.env`:

```bash
GEMINI_API_KEY=your-key-from-aistudio.google.com
CLOUD_MODEL=gemini-3.5-flash-lite     # per-message tasks (C1–C3)
SITREP_MODEL=gemini-3.5-flash         # situation report (C4)
```

Then run `docker compose up -d firebase`. Without a key, sitreps use a template and warnings go out in English only.

> The Gemini free tier allows about **15 requests per minute per model**. Bursts above that (for example the end-to-end test's 61 scripted SOS) fall back to the rules path, which is expected.

### 2. A real Firebase project (cloud fallback in the apps, App Check, push)

Firebase AI Logic has **no emulator**, so the apps' cloud fallback always calls a real Firebase project. Data still stays in the local emulators.

1. Create a Firebase project and enable **Firebase AI Logic** (Gemini Developer API), **App Check** and **Cloud Messaging**.
2. Register the apps and download their config:

   | Platform | Register as | Put the file at |
   |---|---|---|
   | Web | Web app | Values into `web/.env` (`VITE_FB_*`), plus a Web Push certificate as `VITE_FB_VAPID_KEY` |
   | Android | package `app.lifeline` | `android/app/google-services.json` |
   | iOS | bundle ID `app.lifeline.ios` | `ios/Lifeline/GoogleService-Info.plist` |

3. **Register App Check debug tokens** (App Check → Apps → Manage debug tokens). Each app prints its token on first run:
   - Web: the browser console (`Firebase App Check debug token: …`), or set your own as `VITE_APPCHECK_DEBUG_TOKEN`
   - Android: logcat, tag `DebugAppCheckProvider`
   - iOS: the Xcode console

   An unregistered token makes every App Check exchange fail, and on Android that only happens after about 80 seconds, delaying startup.

4. Point the local stack at the same project, so its push tokens and data namespace match. In the root `.env`:

   ```bash
   LIFELINE_PROJECT=your-project-id
   ```

   On Android add `lifeline.projectId=your-project-id` to `android/local.properties`.

Debug builds keep using the local emulators even with the real config files present. The files then only supply identity for AI Logic, App Check and push. To hit the real backend from a debug build, set `USE_EMULATORS=0` (iOS scheme environment) or `lifeline.useEmulators=false` (Android).

### 3. Real push notifications from the local emulators (optional)

FCM has no emulator, so by default only the live in-app channel delivers warnings locally. To also send real pushes:

1. Firebase console → Project settings → Service accounts → **Generate new private key**. Save it as `secrets/fcm-service-account.json` (gitignored; mounted read-only into the container).
2. In the root `.env`:

   ```bash
   LIFELINE_PROJECT=your-project-id
   FCM_IN_EMULATOR=true
   GOOGLE_APPLICATION_CREDENTIALS=/app/secrets/fcm-service-account.json
   ```

3. `docker compose up -d --force-recreate firebase`, then `docker compose run --rm seed`.
4. **iOS only:** upload an APNs key (.p8) under Project settings → Cloud Messaging. This needs a paid Apple Developer account. Without it, iOS still gets every warning through the live channel while the app is open.

With `FCM_IN_EMULATOR=true`, every warning you send locally goes to every real device that registered a token. Use test devices only.

### All settings

| Variable | Where | Default | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | root `.env` | (none) | Enables cloud AI on the backend |
| `CLOUD_MODEL` / `SITREP_MODEL` | root `.env` | `gemini-3.5-flash-lite` / `gemini-3.5-flash` | Backend models |
| `VERTEX_LOCATION` | root `.env` | `global` | Vertex AI region (deployed backend without an API key) |
| `SOS_RATE_LIMIT_PER_10MIN` | root `.env` | `5` | Per-user SOS rate limit |
| `LIFELINE_PROJECT` | root `.env` | `lifeline-hybrid` | Project ID the emulators run as |
| `FCM_IN_EMULATOR` | root `.env` | `false` | Send real FCM pushes from the emulators |
| `GOOGLE_APPLICATION_CREDENTIALS` | root `.env` | (none) | Service-account key path inside the container |
| `COORD_EMAIL` / `COORD_PASSWORD` | root `.env` | `judge@lifeline.demo` / `lifeline-judge-2026` | Seeded coordinator |
| `GATEWAY_EMAIL` / `GATEWAY_PASSWORD` | root `.env` | `gateway@lifeline.demo` / … | Seeded SMS-gateway account |
| `COORD_SMS_NUMBER` | root `.env` | `+94770000000` | Number the SOS SMS channel sends to |
| `VITE_FB_*` | `web/.env` | placeholders | Web Firebase config |
| `VITE_FB_VAPID_KEY` | `web/.env` | (none) | Web push |
| `VITE_RECAPTCHA_ENTERPRISE_KEY` | `web/.env` | (none) | App Check for the deployed web app |
| `VITE_APPCHECK_DEBUG_TOKEN` | `web/.env` | (none) | Fixed App Check debug token for development |
| `lifeline.useEmulators` | `android/gradle.properties` | `true` | Android uses the local emulators |
| `lifeline.emulatorHost` | `android/local.properties` | `10.0.2.2` | Emulator host for Android (see below) |
| `lifeline.projectId` | `android/local.properties` | `lifeline-hybrid` | Must match `LIFELINE_PROJECT` |
| `LIFELINE_EMULATOR_HOST` | `ios/Lifeline/Info.plist` | (Mac's LAN IP) | Emulator host for a **physical** iPhone |

---

## Running each platform

Start the backend first (`docker compose up`).

### Web

Already running at http://localhost:5173 with Docker. Without Docker:

```bash
npm install
npm run build -w functions
npx firebase-tools emulators:start --only auth,firestore,functions   # terminal 1
npm run seed:emu -w scripts                                         # terminal 2
VITE_USE_EMULATORS=true npm run dev -w web                          # http://localhost:5173
```

Requirements without Docker: Node 22+, JDK 17+ (for the Firebase CLI).

**On-device AI in Chrome:** use a desktop Chrome with built-in AI (Gemini Nano) available; `chrome://on-device-internals` shows the model status. Without it, the web app uses the cloud model, and without that, the rules and tap form.

### Android

Requirements: Android Studio (or the SDK command-line tools), JDK 21, an emulator image **with Google Play** (needed for push).

```bash
cd android
./gradlew installDebug      # build and install on the running emulator or device
```

- **Android emulator:** reaches your Mac at `10.0.2.2` (the default). Don't override `lifeline.emulatorHost` in `local.properties` for the emulator.
- **Physical phone:** set `lifeline.emulatorHost=<your computer's LAN IP>` in `android/local.properties`, on the same Wi-Fi. LAN IPs change when you switch networks, so update this if the app stops syncing.
- **On-device AI:** Gemini Nano runs on supported devices through AICore. The emulator has no on-device model, so it uses the cloud fallback.
- In onboarding, choose **Demo location → Kolonnawa** to land in the storm's path.

### iOS

Requirements: Xcode 27, iOS 26+ simulator or device. Apple Foundation Models need an Apple Intelligence-capable device.

```bash
open ios/Lifeline.xcodeproj    # then Run (⌘R) on an iPhone simulator
```

- **Simulator:** always connects to `127.0.0.1`, which is your Mac. No setup needed.
- **Physical iPhone:** set `LIFELINE_EMULATOR_HOST` in `ios/Lifeline/Info.plist` to your Mac's LAN IP (same Wi-Fi).
- Swift packages resolve on the first build, which takes a few minutes.

---

## Testing

### Automated

```bash
npm test                                   # shared (packet codec, risk, urgency, dedupe, AI contract) + functions
npm run e2e -w scripts                     # full backend pipeline against the running emulators
cd android && ./gradlew testDebugUnitTest  # Android unit tests (same fixtures as TypeScript)
xcodebuild test -project ios/Lifeline.xcodeproj -scheme Lifeline \
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro' CODE_SIGNING_ALLOWED=NO
```

`npm run e2e` drives the whole backend: coordinator sign-in → replay → zones → risk pack for a citizen → scripted SOS and SMS → dedupe → urgency → didn't-evacuate layer → clusters → sitrep. It prints a ✔ per check and ends with `All checks passed`.

### Manual walkthrough (about 10 minutes)

**1. Warn**
1. `/ops` → sign in → **Replay → Start replay** → **Jump** forward to landfall.
2. Open `/me` (or a phone app), finish onboarding, choose **Kolonnawa**. Expect **DANGER**, **Leave now** (or a leave-by countdown), the nearest shelter with distance and direction, and numbered guidance.
3. Choose **Jaffna (outside the path)** instead. Expect **SAFE**.

**2. Live warnings**
1. `/ops/warn` → choose a level and **Kolonnawa · 5 km** → **Send warning**. The page reports how many users it reached.
2. Open apps show the banner within about a second. With real push configured, a closed Android app gets a system notification (exactly one, even if the app is still in memory).

**3. SOS online**
1. On `/me`, tap **SOS** → type for example "water at chest level, 3 people on the roof, grandmother cannot walk" → **Continue**.
2. The badge shows whether D1 ran **on-device** or in the **cloud**. Check the fields, then **Send for help**.
3. Expect **Internet: ✓ Delivered**. On `/ops` the report appears in the triage queue with an urgency score.

**4. SOS offline, then online**
1. Go offline: Chrome DevTools → Network → **Offline**; Android airplane mode (`adb shell cmd connectivity airplane-mode enable`); or, for any client, `docker compose pause firebase`.
2. Send an SOS. Expect **Queued: will send when signal returns**, with SMS, satellite copy and family message ready.
3. Go back online (`docker compose unpause firebase`). Within seconds: **✓ Delivered**, and the report is on the dashboard.
4. While offline, the risk card and guidance keep working from the cached pack.

**5. Coordinator tools**
- **Generate now** on the dashboard writes a fresh situation report: Gemini with a key, a template without.
- `/ops/eval` (web), or **Settings → Run eval** on Android and iOS, runs the 30-message D1 eval on-device vs cloud.

### Results (2026-11-30)

| What | Result |
|---|---|
| `shared` unit tests | 19/19 pass |
| `functions` unit tests | 8/8 pass |
| Emulator end-to-end (`npm run e2e`) | 20/20 checks pass |
| Web (Chrome): risk view, live warning, SOS online, SOS offline → online, dashboard, sitrep | verified; Gemini Nano extracted D1 on-device |
| iOS simulator: DANGER at Kolonnawa, live warning banner, recovery after an emulator reset | verified |
| Android emulator: DANGER at Kolonnawa, live warning, SOS in airplane mode → delivered | verified |
| Real FCM push to Android (app backgrounded, and process killed) | verified, one notification each |
| Android unit tests (same packet/risk fixtures as TypeScript) | 3/3 pass |

Not verified yet: iOS push (needs a paid Apple account for APNs), web push end to end, App Check enforcement in production, the Android SMS gateway with real SMS, and SOS on iOS (not automated).

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `/citizen` is a blank page | The citizen app is at **`/me`**. |
| A phone shows **SAFE** where the web shows DANGER | The phone isn't reaching the emulators, so it has no risk pack. Check the emulator host: Android emulator `10.0.2.2`; physical devices need your *current* LAN IP. No user for that platform in the Emulator UI (Firestore → `users`) confirms it. |
| Everything is SAFE right after a restart | Emulator data was wiped. Run `docker compose run --rm seed`, then start the replay again. |
| Android takes about 80 s before anything loads | An unregistered App Check debug token. Register the token from logcat in the Firebase console, or remove `google-services.json` for emulator-only use. |
| Android: "Could not reach Cloud Firestore backend" | Usually the first 10 s on a slow emulator. If it persists while the system shows "isn't responding" dialogs, cold-boot the emulator. |
| SOS stuck on "Understanding…" for about 20 s | First on-device run in Chrome is slow. Use **quick form** to skip AI. |
| Functions emulator loads no functions | Run with `--non-interactive` and make sure `functions/.env.local` defines the params (Docker does this for you). |
| Web changes don't appear in Docker | The source is baked into the image: `docker compose up -d --build --no-deps web`. |
| Backend AI calls fail with 429 | Gemini free-tier rate limit. The rules fallback takes over; wait a minute. |

---

## Deploying to Firebase

```bash
firebase use <project-id>
firebase functions:secrets:set GEMINI_API_KEY   # or rely on Vertex AI via the service account
npm run rc -w scripts                           # build remoteconfig.template.json from shared/
npm run build && firebase deploy
GOOGLE_APPLICATION_CREDENTIALS=sa.json GCLOUD_PROJECT=<project-id> npm run seed -w scripts
```

Then:
- Fill `web/.env` with the project's web config, a reCAPTCHA Enterprise key (App Check) and the VAPID key, and rebuild.
- Enable App Check enforcement for AI Logic, Firestore and Functions.
- Add a TTL policy on `locations.expiresAt`, so shared locations are deleted after the event.

---

## Limitations and honesty notes

- The replay track is **simulated, based on Cyclone Ditwah** (Nov 2025). It is not the official best track. Hazard layers and shelter capacities are **illustrative**.
- Sinhala and Tamil guidance and UI text are drafts and **need native-speaker review** before real use. On-device extraction is English-only by default (Remote Config `ondevice_langs`); si/ta rely on cloud-localized packs, bundled strings and the tap form.
- **Lifeline supports official warnings and emergency services; it does not replace them.** No medical diagnosis; guidance comes only from vetted cards.
- **Privacy:** location is opt-in, shared with responders only inside danger zones, coarse (geohash-6, about 1 km) for pack targeting, and deleted by TTL after the event.
- On-device D1 extraction in Chrome took about 20 s on first use in testing.
- **iOS hybrid API:** the Firebase Apple SDK exposes Gemini as a Foundation Models `LanguageModel` (`geminiLanguageModel`), so the app orders the on-device and cloud sessions itself, following the Remote Config mode.
- **Urgency** adds +10 for `trapped` and `landslide` situations on top of the base formula.

Full design notes: [`lifeline-plan.md`](lifeline-plan.md).

## License

Apache-2.0. See [LICENSE](LICENSE).
