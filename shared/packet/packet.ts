// Lifeline rescue packet, protocol LL1. One GSM-7 SMS (≤ 160 chars), human-readable.
//   LL1 R 6.95421,79.91234 a35 t281840 p3 c1 e1 m1 i0 w4 s:roof n:mother cant walk son 4yrs #7F
// Spec: shared/packet/spec.md. Test vectors: shared/packet/test-vectors.json
// Ports: android/app/src/main/java/app/lifeline/core/Packet.kt, ios/Lifeline/Core/Packet.swift
import type { Situation } from "../types";
import { SITUATIONS } from "../types";

export type PacketKind = "R" | "S" | "U";

export interface Packet {
  kind: PacketKind;
  lat: number;
  lng: number;
  accuracyM?: number;
  /** epoch ms of device creation (encoded at minute precision, UTC) */
  createdAt?: number;
  people?: number;
  children?: number;
  elderly?: number;
  mobilityImpaired?: number;
  injured?: number;
  waterLevel?: number;
  situation?: Situation;
  note?: string;
}

export const MAX_SMS = 160;
export const MAX_NOTE = 40;

/** CRC-8 (poly 0x07, init 0x00, no reflection, no xorout) over ASCII bytes. */
export function crc8(s: string): number {
  let crc = 0;
  for (let i = 0; i < s.length; i++) {
    crc ^= s.charCodeAt(i) & 0xff;
    for (let b = 0; b < 8; b++) {
      crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

/** Characters allowed in a note: plain ASCII that is also in the GSM-7 basic set. '#' is reserved. */
const NOTE_ALLOWED = /^[A-Za-z0-9 .,'?!:;()\/+\-=&%*"<>@]$/;

export function sanitizeNote(note: string): string {
  const ascii = note
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split("")
    .map((ch) => (NOTE_ALLOWED.test(ch) ? ch : " "))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  if (ascii.length <= MAX_NOTE) return ascii;
  const cut = ascii.slice(0, MAX_NOTE);
  const sp = cut.lastIndexOf(" ");
  return (sp > 25 ? cut.slice(0, sp) : cut).trim();
}

const pad2 = (n: number) => n.toString().padStart(2, "0");

function encodeTime(ms: number): string {
  const d = new Date(ms);
  return `t${pad2(d.getUTCDate())}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}`;
}

/** Rebuild a full timestamp from DDHHMM: the latest matching time not later than ref + 1 day. */
export function decodeTime(ddhhmm: string, refMs: number): number {
  const dd = +ddhhmm.slice(0, 2), hh = +ddhhmm.slice(2, 4), mm = +ddhhmm.slice(4, 6);
  const ref = new Date(refMs);
  for (let back = 0; back < 3; back++) {
    const y = ref.getUTCFullYear();
    const m = ref.getUTCMonth() - back;
    const daysInMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    if (dd > daysInMonth) continue;
    const t = Date.UTC(y, m, dd, hh, mm);
    if (t <= refMs + 86_400_000) return t;
  }
  return Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), dd, hh, mm);
}

const clampInt = (v: number, max: number) => Math.max(0, Math.min(max, Math.round(v)));

export function encodePacket(p: Packet): string {
  const parts: string[] = ["LL1", p.kind, `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`];
  if (p.accuracyM != null) parts.push(`a${clampInt(p.accuracyM, 9999)}`);
  if (p.createdAt != null) parts.push(encodeTime(p.createdAt));
  if (p.people != null) parts.push(`p${clampInt(p.people, 99)}`);
  if (p.children != null) parts.push(`c${clampInt(p.children, 99)}`);
  if (p.elderly != null) parts.push(`e${clampInt(p.elderly, 99)}`);
  if (p.mobilityImpaired != null) parts.push(`m${clampInt(p.mobilityImpaired, 99)}`);
  if (p.injured != null) parts.push(`i${clampInt(p.injured, 99)}`);
  if (p.waterLevel != null) parts.push(`w${clampInt(p.waterLevel, 4)}`);
  if (p.situation) parts.push(`s:${p.situation}`);
  let body = parts.join(" ");
  if (p.note) {
    let note = sanitizeNote(p.note);
    const room = MAX_SMS - body.length - " n:".length - " #FF".length;
    if (room < note.length) note = note.slice(0, Math.max(0, room)).trim();
    if (note) body += ` n:${note}`;
  }
  const crc = crc8(body).toString(16).toUpperCase().padStart(2, "0");
  return `${body} #${crc}`;
}

export class PacketError extends Error {}

export function looksLikePacket(s: string): boolean {
  return /^\s*LL1\s+[RSU]\s/.test(s);
}

export function decodePacket(raw: string, refMs = Date.now()): Packet {
  const s = raw.trim().replace(/\s+/g, " ");
  const m = s.match(/^(.*) #([0-9A-Fa-f]{2})$/);
  if (!m) throw new PacketError("missing checksum");
  const body = m[1];
  if (crc8(body) !== parseInt(m[2], 16)) throw new PacketError("checksum mismatch");

  let rest = body;
  let note: string | undefined;
  const ni = rest.indexOf(" n:");
  if (ni >= 0) { note = rest.slice(ni + 3); rest = rest.slice(0, ni); }

  const tok = rest.split(" ");
  if (tok[0] !== "LL1") throw new PacketError("unknown protocol");
  const kind = tok[1] as PacketKind;
  if (kind !== "R" && kind !== "S" && kind !== "U") throw new PacketError("bad kind");
  const [latS, lngS] = (tok[2] ?? "").split(",");
  const lat = Number(latS), lng = Number(lngS);
  if (!latS || !lngS || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    throw new PacketError("bad location");
  }
  const p: Packet = { kind, lat, lng };
  if (note) p.note = note;
  for (const t of tok.slice(3)) {
    if (t.startsWith("s:")) {
      const sit = t.slice(2) as Situation;
      p.situation = SITUATIONS.includes(sit) ? sit : "other";
      continue;
    }
    const key = t[0], val = t.slice(1);
    if (key === "t" && /^\d{6}$/.test(val)) { p.createdAt = decodeTime(val, refMs); continue; }
    if (!/^\d+$/.test(val)) continue; // unknown tokens are ignored (forward compatible)
    const n = Number(val);
    switch (key) {
      case "a": p.accuracyM = n; break;
      case "p": p.people = n; break;
      case "c": p.children = n; break;
      case "e": p.elderly = n; break;
      case "m": p.mobilityImpaired = n; break;
      case "i": p.injured = n; break;
      case "w": p.waterLevel = Math.min(4, n); break;
    }
  }
  return p;
}

const WATER = ["none", "ankle", "knee", "waist", "chest/roof"];

/** Human-readable version for family contacts (not machine-parsed). */
export function humanReadable(p: Packet): string {
  const bits = [
    p.kind === "S" ? "I am SAFE" : "I NEED RESCUE",
    `Location https://maps.google.com/?q=${p.lat.toFixed(5)},${p.lng.toFixed(5)}`,
  ];
  if (p.people != null) bits.push(`${p.people} people`);
  if (p.injured) bits.push(`${p.injured} injured`);
  if (p.waterLevel != null) bits.push(`water ${WATER[p.waterLevel]}`);
  if (p.situation) bits.push(`at ${p.situation}`);
  if (p.note) bits.push(p.note);
  return bits.join(". ") + ". (Lifeline)";
}

/** True if the string only uses the GSM-7 basic charset (so 160 chars fit in one SMS). */
export function isGsm7(s: string): boolean {
  return /^[A-Za-z0-9 \n\r@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà]*$/.test(s);
}
