// impactSweep (plan §8): after a zone's impact time, consenting people whose last known location
// is still inside it become "didn't evacuate" (atRisk) entries for coordinators.
import { pointInGeometry, LEVEL_ORDER, type Level, type PolygonGeometry } from "@lifeline/shared";
import { db, commitAll, GeoPoint } from "./core";
import type { ZoneDoc } from "./risk/zones";

export function confidenceFor(ageMin: number): "high" | "medium" | "low" {
  return ageMin <= 60 ? "high" : ageMin <= 360 ? "medium" : "low";
}

export async function impactSweep(eventId: string, now: number): Promise<number> {
  const zs = await db.collection(`events/${eventId}/zones`).get();
  const impacted = zs.docs
    .map((d) => d.data() as ZoneDoc)
    .filter((z) => z.impactAt <= now && (z.level === "DANGER" || z.level === "WARNING"))
    .map((z) => ({ z, g: JSON.parse(z.geojson) as PolygonGeometry }));
  const locs = await db.collection("locations").where("eventId", "==", eventId).get();
  const existing = await db.collection("atRisk").where("eventId", "==", eventId).get();
  const existingIds = new Set(existing.docs.map((d) => d.id));
  const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
  const live = new Set<string>();

  for (const d of locs.docs) {
    const l = d.data();
    if (l.intent === "at_shelter") continue;
    const p = { lat: (l.point as GeoPoint).latitude, lng: (l.point as GeoPoint).longitude };
    let best: ZoneDoc | null = null;
    for (const { z, g } of impacted) {
      if (pointInGeometry(p, g) && (!best || LEVEL_ORDER[z.level] > LEVEL_ORDER[best.level])) best = z;
    }
    if (!best) continue;
    const id = `${eventId}_${d.id}`;
    live.add(id);
    const ageMin = Math.max(0, (now - (l.updatedAt as number)) / 60_000);
    const user = l.synthetic ? null : await db.doc(`users/${d.id}`).get();
    ops.push((b) => b.set(db.doc(`atRisk/${id}`), {
      eventId, uid: d.id, lastPoint: l.point, geohash: l.geohash, lastSeenAt: l.updatedAt,
      confidence: confidenceFor(ageMin), household: l.household ?? user?.get("household") ?? null,
      level: best!.level as Level, hazard: best!.hazard, zoneId: best!.zoneId, intent: l.intent ?? "unknown",
      synthetic: !!l.synthetic, updatedAt: Date.now(),
    }, { merge: true }));
  }
  for (const id of existingIds) if (!live.has(id)) ops.push((b) => b.delete(db.doc(`atRisk/${id}`)));
  await commitAll(ops);
  return live.size;
}
