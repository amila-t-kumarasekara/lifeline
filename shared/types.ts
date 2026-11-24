// Shared domain types. Kotlin (android/.../core/Model.kt) and Swift (ios/Lifeline/Core/Model.swift) mirror these.

export type Lang = "en" | "si" | "ta";
export const LANGS: Lang[] = ["en", "si", "ta"];

export type Level = "SAFE" | "WATCH" | "WARNING" | "DANGER";
export const LEVEL_ORDER: Record<Level, number> = { SAFE: 0, WATCH: 1, WARNING: 2, DANGER: 3 };

export type Hazard = "wind" | "flood" | "landslide";

export type Situation = "home" | "roof" | "vehicle" | "trapped" | "landslide" | "injury" | "other";
export const SITUATIONS: Situation[] = ["home", "roof", "vehicle", "trapped", "landslide", "injury", "other"];

export type Need = "evacuation" | "medical" | "water" | "food" | "medication" | "shelter";
export type MissingField = "people" | "injured" | "waterLevel" | "situation" | "landmark";

export type Intent = "staying" | "evacuating" | "at_shelter" | "unknown";
export type ReportStatus = "new" | "triaged" | "assigned" | "resolved" | "duplicate";
export type ExtractedBy = "on_device" | "cloud" | "rules";

export interface LatLng { lat: number; lng: number }

export interface Household {
  people: number;
  children: number;
  elderly: number;
  mobilityImpaired: number;
  pets: number;
}

export const DEFAULT_HOUSEHOLD: Household = { people: 1, children: 0, elderly: 0, mobilityImpaired: 0, pets: 0 };

export interface SosFields {
  people?: number;
  children?: number;
  elderly?: number;
  mobilityImpaired?: number;
  injured?: number;
  /** 0 none, 1 ankle, 2 knee, 3 waist, 4 chest/roof */
  waterLevel?: number;
  situation?: Situation;
  landmark?: string;
  needs?: Need[];
  missing: MissingField[];
  /** short free-text note for responders (≤ 40 ASCII chars in the packet) */
  note?: string;
}

/** GeoJSON Polygon or MultiPolygon geometry. */
export type PolygonGeometry =
  | { type: "Polygon"; coordinates: number[][][] }
  | { type: "MultiPolygon"; coordinates: number[][][][] };

export interface PackZone {
  zoneId: string;
  level: Exclude<Level, "SAFE">;
  hazard: Hazard;
  /** GeoJSON geometry serialized as a string (Firestore can't hold nested arrays). */
  geojson: string;
  /** epoch ms */
  impactAt: number;
}

export interface PackShelter { id: string; name: string; nameSi?: string; nameTa?: string; lat: number; lng: number }

export interface GuidanceCard {
  id: string;
  /** which situations this card applies to */
  when: Array<Level | "SOS" | "WAITING">;
  icon: string;
  title: string;
  text: string;
}

export interface RiskPack {
  eventId: string;
  eventName: string;
  version: number;
  generatedAt: number;
  level: Level;
  eta: number | null;       // minutes until impact at generation time
  leaveBy: number | null;   // epoch ms
  impactAt: number | null;  // epoch ms
  reasons: string[];
  zones: PackZone[];
  shelters: PackShelter[];
  guidance: Record<Lang, GuidanceCard[]>;
  messages: Record<Lang, { title: string; body: string }>;
  /** "cloud" when task C1 localized the text, "bundled" when it fell back to app strings */
  localizedBy: "cloud" | "bundled";
  /** event clock anchors so the device can keep time offline during replays */
  clock: { realAnchor: number; simAnchor: number; speed: number; paused?: boolean };
}

export interface NearestShelter extends PackShelter { distanceKm: number; bearingDeg: number }

export interface RiskState {
  level: Level;
  hazard: Hazard | null;
  zoneId: string | null;
  impactAt: number | null;
  etaMin: number | null;
  leaveBy: number | null;
  minutesToLeave: number | null;
  travelMin: number | null;
  bufferMin: number;
  nearestShelter: NearestShelter | null;
  reasons: string[];
}

export interface ReportDoc {
  eventId: string;
  uid?: string;
  source: "app" | "sms" | "manual";
  raw: { text?: string; packet?: string; lang?: Lang; imageRef?: string };
  fields: SosFields;
  point: LatLng;
  geohash: string;
  accuracyM: number;
  deviceCreatedAt: number;
  receivedAt?: number;
  ai: { extractedBy: ExtractedBy; model?: string; latencyMs?: number };
  urgency?: number;
  urgencyReasons?: string[];
  translation?: Partial<Record<Lang, string>>;
  status: ReportStatus;
  clusterId?: string;
  duplicateOf?: string;
  mergedCount?: number;
  assignedTo?: string;
  inDangerZone?: boolean;
}
