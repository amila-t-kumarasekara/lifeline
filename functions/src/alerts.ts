// Warning delivery (two channels, same payload):
//  1. Realtime: a doc in users/{uid}/alerts. Every client keeps a live Firestore listener (a persistent
//     streaming connection — WebChannel on web, gRPC on mobile) on it, so open apps alert within ~1 s,
//     and apps that were offline catch up the moment they reconnect. Works in the Emulator Suite too.
//  2. Push: FCM for apps that are closed / backgrounded (web push, Android, APNs via FCM).
import { distanceBetween, geohashQueryBounds } from "geofire-common";
import { LEVEL_ORDER, type Lang, type Level } from "@lifeline/shared";
import { db, commitAll, messaging, logger, isEmulator } from "./core";

export type AlertSource = "risk" | "broadcast";

export interface AlertPayload {
  source: AlertSource;
  level: Level;
  title: string;
  body: string;
  eventId?: string | null;
  leaveBy?: number | null;
  broadcastId?: string | null;
}

export interface Recipient { uid: string; lang: Lang; fcmTokens: string[] }

/** Localized text per recipient: a function of their language. */
export type AlertText = (lang: Lang) => { title: string; body: string };

const ALERT_TTL_MS = 7 * 24 * 3600_000;

/** Write the realtime alert docs (batched) and fan out FCM. Returns how many users were alerted. */
export async function deliverAlerts(recipients: Recipient[], base: Omit<AlertPayload, "title" | "body">, text: AlertText): Promise<number> {
  if (!recipients.length) return 0;
  const createdAt = Date.now();
  const rows = recipients.map((r) => ({ r, id: db.collection(`users/${r.uid}/alerts`).doc().id, ...text(r.lang) }));
  await commitAll(rows.map(({ r, id, title, body }) => (b: FirebaseFirestore.WriteBatch) => b.set(db.doc(`users/${r.uid}/alerts/${id}`), {
    ...base, title, body, createdAt, expiresAt: new Date(createdAt + ALERT_TTL_MS),
  })));
  await Promise.all(rows.map(({ r, id, title, body }) => pushFcm(r, { ...base, title, body }, id)));
  return rows.length;
}

/**
 * FCM has no emulator: in the Emulator Suite the Admin SDK would call production with no credentials.
 * Skip it there (the realtime channel still delivers) unless FCM_IN_EMULATOR=true and credentials exist.
 */
async function pushFcm(r: Recipient, a: AlertPayload, alertId: string) {
  if (!r.fcmTokens.length) return;
  if (isEmulator() && process.env.FCM_IN_EMULATOR !== "true") return;
  const urgent = LEVEL_ORDER[a.level] >= LEVEL_ORDER.WARNING;
  try {
    // Android and web get DATA-ONLY messages: the app's own handler (FcmService / service worker) always runs and
    // posts with the same id/tag as the live listener, so a backgrounded-but-alive app shows ONE notification.
    // (A top-level `notification` would be auto-shown by the OS alongside the live listener's.) APNs needs an alert.
    const res = await messaging().sendEachForMulticast({
      tokens: r.fcmTokens,
      data: {
        type: a.source, alertId, level: a.level, eventId: a.eventId ?? "",
        leaveBy: String(a.leaveBy ?? ""), broadcastId: a.broadcastId ?? "",
        title: a.title, body: a.body,
      },
      android: { priority: "high", ttl: 6 * 3600_000 },
      apns: {
        headers: { "apns-priority": "10", "apns-collapse-id": a.source },
        payload: { aps: { alert: { title: a.title, body: a.body }, sound: "default", "interruption-level": a.level === "DANGER" ? "time-sensitive" : "active" } },
      },
      webpush: { headers: { Urgency: urgent ? "high" : "normal", TTL: String(6 * 3600) } },
    });
    const bad = res.responses.map((x, i) => (x.success ? null : r.fcmTokens[i])).filter((t): t is string => !!t);
    if (bad.length) await db.doc(`users/${r.uid}`).update({ fcmTokens: r.fcmTokens.filter((t) => !bad.includes(t)) });
  } catch (e) {
    logger.warn("FCM failed", { uid: r.uid, err: String(e) });
  }
}

export function decodeGeohash(gh: string): { lat: number; lng: number } {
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

// ---------------------------------------------------------------------------------------------
// Coordinator broadcast ("Send warning")
// ---------------------------------------------------------------------------------------------

export interface WarningInput {
  level: Level;
  title: string;
  body: string;
  /** omitted → everyone with the app */
  area?: { lat: number; lng: number; radiusKm: number } | null;
  eventId?: string | null;
}

const LEVELS: Level[] = ["SAFE", "WATCH", "WARNING", "DANGER"];

export function validateWarning(d: unknown): WarningInput {
  const x = (d ?? {}) as Record<string, unknown>;
  const level = x.level as Level;
  if (!LEVELS.includes(level)) throw new Error("level must be one of " + LEVELS.join(", "));
  const title = String(x.title ?? "").trim().slice(0, 80);
  const body = String(x.body ?? "").trim().slice(0, 400);
  if (!title || !body) throw new Error("title and body are required");
  let area: WarningInput["area"] = null;
  if (x.area) {
    const a = x.area as Record<string, unknown>;
    const lat = Number(a.lat), lng = Number(a.lng), radiusKm = Number(a.radiusKm);
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && radiusKm > 0 && radiusKm <= 500)) throw new Error("area needs lat, lng and radiusKm (0–500)");
    area = { lat, lng, radiusKm };
  }
  return { level, title, body, area, eventId: x.eventId ? String(x.eventId) : null };
}

async function recipientsIn(area: WarningInput["area"]): Promise<Recipient[]> {
  const row = (d: FirebaseFirestore.QueryDocumentSnapshot): Recipient => ({
    uid: d.id, lang: (d.get("lang") as Lang) ?? "en", fcmTokens: d.get("fcmTokens") ?? [],
  });
  if (!area) return (await db.collection("users").get()).docs.map(row);
  const center: [number, number] = [area.lat, area.lng];
  const seen = new Map<string, Recipient>();
  for (const [start, end] of geohashQueryBounds(center, area.radiusKm * 1000)) {
    const q = await db.collection("users").orderBy("lastGeohash").startAt(start).endAt(end).get();
    for (const d of q.docs) {
      const p = decodeGeohash(d.get("lastGeohash"));
      if (distanceBetween(center, [p.lat, p.lng]) <= area.radiusKm) seen.set(d.id, row(d));
    }
  }
  return [...seen.values()];
}

export async function sendWarning(input: WarningInput, sentBy: string, localize: (m: { title: string; body: string }) => Promise<{ si: { title: string; body: string }; ta: { title: string; body: string } } | null>) {
  const en = { title: input.title, body: input.body };
  const [recipients, loc] = await Promise.all([recipientsIn(input.area), localize(en).catch(() => null)]);
  const ref = db.collection("broadcasts").doc();
  const sent = await deliverAlerts(
    recipients,
    { source: "broadcast", level: input.level, eventId: input.eventId ?? null, broadcastId: ref.id },
    (lang) => (lang === "en" || !loc ? en : loc[lang]),
  );
  await ref.set({
    ...input, area: input.area ?? null, sentBy, sentAt: Date.now(), recipients: sent,
    localizedBy: loc ? "cloud" : "none",
  });
  logger.info("sendWarning", { id: ref.id, level: input.level, recipients: sent });
  return { broadcastId: ref.id, recipients: sent };
}
