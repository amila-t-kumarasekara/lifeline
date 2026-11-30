// Lifeline Cloud Functions (2nd gen, asia-south1). See plan §8.
import { onCall, HttpsError, type CallableRequest } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { onDocumentCreated, onDocumentWritten } from "firebase-functions/v2/firestore";
import { getAuth } from "firebase-admin/auth";
import { eventNow } from "@lifeline/shared";
import { db, activeEvents, getEvent, logger, GEMINI_API_KEY, isEmulator } from "./core";
import { control, tick, type ReplayAction } from "./replay";
import { processReport, processSms } from "./reports";
import { generateSitrep as genSitrep } from "./sitrep";
import { buildRiskPack, loadShelters, localize, recomputeRisk as recompute } from "./risk/riskpack";
import { sendWarning as broadcastWarning, validateWarning } from "./alerts";
import { impactSweep as sweep } from "./sweep";
import type { ZoneDoc } from "./risk/zones";

const secrets = isEmulator() ? [] : [GEMINI_API_KEY];
const enforceAppCheck = !isEmulator() && process.env.ENFORCE_APP_CHECK !== "false";

function requireCoordinator(req: CallableRequest) {
  if (!req.auth?.token?.coordinator) throw new HttpsError("permission-denied", "Coordinator only");
}

/** Every minute: advance replay events, sweep live events. */
export const replayTick = onSchedule({ schedule: "every 1 minutes", secrets, timeoutSeconds: 300 }, async () => {
  for (const ev of await activeEvents()) {
    try {
      if (ev.mode === "replay") await tick(ev.id);
      else await sweep(ev.id, Date.now());
    } catch (e) { logger.error("tick failed", { id: ev.id, err: String(e) }); }
  }
});

/** Replay controls for /ops/replay. */
export const advanceReplay = onCall({ secrets, enforceAppCheck, invoker: "public", timeoutSeconds: 300 }, async (req) => {
  requireCoordinator(req);
  return control(req.data as ReplayAction);
});

/** Coordinator "Send warning": realtime alert + FCM to everyone, or to users inside a radius. */
export const sendWarning = onCall({ secrets, enforceAppCheck, invoker: "public", timeoutSeconds: 300 }, async (req) => {
  requireCoordinator(req);
  let input;
  try { input = validateWarning(req.data); } catch (e) { throw new HttpsError("invalid-argument", String((e as Error).message)); }
  return broadcastWarning(input, req.auth!.uid, localize);
});

/** Manual recompute (also used by track edits in live mode). */
export const recomputeRisk = onCall({ secrets, enforceAppCheck, invoker: "public", timeoutSeconds: 300 }, async (req) => {
  requireCoordinator(req);
  return recompute(String(req.data?.eventId));
});

export const onTrackWritten = onDocumentWritten({ document: "events/{eventId}/track/{pointId}", secrets }, async (e) => {
  const ev = await getEvent(e.params.eventId);
  if (ev?.mode === "live") await recompute(e.params.eventId);
});

/** Every 5 min for live events (replays sweep inside tick). */
export const impactSweep = onSchedule({ schedule: "every 5 minutes" }, async () => {
  for (const ev of await activeEvents()) if (ev.mode === "live") await sweep(ev.id, eventNow(ev.clock));
});

export const onReportCreated = onDocumentCreated({ document: "reports/{id}", secrets, timeoutSeconds: 120 }, async (e) => {
  const data = e.data?.data();
  if (!data) return;
  try { await processReport(e.params.id, data as never); }
  catch (err) { logger.error("processReport failed", { id: e.params.id, err: String(err) }); }
});

export const onSmsReceived = onDocumentCreated({ document: "smsInbox/{id}", secrets }, async (e) => {
  const data = e.data?.data();
  if (data) await processSms(e.params.id, data as never);
});

export const generateSitrep = onSchedule({ schedule: "every 15 minutes", secrets, timeoutSeconds: 120 }, async () => {
  for (const ev of await activeEvents()) if (ev.status !== "watch") await genSitrep(ev.id);
});

export const generateSitrepNow = onCall({ secrets, enforceAppCheck, invoker: "public", timeoutSeconds: 120 }, async (req) => {
  requireCoordinator(req);
  return { text: await genSitrep(String(req.data?.eventId)) };
});

/**
 * A user's coarse location (geohash-6) changed, or they just onboarded: build their pack now
 * so they don't wait for the next recompute.
 */
export const onUserWritten = onDocumentWritten({ document: "users/{uid}", secrets }, async (e) => {
  const before = e.data?.before?.data();
  const after = e.data?.after?.data();
  if (!after?.lastGeohash) return;
  if (before?.lastGeohash === after.lastGeohash && JSON.stringify(before?.household) === JSON.stringify(after.household) && before?.lang === after.lang) return;
  const shelters = await loadShelters();
  for (const ev of await activeEvents()) {
    const zones = (await db.collection(`events/${ev.id}/zones`).get()).docs.map((d) => d.data() as ZoneDoc);
    await buildRiskPack(ev, ev.id, ev.zonesVersion ?? 0, {
      uid: e.params.uid, lang: after.lang ?? "en",
      household: { people: 1, children: 0, elderly: 0, mobilityImpaired: 0, pets: 0, ...(after.household ?? {}) },
      geohash: after.lastGeohash, fcmTokens: after.fcmTokens ?? [],
    }, zones, shelters, eventNow(ev.clock));
  }
});

/**
 * Sets coordinator / gateway claims. Allowed for existing coordinators, or for anyone
 * when no coordinator exists yet and the caller presents BOOTSTRAP_SECRET (first-time setup).
 */
export const setRoles = onCall({ enforceAppCheck, invoker: "public" }, async (req) => {
  const { uid, email, coordinator, gateway, bootstrap } = req.data ?? {};
  const isCoord = !!req.auth?.token?.coordinator;
  const bootOk = bootstrap && process.env.BOOTSTRAP_SECRET && bootstrap === process.env.BOOTSTRAP_SECRET;
  if (!isCoord && !bootOk) throw new HttpsError("permission-denied", "Coordinator only");
  const auth = getAuth();
  const target = uid ? await auth.getUser(uid) : await auth.getUserByEmail(String(email));
  await auth.setCustomUserClaims(target.uid, { ...(target.customClaims ?? {}), coordinator: !!coordinator, gateway: !!gateway });
  return { uid: target.uid, coordinator: !!coordinator, gateway: !!gateway };
});
