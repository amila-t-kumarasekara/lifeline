// Deterministic per-user risk evaluation. AI explains risk; this code calculates it.
// Runs in Cloud Functions, in the web PWA, and (ported) on Android + iOS — offline, no model.
// Ports: android/app/src/main/java/app/lifeline/core/Risk.kt, ios/Lifeline/Core/Risk.swift
// Fixtures shared by all three: shared/risk/test-fixtures.json
import type { Household, LatLng, Level, NearestShelter, PackShelter, PackZone, PolygonGeometry, RiskState } from "../types";
import { LEVEL_ORDER } from "../types";

export interface RiskConfig {
  bufferDefaultMin: number;     // Remote Config risk_buffer_min_default
  bufferVulnerableMin: number;  // Remote Config risk_buffer_min_vulnerable
  walkKmhDefault: number;
  walkKmhVulnerable: number;
  /** straight-line distance × detour factor ≈ walking distance */
  detourFactor: number;
}

export const DEFAULT_RISK_CONFIG: RiskConfig = {
  bufferDefaultMin: 60,
  bufferVulnerableMin: 120,
  walkKmhDefault: 4.5,
  walkKmhVulnerable: 3,
  detourFactor: 1.3,
};

const R_EARTH_KM = 6371.0088;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing from a to b, degrees clockwise from north (0–360). */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Ray casting on a ring of [lng, lat] pairs. */
export function pointInRing(p: LatLng, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if (yi > p.lat !== yj > p.lat && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointInPolygonRings(p: LatLng, rings: number[][][]): boolean {
  if (!rings.length || !pointInRing(p, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (pointInRing(p, rings[k])) return false; // holes
  return true;
}

export function pointInGeometry(p: LatLng, g: PolygonGeometry): boolean {
  if (g.type === "Polygon") return pointInPolygonRings(p, g.coordinates);
  return g.coordinates.some((poly) => pointInPolygonRings(p, poly));
}

export function isVulnerable(h: Household): boolean {
  return h.elderly > 0 || h.mobilityImpaired > 0;
}

export function nearestShelter(p: LatLng, shelters: PackShelter[]): NearestShelter | null {
  let best: NearestShelter | null = null;
  for (const s of shelters) {
    const d = haversineKm(p, s);
    if (!best || d < best.distanceKm) best = { ...s, distanceKm: d, bearingDeg: bearingDeg(p, s) };
  }
  return best;
}

const geomCache = new Map<string, PolygonGeometry>();
function parseGeom(geojson: string): PolygonGeometry {
  let g = geomCache.get(geojson);
  if (!g) {
    g = JSON.parse(geojson) as PolygonGeometry;
    if (geomCache.size > 500) geomCache.clear();
    geomCache.set(geojson, g);
  }
  return g;
}

/**
 * Evaluate one person's risk at `now` against cached zones.
 * Highest level wins; among equal levels, the earliest impact wins.
 */
export function evaluateRisk(
  point: LatLng,
  household: Household,
  zones: PackZone[],
  shelters: PackShelter[],
  now: number,
  cfg: RiskConfig = DEFAULT_RISK_CONFIG,
): RiskState {
  const vulnerable = isVulnerable(household);
  const bufferMin = vulnerable ? cfg.bufferVulnerableMin : cfg.bufferDefaultMin;
  const shelter = nearestShelter(point, shelters);

  let hit: PackZone | null = null;
  for (const z of zones) {
    if (!pointInGeometry(point, parseGeom(z.geojson))) continue;
    if (
      !hit ||
      LEVEL_ORDER[z.level] > LEVEL_ORDER[hit.level] ||
      (z.level === hit.level && z.impactAt < hit.impactAt)
    ) hit = z;
  }

  const reasons: string[] = [];
  if (!hit) {
    return {
      level: "SAFE", hazard: null, zoneId: null, impactAt: null, etaMin: null, leaveBy: null,
      minutesToLeave: null, travelMin: null, bufferMin, nearestShelter: shelter, reasons,
    };
  }

  const level: Level = hit.level;
  const etaMin = Math.round((hit.impactAt - now) / 60_000);
  let travelMin: number | null = null;
  if (shelter) {
    const speed = vulnerable ? cfg.walkKmhVulnerable : cfg.walkKmhDefault;
    travelMin = Math.ceil(((shelter.distanceKm * cfg.detourFactor) / speed) * 60);
  }
  const leaveBy = hit.impactAt - ((travelMin ?? 0) + bufferMin) * 60_000;
  const minutesToLeave = Math.round((leaveBy - now) / 60_000);

  reasons.push(`zone:${hit.hazard}:${hit.level}`);
  if (etaMin <= 0) reasons.push("impact_now");
  if (vulnerable) reasons.push("household_vulnerable");
  if (household.children > 0) reasons.push("children");
  if (minutesToLeave <= 0 && etaMin > 0) reasons.push("leave_now");
  if (shelter && shelter.distanceKm > 5) reasons.push("shelter_far");

  return {
    level, hazard: hit.hazard, zoneId: hit.zoneId, impactAt: hit.impactAt, etaMin,
    leaveBy, minutesToLeave, travelMin, bufferMin, nearestShelter: shelter, reasons,
  };
}

/** True if moving from `prev` to `next` is a change the user must be told about. */
export function isEscalation(prev: Level | null | undefined, next: Level): boolean {
  return LEVEL_ORDER[next] > LEVEL_ORDER[prev ?? "SAFE"];
}
