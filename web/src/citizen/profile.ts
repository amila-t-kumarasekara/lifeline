import { doc, setDoc, arrayUnion, GeoPoint } from "firebase/firestore";
import { geohashForLocation } from "geofire-common";
import type { Household, Intent, LatLng, Level } from "@lifeline/shared";
import { auth, db } from "../firebase";

export interface Profile {
  onboarded: boolean;
  household: Household;
  consent: boolean;
  /** demo location overrides GPS (judges are not in Sri Lanka) */
  demoPoint: LatLng | null;
  intent: Intent;
  battery: boolean;
}

export const DEFAULT_PROFILE: Profile = {
  onboarded: false,
  household: { people: 3, children: 1, elderly: 1, mobilityImpaired: 1, pets: 0 },
  consent: true,
  demoPoint: null,
  intent: "unknown",
  battery: false,
};

export const DEMO_PLACES: Array<{ name: string; point: LatLng }> = [
  { name: "Kolonnawa (Kelani flood plain)", point: { lat: 6.9445, lng: 79.8990 } },
  { name: "Kelaniya", point: { lat: 6.9560, lng: 79.9170 } },
  { name: "Kandy (Hantana slopes)", point: { lat: 7.2700, lng: 80.6300 } },
  { name: "Colombo Fort", point: { lat: 6.9344, lng: 79.8428 } },
  { name: "Jaffna (outside the path)", point: { lat: 9.6615, lng: 80.0255 } },
];

/** Coarse location only (geohash-6 ≈ 1 km): enough to target a risk pack; exact GPS stays on the device. */
export async function syncProfile(p: Profile, lang: string, point: LatLng | null) {
  const u = auth.currentUser;
  if (!u) return;
  await setDoc(doc(db, "users", u.uid), {
    lang,
    household: p.household,
    consent: { shareLocationInDanger: p.consent, sharedAt: Date.now() },
    platform: "web",
    intent: p.intent,
    ...(point ? { lastGeohash: geohashForLocation([point.lat, point.lng], 6), lastSeenAt: Date.now() } : {}),
    updatedAt: Date.now(),
  }, { merge: true });
}

export async function addFcmToken(token: string) {
  const u = auth.currentUser;
  if (u) await setDoc(doc(db, "users", u.uid), { fcmTokens: arrayUnion(token) }, { merge: true });
}

/** Precise location to responders — only with consent and only while inside a zone. */
export async function shareLocation(eventId: string, point: LatLng, accuracyM: number, level: Level, intent: Intent, eventTime: number) {
  const u = auth.currentUser;
  if (!u) return;
  await setDoc(doc(db, "locations", u.uid), {
    eventId, point: new GeoPoint(point.lat, point.lng),
    geohash: geohashForLocation([point.lat, point.lng]), accuracyM: Math.round(accuracyM), level, intent,
    updatedAt: eventTime, expiresAt: new Date(Date.now() + 14 * 24 * 3600_000),
  });
}
