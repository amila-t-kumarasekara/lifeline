# Lifeline: Build Plan
### #BuildHybridAI 2026 Hackathon entry: Web · Android · iOS on Firebase + Firestore + Firebase AI Logic

> **Working name:** Lifeline (rename freely)
> **One-liner:** Lifeline warns people before a cyclone reaches them, keeps guiding them on the device when the network dies, and makes sure their call for help is ready the moment any signal comes back. Coordinators get a live map of who is in danger, who didn't evacuate, and who is asking for rescue.
> **Tagline:** *When signal comes back for a moment, your call for help is already ready.*
> **Deadline:** Nov 30, 2026, 2:00 PM PST = **Dec 1, 2026, 03:30 AM Sri Lanka time**. Target submit: **Mon Nov 30, 22:00 SLT**.

---

## Contents
1. Problem and evidence
2. Product overview: the three phases
3. How it maps to the judging criteria
4. Platform constraints (verified from Firebase docs)
5. System architecture
6. Firestore data model
7. Security rules
8. Cloud Functions (backend)
9. The risk engine (deterministic, not AI)
10. AI design: every model call, where it runs, and why
11. The rescue packet (SMS format)
12. Language strategy
13. Client: Web (coordinator dashboard + citizen PWA)
14. Client: Android
15. Client: iOS
16. Shared contracts and repo structure
17. Remote Config keys
18. UX design and screens
19. Testing and evaluation
20. Safety, privacy, ethics
21. Day-by-day schedule
22. Cut list (if time runs out)
23. Demo video script (3:00)
24. Submission checklist
25. Day-0 risk spikes
26. Sources

---

## 1. Problem and evidence

Three disasters on three continents show the same failure.

| Disaster | What broke | Source |
|---|---|---|
| Cyclone Ditwah, Sri Lanka (landfall 28 Nov 2025) | Nearly 1M+ people affected, 400+ dead or missing. Mobile towers went down, so officials couldn't tell where help was needed. Tamil was almost entirely missing from alerts. | UN News, Sri Lanka Brief, Univ. of Colombo paper |
| Hurricane Helene, USA (Sep 2024) | 74.31% of cell sites in the North Carolina disaster area were out. A mayor said the loss "crippled" his community's response. | Benton Institute / FCC DIRS |
| Türkiye–Syria earthquake (Feb 2023) | Hundreds of thousands of help messages flooded social media. Volunteers had to build Afetharita.com by hand to map addresses. | Euronews |
| Hurricane Harvey, USA (2017) | People didn't include key information in rescue requests, and the requests were lost in the noise. | arXiv 2111.07187 |

Scale: 350–500 medium-to-large disasters a year, projected to reach about 560 a year (1.5 per day) by 2030 (UNDRR GAR2022).

**The three gaps Lifeline closes**
1. **Before:** generic warnings don't tell *this* household, in *this* place, *when* to leave.
2. **During:** when networks fail, people can't write a usable rescue request, and when a brief signal appears they waste it.
3. **After:** responders get a flood of unstructured, duplicate, multilingual messages, and have no idea who stayed behind in the danger zone.

---

## 2. Product overview: the three phases

```
 PHASE 1: WARN                PHASE 2: GUIDE (offline)       PHASE 3: RESCUE
 cloud-led                    device-led                      both
 ────────────────────────     ─────────────────────────────   ──────────────────────────────
 Cyclone track + hazard  →    Phone has cached "risk pack"  → Panicked voice/text → structured
 layers → personal risk       → keeps checking GPS against     SOS → compact packet → sent the
 level + "leave by" time      danger zones with no network     instant SMS/data appears
 → push + risk pack           → plain-language guidance       → cloud dedupes, ranks, maps
 downloaded to phone          → points to nearest shelter     → coordinator dashboard
                                                               + "didn't evacuate" layer
```

### Users
| User | Device | Main jobs |
|---|---|---|
| Resident (citizen) | Android / iOS phone; laptop via Chrome PWA | Get personal warnings, know when to leave, get offline guidance, send SOS |
| Coordinator / volunteer | Chrome on laptop (dashboard) | See danger map, triage SOS queue, see who didn't evacuate, read situation reports |
| SMS gateway operator (demo role) | Android phone in "gateway mode" | Receive SMS packets and push them into Firestore |

---

## 3. How it maps to the judging criteria

| Criterion | How Lifeline earns it |
|---|---|
| **Technological implementation** | Same AI contract (prompts + JSON schemas) runs through Firebase AI Logic hybrid inference on all three platforms. Each call uses the inference mode chosen for its reason (privacy, offline, cost, capability). The UI shows which model answered. Deterministic code handles everything safety-critical (risk geometry, packet encoding). |
| **Design** | One end-to-end story: warning → offline guidance → SOS → rescue map → situation report. Citizen apps and coordinator dashboard both feel finished. |
| **Potential impact** | Evidence from four disasters on three continents. Sri Lanka (Ditwah) is the concrete case study, but nothing is Sri Lanka–specific. |
| **Quality of idea** | Flips the usual hybrid pattern: **the device is the main path and the cloud is the bonus.** The cloud prepares the phone *before* the network dies (risk packs, localized guidance), so the phone can keep working alone. |

---

## 4. Platform constraints (verified from Firebase docs, Nov 2026)

These constraints shape the whole design. **Re-check them on Day 0**, since hybrid inference is experimental and can change.

