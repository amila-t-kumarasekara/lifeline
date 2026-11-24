// The AI contract shared by all platforms: prompt rendering, JSON parse/repair/validation,
// D5 safety filter, and the deterministic "rules" fallback used when no model answers.
import prompts from "../prompts/prompts.json";
import schemas from "../schemas/schemas.json";
import type { GuidanceCard, MissingField, Need, Situation, SosFields } from "../types";
import { SITUATIONS } from "../types";

export type PromptId = Exclude<keyof typeof prompts, "version">;
export type SchemaId = Exclude<keyof typeof schemas, "version">;
export const PROMPTS = prompts;
export const SCHEMAS = schemas;

export function renderPrompt(
  template: string,
  vars: { context?: unknown; input?: string; lang?: string },
): string {
  return template
    .replaceAll("{{context}}", vars.context === undefined ? "" : typeof vars.context === "string" ? vars.context : JSON.stringify(vars.context))
    .replaceAll("{{input}}", (vars.input ?? "").replaceAll('"', "'"))
    .replaceAll("{{lang}}", vars.lang ?? "en");
}

/** Pull the first JSON object out of model text (handles ```json fences and chatter). */
export function parseJsonLoose<T = unknown>(text: string): T | null {
  const t = text.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try { return JSON.parse(t) as T; } catch { /* fall through */ }
  const start = t.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      try { return JSON.parse(t.slice(start, i + 1)) as T; } catch { return null; }
    }
  }
  return null;
}

const NEEDS: Need[] = ["evacuation", "medical", "water", "food", "medication", "shelter"];
const MISSING: MissingField[] = ["people", "injured", "waterLevel", "situation", "landmark"];

function intIn(v: unknown, min: number, max: number): number | undefined {
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n)) return undefined;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** Validate + repair a model's SosFields. Returns null when unusable. */
export function coerceSosFields(raw: unknown): SosFields | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out: SosFields = { missing: [] };
  out.people = intIn(r.people, 1, 50);
  out.children = intIn(r.children, 0, 50);
  out.elderly = intIn(r.elderly, 0, 50);
  out.mobilityImpaired = intIn(r.mobilityImpaired, 0, 50);
  out.injured = intIn(r.injured, 0, 50);
  out.waterLevel = intIn(r.waterLevel, 0, 4);
  if (typeof r.situation === "string") out.situation = SITUATIONS.includes(r.situation as Situation) ? (r.situation as Situation) : "other";
  if (typeof r.landmark === "string" && r.landmark.trim()) out.landmark = r.landmark.trim().slice(0, 60);
  if (Array.isArray(r.needs)) out.needs = r.needs.filter((n): n is Need => NEEDS.includes(n as Need));
  const missing = Array.isArray(r.missing) ? r.missing.filter((m): m is MissingField => MISSING.includes(m as MissingField)) : [];
  for (const k of Object.keys(out) as (keyof SosFields)[]) if (out[k] === undefined) delete out[k];
  // A field is missing if the model said so OR it is absent; never if it has a value.
  const set = new Set<MissingField>(missing);
  for (const m of MISSING) if (m !== "landmark" && out[m] == null) set.add(m);
  out.missing = MISSING.filter((m) => set.has(m) && out[m] == null);
  return out;
}

/** D5 safety rule: keep only steps whose cardId was in the input, max 4. */
export function filterGuidanceSteps(
  raw: unknown,
  cards: Pick<GuidanceCard, "id">[],
): { cardId: string; text: string }[] {
  const ids = new Set(cards.map((c) => c.id));
  const steps = (raw as { steps?: unknown })?.steps;
  if (!Array.isArray(steps)) return [];
  const seen = new Set<string>();
  return steps
    .filter((s): s is { cardId: string; text: string } =>
      !!s && typeof s.cardId === "string" && typeof s.text === "string" && ids.has(s.cardId))
    .filter((s) => (seen.has(s.cardId) ? false : (seen.add(s.cardId), true)))
    .slice(0, 4)
    .map((s) => ({ cardId: s.cardId, text: s.text.slice(0, 200) }));
}

// ---------- deterministic fallback (no model) ----------

const NUM_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eka: 1, deka: 2, thuna: 3, hathara: 4, paha: 5, // Sinhala romanized
  onnu: 1, rendu: 2, moonu: 3, naalu: 4, anju: 5,  // Tamil romanized
};

function num(s: string): number | undefined {
  if (/^\d+$/.test(s)) return Number(s);
  return NUM_WORDS[s.toLowerCase()];
}

/**
 * Keyword + number rules. Weak, but works for every language we bundle keywords for,
 * on every device, with no model. Unknowns go to `missing` and the tap form asks.
 */
