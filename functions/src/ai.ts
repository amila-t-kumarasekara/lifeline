// Server-side Gemini (tasks C1–C4). Clients use Firebase AI Logic; the backend uses the Google GenAI SDK.
// Every call is single-turn, JSON-schema constrained, logged to aiTelemetry, and allowed to fail:
// callers always have a deterministic fallback.
import { GoogleGenAI } from "@google/genai";
import { PROMPTS, SCHEMAS, parseJsonLoose, renderPrompt, type PromptId, type SchemaId } from "@lifeline/shared";
import { CLOUD_MODEL, GEMINI_API_KEY, VERTEX_LOCATION, db, logger, isEmulator } from "./core";

let client: GoogleGenAI | null = null;
let disabledUntil = 0;

function getClient(): GoogleGenAI {
  if (client) return client;
  let key = "";
  key = process.env.GEMINI_API_KEY || "";
  if (!key && !isEmulator()) { try { key = GEMINI_API_KEY.value(); } catch { /* secret not bound */ } }
  client = key
    ? new GoogleGenAI({ apiKey: key })
    : new GoogleGenAI({
        vertexai: true,
        project: process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT,
        location: VERTEX_LOCATION.value(),
      });
  return client;
}

export interface AiResult<T> { data: T; model: string; latencyMs: number }

export async function generateJson<T>(
  task: string,
  promptId: PromptId,
  schemaId: SchemaId | null,
  vars: { context?: unknown; input?: string; lang?: string },
  opts: { model?: string; temperature?: number; timeoutMs?: number } = {},
): Promise<AiResult<T> | null> {
  if (Date.now() < disabledUntil) return null; // circuit breaker after repeated failures
  // In the emulator without a key there are no credentials: skip straight to the deterministic fallback.
  if (isEmulator() && !process.env.GEMINI_API_KEY && process.env.LIFELINE_VERTEX_IN_EMULATOR !== "true") return null;
  const model = opts.model ?? CLOUD_MODEL.value();
  const prompt = renderPrompt(PROMPTS[promptId], vars);
  const t0 = Date.now();
  let ok = false;
  try {
    const call = getClient().models.generateContent({
      model,
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: {
        temperature: opts.temperature ?? 0.1,
        responseMimeType: "application/json",
        ...(schemaId ? { responseJsonSchema: SCHEMAS[schemaId] } : {}),
      },
    });
    const res = await Promise.race([
      call,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), opts.timeoutMs ?? 20_000)),
    ]);
    const data = parseJsonLoose<T>(res.text ?? "");
    if (!data) throw new Error("unparseable model output");
    ok = true;
    return { data, model, latencyMs: Date.now() - t0 };
  } catch (e) {
    logger.warn(`AI ${task} failed`, { err: String(e) });
    failures++;
    if (failures >= 5) { disabledUntil = Date.now() + 60_000; failures = 0; }
    return null;
  } finally {
    if (ok) failures = 0;
    db.collection("aiTelemetry").add({
      platform: "functions", task, extractedBy: "cloud", model, latencyMs: Date.now() - t0, ok, at: Date.now(), mode: "ONLY_IN_CLOUD",
    }).catch(() => {});
  }
}
let failures = 0;