| | Web (Chrome) | Android | iOS |
|---|---|---|---|
| On-device model | Gemini Nano (Chrome built-in) | Gemini Nano via ML Kit / AICore | Apple Foundation Models |
| SDK | `firebase` JS ≥ 12.5.0, `firebase/ai` | `firebase-ai:18.2.0` + `firebase-ai-ondevice:16.0.0-beta08`, minSdk 26 | Firebase Apple SDK ≥ 12.13.0, **SPM only**, products `FirebaseAILogic`, `FirebaseAppCheck` |
| Hybrid API | `getGenerativeModel(ai, { mode: InferenceMode.PREFER_ON_DEVICE })` | `generativeModel(modelName, onDeviceConfig = OnDeviceConfig(mode = InferenceMode.PREFER_ON_DEVICE))` with `@OptIn(PublicPreviewAPI::class)` | `HybridModel(primary: SystemLanguageModel.default, secondary: cloudModel)` + `generativeModelSession` |
| Modes | `PREFER_ON_DEVICE`, `ONLY_ON_DEVICE`, `PREFER_IN_CLOUD`, `ONLY_IN_CLOUD` | same four | order of `primary` / `secondary` |
| Model download | `model.initializeDeviceModel(progressCb)` after a user gesture | `FirebaseAIOnDevice.checkStatus()` / `.download()`; not automatic | OS-managed; app can only check availability |
| On-device input | Text; text + image (JPEG/PNG) | Text; text + **one Bitmap** | **Text only** |
| Audio on-device | ❌ | ❌ | ❌ |
| Structured output (JSON/enum) | ✅ | ✅ | ✅ (docs "coming soon") |
| Multi-turn chat on-device | ❌ | ❌ (no fallback, use cloud) | session keeps history; use a new session per request |
| Tools / grounding on-device | ❌ | ❌ | custom function calling ✅, built-in tools ❌ |
| Request size | image path max 9216 tokens | ≤ 4000 tokens total; keep output ≤ 256 tokens | ≤ 4096 tokens |
| Background | n/a | **foreground only** | **foreground only** |
| Languages validated | not listed | **English and Korean only** | not listed |
| Other | Chrome 139+; enable `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input` for images | AICore per-app quota → `ErrorCode.BUSY`, retry with backoff | Apple Intelligence must be enabled |

**Design consequences**
- **Speech-to-text uses the platform's own on-device recognizer**, then text goes to the model (no model audio input).
- **Every prompt is single-turn** with a full context block. No chat on-device.
- **All on-device outputs are short JSON** (≤ 256 tokens).
- **Images:** on-device on Web and Android; on iOS, images go to the cloud when online, or are skipped offline.
- **Nothing safety-critical depends on background AI.** Background work (queued sending, location checks) is plain code.
- **Sinhala/Tamil can't be assumed on-device** → see §12.

---

## 5. System architecture

```mermaid
flowchart LR
  subgraph Clients
    A[Android app<br/>Kotlin + Compose]
    I[iOS app<br/>SwiftUI]
    W[Web: Chrome<br/>Dashboard + Citizen PWA]
    G[Android Gateway mode<br/>SMS → Firestore]
  end

  subgraph Device AI
    N1[Gemini Nano<br/>Android]
    N2[Apple Foundation Models<br/>iOS]
    N3[Gemini Nano<br/>Chrome]
  end

  subgraph Firebase
    AL[Firebase AI Logic<br/>hybrid SDK + cloud Gemini]
    FS[(Firestore<br/>offline persistence)]
    CF[Cloud Functions<br/>risk engine, ingest, sitreps]
    FCM[Cloud Messaging]
    RC[Remote Config<br/>prompts, thresholds, flags]
    AU[Auth<br/>anonymous + upgrade]
    AC[App Check]
    HO[Hosting]
  end

  A <--> N1
  I <--> N2
  W <--> N3
  A & I & W --> AL
  A & I & W <--> FS
  G --> FS
  FS --> CF
  CF --> AL
  CF --> FCM --> A & I & W
  RC --> A & I & W & CF
  AU --> A & I & W
  AC --> AL & FS & CF
  HO --> W
```

### Firebase products used
| Product | Role |
|---|---|
| **Firebase AI Logic** (required) | Every model call, hybrid on clients; cloud-only from Functions |
| **App Check** (required) | Protects AI Logic, Firestore, Functions. Debug provider in dev |
| **Firestore** | All state; offline persistence on every client queues writes until signal returns |
| **Cloud Functions** (2nd gen, TypeScript) | Risk engine, report ingest, dedupe, SMS parsing, situation reports, FCM fan-out, replay controller |
| **Authentication** | Anonymous sign-in on first launch (zero friction in an emergency); coordinators use email/password with a custom claim |
| **Cloud Messaging (FCM)** | Risk-level push warnings |
| **Remote Config** | Prompts, JSON schemas version, model names, inference modes, risk thresholds, feature flags |
| **Hosting** | Web dashboard + citizen PWA; hosted URL for judges |

> **Note:** the backend AI calls in Cloud Functions use Gemini through the server-side Firebase/Google GenAI path. Firebase AI Logic is the client SDK and is the one that must be "imported and actually called at runtime." All three clients call it.

---

## 6. Firestore data model

Firestore can't store nested arrays, so polygons are stored as **GeoJSON strings** (small) or arrays of `GeoPoint` (simple rings).

