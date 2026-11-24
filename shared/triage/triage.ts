// Deterministic urgency score and dedupe (plan §8.1, §8.2). The model never decides urgency.
import type { LatLng, SosFields } from "../types";
import { haversineKm } from "../risk/risk";

export interface UrgencyInput {
  fields: SosFields;
  inDangerZone: boolean;
  deviceCreatedAt: number;
  now: number;
}

export function urgencyScore({ fields: f, inDangerZone, deviceCreatedAt, now }: UrgencyInput): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let s = 0;
  if ((f.waterLevel ?? 0) >= 3) { s += 30; reasons.push("water_waist_or_higher"); }
  if ((f.injured ?? 0) > 0) { s += 25; reasons.push("injured"); }
  if ((f.mobilityImpaired ?? 0) > 0 || (f.elderly ?? 0) > 0) { s += 15; reasons.push("elderly_or_mobility"); }
  if ((f.children ?? 0) > 0) { s += 10; reasons.push("children"); }
  if (inDangerZone) { s += 10; reasons.push("in_danger_zone"); }
  const people = Math.min(f.people ?? 1, 6);
  s += (5 * people / 6) * 2;
  if (people >= 4) reasons.push("many_people");
  const ageMin = Math.max(0, (now - deviceCreatedAt) / 60_000);
  const boost = Math.min(1, ageMin / 120);
  s += 10 * boost;
  if (boost >= 0.5) reasons.push("waiting_long");
  if (f.situation === "trapped" || f.situation === "landslide") { s += 10; reasons.push(`situation_${f.situation}`); }
  return { score: Math.round(Math.max(0, Math.min(100, s))), reasons };
}

export interface DedupeCandidate {
  id: string;
  uid?: string;
  point: LatLng;
  deviceCreatedAt: number;
  people?: number;
  status: string;
}

/**
 * Find the report that `r` duplicates: same uid, or within 150 m and 30 min with household size ±1.
 * Returns the oldest matching original (never a report already marked duplicate).
 */
export function findDuplicate(r: DedupeCandidate, others: DedupeCandidate[]): DedupeCandidate | null {
  const matches = others.filter((o) => {
    if (o.id === r.id || o.status === "duplicate" || o.status === "resolved") return false;
    if (r.uid && o.uid && r.uid === o.uid) return true;
    const near = haversineKm(r.point, o.point) <= 0.15;
    const close = Math.abs(r.deviceCreatedAt - o.deviceCreatedAt) <= 30 * 60_000;
    const sameSize = r.people == null || o.people == null || Math.abs(r.people - o.people) <= 1;
    return near && close && sameSize;
  });
  matches.sort((a, b) => a.deviceCreatedAt - b.deviceCreatedAt);
  return matches[0] ?? null;
}

/** Merge newly-learned fields from a duplicate into the original (never overwrite with less info). */
export function mergeFields(orig: SosFields, dup: SosFields): SosFields {
  const out: SosFields = { ...orig, missing: [...(orig.missing ?? [])] };
  const numeric = ["people", "children", "elderly", "mobilityImpaired", "injured", "waterLevel"] as const;
  for (const k of numeric) {
    const v = dup[k];
    if (v != null) out[k] = Math.max(out[k] ?? 0, v);
  }
  if (dup.situation && (!out.situation || out.situation === "other")) out.situation = dup.situation;
  if (dup.landmark && !out.landmark) out.landmark = dup.landmark;
  if (dup.needs?.length) out.needs = Array.from(new Set([...(out.needs ?? []), ...dup.needs]));
  if (dup.note && dup.note !== out.note) out.note = [out.note, dup.note].filter(Boolean).join(" | ").slice(0, 200);
  out.missing = out.missing.filter((m) => out[m as keyof SosFields] == null);
  return out;
}
