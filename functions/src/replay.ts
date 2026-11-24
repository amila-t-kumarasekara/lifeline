// Replay controller: a simulated clock that drives the whole pipeline for the demo.
import { geohashForLocation } from "geofire-common";
import { eventNow, type EventClock } from "@lifeline/shared";
import replay from "../../data/ditwah-replay.json";
import { db, getEvent, commitAll, GeoPoint, logger, type EventDoc } from "./core";
import { recomputeRisk } from "./risk/riskpack";
import { impactSweep } from "./sweep";
import { generateSitrep } from "./sitrep";
import { residents, scriptedReports } from "./demo";

const H = 3600_000;
export const REPLAY_ID = replay.eventId;

export type ReplayAction =
  | { action: "start"; speed?: number; startOffsetH?: number }
  | { action: "pause" } | { action: "resume" }
  | { action: "speed"; speed: number }
  | { action: "jump"; toOffsetH: number }
  | { action: "tick" }
  | { action: "close" };

function clockAt(sim: number, speed: number, paused = false): EventClock {
  return { realAnchor: Date.now(), simAnchor: sim, speed, paused };
}

async function wipe(eventId: string) {
  const cols = [
    db.collection(`events/${eventId}/track`), db.collection(`events/${eventId}/zones`), db.collection(`events/${eventId}/script`),
  ];
  const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
  for (const c of cols) (await c.get()).docs.forEach((d) => ops.push((b) => b.delete(d.ref)));
  for (const name of ["reports", "atRisk", "clusters", "sitreps", "locations", "smsInbox"]) {
    (await db.collection(name).where("eventId", "==", eventId).get()).docs.forEach((d) => ops.push((b) => b.delete(d.ref)));
  }
  await commitAll(ops);
}

export async function startReplay(speed = replay.defaultSpeed, startOffsetH = 0) {
  const eventId = REPLAY_ID;
  await wipe(eventId);
  const now = Date.now();
  const trackT0 = now - startOffsetH * H;
  const ev: EventDoc = {
    name: replay.name, type: "cyclone", status: "watch", mode: "replay",
    clock: clockAt(now, speed), trackT0, landfallAt: trackT0 + replay.landfallOffsetH * H,
    damagingRadiusKm: replay.damagingRadiusKm, zonesVersion: 0, updatedAt: now,
  };
  const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [
    (b) => b.set(db.doc(`events/${eventId}`), { ...ev, honesty: replay.honesty, lastRecomputeAt: 0, lastSweepAt: 0, lastSitrepReal: 0 }),
  ];
  replay.track.forEach((p, i) => ops.push((b) => b.set(db.doc(`events/${eventId}/track/p${i}`), {
    t: trackT0 + p.offsetH * H, lat: p.lat, lng: p.lng, windKt: p.windKt, radiusKm: p.radiusKm, kind: p.offsetH <= startOffsetH ? "observed" : "forecast",
  })));
  // Synthetic residents who shared location (consent) — feed the "didn't evacuate" layer.
  for (const r of residents()) {
    ops.push((b) => b.set(db.doc(`locations/${r.uid}`), {
      eventId, point: new GeoPoint(r.point.lat, r.point.lng), geohash: geohashForLocation([r.point.lat, r.point.lng]),
      accuracyM: 20, level: "WATCH", intent: r.intent, updatedAt: now - r.ageMin * 60_000, ageMin: r.ageMin,
      household: r.household, synthetic: true, expiresAt: new Date(now + 9 * 24 * H),
    }));
  }
  for (const s of scriptedReports(trackT0)) {
    ops.push((b) => b.set(db.doc(`events/${eventId}/script/${s.id}`), { ...s, at: trackT0 + s.offsetH * H, fired: false }));
  }
  await commitAll(ops);
  await tick(eventId, true);
  return { eventId };
}