```
events/{eventId}
  name: "Cyclone Ditwah (replay)"
  type: "cyclone"
  status: "watch" | "active" | "impact" | "closed"
  mode: "live" | "replay"
  replay: { startedAt, speed, currentT }         // simulated clock for the demo
  damagingRadiusKm: number
  updatedAt

events/{eventId}/track/{pointId}                 // forecast + observed track
  t: Timestamp, lat, lng, windKt, radiusKm, kind: "observed" | "forecast"

events/{eventId}/zones/{zoneId}                  // computed by risk engine
  level: "WATCH" | "WARNING" | "DANGER"
  hazard: "wind" | "flood" | "landslide"
  geojson: string                                 // Polygon
  bbox: [minLng, minLat, maxLng, maxLat]
  impactAt: Timestamp                             // first expected impact
  version: number

hazardLayers/{layerId}                           // static, pre-loaded
  kind: "flood" | "landslide" | "coastal"
  geojson: string, bbox, source

shelters/{shelterId}
  name, nameSi, nameTa, location: GeoPoint, geohash, capacity, status

users/{uid}
  lang: "en" | "si" | "ta"
  household: { people, children, elderly, mobilityImpaired, pets }
  consent: { shareLocationInDanger: bool, sharedAt }
  fcmTokens: string[]
  platform: "android" | "ios" | "web"

users/{uid}/riskPack/current                     // what the phone caches
  eventId, version, generatedAt
  level, eta, leaveBy, reasons: string[]
  zones: [{ zoneId, level, geojson, impactAt }]   // only zones near user (≤ 50 km)
  shelters: [{ id, name, lat, lng }]               // nearest 5
  guidance: { en: [...], si: [...], ta: [...] }    // cloud pre-generated, vetted cards
  messages: { en, si, ta }                         // cloud pre-localized warning text

locations/{uid}                                   // ONLY written when consent + inside a zone
  eventId, point: GeoPoint, geohash, accuracyM
  level, intent: "staying" | "evacuating" | "at_shelter" | "unknown"
  updatedAt                                        // TTL field: expiresAt

reports/{reportId}                                // SOS
  eventId, uid?, source: "app" | "sms" | "manual"
  raw: { text?, packet?, lang?, imageRef? }
  fields: { people, children, elderly, mobility, injured,
            waterLevel, situation, note }
  point: GeoPoint, geohash, accuracyM
  deviceCreatedAt, receivedAt
  ai: { extractedBy: "on_device" | "cloud" | "rules", model, latencyMs }
  urgency: number (0–100), urgencyReasons: string[]
  translation: { en?, si?, ta? }
  status: "new" | "triaged" | "assigned" | "resolved" | "duplicate"
  clusterId?, duplicateOf?
  assignedTo?

atRisk/{eventId}_{uid}                            // "didn't evacuate"
  eventId, uid, lastPoint: GeoPoint, geohash, lastSeenAt,
  confidence: "high" | "medium" | "low", household, level, linkedReportIds[]

clusters/{clusterId}
  eventId, center: GeoPoint, geohash, reportCount, maxUrgency, summary, updatedAt

sitreps/{sitrepId}
  eventId, createdAt, text, stats: { reports, atRisk, resolved }, model

smsInbox/{msgId}                                  // written by gateway phone
  from, body, receivedAt, parsed: bool, reportId?

aiTelemetry/{id}                                  // for the eval panel in the demo
  platform, task, extractedBy, latencyMs, ok, at
```

### Indexes
- `reports`: (`eventId`, `status`, `urgency desc`), (`eventId`, `geohash`)
- `atRisk`: (`eventId`, `confidence`)
- `locations`: (`eventId`, `geohash`)

### TTL
- `locations.expiresAt` = event close + 7 days (Firestore TTL policy). Location data is never kept long-term.

---

## 7. Security rules (sketch)

```js
rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    function signedIn() { return request.auth != null; }
    function isCoord()  { return signedIn() && request.auth.token.coordinator == true; }
    function isGateway(){ return signedIn() && request.auth.token.gateway == true; }
    function isSelf(uid){ return signedIn() && request.auth.uid == uid; }

    match /events/{e}/{doc=**}  { allow read: if signedIn(); allow write: if false; }  // Functions only
    match /hazardLayers/{d}     { allow read: if signedIn(); allow write: if false; }
    match /shelters/{d}         { allow read: if signedIn(); allow write: if isCoord(); }

    match /users/{uid} {
      allow read, write: if isSelf(uid);
      match /riskPack/{d} { allow read: if isSelf(uid); allow write: if false; }
    }

    match /locations/{uid} {
      allow create, update: if isSelf(uid)
        && get(/databases/$(db)/documents/users/$(uid)).data.consent.shareLocationInDanger == true;
      allow read: if isCoord();
    }

    match /reports/{r} {
      allow create: if signedIn()
        && request.resource.data.status == 'new'
        && request.resource.data.keys().hasOnly(['eventId','uid','source','raw','fields',
             'point','geohash','accuracyM','deviceCreatedAt','ai','status']);
      allow read: if isCoord() || (signedIn() && resource.data.uid == request.auth.uid);
      allow update: if isCoord();
    }

    match /atRisk/{d}   { allow read: if isCoord(); allow write: if false; }
    match /clusters/{d} { allow read: if isCoord(); allow write: if false; }
    match /sitreps/{d}  { allow read: if isCoord(); allow write: if false; }
    match /smsInbox/{d} { allow create: if isGateway(); allow read: if isCoord(); }
    match /aiTelemetry/{d} { allow create: if signedIn(); allow read: if isCoord(); }
  }
}
```

Rate-limit SOS creation per uid in a Function trigger (mark spam `status: "duplicate"` beyond N per 10 minutes) rather than in rules.

---

## 8. Cloud Functions (backend)

TypeScript, Functions 2nd gen, region `asia-south1` (closest to Sri Lanka). Libraries: `@turf/turf` (geometry), `geofire-common` (geohash), Google GenAI SDK for server-side Gemini.

| Function | Trigger | What it does |
|---|---|---|
| `replayTick` | Scheduled every 1 min, or callable `advanceReplay` | Moves the simulated clock for replay events; appends "observed" track points; calls `recomputeRisk` |
| `recomputeRisk` | Called by `replayTick`, or on `events/{e}/track` write | Builds zones (§9), writes `events/{e}/zones`, finds affected users by geohash, computes per-user level/ETA/leave-by, writes `riskPack`, sends FCM when a user's level goes up |
| `buildRiskPack` | Called by `recomputeRisk` | Picks nearby zones + 5 nearest shelters; asks the cloud model to **localize** the warning and the selected guidance cards into en/si/ta (§10, task C1); writes `users/{uid}/riskPack/current` |
| `impactSweep` | Scheduled every 5 min while event active | For each zone whose `impactAt` has passed: consenting users whose last location is inside it → upsert `atRisk` with confidence by location age (≤ 60 min high, ≤ 6 h medium, else low) |
| `onReportCreated` | Firestore `reports/{id}` create | Normalize; if `ai.extractedBy == "rules"` or fields missing, run cloud extraction (C2); translate (C3); score urgency (deterministic, §8.1); dedupe (§8.2); assign cluster; link to `atRisk` if same uid/nearby |
| `onSmsReceived` | Firestore `smsInbox/{id}` create | Parse packet (§11); if it's free text instead of a packet, cloud-extract it; create `reports` doc with `source: "sms"` |
| `generateSitrep` | Scheduled every 15 min while active | Aggregates counts + top clusters → cloud model writes a ≤ 200-word situation report (C4) |
| `setRoles` | Callable (admin only) | Sets `coordinator` / `gateway` custom claims |

