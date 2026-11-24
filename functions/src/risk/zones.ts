// Zone construction (plan §9). Deterministic geometry, no AI.
import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";
import type { Hazard, Level, PackZone } from "@lifeline/shared";

export interface TrackPoint { t: number; lat: number; lng: number; windKt: number; radiusKm: number }
export interface HazardLayer { id: string; kind: Hazard | "coastal"; name?: string; geometry: Polygon | MultiPolygon }

type Poly = Feature<Polygon | MultiPolygon>;

export interface ZoneDoc extends PackZone {
  bbox: [number, number, number, number];
  name?: string;
  windowStart?: number;
}

const STEP_MS = 15 * 60_000;
const WINDOW_MS = 3 * 3600_000;
const LEVELS: Array<{ level: Exclude<Level, "SAFE">; k: number }> = [
  { level: "DANGER", k: 1 },
  { level: "WARNING", k: 2 },
  { level: "WATCH", k: 3 },
];

/** Interpolate the track to 15-minute steps (linear in lat/lng/radius). */
export function interpolateTrack(track: TrackPoint[], step = STEP_MS): TrackPoint[] {
  const pts = [...track].sort((a, b) => a.t - b.t);
  const out: TrackPoint[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    for (let t = a.t; t < b.t; t += step) {
      const f = (t - a.t) / (b.t - a.t);
      out.push({
        t,
        lat: a.lat + (b.lat - a.lat) * f,
        lng: a.lng + (b.lng - a.lng) * f,
        windKt: a.windKt + (b.windKt - a.windKt) * f,
        radiusKm: a.radiusKm + (b.radiusKm - a.radiusKm) * f,
      });
    }
  }
  if (pts.length) out.push(pts[pts.length - 1]);
  return out;
}

function unionAll(polys: Poly[]): Poly | null {
  const valid = polys.filter(Boolean);
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  return (turf.union(turf.featureCollection(valid)) as Poly | null) ?? null;
}

function round(geom: Polygon | MultiPolygon): Polygon | MultiPolygon {
  const r = (c: number[]) => [Math.round(c[0] * 1e4) / 1e4, Math.round(c[1] * 1e4) / 1e4];
  if (geom.type === "Polygon") return { type: "Polygon", coordinates: geom.coordinates.map((ring) => ring.map(r)) };
  return { type: "MultiPolygon", coordinates: geom.coordinates.map((p) => p.map((ring) => ring.map(r))) };
}

function toZone(f: Poly, zoneId: string, level: Exclude<Level, "SAFE">, hazard: Hazard, impactAt: number, extra: Partial<ZoneDoc> = {}): ZoneDoc {
  const simple = turf.simplify(f, { tolerance: 0.004, highQuality: false }) as Poly;
  const geom = round(simple.geometry);
  const bbox = turf.bbox(simple) as [number, number, number, number];
  return { zoneId, level, hazard, geojson: JSON.stringify(geom), impactAt, bbox, ...extra };
}

/**
 * Build wind zones (time-windowed so every area keeps its earliest impact time) and
 * hazard zones (flood/landslide polygons touching the WARNING swath become DANGER).
 * Only steps from `fromT` onward are used (the storm's past no longer threatens anyone).
 */
export function buildZones(track: TrackPoint[], hazards: HazardLayer[], fromT: number): ZoneDoc[] {
  const steps = interpolateTrack(track).filter((s) => s.t >= fromT - STEP_MS);
  if (!steps.length) return [];
  const zones: ZoneDoc[] = [];
  const t0 = steps[0].t;
  const windows = new Map<number, TrackPoint[]>();
  for (const s of steps) {
    const w = Math.floor((s.t - t0) / WINDOW_MS);
    if (!windows.has(w)) windows.set(w, []);
    windows.get(w)!.push(s);
  }
  const ordered = [...windows.entries()].sort((a, b) => a[0] - b[0]);
  const warningWindows: Array<{ poly: Poly; impactAt: number }> = [];

  for (const { level, k } of LEVELS) {
    let covered: Poly | null = null;
    for (const [w, pts] of ordered) {
      const circles = pts.map((p) => turf.circle([p.lng, p.lat], p.radiusKm * k, { steps: 32, units: "kilometers" }) as Poly);
      const swath = unionAll(circles);
      if (!swath) continue;
      const fresh: Poly | null = covered ? ((turf.difference(turf.featureCollection([swath, covered])) as Poly | null) ?? null) : swath;
      covered = covered ? unionAll([covered, swath]) : swath;
      if (!fresh || turf.area(fresh) < 1e6) continue; // < 1 km² slivers
      const impactAt = pts[0].t;
      zones.push(toZone(fresh, `wind-${level.toLowerCase()}-${w}`, level, "wind", impactAt, { windowStart: impactAt }));
      if (level === "WARNING") warningWindows.push({ poly: swath, impactAt });
    }
  }

  for (const h of hazards) {
    if (h.kind !== "flood" && h.kind !== "landslide") continue;
    const hf = turf.feature(h.geometry) as Poly;
    const hit = warningWindows.filter((w) => turf.booleanIntersects(hf, w.poly)).sort((a, b) => a.impactAt - b.impactAt)[0];
    if (!hit) continue;
    zones.push(toZone(hf, `hz-${h.id}`, "DANGER", h.kind, hit.impactAt, { name: h.name }));
  }
  return zones;
}

/** Zones whose bbox comes within `km` of a point (for slimming a risk pack). */
export function zonesNear(zones: ZoneDoc[], lat: number, lng: number, km = 50): ZoneDoc[] {
  const dLat = km / 111, dLng = km / (111 * Math.cos((lat * Math.PI) / 180));
  return zones.filter((z) => z.bbox[0] - dLng <= lng && lng <= z.bbox[2] + dLng && z.bbox[1] - dLat <= lat && lat <= z.bbox[3] + dLat);
}