export async function control(a: ReplayAction) {
  const eventId = REPLAY_ID;
  if (a.action === "start") return startReplay(a.speed, a.startOffsetH);
  const ev = await getEvent(eventId);
  if (!ev) throw new Error("replay not started");
  const sim = eventNow(ev.clock);
  switch (a.action) {
    case "pause": await db.doc(`events/${eventId}`).update({ clock: clockAt(sim, ev.clock.speed, true) }); break;
    case "resume": await db.doc(`events/${eventId}`).update({ clock: clockAt(sim, ev.clock.speed, false) }); break;
    case "speed": await db.doc(`events/${eventId}`).update({ clock: clockAt(sim, Math.max(1, Math.min(600, a.speed)), !!ev.clock.paused) }); break;
    case "jump": {
      const target = ev.trackT0 + a.toOffsetH * H;
      await db.doc(`events/${eventId}`).update({ clock: clockAt(target, ev.clock.speed, !!ev.clock.paused) });
      await tick(eventId, true);
      break;
    }
    case "close": await db.doc(`events/${eventId}`).update({ status: "closed", clock: clockAt(sim, ev.clock.speed, true) }); break;
    case "tick": await tick(eventId, true); break;
  }
  return { eventId };
}

/** Advance everything that depends on event time. Safe to call often (idempotent-ish, throttled). */
export async function tick(eventId: string, force = false) {
  const ev = await getEvent(eventId);
  if (!ev || ev.status === "closed") return;
  const evRef = db.doc(`events/${eventId}`);
  const raw = (await evRef.get()).data()!;
  const now = eventNow(ev.clock);

  // Track: past points become observed.
  const track = await db.collection(`events/${eventId}/track`).get();
  await commitAll(track.docs.filter((d) => d.get("t") <= now && d.get("kind") !== "observed").map((d) => (b) => b.update(d.ref, { kind: "observed" })));

  const status: EventDoc["status"] = now >= ev.landfallAt + 24 * H ? "impact" : now >= ev.landfallAt - 6 * H ? "active" : "watch";
  const updates: Record<string, unknown> = { status: status === ev.status ? ev.status : status, updatedAt: Date.now() };

  if (force || now - (raw.lastRecomputeAt ?? 0) >= 30 * 60_000) {
    await recomputeRisk(eventId);
    updates.lastRecomputeAt = now;
  }

  // Scripted SOS whose time has come.
  const due = await db.collection(`events/${eventId}/script`).where("fired", "==", false).where("at", "<=", now).get();
  for (const d of due.docs) {
    const s = d.data();
    if (s.channel === "app") {
      await db.collection("reports").doc(s.id).set({
        eventId, uid: s.uid ?? null, source: "app", raw: { text: s.text, lang: s.lang },
        fields: s.fields, point: new GeoPoint(s.point.lat, s.point.lng), geohash: geohashForLocation([s.point.lat, s.point.lng]),
        accuracyM: s.accuracyM, deviceCreatedAt: s.at, ai: { extractedBy: s.extractedBy, model: s.extractedBy === "on_device" ? "gemini-nano (synthetic)" : undefined },
        status: "new", synthetic: true,
      });
    } else {
      await db.collection("smsInbox").doc(s.id).set({ from: s.from, body: s.channel === "sms_packet" ? s.packet : s.text, receivedAt: s.at, eventId, parsed: false, synthetic: true });
    }
    await d.ref.update({ fired: true });
  }

  // Synthetic residents keep reporting location until their phone "dies" (varied: landfall … +10 h).
  const synth = await db.collection("locations").where("eventId", "==", eventId).where("synthetic", "==", true).get();
  await commitAll(synth.docs.map((d) => (b: FirebaseFirestore.WriteBatch) => {
    const diesAt = ev.landfallAt + (300 - (d.get("ageMin") ?? 0)) * 2 * 60_000;
    const lastSeen = Math.min(now, diesAt);
    if (d.get("intent") === "evacuating" && now > ev.landfallAt - 3 * H) b.update(d.ref, { intent: "at_shelter", updatedAt: lastSeen });
    else b.update(d.ref, { updatedAt: lastSeen });
  }));

  if (force || now - (raw.lastSweepAt ?? 0) >= 10 * 60_000) {
    const n = await impactSweep(eventId, now);
    updates.lastSweepAt = now;
    updates.atRiskCount = n;
  }
  if (status !== "watch" && Date.now() - (raw.lastSitrepReal ?? 0) >= 5 * 60_000 && now > ev.landfallAt) {
    updates.lastSitrepReal = Date.now();
    generateSitrep(eventId).catch((e) => logger.warn("sitrep failed", { err: String(e) }));
  }
  await evRef.update(updates);
}