### 8.1 Urgency score (deterministic)
```
urgency = clamp(0,100,
    30 * (waterLevel >= 3)            // waist or higher
  + 25 * (injured > 0)
  + 15 * (mobilityImpaired > 0 || elderly > 0)
  + 10 * (children > 0)
  + 10 * (inDangerZone)
  +  5 * min(people, 6) / 6 * 2
  + 10 * ageBoost(minutesSinceDeviceCreated)   // older unresolved = higher
)
```
The model never decides urgency. It only extracts the fields that feed this formula.

### 8.2 Dedupe
Candidate duplicates: same `uid`, or within 150 m and 30 min and same household size ±1. Mark the newer one `duplicate` with `duplicateOf`, and merge any new fields into the original. Deterministic. Show "merged 3 reports" in the dashboard.

---

## 9. The risk engine (deterministic, not AI)

AI explains risk. **Code calculates it.** This is deliberate and should be said in the video.

### Inputs
- Event track: time-stamped forecast points with `radiusKm` (damaging-wind radius)
- Static hazard layers: flood-prone, landslide-prone, coastal surge polygons
- User location + household

### Zone construction (per recompute)
1. Interpolate the forecast track to 15-min steps.
2. **Wind zones:** union of circles (radius `R`) around each step → DANGER; radius `2R` → WARNING; `3R` → WATCH. Each zone's `impactAt` = earliest step whose circle touches it.
3. **Hazard zones:** hazard-layer polygons that intersect the WARNING wind zone inherit level DANGER (flood/landslide) with the same `impactAt`.
4. Simplify polygons (`turf.simplify`) so a risk pack stays under ~50 KB.

### Per-user evaluation (runs in Functions *and* on the device)
```
for each zone containing user point (highest level wins):
    level   = zone.level
    eta     = zone.impactAt - now
travelMin = distanceToNearestShelter / walkingSpeed(household)   // 3 km/h if elderly/mobility, else 4.5
buffer    = household.vulnerable ? 120 min : 60 min
leaveBy   = impactAt - travelMin - buffer
```
The **same code** is shipped to clients: TypeScript in `shared/risk` for Web and Functions, ported to Kotlin and Swift (~80 lines each: point-in-polygon, haversine, leave-by). Unit tests use the same fixture file on all three platforms, so results must match.

### Offline behaviour
The phone evaluates its GPS against the cached zones every 2–5 minutes while the app is open (or on significant location change). It needs no network and no model. When the level or "moving toward danger" changes, it calls the on-device model to phrase the message (task D4).

---

## 10. AI design: every model call

