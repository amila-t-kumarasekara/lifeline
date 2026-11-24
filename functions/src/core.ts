// Shared backend plumbing: Admin SDK, region/options, config params, small helpers.
import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore, GeoPoint, Timestamp, FieldValue } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { setGlobalOptions } from "firebase-functions/v2";
import { defineSecret, defineString, defineInt } from "firebase-functions/params";
import { logger } from "firebase-functions";
import type { EventClock } from "@lifeline/shared";

if (!getApps().length) initializeApp();

export const REGION = "asia-south1";
setGlobalOptions({ region: REGION, maxInstances: 10 });

export const db = getFirestore();
db.settings({ ignoreUndefinedProperties: true });
export const messaging = () => getMessaging();
export { GeoPoint, Timestamp, FieldValue, logger };

/** Gemini API key (optional). Without it the backend uses Vertex AI with the project's service account. */
export const GEMINI_API_KEY = defineSecret("GEMINI_API_KEY");
export const CLOUD_MODEL = defineString("CLOUD_MODEL", { default: "gemini-3.5-flash-lite" });
export const SITREP_MODEL = defineString("SITREP_MODEL", { default: "gemini-3.5-flash" });
export const VERTEX_LOCATION = defineString("VERTEX_LOCATION", { default: "global" });
export const SOS_RATE_LIMIT = defineInt("SOS_RATE_LIMIT_PER_10MIN", { default: 5 });

export const isEmulator = () => process.env.FUNCTIONS_EMULATOR === "true";

export interface EventDoc {
  name: string;
  type: "cyclone";
  status: "watch" | "active" | "impact" | "closed";
  mode: "live" | "replay";
  clock: EventClock;
  /** event-time of track offset 0 */
  trackT0: number;
  landfallAt: number;
  damagingRadiusKm: number;
  zonesVersion: number;
  updatedAt: number;
}

export async function getEvent(eventId: string): Promise<(EventDoc & { id: string }) | null> {
  const s = await db.doc(`events/${eventId}`).get();
  return s.exists ? ({ id: s.id, ...(s.data() as EventDoc) }) : null;
}

export async function activeEvents(): Promise<(EventDoc & { id: string })[]> {
  const q = await db.collection("events").where("status", "in", ["watch", "active", "impact"]).get();
  return q.docs.map((d) => ({ id: d.id, ...(d.data() as EventDoc) }));
}

export function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** Commit many writes in batches of ≤ 450 operations. */
export async function commitAll(ops: Array<(b: FirebaseFirestore.WriteBatch) => void>) {
  for (const group of chunk(ops, 450)) {
    const b = db.batch();
    group.forEach((op) => op(b));
    await b.commit();
  }
}
