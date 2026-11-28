import { useEffect, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type Map as MlMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { GeoPoint } from "firebase/firestore";
import type * as GeoJSON from "geojson";

export interface MapData {
  track: Array<{ t: number; lat: number; lng: number; radiusKm: number; kind: string }>;
  zones: Array<{ zoneId: string; level: string; hazard: string; geojson: string; impactAt: number }>;
  reports: Array<{ id: string; point: GeoPoint; urgency?: number; status: string; fields?: { people?: number } }>;
  atRisk: Array<{ id: string; lastPoint: GeoPoint; confidence: string; lastSeenAt: number; intent?: string; linkedReportIds?: string[] }>;
  shelters: Array<{ id: string; name: string; location: GeoPoint; capacity?: number }>;
  eventTime: number;
}

const LAYERS = ["zones", "track", "reports", "atRisk", "shelters"] as const;
type LayerKey = (typeof LAYERS)[number];
const LAYER_LABEL: Record<LayerKey, string> = { zones: "Zones", track: "Cyclone track", reports: "SOS", atRisk: "Didn't evacuate", shelters: "Shelters" };

const fc = (features: GeoJSON.Feature[]): GeoJSON.FeatureCollection => ({ type: "FeatureCollection", features });

function circle(lng: number, lat: number, km: number, steps = 48): number[][] {
  const out: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    out.push([lng + (km / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.cos(a), lat + (km / 110.57) * Math.sin(a)]);
  }
  return out;
}

export function OpsMap({ data, onSelect, focus }: { data: MapData; onSelect: (id: string) => void; focus?: { lat: number; lng: number } | null }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const [ready, setReady] = useState(false);
  const [vis, setVis] = useState<Record<LayerKey, boolean>>({ zones: true, track: true, reports: true, atRisk: true, shelters: true });

  useEffect(() => {
    const m = new maplibregl.Map({
      container: el.current!,
      style: {
        version: 8,
        sources: { osm: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, attribution: "© OpenStreetMap contributors" } },
        // Dim, desaturated basemap in dark mode so hazard layers and markers carry the colour.
        layers: [{ id: "osm", type: "raster", source: "osm", paint: matchMedia("(prefers-color-scheme: light)").matches
          ? { "raster-saturation": -0.7, "raster-brightness-max": 0.95 }
          : { "raster-saturation": -0.9, "raster-brightness-max": 0.42, "raster-contrast": 0.15 } }],
      },
      center: [80.4, 7.4], zoom: 7,
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    m.on("load", () => {
      const src = (id: string) => m.addSource(id, { type: "geojson", data: fc([]) });
      ["zones", "track-line", "track-pts", "track-circles", "reports", "atRisk", "shelters"].forEach(src);
      m.addLayer({ id: "zones-fill", type: "fill", source: "zones", paint: {
        "fill-color": ["match", ["get", "level"], "DANGER", "#dc2626", "WARNING", "#f97316", "#eab308"],
        "fill-opacity": ["match", ["get", "level"], "DANGER", 0.28, "WARNING", 0.16, 0.08],
      } });
      m.addLayer({ id: "zones-line", type: "line", source: "zones", paint: { "line-color": ["match", ["get", "level"], "DANGER", "#b91c1c", "WARNING", "#ea580c", "#ca8a04"], "line-width": ["match", ["get", "hazard"], "wind", 0.6, 2] } });
      m.addLayer({ id: "track-circles", type: "line", source: "track-circles", paint: { "line-color": "#7c3aed", "line-dasharray": [2, 2], "line-width": 1 } });
      m.addLayer({ id: "track-line", type: "line", source: "track-line", paint: { "line-color": "#7c3aed", "line-width": 3, "line-dasharray": ["case", ["==", ["get", "kind"], "forecast"], ["literal", [2, 1]], ["literal", [1, 0]]] } });
      m.addLayer({ id: "track-pts", type: "circle", source: "track-pts", paint: { "circle-radius": ["case", ["get", "now"], 9, 4], "circle-color": ["case", ["get", "now"], "#7c3aed", "#ffffff"], "circle-stroke-color": "#7c3aed", "circle-stroke-width": 2 } });
      m.addLayer({ id: "shelters", type: "circle", source: "shelters", paint: { "circle-radius": 6, "circle-color": "#16a34a", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
      m.addLayer({ id: "atRisk", type: "circle", source: "atRisk", paint: {
        "circle-radius": 7, "circle-color": "#f59e0b",
        "circle-opacity": ["match", ["get", "confidence"], "high", 1, "medium", 0.7, 0.4],
        "circle-stroke-color": ["case", ["get", "linked"], "#dc2626", "#78350f"], "circle-stroke-width": ["case", ["get", "linked"], 3, 1.5],
      } });
      m.addLayer({ id: "reports", type: "circle", source: "reports", paint: {
        "circle-radius": ["interpolate", ["linear"], ["get", "urgency"], 0, 5, 100, 13],
        "circle-color": ["case", ["==", ["get", "status"], "resolved"], "#64748b", ["interpolate", ["linear"], ["get", "urgency"], 0, "#fca5a5", 60, "#ef4444", 85, "#7f1d1d"]],
        "circle-stroke-color": "#fff", "circle-stroke-width": 1.5,
      } });
      const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false });
      for (const id of ["reports", "atRisk", "shelters"]) {
        m.on("mouseenter", id, (e) => {
          m.getCanvas().style.cursor = "pointer";
          const p = e.features?.[0]?.properties ?? {};
          popup.setLngLat(e.lngLat).setHTML(`<b>${p.label ?? ""}</b>`).addTo(m);
        });
        m.on("mouseleave", id, () => { m.getCanvas().style.cursor = ""; popup.remove(); });
      }
      m.on("click", "reports", (e) => { const id = e.features?.[0]?.properties?.id; if (id) onSelect(id); });
      m.on("click", "atRisk", (e) => { const l = e.features?.[0]?.properties?.linkedReport; if (l) onSelect(l); });
      setReady(true);
    });
    map.current = m;
    return () => m.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const set = (id: string, d: GeoJSON.FeatureCollection) => (m.getSource(id) as GeoJSONSource | undefined)?.setData(d);
    set("zones", fc(data.zones.map((z) => ({ type: "Feature", geometry: JSON.parse(z.geojson), properties: { level: z.level, hazard: z.hazard } }))));
    const tr = [...data.track].sort((a, b) => a.t - b.t);
    const observed = tr.filter((p) => p.t <= data.eventTime);
    const forecast = tr.filter((p) => p.t >= (observed.at(-1)?.t ?? 0));
    // current storm position: interpolate
    let cur: { lat: number; lng: number; radiusKm: number } | null = null;
    for (let i = 0; i < tr.length - 1; i++) {
      if (tr[i].t <= data.eventTime && data.eventTime <= tr[i + 1].t) {
        const f = (data.eventTime - tr[i].t) / (tr[i + 1].t - tr[i].t);
        cur = { lat: tr[i].lat + (tr[i + 1].lat - tr[i].lat) * f, lng: tr[i].lng + (tr[i + 1].lng - tr[i].lng) * f, radiusKm: tr[i].radiusKm + (tr[i + 1].radiusKm - tr[i].radiusKm) * f };
      }
    }
    set("track-line", fc([
      { type: "Feature", geometry: { type: "LineString", coordinates: [...observed.map((p) => [p.lng, p.lat]), ...(cur ? [[cur.lng, cur.lat]] : [])] }, properties: { kind: "observed" } },
      { type: "Feature", geometry: { type: "LineString", coordinates: [...(cur ? [[cur.lng, cur.lat]] : []), ...forecast.map((p) => [p.lng, p.lat])] }, properties: { kind: "forecast" } },
    ]));
    set("track-pts", fc([
      ...tr.map((p) => ({ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: [p.lng, p.lat] }, properties: { now: false } })),
      ...(cur ? [{ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: [cur.lng, cur.lat] }, properties: { now: true } }] : []),
    ]));
    set("track-circles", fc(cur ? [1, 2, 3].map((k) => ({ type: "Feature" as const, geometry: { type: "LineString" as const, coordinates: circle(cur!.lng, cur!.lat, cur!.radiusKm * k) }, properties: {} })) : []));
    set("reports", fc(data.reports.filter((r) => r.status !== "duplicate").map((r) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [r.point.longitude, r.point.latitude] },
      properties: { id: r.id, urgency: r.urgency ?? 0, status: r.status, label: `SOS · urgency ${r.urgency ?? "…"} · ${r.fields?.people ?? "?"} ppl` },
    }))));
    set("atRisk", fc(data.atRisk.map((a) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [a.lastPoint.longitude, a.lastPoint.latitude] },
      properties: { confidence: a.confidence, linked: !!a.linkedReportIds?.length, linkedReport: a.linkedReportIds?.[0] ?? null,
        label: `Didn't evacuate · ${a.intent ?? "unknown"} · seen ${Math.round((data.eventTime - a.lastSeenAt) / 60000)} min ago (${a.confidence})${a.linkedReportIds?.length ? " · has SOS" : ""}` },
    }))));
    set("shelters", fc(data.shelters.map((s) => ({ type: "Feature", geometry: { type: "Point", coordinates: [s.location.longitude, s.location.latitude] }, properties: { label: `Shelter · ${s.name}` } }))));
  }, [data, ready]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    const groups: Record<LayerKey, string[]> = { zones: ["zones-fill", "zones-line"], track: ["track-line", "track-pts", "track-circles"], reports: ["reports"], atRisk: ["atRisk"], shelters: ["shelters"] };
    for (const k of LAYERS) for (const l of groups[k]) m.setLayoutProperty(l, "visibility", vis[k] ? "visible" : "none");
  }, [vis, ready]);

  useEffect(() => { if (focus && map.current) map.current.flyTo({ center: [focus.lng, focus.lat], zoom: 13 }); }, [focus]);

  return (
    <div className="map-wrap">
      <div ref={el} className="map" />
      <div className="layer-toggles">
        {LAYERS.map((k) => (
          <label key={k} className={`lt lt-${k}`}><input type="checkbox" checked={vis[k]} onChange={(e) => setVis({ ...vis, [k]: e.target.checked })} />{LAYER_LABEL[k]}</label>
        ))}
        <div className="seg">
          <button onClick={() => map.current?.flyTo({ center: [79.92, 6.95], zoom: 11.5 })}>Colombo</button>
          <button onClick={() => map.current?.flyTo({ center: [80.4, 7.4], zoom: 7 })}>Island</button>
        </div>
      </div>
    </div>
  );
}
