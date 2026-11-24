// Deterministic demo population for the replay: synthetic residents (for the "didn't evacuate" layer)
// and a scripted stream of SOS messages (app, SMS packet, SMS free text). Everything is marked synthetic.
import evalSet from "../../shared/eval/sos-eval.json";
import flood from "../../data/hazard-layers/flood.geojson";
import landslide from "../../data/hazard-layers/landslide.geojson";
import { encodePacket, pointInGeometry, rulesExtract, type Household, type Intent, type PolygonGeometry, type SosFields } from "@lifeline/shared";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Area { id: string; geom: PolygonGeometry; weight: number }
const AREAS: Area[] = [
  ...flood.features.map((f) => ({ id: f.properties.id, geom: f.geometry as PolygonGeometry, weight: f.properties.id.startsWith("flood-kelani") ? 4 : 1.5 })),
  ...landslide.features.map((f) => ({ id: f.properties.id, geom: f.geometry as PolygonGeometry, weight: 1 })),
];

function bbox(g: PolygonGeometry) {
  const ring = g.type === "Polygon" ? g.coordinates[0] : g.coordinates[0][0];
  const xs = ring.map((c) => c[0]), ys = ring.map((c) => c[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

function pointIn(area: Area, r: () => number) {
  const [x0, y0, x1, y1] = bbox(area.geom);
  for (let i = 0; i < 200; i++) {
    const p = { lat: y0 + (y1 - y0) * r(), lng: x0 + (x1 - x0) * r() };
    if (pointInGeometry(p, area.geom)) return p;
  }
  return { lat: (y0 + y1) / 2, lng: (x0 + x1) / 2 };
}

function pickArea(r: () => number): Area {
  const total = AREAS.reduce((s, a) => s + a.weight, 0);
  let x = r() * total;
  for (const a of AREAS) { x -= a.weight; if (x <= 0) return a; }
  return AREAS[0];
}

export interface Resident {
  uid: string;
  point: { lat: number; lng: number };
  household: Household;
  intent: Intent;
  /** minutes (event time) before replay start that the location was last updated */
  ageMin: number;
}

export function residents(n = 60): Resident[] {
  const r = rng(42);
  return Array.from({ length: n }, (_, i) => {
    const a = pickArea(r);
    const people = 1 + Math.floor(r() * 5);
    const x = r();
    return {
      uid: `demo-res-${String(i).padStart(3, "0")}`,
      point: pointIn(a, r),
      household: { people, children: r() < 0.4 ? 1 + Math.floor(r() * 2) : 0, elderly: r() < 0.35 ? 1 : 0, mobilityImpaired: r() < 0.15 ? 1 : 0, pets: r() < 0.3 ? 1 : 0 },
      intent: x < 0.4 ? "staying" : x < 0.7 ? "evacuating" : "unknown",
      ageMin: Math.floor(r() * 300),
    };
  });
}

export interface ScriptedReport {
  id: string;
  offsetH: number;
  channel: "app" | "sms_packet" | "sms_text";
  uid?: string;
  point: { lat: number; lng: number };
  accuracyM: number;
  text: string;
  lang: string;
  fields?: SosFields;
  extractedBy?: "on_device" | "rules";
  packet?: string;
  from?: string;
}

/** ~70 SOS messages spread from just before landfall to 20 h after, with deliberate duplicates. */
export function scriptedReports(trackT0: number, n = 70): ScriptedReport[] {
  const r = rng(7);
  const res = residents();
  const staying = res.filter((x) => x.intent === "staying");
  const out: ScriptedReport[] = [];
  for (let i = 0; i < n; i++) {
    const c = evalSet.cases[Math.floor(r() * evalSet.cases.length)];
    const linked = r() < 0.3 ? staying[Math.floor(r() * staying.length)] : null;
    const point = linked ? { lat: linked.point.lat + (r() - 0.5) * 0.0008, lng: linked.point.lng + (r() - 0.5) * 0.0008 } : pointIn(pickArea(r), r);
    const offsetH = 11 + r() * 20;
    const ch = r();
    const channel: ScriptedReport["channel"] = ch < 0.6 ? "app" : ch < 0.88 ? "sms_packet" : "sms_text";
    const expected = { ...(c.expected as Partial<SosFields>) };
    const fields: SosFields = { ...rulesExtract(c.text), ...expected };
    fields.missing = (["people", "injured", "waterLevel", "situation"] as const).filter((k) => fields[k] == null);
    const base: ScriptedReport = {
      id: `demo-sos-${String(i).padStart(3, "0")}`, offsetH, channel, uid: linked?.uid, point,
      accuracyM: Math.round(5 + r() * 60), text: c.text, lang: c.lang,
    };
    if (channel === "app") {
      // Simulates what the phone did: on-device extraction for English, rules + raw text for others.
      base.extractedBy = c.lang === "en" && r() < 0.85 ? "on_device" : "rules";
      base.fields = base.extractedBy === "on_device" ? fields : rulesExtract(c.text);
    } else if (channel === "sms_packet") {
      base.packet = encodePacket({
        kind: "R", lat: point.lat, lng: point.lng, accuracyM: base.accuracyM, createdAt: trackT0 + offsetH * 3600_000,
        people: fields.people, children: fields.children, elderly: fields.elderly, mobilityImpaired: fields.mobilityImpaired,
        injured: fields.injured, waterLevel: fields.waterLevel, situation: fields.situation,
        note: c.lang === "en" ? c.text : fields.landmark ?? "",
      });
      base.from = `+9477${String(1000000 + Math.floor(r() * 8999999))}`;
    } else {
      base.from = `+9471${String(1000000 + Math.floor(r() * 8999999))}`;
    }
    out.push(base);
    // ~15% get a follow-up duplicate from the same place a few minutes later (dedupe demo).
    if (r() < 0.15) {
      out.push({ ...base, id: `${base.id}-dup`, uid: base.uid, offsetH: offsetH + 0.1 + r() * 0.3,
        point: { lat: point.lat + 0.0004, lng: point.lng - 0.0003 }, text: base.text + " PLEASE HURRY", channel: "app",
        extractedBy: "rules", fields: rulesExtract(base.text), packet: undefined, from: undefined });
    }
  }
  return out.sort((a, b) => a.offsetH - b.offsetH);
}
