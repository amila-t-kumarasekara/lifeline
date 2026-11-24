declare module "*.geojson" {
  const value: { type: "FeatureCollection"; honesty?: string; features: Array<{ type: "Feature"; properties: Record<string, string>; geometry: import("geojson").Polygon | import("geojson").MultiPolygon }> };
  export default value;
}