Shared rules for every prompt:
- Single-turn. A system block + one JSON context block + the user input.
- Output is **always JSON matching a schema** from `shared/schemas`.
- Prompts and schemas are versioned and served from Remote Config, so all three platforms run exactly the same contract.
- Every call records `extractedBy` (`on_device` / `cloud`), latency and success to `aiTelemetry` where the SDK exposes which model answered (Android's response reports it; elsewhere infer from mode + availability check).

### Device-side tasks (through Firebase AI Logic hybrid)

| ID | Task | Mode | Why this mode | Input → Output |
|---|---|---|---|---|
| **D1** | **SOS extraction**: messy plea → structured fields | `PREFER_ON_DEVICE` | Works with no network; private; instant | Transcribed text (+ household defaults) → `SosFields` JSON |
| **D2** | **Photo reading**: water level / hazards from a photo | Web & Android `PREFER_ON_DEVICE`; iOS `PREFER_IN_CLOUD` (no image input on-device) | Water level is the strongest urgency signal | JPEG/Bitmap + short prompt → `{ waterLevel: 0–4, hazards: enum[] }` |
| **D3** | **Note shortening**: keep the most important detail in ≤ 40 ASCII chars for the SMS packet | `PREFER_ON_DEVICE` | Offline, deterministic length check after | free text → `{ note: string }` |
| **D4** | **Risk explanation**: level/ETA/reasons → 2-sentence plain message | `PREFER_ON_DEVICE` | Must work offline after towers fail | `RiskState` JSON → `{ title, body }` |
| **D5** | **Guidance selection**: pick and personalize from *vetted* guidance cards | `PREFER_ON_DEVICE` | Offline; grounded in cached cards only | situation + household + ≤ 6 cards → `{ steps: [{cardId, text}] }` (max 4) |
| **W1** | **Dashboard: report digest** for a coordinator | `PREFER_ON_DEVICE` (Chrome) | Free at high volume; victim text stays on the laptop | report raw + fields → `{ oneLine, missingInfo[] }` |
| **W2** | **Dashboard: reply draft** (SMS back to the victim) | `PREFER_ON_DEVICE` (Chrome) | Fast; coordinator edits before sending | report + chosen action → `{ smsText ≤ 160 }` |

**D5 safety rule:** the model may only reorder, shorten and personalize text from the cards passed in. Output must reference `cardId`s; the client drops any step whose `cardId` isn't in the input. Cards are written from official public guidance (e.g. national disaster management / Red Cross public advice) and bundled with the app.

### Cloud-side tasks (Cloud Functions → Gemini)

| ID | Task | Why cloud |
|---|---|---|
| **C1** | Localize warning + guidance cards into en/si/ta for each risk pack | Sinhala/Tamil quality; runs while network is up, so phones have native-language text cached before the storm |
| **C2** | Extraction fallback for SMS free text and failed device extraction | Phone may not have a model; SMS may arrive unstructured |
| **C3** | Translate reports for coordinators | Multilingual teams |
| **C4** | Situation report every 15 min | Needs the whole picture across all reports |

Cloud model names come from Remote Config (default `gemini-3.5-flash-lite`; heavier model for C4 if quota allows).

### `SosFields` schema (shared)
```json
{
  "type": "object",
  "properties": {
    "people":   { "type": "integer", "minimum": 1, "maximum": 50 },
    "children": { "type": "integer", "minimum": 0 },
    "elderly":  { "type": "integer", "minimum": 0 },
    "mobilityImpaired": { "type": "integer", "minimum": 0 },
    "injured":  { "type": "integer", "minimum": 0 },
    "waterLevel": { "type": "integer", "minimum": 0, "maximum": 4,
                    "description": "0 none, 1 ankle, 2 knee, 3 waist, 4 chest/roof" },
    "situation": { "type": "string",
                   "enum": ["home","roof","vehicle","trapped","landslide","injury","other"] },
    "landmark": { "type": "string", "maxLength": 60 },
    "needs":    { "type": "array", "items": { "type": "string",
                   "enum": ["evacuation","medical","water","food","medication","shelter"] } },
    "missing":  { "type": "array", "items": { "type": "string",
                   "enum": ["people","injured","waterLevel","situation","landmark"] } }
  },
  "required": ["people","situation","missing"]
}
```

### D1 prompt (shape)
```
SYSTEM: You extract rescue information from an emergency message.
Return ONLY JSON matching the schema. Never invent numbers: if a value is not stated,
leave it out and add the field name to "missing". Use household defaults only for
fields the message does not mention.
CONTEXT: {"householdDefaults":{"people":3,"elderly":1,"children":1}}
MESSAGE: "<transcript>"
```

### Follow-up questions (no model)
The client asks for each item in `missing` using **pre-written, pre-translated** questions with big tap answers (e.g. water level shown as 5 pictures: ankle / knee / waist / chest / roof). No language model needed, works in any language, faster for a panicking person.

### Fallback ladder (every device task)
```
on-device model → (if online) cloud model → deterministic rules/forms
```
D1 rules fallback: the tap-only SOS form (people count, water level picture, situation icons). The app is fully usable with **no model at all**; AI makes it faster and richer.

---

## 11. The rescue packet (SMS format)

Goal: **one GSM-7 SMS (≤ 160 chars)**, readable by a human and parseable by a machine. ASCII only. A Sinhala/Tamil character would force UCS-2 and cut the limit to 70, so the note is ASCII (D3).

```
LL1 R 6.95421,79.91234 a35 t281840 p3 c1 e1 m1 i0 w4 s:roof n:mother cant walk son 4yrs #7F
```

| Token | Meaning |
|---|---|
| `LL1` | Protocol + version |
| `R` / `S` / `U` | Rescue / Safe check-in / Update to previous |
| `lat,lng` | 5 decimals (~1 m) |
| `a35` | GPS accuracy in metres |
| `t281840` | Day-of-month + HHMM UTC of device creation |
| `p c e m i` | people, children, elderly, mobility-impaired, injured |
| `w0–w4` | water level |
| `s:` | situation enum |
| `n:` | note, ≤ 40 ASCII chars |
| `#7F` | checksum (CRC-8, hex) of everything before it |

Encoder/decoder live in `shared/packet` (TS) with Kotlin + Swift ports and a shared test vector file.

### Channels, tried in order
1. **Firestore write** (queued by offline persistence; flushes automatically on any data signal).
2. **SMS to the coordination number:** a pre-filled message composer (`Intent.ACTION_SENDTO` on Android, `MFMessageComposeViewController` on iOS). The user taps Send. No auto-send, no SEND_SMS permission. Option to also send a **human-readable version** to 1–3 family contacts.
3. **Copy packet** for satellite messaging where the phone supports it (the user pastes it into their messaging app's satellite mode). Lifeline can't drive satellite SOS itself; it only makes the message short enough to be useful.

### SMS gateway (demo)
A hidden "Gateway mode" in the Android app (signed-in with `gateway` claim, sideloaded build) receives SMS with a `BroadcastReceiver` (`RECEIVE_SMS`) and writes them to `smsInbox`. Production alternative: a telco/Twilio inbound webhook → Function.

---

## 12. Language strategy

The Android docs validate on-device only for English and Korean, so this is designed around the gap.

| Situation | What happens |
|---|---|
| Warnings & guidance before the storm | **Cloud** pre-generates si/ta/en text into the risk pack (C1). Phone shows native language offline. |
| Fixed UI, follow-up questions, tap form | Bundled translations (en/si/ta). No model. |
| SOS voice/text in English | On-device STT + on-device D1. |
| SOS voice/text in Sinhala/Tamil | On-device STT if the platform supports the language; D1 on-device **if Day-0 test passes** (Remote Config flag `ondevice_langs`), otherwise the raw text is kept and the tap form collects the critical fields; cloud extracts + translates when a signal appears (C2, C3). |
| Coordinator reading reports | C3 translation; W1 digest on-device. |

Say this honestly in the submission: it shows genuine understanding of the problem space (Ditwah's Tamil exclusion) and of the platform.

---

## 13. Client: Web (Chrome): coordinator dashboard + citizen PWA

**Stack:** React 18 + TypeScript + Vite, `firebase` ≥ 12.5 (`firebase/ai`, `firebase/firestore` with `persistentLocalCache`), MapLibre GL + OpenStreetMap tiles, Workbox service worker (PWA), Tailwind or plain CSS modules. Hosted on Firebase Hosting.

### AI setup
```ts
import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, Schema } from "firebase/ai";

const app = initializeApp(firebaseConfig);
if (import.meta.env.DEV) (self as any).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(SITE_KEY), isTokenAutoRefreshEnabled: true });

const ai = getAI(app, { backend: new GoogleAIBackend() });

export const deviceFirst = getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,
  // per-call: generationConfig.responseMimeType = "application/json" + responseSchema
});

// call after a user gesture (e.g. "Enable offline AI" button)
export function prepareOnDeviceModel(onProgress: (p: number) => void) {
  deviceFirst.initializeDeviceModel(onProgress);
}
```
Check the exact option names for `inCloudParams`/`onDeviceParams` and per-request schema config against the "configuration options" page on Day 0.

### Routes
| Route | Who | Content |
|---|---|---|
| `/` | public | Landing + "Install" + judge instructions |
| `/me` | citizen | Same features as mobile: risk card, leave-by countdown, guidance, SOS (text + photo; STT via Web Speech API where available), packet copy |
| `/ops` | coordinator | Dashboard (below) |
| `/ops/replay` | coordinator | Replay controls for the demo (start Ditwah replay, speed ×60, jump to landfall) |

### Dashboard layout
```
┌──────────────────────────────────────────────────────────────────────────┐
│ Lifeline Ops · Cyclone Ditwah (replay)  ● ACTIVE  T-02:10 to landfall    │
│ [Reports 128] [Urgent 17] [Didn't evacuate 42] [Resolved 31]  AI: 91% on-device │
├────────────────────────────────────────────────┬─────────────────────────┤
│                 MAP                            │ TRIAGE QUEUE            │
│  · cyclone track + forecast circles            │ 92 ▲ Roof, water w4,    │
│  · zones (WATCH/WARNING/DANGER)                │    3 ppl, 1 elderly     │
│  · 🔴 SOS clusters (size = count)              │    "near Kelani temple" │
│  · 🟠 didn't evacuate (last seen + age)        │    [on-device] 12 min   │
│  · 🟢 shelters                                 │ 85 ▲ Landslide, inj 1   │
│  layer toggles ▸                               │ ...                     │
├────────────────────────────────────────────────┴─────────────────────────┤
│ SITREP 18:45 · "Flooding concentrated in Gampaha and Kolonnawa..."      │
└──────────────────────────────────────────────────────────────────────────┘
```
Report detail drawer: original text, translation, W1 digest + "missing info", photo, packet, `extractedBy` badge, status buttons, W2 reply draft → copy to SMS.

### Offline
Service worker caches app shell; Firestore persistent cache keeps last known reports visible if the coordination centre loses connectivity.

---

## 14. Client: Android

**Stack:** Kotlin, Jetpack Compose, Material 3, minSdk 26 (on-device SDK requirement), Coroutines/Flow, WorkManager, Firebase BoM for Auth/Firestore/FCM/Remote Config/App Check, `firebase-ai:18.2.0`, `firebase-ai-ondevice:16.0.0-beta08`, OSMDroid (offline-capable map tiles) or a simple compass-arrow view.

### AI setup
```kotlin
@OptIn(PublicPreviewAPI::class)
val deviceFirst = Firebase.ai(backend = GenerativeBackend.googleAI())
    .generativeModel(
        modelName = remoteConfig.getString("cloud_model"),       // e.g. gemini-3.5-flash-lite
        onDeviceConfig = OnDeviceConfig(mode = InferenceMode.PREFER_ON_DEVICE),
        generationConfig = generationConfig {
            responseMimeType = "application/json"
            responseSchema = SosFieldsSchema                    // from shared schema
        }
    )

// On first launch (onboarding "Prepare for offline" step)
suspend fun prepareModel() = when (FirebaseAIOnDevice.checkStatus()) {
    OnDeviceModelStatus.DOWNLOADABLE -> FirebaseAIOnDevice.download().collect { /* progress UI */ }
    OnDeviceModelStatus.AVAILABLE -> { /* optional warmUp */ }
    else -> { /* show "cloud + forms only" badge */ }
}
```
Handle `ErrorCode.BUSY` with exponential backoff; on `PER_APP_BATTERY_USE_QUOTA_EXCEEDED` drop to the tap form.

### Speech
`SpeechRecognizer.createOnDeviceSpeechRecognizer()` (API 31+) with the user's language; check `isOnDeviceRecognitionAvailable`. Fallback: typing + tap form.

### Background work (no AI)
- `LocationWorker` (WorkManager periodic, 15 min floor) + foreground updates every 2–5 min while app open → evaluates risk against cached pack → local notification on level change.
- Firestore offline persistence queues SOS writes.
- `ConnectivityManager.NetworkCallback` → when network appears, flush queue and show "SOS delivered" receipt.

### Screens
Onboarding (language, household, consent, model download) → Home (risk card) → Guidance → SOS flow → Sent/Queued status → Settings (gateway mode hidden).

---

## 15. Client: iOS

**Stack:** SwiftUI, iOS version as required by Apple Intelligence devices, Firebase Apple SDK ≥ 12.13 via **Swift Package Manager only** (`FirebaseAILogic`, `FirebaseAppCheck`, Auth, Firestore, Messaging, RemoteConfig), CoreLocation, MapKit, Speech, MessageUI.

### AI setup
```swift
import FirebaseCore
import FirebaseAppCheck
import FirebaseAILogic   // verify module name on Day 0

#if DEBUG
AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
#endif
FirebaseApp.configure()

let ai = FirebaseAI.firebaseAI(backend: .googleAI())
let cloudModel  = ai.geminiModel(name: RemoteConfigKeys.cloudModel)
let systemModel = FirebaseAI.SystemLanguageModel.default

let deviceFirst = HybridModel(primary: systemModel, secondary: cloudModel)

// Single-turn: new session per request
func extractSOS(_ text: String) async throws -> String {
    let session = ai.generativeModelSession(model: deviceFirst)
    let response = try await session.respond(to: Prompts.sos(text))
    return response.content      // JSON string → decode SosFields
}
```
Structured-output configuration for on-device is marked "coming soon" in the docs → **prompt for JSON and validate/repair in code**; on failure retry once, then cloud, then tap form.

### iOS-specific differences
- **No image input on-device** → D2 runs only when online (cloud).
- If Apple Intelligence is off, show a one-time prompt explaining how to enable it; the app still works via cloud + tap form.
- `SFSpeechRecognizer` with `requiresOnDeviceRecognition = true` where the locale supports it.
- Background: significant-location-change only; no background AI (foreground only per docs).
- SMS via `MFMessageComposeViewController` (user taps Send).

---

## 16. Shared contracts and repo structure

```
lifeline/
├─ LICENSE                      # Apache-2.0 (visible in GitHub About)
├─ README.md                    # setup per platform, demo steps, architecture image
├─ firebase.json / .firebaserc
├─ firestore.rules / firestore.indexes.json
├─ shared/
│  ├─ schemas/                  # SosFields.json, RiskState.json, Guidance.json ...
│  ├─ prompts/                  # d1_sos.txt, d4_risk.txt ... (also published to Remote Config)
│  ├─ packet/                   # spec.md, encoder.ts, test-vectors.json
│  ├─ risk/                     # risk.ts, test-fixtures.json
│  ├─ guidance/                 # cards.en.json, cards.si.json, cards.ta.json (vetted)
│  ├─ i18n/                     # UI strings en/si/ta
│  └─ eval/                     # 30 messy SOS messages + expected fields
├─ functions/                   # TypeScript Cloud Functions
├─ web/                         # React + Vite
├─ android/                     # Gradle project
├─ ios/                         # Xcode project (SPM)
├─ data/
│  ├─ ditwah-replay.json        # track points for replay
│  ├─ hazard-layers/*.geojson   # simplified demo layers
│  └─ shelters.json
└─ scripts/
   ├─ seed.ts                   # load replay, layers, shelters, coordinator account
   └─ publish-remote-config.ts  # push prompts/schemas/thresholds
```

**Replay data honesty:** build the track from publicly reported Ditwah positions where available, otherwise label it clearly as a simulated track "based on Cyclone Ditwah". Hazard layers for the demo can be simplified/illustrative; say so in the README.

---

## 17. Remote Config keys

| Key | Example | Purpose |
|---|---|---|
| `cloud_model` | `gemini-3.5-flash-lite` | Client cloud fallback model |
| `prompt_version` | `3` | Clients refetch prompts when changed |
| `prompt_d1_sos` … `prompt_w2_reply` | text | Prompts |
| `mode_d1` … `mode_w2` | `PREFER_ON_DEVICE` | Per-task inference mode, switchable live |
| `ondevice_langs` | `["en"]` | Languages allowed for on-device D1 |
| `risk_buffer_min_default` / `_vulnerable` | `60` / `120` | Leave-by buffers |
| `location_upload_interval_min` | `5` | While in a zone |
| `coord_sms_number` | `+94…` | Gateway number |
| `feature_photo` / `feature_family_sms` | `true` | Feature flags |

Being able to switch a task's inference mode live from Remote Config is a good thing to show for ~5 seconds in the video.

---

## 18. UX design and screens

### Principles
1. **Panic-proof:** one big action per screen, huge tap targets, readable at arm's length in rain.
2. **Never blocked by AI:** every AI step has a tap-only path.
3. **Show the state honestly:** "Queued: will send when signal returns", "Delivered 18:42", "Answered on-device".
4. **Calm colour language:** green SAFE / yellow WATCH / orange WARNING / red DANGER, always with a word, never colour alone.
5. **Battery mode** toggle: dims UI, reduces location checks.

### Citizen app screens
1. **Onboarding:** language → household (steppers, not text) → consent card ("Your location is only shared with responders while you are inside a danger zone") → "Prepare for offline" (downloads model + first risk pack).
2. **Home / Risk card:** level, plain explanation (D4), big countdown **"Leave by 14:00"**, nearest shelter + distance + direction arrow, buttons: *I'm leaving* · *I'm staying* · *I'm safe at shelter*.
3. **Guidance:** 3–4 steps (D5), each with an icon, offline badge.
4. **SOS:** hold-to-talk mic (or type) → "Understanding…" → confirmation card with extracted fields as editable chips → missing-info questions with picture answers → **Send** → channel status list (Data ✓ queued · SMS ready · Copy for satellite).
5. **Sent / Waiting:** receipt, "help is aware" when coordinator marks `triaged`, survival tips while waiting.

### Visual design
- Typeface: system fonts (fast, offline, multilingual: Noto Sans Sinhala / Tamil on web).
- High contrast, dark mode by default during active events (battery + night).
- Icons: universal (person, wheelchair, child, water wave, roof, bandage).

---

## 19. Testing and evaluation

| What | How |
|---|---|
| Packet encoder/decoder | Shared test vectors run in TS, Kotlin, Swift; fuzz random fields; assert ≤ 160 GSM-7 chars |
| Risk engine | Shared fixtures (points + zones + times → expected level/leaveBy) on all three platforms |
| Rules + Functions | Firebase Emulator Suite; seed script; replay a full event end-to-end |
| **AI eval** | `shared/eval/`: 30 messy SOS messages (English, mixed Sinhala-English, typos, panic). Measure field accuracy + latency **on-device vs cloud per platform**. Put the table in the README. Strong evidence for "Technological Implementation". |
| Offline | Airplane mode scripts: create SOS offline → re-enable → verify delivery time; Chrome DevTools offline for web |
| Devices | One Nano-capable Android, one Apple Intelligence iPhone, desktop Chrome 139+ |

---

## 20. Safety, privacy, ethics

- **Not a replacement for emergency services.** Every SOS screen shows the official emergency number(s) with a one-tap call. The app supports official warnings; it doesn't replace them.
- **No medical diagnosis.** Guidance only from vetted cards.
- **Deterministic safety logic.** Risk levels, urgency and dedupe are code, not model output.
- **Location consent:** opt-in; uploaded only inside danger zones; TTL deletion after the event; coordinators only.
- **Abuse:** App Check, anonymous-auth rate limits, duplicate detection; coordinators can mark false reports.
- **Accessibility:** large text, screen-reader labels, picture-based answers.
- **Data minimization in packets:** no names, no phone numbers inside the packet.

---

## 21. Day-by-day schedule (Sri Lanka time)

| Day | Date | Goal | Done when |
|---|---|---|---|
| **0** | Tue 24 (rest of day) | **Spikes (§25)**, Firebase project, App Check debug on all 3, hello-world hybrid call on each platform, repo + license | Each platform logs one on-device answer |
| **1** | Wed 25 | `shared/` (schemas, prompts, packet, risk + tests), Firestore model, rules, seed data, Functions: `replayTick`, `recomputeRisk`, `buildRiskPack`, `impactSweep` | Emulator replay produces zones, risk packs and atRisk docs |
| **2** | Thu 26 | **Android app complete** (primary mobile): onboarding, risk card, offline risk, guidance, SOS flow, packet + SMS, queue, gateway mode | Full airplane-mode SOS on a real phone |
| **3** | Fri 27 | **Web**: dashboard (map, queue, detail, sitrep, replay controls) + citizen `/me`; Functions: `onReportCreated`, `onSmsReceived`, `generateSitrep`; deploy to Hosting | Judge can open hosted URL and watch a replay |
| **4** | Sat 28 | **iOS app** (same flows, text-only on-device) | SOS from iPhone appears on dashboard |
| **5** | Sun 29 | Integration, AI eval run, polish, inference badges, error states, README, architecture image | Full demo runs 3× without failure |
| **6** | Mon 30 | Record + edit video (morning), Devpost write-up, final deploy, **submit by 22:00** | Submitted with 5 h buffer |

Optional: quota request Sprint 3 closes **Nov 25, 10:00 AM PT** (= Nov 25, 23:30 SLT). Only needed for advanced models.

---

## 22. Cut list (drop in this order if behind)

1. Family human-readable SMS
2. W2 reply drafts
3. Photo reading (D2)
4. Sinhala/Tamil on-device (keep cloud-localized packs)
5. Situation reports (C4): replace with live counters
6. Citizen web `/me` (keep dashboard)
7. **iOS**: last resort. Web + Android still covers two platforms; say iOS is next.

Never cut: hybrid calls on every shipped platform, App Check, offline SOS, the "didn't evacuate" layer, the demo replay.

---

## 23. Demo video script (3:00)

| Time | Scene |
|---|---|
| 0:00–0:20 | News headlines: Ditwah, Helene, Türkiye. "Every disaster, the network fails when people need it most." |
| 0:20–0:35 | Title + tagline. "One year after Cyclone Ditwah." |
| 0:35–1:05 | **WARN:** dashboard replay starts; cyclone grows. Phone (Android) turns WATCH → WARNING → DANGER. Push arrives: "Leave by 14:00, you have an elderly person who can't walk." Risk pack downloads. |
| 1:05–1:25 | **Didn't move:** user taps *I'm staying*. Landfall. Dashboard: orange "didn't evacuate" marker with last-seen time. |
| 1:25–2:10 | **GUIDE + SOS offline:** airplane mode ON (show it). Guidance still appears ("on-device" badge). Panicked voice note → extracted fields → asks "How high is the water?" → tap "roof" picture → packet shown, 112 chars. Queued. |
| 2:10–2:30 | Airplane mode OFF → delivered in seconds → appears on dashboard, linked to the orange marker, urgency 92, translated, digest from Chrome's on-device model. Same flow on iPhone (5 s). |
| 2:30–2:45 | One SDK, three platforms: split screen Android / iOS / Chrome with inference badges. Eval table: on-device vs cloud accuracy. Remote Config switching a mode live. |
| 2:45–3:00 | Impact line + "Works anywhere: floods, cyclones, earthquakes." Repo + hosted URL. |

---

## 24. Submission checklist

- [ ] Public GitHub repo, **Apache-2.0 license visible in About**
- [ ] Firebase AI Logic **imported and called at runtime** on Web, Android and iOS (link to the exact files in README)
- [ ] App Check enabled (debug tokens OK)
- [ ] Platforms selected on Devpost: Web, Android, iOS
- [ ] Text description: how Firebase AI Logic hybrid is used per task (table from §10), features, value proposition
- [ ] YouTube video ≤ 3:00, public, English, shows each platform running
- [ ] Hosted URL for the web dashboard + judge login + replay instructions
- [ ] README: setup per platform, emulator instructions, eval table, honesty notes (replay data, illustrative layers, language limits)
- [ ] Project free of charge

---

## 25. Day-0 risk spikes (do these first, ~3 hours)

| # | Spike | If it fails |
|---|---|---|
| 1 | Hybrid "hello" with `ONLY_ON_DEVICE` on each real device | Find another device; else drop that platform to cloud-only + say so |
| 2 | D1 extraction quality on-device with 5 eval messages (English) | Simplify schema; lean more on tap form |
| 3 | Sinhala / Tamil / mixed input on-device | Keep `ondevice_langs = ["en"]`; cloud handles si/ta |
| 4 | On-device JSON schema output on each platform | Prompt-for-JSON + validate/repair |
| 5 | On-device speech recognition for en/si/ta on Android & iOS | Typing + tap form for non-English |
| 6 | Image input on Chrome (flag) and Android (Bitmap) | Drop D2 to cloud-only |
| 7 | Gateway phone receiving SMS → Firestore | Demo SMS path with a manual paste into `smsInbox` |

---

## 26. Sources

- Hackathon rules & judging: https://firebasehybridaihackathon.devpost.com/
- Firebase AI Logic hybrid overview: https://firebase.google.com/docs/ai-logic/hybrid
- Web get started: https://firebase.google.com/docs/ai-logic/hybrid/web/get-started
- Android get started: https://firebase.google.com/docs/ai-logic/hybrid/android/get-started
- iOS get started: https://firebase.google.com/docs/ai-logic/hybrid/ios/get-started
- Android hybrid blog (Jetpacker): https://android-developers.googleblog.com/2026/07/build-intelligent-android-apps-cloud-hybrid-inference.html
- Gemini Nano 4 / Gemma 4 AICore preview: https://developer.android.com/blog/posts/announcing-gemma-4-in-the-ai-core-developer-preview
- Chrome Built-in AI Challenge 2025 winners: https://developer.chrome.com/blog/ai-challenge-winners-2025
- Cyclone Ditwah impact (UN News): https://news.un.org/en/story/2025/11/1166474
- Ditwah communication blackout: https://srilankabrief.org/?p=55632
- Disaster communication in Ditwah (Univ. of Colombo): https://archive.cmb.ac.lk/bitstreams/cdafa6d5-0140-45b9-bcca-0a3896733c37/download
- Helene cell outages: https://benton.org/blog/road-recovery-western-north-carolina
- Türkiye earthquake help messages: https://www.euronews.com/2023/02/10/how-twitter-helped-find-survivors-trapped-beneath-rubble-after-turkeys-earthquakes
- Harvey rescue requests study: https://arxiv.org/pdf/2111.07187
- UNDRR GAR2022 disaster frequency: https://news.un.org/feed/view/en/story/2022/04/1117022
