// AI eval (plan §19): field accuracy + latency of D1 extraction on the 30-message set.
// Cloud + rules here; on-device numbers come from the in-app eval screens (web /ops/eval,
// Android Settings → Run eval, iOS Settings → Run eval), which use the identical prompt and scorer.
//   GEMINI_API_KEY=... npm run eval -w scripts
import { GoogleGenAI } from "@google/genai";
import { PROMPTS, SCHEMAS, coerceSosFields, parseJsonLoose, renderPrompt, rulesExtract } from "../shared/index.ts";
import evalSet from "../shared/eval/sos-eval.json" with { type: "json" };
import { scoreCase } from "../shared/eval/score.ts";

const model = process.env.CLOUD_MODEL ?? "gemini-3.5-flash-lite";
const ai = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;

type Row = { id: number; lang: string; rules: number; cloud: number | null; cloudMs: number | null };
const rows: Row[] = [];

for (const c of evalSet.cases) {
  const rules = scoreCase(c.expected, rulesExtract(c.text));
  let cloud: number | null = null, cloudMs: number | null = null;
  if (ai) {
    const t0 = Date.now();
    try {
      const res = await ai.models.generateContent({
        model,
        contents: renderPrompt(PROMPTS.d1_sos, { context: { householdDefaults: {} }, input: c.text }),
        config: { temperature: 0, responseMimeType: "application/json", responseJsonSchema: SCHEMAS.SosFields },
      });
      cloudMs = Date.now() - t0;
      cloud = scoreCase(c.expected, coerceSosFields(parseJsonLoose(res.text ?? "")) ?? { missing: [] });
    } catch (e) { console.warn(`case ${c.id}: ${e}`); }
  }
  rows.push({ id: c.id, lang: c.lang, rules, cloud, cloudMs });
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = (x: number) => (Number.isNaN(x) ? "n/a" : `${Math.round(x * 100)}%`);
const byLang = (lang: string, k: "rules" | "cloud") => avg(rows.filter((r) => lang === "all" || r.lang === lang).map((r) => r[k]).filter((x): x is number => x != null));

console.log(`\n| Set | Rules (no model) | Cloud ${model} |\n|---|---|---|`);
for (const l of ["all", "en", "mixed", "si", "ta"]) console.log(`| ${l} | ${pct(byLang(l, "rules"))} | ${pct(byLang(l, "cloud"))} |`);
const ms = rows.map((r) => r.cloudMs).filter((x): x is number => x != null).sort((a, b) => a - b);
if (ms.length) console.log(`\nCloud latency p50 ${ms[Math.floor(ms.length / 2)]} ms, p90 ${ms[Math.floor(ms.length * 0.9)]} ms`);