export function rulesExtract(text: string): SosFields {
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ")} `;
  const f: SosFields = { missing: [] };
  const peopleM = t.match(/\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:of us|people|ppl|persons|adults|denek|denai|dena|per|பேர்|දෙනෙක්|දෙනයි)/)
    ?? t.match(/\bwe (?:are|r) (\d+)\b/) ?? t.match(/\bfamily of (\d+)\b/) ?? t.match(/(\d+)\s*(?:දෙනෙක්|දෙනයි|பேர்)/);
  if (peopleM) f.people = num(peopleM[1]);
  const kidsM = t.match(/\b(\d+|one|two|three|four)\s*(?:kids|children|babies|baby|child|குழந்தைகள்|kuzhanthai)/);
  if (kidsM) f.children = num(kidsM[1]);
  else if (/\b(baby|infant|child)\b/.test(t)) f.children = 1;
  if (/\b(grandma|grandpa|grandmother|grandfather|old (?:lady|man|woman)|elderly|aachchi|seeya|paati|thatha)\b|பாட்டி|வயதான|වැඩිහිටි/.test(t)) f.elderly = 1;
  if (/(cant|can t|cannot|can not) (walk|move)|wheelchair|awidinna ba|nadakka mudiyaathu|நடக்க முடியாது|ඇවිදින්න බෑ/.test(t)) f.mobilityImpaired = 1;
  const injM = t.match(/\b(\d+)\s*(?:injured|hurt|denek thuwala)/);
  if (injM) f.injured = num(injM[1]);
  else if (/\b(injured|bleeding|broken|hurt|heart attack|unconscious|thuwala)\b|காயம்|තුවාල/.test(t)) f.injured = 1;
  if (/\b(no one|nobody) (hurt|injured)\b/.test(t)) f.injured = 0;

  if (/\b(chest|neck|roof level|over head|head high)\b|පපුව|மார்பு/.test(t)) f.waterLevel = 4;
  else if (/\b(waist|hip|ina|idupu)\b|ඉඟටිය|இடுப்பு/.test(t)) f.waterLevel = 3;
  else if (/\b(knee|knees|danahisa|muzhangaal)\b|දණහිස|முழங்கால்/.test(t)) f.waterLevel = 2;
  else if (/\b(ankle)\b|වළලුකර|கணுக்கால்/.test(t)) f.waterLevel = 1;
  else if (/\bno flood\b/.test(t)) f.waterLevel = 0;

  if (/\b(landslide|mud came|naya|naaya)\b|නාය|நிலச்சரிவு/.test(t)) f.situation = "landslide";
  else if (/\b(roof|wahala|koorai)\b|වහල|கூரை/.test(t)) f.situation = "roof";
  else if (/\b(car|van|bus|vehicle|tuk|three wheeler)\b/.test(t)) f.situation = "vehicle";
  else if (/\b(trapped|stuck inside|blocked)\b|හිරවෙලා|சிக்கி/.test(t)) f.situation = "trapped";
  else if (/\b(house|home|upstairs|gedara|veetla|veedu)\b|නිවස|ගෙදර|வீட்டில்/.test(t)) f.situation = "home";

  const needs = new Set<Need>();
  if (/\b(ambulance|medical|doctor|heart attack|labour|bleeding)\b/.test(t)) needs.add("medical");
  if (/\b(insulin|medicine|medication|tablets)\b/.test(t)) needs.add("medication");
  if (/\b(food|hungry)\b/.test(t)) needs.add("food");
  if (/\bdrinking water\b/.test(t)) needs.add("water");
  if (/\b(boat|evacuat|rescue)\b/.test(t)) needs.add("evacuation");
  if (needs.size) f.needs = [...needs];

  const lm = text.match(/\b(?:near|at|behind|opposite|next to)\s+([A-Za-z0-9' ]{3,40}?(?:temple|church|mosque|kovil|school|bridge|junction|hospital|road|post|market|station))/i);
  if (lm) f.landmark = lm[0].replace(/^(near|at)\s+/i, "").trim().slice(0, 60);

  return coerceSosFields(f) ?? { missing: ["people", "injured", "waterLevel", "situation"] };
}

/** Apply household defaults only where the message didn't say anything. */
export function withHouseholdDefaults(f: SosFields, h: { people: number; children: number; elderly: number; mobilityImpaired: number }): SosFields {
  const out = { ...f, missing: [...f.missing] };
  if (out.people == null && h.people) out.people = h.people;
  if (out.children == null && h.children) out.children = h.children;
  if (out.elderly == null && h.elderly) out.elderly = h.elderly;
  if (out.mobilityImpaired == null && h.mobilityImpaired) out.mobilityImpaired = h.mobilityImpaired;
  out.missing = out.missing.filter((m) => out[m] == null);
  return out;
}
