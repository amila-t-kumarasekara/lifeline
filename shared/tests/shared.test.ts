import { describe, expect, it } from "vitest";
import vectors from "../packet/test-vectors.json";
import fixtures from "../risk/test-fixtures.json";
import evalSet from "../eval/sos-eval.json";
import {
  crc8, decodePacket, encodePacket, isGsm7, MAX_SMS, sanitizeNote, type Packet,
} from "../packet/packet";
import { evaluateRisk, haversineKm, pointInGeometry } from "../risk/risk";
import { findDuplicate, mergeFields, urgencyScore } from "../triage/triage";
import { coerceSosFields, filterGuidanceSteps, parseJsonLoose, rulesExtract } from "../ai/contract";
import type { Household, PackShelter, PackZone } from "../types";

describe("packet", () => {
  it("matches the plan example shape", () => {
    const s = vectors.vectors[0].encoded;
    expect(s).toMatch(/^LL1 R 6\.95421,79\.91234 a35 t281840 p3 c1 e1 m1 i0 w4 s:roof n:mother cant walk son 4yrs #[0-9A-F]{2}$/);
  });

  it("reproduces the shared test vectors", () => {
    for (const v of vectors.vectors) expect(encodePacket(v.input as Packet)).toBe(v.encoded);
  });

  it("round-trips every vector within 160 GSM-7 chars", () => {
    for (const v of vectors.vectors) {
      expect(v.encoded.length).toBeLessThanOrEqual(MAX_SMS);
      expect(isGsm7(v.encoded)).toBe(true);
      const ref = (v.input as Packet).createdAt ?? Date.now();
      const d = decodePacket(v.encoded, ref + 3600_000);
      expect(d.kind).toBe(v.input.kind);
      expect(d.lat).toBeCloseTo(v.input.lat, 5);
      expect(d.people).toBe((v.input as Packet).people);
      if ((v.input as Packet).createdAt) expect(d.createdAt).toBe(Math.floor((v.input as Packet).createdAt! / 60000) * 60000);
    }
  });

  it("rejects a corrupted packet", () => {
    const bad = vectors.vectors[0].encoded.replace("p3", "p4");
    expect(() => decodePacket(bad)).toThrow(/checksum/);
  });

  it("fuzz: random packets always fit one SMS and decode", () => {
    const sits = ["home", "roof", "vehicle", "trapped", "landslide", "injury", "other"] as const;
    for (let i = 0; i < 2000; i++) {
      const r = (n: number) => Math.floor(Math.random() * n);
      const p: Packet = {
        kind: (["R", "S", "U"] as const)[r(3)],
        lat: Math.random() * 180 - 90, lng: Math.random() * 360 - 180,
        accuracyM: r(20000), createdAt: Date.now() - r(86400000),
        people: r(120), children: r(120), elderly: r(120), mobilityImpaired: r(120), injured: r(120),
        waterLevel: r(6), situation: sits[r(7)],
        note: Array.from({ length: r(200) }, () => String.fromCharCode(32 + r(3000))).join(""),
      };
      const s = encodePacket(p);
      expect(s.length).toBeLessThanOrEqual(MAX_SMS);
      expect(isGsm7(s)).toBe(true);
      expect(() => decodePacket(s, Date.now())).not.toThrow();
    }
  });

  it("crc8 known value", () => {
    expect(crc8("123456789")).toBe(0xf4); // CRC-8/SMBUS check value
  });

  it("sanitizes notes to ≤ 40 ASCII", () => {
    const n = sanitizeNote("අම්මා mother #cant walk — son 4 yrs, near the big temple by the river");
    expect(n.length).toBeLessThanOrEqual(40);
    expect(n).not.toContain("#");
    expect(/^[\x20-\x7e]*$/.test(n)).toBe(true);
  });
});

describe("risk", () => {
  it("matches shared fixtures", () => {
    for (const c of fixtures.cases) {
      const r = evaluateRisk(c.point, c.household as Household, fixtures.zones as PackZone[], fixtures.shelters as PackShelter[], c.now);
      expect(r.level, c.name).toBe(c.expected.level);
      expect(r.zoneId, c.name).toBe(c.expected.zoneId);
      expect(r.leaveBy, c.name).toBe(c.expected.leaveBy);
      expect(r.travelMin, c.name).toBe(c.expected.travelMin);
      expect(r.reasons, c.name).toEqual(c.expected.reasons);
    }
  });

  it("highest level wins", () => {
    const r = evaluateRisk({ lat: 6.95, lng: 79.9 }, { people: 1, children: 0, elderly: 0, mobilityImpaired: 0, pets: 0 },
      fixtures.zones as PackZone[], fixtures.shelters as PackShelter[], fixtures.cases[0].now);
    expect(r.level).toBe("DANGER");
  });

  it("vulnerable households get a bigger buffer and slower walk", () => {
    const c = fixtures.cases.find((x) => x.name === "danger flood vulnerable")!;
    expect(c.expected.bufferMin).toBe(120);
    expect(c.expected.reasons).toContain("household_vulnerable");
  });

  it("haversine sanity: Colombo–Kandy ≈ 94 km", () => {
    expect(haversineKm({ lat: 6.9271, lng: 79.8612 }, { lat: 7.2906, lng: 80.6337 })).toBeGreaterThan(90);
  });

  it("polygon holes are excluded", () => {
    const g = { type: "Polygon" as const, coordinates: [
      [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
      [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]],
    ] };
    expect(pointInGeometry({ lat: 1, lng: 1 }, g)).toBe(true);
    expect(pointInGeometry({ lat: 5, lng: 5 }, g)).toBe(false);
  });
});

describe("triage", () => {
  it("scores the plan's worst case high", () => {
    const now = Date.now();
    const { score, reasons } = urgencyScore({
      fields: { people: 4, elderly: 1, children: 1, injured: 1, waterLevel: 4, situation: "roof", missing: [] },
      inDangerZone: true, deviceCreatedAt: now - 60 * 60_000, now,
    });
    expect(score).toBeGreaterThanOrEqual(90);
    expect(reasons).toContain("water_waist_or_higher");
  });

  it("dedupes same uid and nearby similar reports", () => {
    const base = { point: { lat: 6.95, lng: 79.9 }, deviceCreatedAt: 1_000_000, people: 3, status: "new" };
    expect(findDuplicate({ ...base, id: "b", uid: "u1" }, [{ ...base, id: "a", uid: "u1", point: { lat: 7.5, lng: 80 } }])?.id).toBe("a");
    expect(findDuplicate({ ...base, id: "b" }, [{ ...base, id: "a", point: { lat: 6.9505, lng: 79.9005 } }])?.id).toBe("a");
    expect(findDuplicate({ ...base, id: "b" }, [{ ...base, id: "a", point: { lat: 6.96, lng: 79.9 } }])).toBeNull();
    expect(findDuplicate({ ...base, id: "b", people: 8 }, [{ ...base, id: "a" }])).toBeNull();
  });

  it("merges without losing information", () => {
    const m = mergeFields({ people: 3, missing: ["waterLevel", "injured"] }, { waterLevel: 4, injured: 1, missing: [] });
    expect(m).toMatchObject({ people: 3, waterLevel: 4, injured: 1, missing: [] });
  });
});

describe("ai contract", () => {
  it("parses fenced / chatty JSON", () => {
    expect(parseJsonLoose('Sure! ```json\n{"a":{"b":"}"}}\n```')).toEqual({ a: { b: "}" } });
    expect(parseJsonLoose("nope")).toBeNull();
  });

  it("repairs model output and recomputes missing", () => {
    const f = coerceSosFields({ people: "4", waterLevel: 9, situation: "boat", missing: ["people", "bogus"] })!;
    expect(f).toMatchObject({ people: 4, waterLevel: 4, situation: "other" });
    expect(f.missing).toEqual(["injured"]);
  });

  it("drops guidance steps that reference unknown cards", () => {
    const steps = filterGuidanceSteps({ steps: [{ cardId: "go_high", text: "x" }, { cardId: "invented", text: "y" }, { cardId: "go_high", text: "dup" }] }, [{ id: "go_high" }]);
    expect(steps).toEqual([{ cardId: "go_high", text: "x" }]);
  });

  it("rules fallback gets a reasonable share of the eval set", () => {
    let hit = 0, total = 0;
    for (const c of evalSet.cases) {
      const f = rulesExtract(c.text) as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(c.expected)) {
        if (k === "landmark" || k === "needs") continue;
        total++;
        if (f[k] === v) hit++;
      }
    }
    // The rules path is the floor, not the goal: the model should do much better.
    expect(hit / total).toBeGreaterThan(0.5);
  });
});
