// recomputeRisk + buildRiskPack (plan §8). Zones → affected users → per-user risk pack → FCM on escalation.
import { createHash } from "node:crypto";
import { geohashQueryBounds, distanceBetween } from "geofire-common";
import {
  GUIDANCE, LEVEL_ORDER, evaluateRisk, isEscalation, haversineKm,
  type GuidanceCard, type Household, type Lang, type Level, type PackShelter, type RiskPack,
} from "@lifeline/shared";
import { db, getEvent, commitAll, messaging, logger, type EventDoc } from "../core";
import { generateJson } from "../ai";
import { buildZones, zonesNear, type HazardLayer, type TrackPoint, type ZoneDoc } from "./zones";
import { eventNow } from "@lifeline/shared";

const TZ = "Asia/Colombo";
const hhmm = (t: number) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(t);

type Msg = { title: string; body: string };

/** Deterministic English warning for a zone; C1 localizes it. No personal data, so it caches well. */
export function zoneMessage(ev: EventDoc, z: ZoneDoc | null): Msg {
  if (!z) return { title: `${ev.name}: no danger here now`, body: "You are outside the warning area. Keep your phone charged and check again later." };
  const at = hhmm(z.impactAt);
  const place = z.name ? ` in ${z.name}` : "";
  switch (z.hazard) {
    case "flood":
      return { title: `Flood danger${place}`, body: `${ev.name} is expected to bring flooding${place} from about ${at}. Move to higher ground or a shelter before then.` };
    case "landslide":
      return { title: `Landslide danger${place}`, body: `Very heavy rain from ${ev.name} may trigger landslides${place} from about ${at}. Leave steep slopes before then.` };
    default: {
      const what = z.level === "DANGER" ? "damaging winds" : z.level === "WARNING" ? "strong winds and heavy rain" : "wind and rain";
      return { title: `${ev.name}: ${z.level}`, body: `${ev.name} is expected to bring ${what} to your area from about ${at}.` };
    }
  }
}

/** C1 with a content-addressed cache so each distinct message is translated once. */
async function localize(msg: Msg): Promise<{ si: Msg; ta: Msg } | null> {
  const key = createHash("sha1").update(`${msg.title}\n${msg.body}`).digest("hex");
  const ref = db.doc(`l10nCache/${key}`);
  const hit = await ref.get();
  if (hit.exists) return hit.data() as { si: Msg; ta: Msg };
  const res = await generateJson<{ si: Msg; ta: Msg }>("C1", "c1_localize", "Localized", { context: msg });
  if (!res?.data?.si?.title || !res.data.ta?.title) return null;
  await ref.set({ si: res.data.si, ta: res.data.ta, model: res.model, at: Date.now() });
  return res.data;
}

export function cardsFor(level: Level): Record<Lang, GuidanceCard[]> {
  const pick = GUIDANCE.cards.filter((c) => c.when.includes(level as never) || c.when.includes("SOS") || c.when.includes("WAITING"));
  const out = { en: [], si: [], ta: [] } as Record<Lang, GuidanceCard[]>;
  for (const c of pick) {
    for (const l of ["en", "si", "ta"] as Lang[]) {
      out[l].push({ id: c.id, when: c.when as GuidanceCard["when"], icon: c.icon, title: c[l].title, text: c[l].text });
    }
  }
  return out;
}

function decodeGeohash(gh: string): { lat: number; lng: number } {
  const base32 = "0123456789bcdefghjkmnpqrstuvwxyz";
  let even = true; const lat = [-90, 90], lng = [-180, 180];
  for (const ch of gh) {
    const cd = base32.indexOf(ch);
    for (let mask = 16; mask; mask >>= 1) {
      const r = even ? lng : lat;
      const mid = (r[0] + r[1]) / 2;
      if (cd & mask) r[0] = mid; else r[1] = mid;
      even = !even;
    }
  }
  return { lat: (lat[0] + lat[1]) / 2, lng: (lng[0] + lng[1]) / 2 };
}

export async function loadHazards(): Promise<HazardLayer[]> {
  const s = await db.collection("hazardLayers").get();
  return s.docs.map((d) => ({ id: d.id, kind: d.get("kind"), name: d.get("name"), geometry: JSON.parse(d.get("geojson")) }));
}

export async function loadShelters(): Promise<PackShelter[]> {
  const s = await db.collection("shelters").get();
  return s.docs
    .filter((d) => d.get("status") !== "closed")
    .map((d) => ({ id: d.id, name: d.get("name"), nameSi: d.get("nameSi"), nameTa: d.get("nameTa"), lat: d.get("location").latitude, lng: d.get("location").longitude }));
}

export async function loadTrack(eventId: string): Promise<TrackPoint[]> {
  const s = await db.collection(`events/${eventId}/track`).orderBy("t").get();
  return s.docs.map((d) => d.data() as TrackPoint);
}

