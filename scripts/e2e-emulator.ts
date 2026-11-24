// End-to-end smoke test against the local Emulator Suite (no AI key needed: cloud AI falls back).
//   firebase emulators:start --only auth,firestore,functions
//   npm run seed:emu -w scripts && npm run e2e -w scripts
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { geohashForLocation } from "geofire-common";
import { encodePacket } from "../shared/packet/packet.ts";

process.env.FIRESTORE_EMULATOR_HOST ??= "127.0.0.1:8080";
const PROJECT = process.env.GCLOUD_PROJECT ?? "lifeline-hybrid";
initializeApp({ projectId: PROJECT });
const db = getFirestore();
const FN = `http://127.0.0.1:5001/${PROJECT}/asia-south1`;
const AUTH = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "✔" : "✘"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function token(email: string, password: string) {
  const r = await fetch(`${AUTH}/accounts:signInWithPassword?key=fake`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  return ((await r.json()) as { idToken: string }).idToken;
}

async function callable(name: string, data: unknown, idToken: string) {
  const r = await fetch(`${FN}/${name}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${idToken}` }, body: JSON.stringify({ data }) });
  const j = await r.json();
  if (!r.ok) throw new Error(`${name}: ${JSON.stringify(j)}`);
  return j;
}

async function waitFor<T>(label: string, fn: () => Promise<T | null | undefined | false>, ms = 60_000): Promise<T | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(1000); }
  console.log(`  (timed out waiting for ${label})`);
  return null;
}

async function main() {
  const idToken = await token(process.env.COORD_EMAIL ?? "judge@lifeline.demo", process.env.COORD_PASSWORD ?? "lifeline-judge-2026");
  check("coordinator sign-in", !!idToken);

  // Citizen in the Kolonnawa flood plain with a vulnerable household.
  const kolonnawa = { lat: 6.9445, lng: 79.8990 };
  await db.doc("users/e2e-citizen").set({ lang: "en", household: { people: 3, children: 1, elderly: 1, mobilityImpaired: 1, pets: 0 }, consent: { shareLocationInDanger: true }, platform: "web", lastGeohash: geohashForLocation([kolonnawa.lat, kolonnawa.lng], 6), fcmTokens: [] });

  await callable("advanceReplay", { action: "start", speed: 60 }, idToken);
  const ev = (await db.doc("events/ditwah-replay").get()).data();
  check("replay event created", !!ev, ev?.status);
  const zones = await db.collection("events/ditwah-replay/zones").get();
  check("zones built", zones.size > 10, `${zones.size} zones`);
  check("flood hazard zone present", zones.docs.some((d) => d.get("hazard") === "flood"));

  const pack = await waitFor("risk pack", async () => (await db.doc("users/e2e-citizen/riskPack/current").get()).data());
  check("risk pack written for citizen", !!pack, pack ? `level ${pack.level}, ${pack.zones.length} zones, ${pack.shelters.length} shelters` : "");
  check("citizen is DANGER (flood)", pack?.level === "DANGER", String(pack?.reasons));
  check("pack carries the event clock", typeof pack?.clock?.speed === "number");
  check("pack has guidance in 3 languages", !!pack && ["en", "si", "ta"].every((l) => pack.guidance[l]?.length > 0));
  check("pack under 50 KB", JSON.stringify(pack).length < 50_000, `${JSON.stringify(pack).length} bytes`);

  // Jump past landfall: scripted SOS + SMS fire, sweep runs.
  await callable("advanceReplay", { action: "jump", toOffsetH: 24 }, idToken);
  const reports = await waitFor("processed reports", async () => {
    const q = await db.collection("reports").where("eventId", "==", "ditwah-replay").get();
    return q.size >= 20 && q.docs.every((d) => d.get("urgency") != null || d.get("status") === "duplicate") ? q : null;
  }, 120_000);
  const rs = reports?.docs ?? [];
  check("scripted SOS processed", rs.length >= 20, `${rs.length} reports`);
  check("SMS packets became reports", rs.some((d) => d.get("source") === "sms" && d.get("raw")?.packet));
  check("duplicates merged", rs.some((d) => d.get("status") === "duplicate"));
  check("urgency computed deterministically", rs.every((d) => d.get("status") === "duplicate" || typeof d.get("urgency") === "number"));
  const atRisk = await db.collection("atRisk").where("eventId", "==", "ditwah-replay").get();
  check("didn't-evacuate layer populated", atRisk.size > 0, `${atRisk.size} people`);
  check("some atRisk linked to SOS", atRisk.docs.some((d) => (d.get("linkedReportIds") ?? []).length > 0));
  const clusters = await db.collection("clusters").where("eventId", "==", "ditwah-replay").get();
  check("clusters aggregated", clusters.size > 0, `${clusters.size}`);

  // A citizen's own SOS through the SMS gateway path.
  const ev2 = (await db.doc("events/ditwah-replay").get()).data()!;
  const simNow = ev2.clock.simAnchor + (Date.now() - ev2.clock.realAnchor) * ev2.clock.speed;
  const packet = encodePacket({ kind: "R", lat: kolonnawa.lat, lng: kolonnawa.lng, accuracyM: 12, createdAt: simNow, people: 3, elderly: 1, mobilityImpaired: 1, waterLevel: 4, situation: "roof", note: "mother cant walk" });
  const smsId = `e2e-sms-${Date.now()}`;
  await db.doc(`smsInbox/${smsId}`).set({ from: "+94771234567", body: packet, receivedAt: Date.now() });
  const sms = await waitFor("sms parsed", async () => { const d = (await db.doc(`smsInbox/${smsId}`).get()).data(); return d?.parsed ? d : null; });
  check("gateway SMS parsed into a report", !!sms?.reportId);
  const rep = sms?.reportId ? await waitFor("sms report urgency", async () => { const d = (await db.doc(`reports/${sms.reportId}`).get()).data(); return d?.urgency != null ? d : null; }) : null;
  check("roof + water w4 + elderly scores urgent", (rep?.urgency ?? 0) >= 60, `urgency ${rep?.urgency}`);
  check("phone number masked", typeof rep?.smsFrom === "string" && rep.smsFrom.endsWith("4567") && rep.smsFrom.includes("•"));

  const sit = await callable("generateSitrepNow", { eventId: "ditwah-replay" }, idToken) as { result: { text: string } };
  check("sitrep generated (model or template)", (sit.result?.text ?? "").length > 50, sit.result?.text?.slice(0, 100));

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
