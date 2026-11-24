// Scorer shared by every eval runner (CLI, web, and mirrored in Android/iOS).
// Per-field exact match over the expected keys; landmark = case-insensitive containment;
// needs = expected needs ⊆ predicted. An empty expectation scores 1 if nothing was invented.
import type { SosFields } from "../types";

export function scoreCase(expected: Record<string, unknown>, got: SosFields): number {
  const keys = Object.keys(expected);
  if (!keys.length) {
    const invented = (["people", "injured", "waterLevel"] as const).some((k) => got[k] != null && got[k] !== 0 && !(k === "people" && got[k] === 1));
    return invented ? 0 : 1;
  }
  let ok = 0;
  for (const k of keys) {
    const e = expected[k];
    const g = (got as unknown as Record<string, unknown>)[k];
    if (k === "landmark") ok += typeof g === "string" && (g.toLowerCase().includes(String(e).toLowerCase()) || String(e).toLowerCase().includes(g.toLowerCase())) ? 1 : 0;
    else if (k === "needs") ok += Array.isArray(g) && (e as string[]).every((n) => g.includes(n)) ? 1 : 0;
    else ok += g === e ? 1 : 0;
  }
  return ok / keys.length;
}