/** Rebuild zones for an event and refresh every affected user's risk pack. */
export async function recomputeRisk(eventId: string): Promise<{ zones: number; users: number; notified: number }> {
  const ev = await getEvent(eventId);
  if (!ev || ev.status === "closed") return { zones: 0, users: 0, notified: 0 };
  const now = eventNow(ev.clock);
  const [track, hazards, shelters] = await Promise.all([loadTrack(eventId), loadHazards(), loadShelters()]);
  const zones = buildZones(track, hazards, now);
  const version = (ev.zonesVersion ?? 0) + 1;

  // Replace zone docs.
  const old = await db.collection(`events/${eventId}/zones`).get();
  const keep = new Set(zones.map((z) => z.zoneId));
  await commitAll([
    ...old.docs.filter((d) => !keep.has(d.id)).map((d) => (b: FirebaseFirestore.WriteBatch) => b.delete(d.ref)),
    ...zones.map((z) => (b: FirebaseFirestore.WriteBatch) => b.set(db.doc(`events/${eventId}/zones/${z.zoneId}`), { ...z, version })),
    (b: FirebaseFirestore.WriteBatch) => b.update(db.doc(`events/${eventId}`), { zonesVersion: version, updatedAt: Date.now() }),
  ]);

  // Users near the outermost zones (coarse geohash only; exact GPS stays on the phone).
  const users = await usersNear(zones);
  let notified = 0;
  const l10n = new Map<string, { si: Msg; ta: Msg } | null>();
  for (const u of users) {
    try {
      const sent = await buildRiskPack(ev, eventId, version, u, zones, shelters, now, l10n);
      if (sent) notified++;
    } catch (e) {
      logger.error("buildRiskPack failed", { uid: u.uid, err: String(e) });
    }
  }
  logger.info("recomputeRisk", { eventId, zones: zones.length, users: users.length, notified, version });
  return { zones: zones.length, users: users.length, notified };
}

interface UserRow { uid: string; lang: Lang; household: Household; geohash: string; fcmTokens: string[] }

async function usersNear(zones: ZoneDoc[]): Promise<UserRow[]> {
  if (!zones.length) return [];
  const minLng = Math.min(...zones.map((z) => z.bbox[0])), minLat = Math.min(...zones.map((z) => z.bbox[1]));
  const maxLng = Math.max(...zones.map((z) => z.bbox[2])), maxLat = Math.max(...zones.map((z) => z.bbox[3]));
  const center: [number, number] = [(minLat + maxLat) / 2, (minLng + maxLng) / 2];
  const radiusM = distanceBetween(center, [maxLat, maxLng]) * 1000 + 50_000;
  const seen = new Map<string, UserRow>();
  for (const [start, end] of geohashQueryBounds(center, radiusM)) {
    const q = await db.collection("users").orderBy("lastGeohash").startAt(start).endAt(end).get();
    for (const d of q.docs) {
      const gh = d.get("lastGeohash") as string;
      if (!gh) continue;
      seen.set(d.id, {
        uid: d.id,
        lang: (d.get("lang") as Lang) ?? "en",
        household: { people: 1, children: 0, elderly: 0, mobilityImpaired: 0, pets: 0, ...(d.get("household") ?? {}) },
        geohash: gh,
        fcmTokens: d.get("fcmTokens") ?? [],
      });
    }
  }
  return [...seen.values()];
}

export async function buildRiskPack(
  ev: EventDoc, eventId: string, version: number, u: UserRow, allZones: ZoneDoc[], allShelters: PackShelter[], now: number,
  l10n: Map<string, { si: Msg; ta: Msg } | null> = new Map(),
): Promise<boolean> {
  const p = decodeGeohash(u.geohash);
  const zones = zonesNear(allZones, p.lat, p.lng, 50);
  const shelters = [...allShelters].sort((a, b) => haversineKm(p, a) - haversineKm(p, b)).slice(0, 5);
  const risk = evaluateRisk(p, u.household, zones, shelters, now);
  const top = risk.zoneId ? zones.find((z) => z.zoneId === risk.zoneId) ?? null : null;

  const en = zoneMessage(ev, top);
  const key = `${en.title}|${en.body}`;
  if (!l10n.has(key)) l10n.set(key, await localize(en));
  const loc = l10n.get(key);

  const pack: RiskPack = {
    eventId, eventName: ev.name, version, generatedAt: Date.now(),
    level: risk.level, eta: risk.etaMin, leaveBy: risk.leaveBy, impactAt: risk.impactAt, reasons: risk.reasons,
    zones: zones.map(({ zoneId, level, hazard, geojson, impactAt }) => ({ zoneId, level, hazard, geojson, impactAt })),
    shelters,
    guidance: cardsFor(risk.level),
    messages: { en, si: loc?.si ?? en, ta: loc?.ta ?? en },
    localizedBy: loc ? "cloud" : "bundled",
    clock: ev.clock,
  };

  const ref = db.doc(`users/${u.uid}/riskPack/current`);
  const prev = await ref.get();
  const prevLevel = prev.exists ? (prev.get("level") as Level) : null;
  await ref.set(pack);

  if (!isEscalation(prevLevel, risk.level) || !u.fcmTokens.length) return false;
  const m = pack.messages[u.lang] ?? en;
  const leave = risk.leaveBy ? ` Leave by ${hhmm(risk.leaveBy)}.` : "";
  try {
    const res = await messaging().sendEachForMulticast({
      tokens: u.fcmTokens,
      notification: { title: `${risk.level} · ${m.title}`, body: m.body + (u.lang === "en" ? leave : "") },
      data: { type: "risk", eventId, level: risk.level, leaveBy: String(risk.leaveBy ?? ""), version: String(version) },
      android: { priority: "high", notification: { channelId: "risk_alerts", priority: LEVEL_ORDER[risk.level] >= 3 ? "max" : "high" } },
      apns: { payload: { aps: { sound: "default", "interruption-level": risk.level === "DANGER" ? "time-sensitive" : "active" } } },
      webpush: { notification: { requireInteraction: risk.level === "DANGER" } },
    });
    const bad = res.responses.map((r, i) => (r.success ? null : u.fcmTokens[i])).filter(Boolean);
    if (bad.length) await db.doc(`users/${u.uid}`).update({ fcmTokens: u.fcmTokens.filter((t) => !bad.includes(t)) });
  } catch (e) {
    logger.warn("FCM failed", { uid: u.uid, err: String(e) });
  }
  return true;
}
