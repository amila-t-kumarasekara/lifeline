import { describe, expect, it } from "vitest";
import replay from "../../data/ditwah-replay.json";
import flood from "../../data/hazard-layers/flood.geojson";
import landslide from "../../data/hazard-layers/landslide.geojson";
import { evaluateRisk, decodePacket, type PackZone } from "@lifeline/shared";
import { buildZones, interpolateTrack, type HazardLayer } from "../src/risk/zones";
import { residents, scriptedReports } from "../src/demo";
import { confidenceFor } from "../src/sweep";

const H = 3600_000;
const T0 = Date.UTC(2025, 10, 28, 0, 0);
const track = replay.track.map((p) => ({ t: T0 + p.offsetH * H, lat: p.lat, lng: p.lng, windKt: p.windKt, radiusKm: p.radiusKm }));
const hazards: HazardLayer[] = [...flood.features, ...landslide.features].map((f) => ({
  id: f.properties.id, kind: f.properties.kind as HazardLayer["kind"], name: f.properties.name, geometry: f.geometry,
}));
const fam = { people: 3, children: 1, elderly: 0, mobilityImpaired: 0, pets: 0 };

describe("zone construction", () => {
  const zones = buildZones(track, hazards, T0);

  it("interpolates to 15-minute steps", () => {
    expect(interpolateTrack(track).length).toBe(36 * 4 + 1);
  });

  it("produces all three wind levels plus hazard zones, small enough for a risk pack", () => {
    const levels = new Set(zones.map((z) => z.level));
    expect(levels).toEqual(new Set(["DANGER", "WARNING", "WATCH"]));
    expect(zones.some((z) => z.hazard === "flood")).toBe(true);
    expect(zones.some((z) => z.hazard === "landslide")).toBe(true);
    const bytes = JSON.stringify(zones).length;
    expect(bytes).toBeLessThan(120_000);
  });

  it("Kolonnawa (lower Kelani flood plain) is DANGER from flood", () => {
    const r = evaluateRisk({ lat: 6.945, lng: 79.905 }, fam, zones as PackZone[], [], T0);
    expect(r.level).toBe("DANGER");
    expect(r.hazard).toBe("flood");
  });

  it("Kandy is DANGER and impact is after landfall", () => {
    const r = evaluateRisk({ lat: 7.2906, lng: 80.6337 }, fam, zones as PackZone[], [], T0);
    expect(r.level).toBe("DANGER");
    expect(r.impactAt!).toBeGreaterThan(T0 + 12 * H);
  });

  it("Jaffna stays SAFE", () => {
    expect(evaluateRisk({ lat: 9.66, lng: 80.01 }, fam, zones as PackZone[], [], T0).level).toBe("SAFE");
  });

  it("only future steps count once the storm has passed", () => {
    const late = buildZones(track, hazards, T0 + 30 * H);
    const r = evaluateRisk({ lat: 7.2906, lng: 80.6337 }, fam, late as PackZone[], [], T0 + 30 * H);
    expect(r.level).toBe("SAFE");
  });
});

describe("demo population", () => {
  it("is deterministic and plausible", () => {
    expect(residents()).toEqual(residents());
    const s = scriptedReports(T0);
    expect(s.length).toBeGreaterThanOrEqual(70);
    expect(s.some((x) => x.id.endsWith("-dup"))).toBe(true);
    for (const x of s.filter((x) => x.packet)) {
      expect(x.packet!.length).toBeLessThanOrEqual(160);
      expect(() => decodePacket(x.packet!, T0 + 40 * H)).not.toThrow();
    }
  });

  it("confidence buckets follow the plan", () => {
    expect(confidenceFor(30)).toBe("high");
    expect(confidenceFor(200)).toBe("medium");
    expect(confidenceFor(500)).toBe("low");
  });
});
