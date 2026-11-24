// Seed static data + demo accounts.
//   Emulator:   npm run seed:emu -w scripts
//   Production: GOOGLE_APPLICATION_CREDENTIALS=sa.json GCLOUD_PROJECT=<id> npm run seed -w scripts
// Env: COORD_EMAIL / COORD_PASSWORD (default judge@lifeline.demo / lifeline-judge-2026)
import { readFileSync } from "node:fs";
import { initializeApp } from "firebase-admin/app";
import { getFirestore, GeoPoint } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import { geohashForLocation } from "geofire-common";

const root = new URL("../", import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));

initializeApp({ projectId: process.env.GCLOUD_PROJECT });
const db = getFirestore();
const auth = getAuth();

async function upsertUser(email: string, password: string, claims: Record<string, boolean>, displayName: string) {
  let u;
  try { u = await auth.getUserByEmail(email); }
  catch { u = await auth.createUser({ email, password, displayName, emailVerified: true }); }
  await auth.setCustomUserClaims(u.uid, claims);
  return u.uid;
}

async function main() {
  const batch = db.batch();
  for (const s of read("data/shelters.json").shelters) {
    batch.set(db.doc(`shelters/${s.id}`), {
      name: s.name, nameSi: s.nameSi, nameTa: s.nameTa, location: new GeoPoint(s.lat, s.lng),
      geohash: geohashForLocation([s.lat, s.lng]), capacity: s.capacity, status: "open",
    });
  }
  for (const file of ["flood", "landslide"]) {
    const fc = read(`data/hazard-layers/${file}.geojson`);
    for (const f of fc.features) {
      const ring = f.geometry.coordinates[0] as number[][];
      const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1]);
      batch.set(db.doc(`hazardLayers/${f.properties.id}`), {
        kind: f.properties.kind, name: f.properties.name, geojson: JSON.stringify(f.geometry),
        bbox: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], source: fc.honesty,
      });
    }
  }
  batch.set(db.doc("config/public"), {
    coordSmsNumber: process.env.COORD_SMS_NUMBER ?? "+94770000000",
    emergencyNumbers: ["117", "119", "110"],
    replayEventId: read("data/ditwah-replay.json").eventId,
  });
  await batch.commit();

  const email = process.env.COORD_EMAIL ?? "judge@lifeline.demo";
  const password = process.env.COORD_PASSWORD ?? "lifeline-judge-2026";
  const coord = await upsertUser(email, password, { coordinator: true }, "Judge / Coordinator");
  const gw = await upsertUser(process.env.GATEWAY_EMAIL ?? "gateway@lifeline.demo", process.env.GATEWAY_PASSWORD ?? "lifeline-gateway-2026", { gateway: true }, "SMS Gateway");
  console.log(`Seeded shelters, hazard layers, config.\nCoordinator: ${email} (${coord})\nGateway: ${gw}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
