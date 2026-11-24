// Firebase AI Logic hybrid inference for the web (Chrome built-in Gemini Nano + cloud Gemini).
// Same task contract as Android/iOS: prompt + JSON schema from Remote Config, single-turn,
// on-device → cloud → deterministic fallback, telemetry for the eval panel.
import { getGenerativeModel, InferenceMode, type GenerativeModel, type Part } from "firebase/ai";
import { addDoc, collection } from "firebase/firestore";
import { PROMPTS, SCHEMAS, parseJsonLoose, renderPrompt, type PromptId, type SchemaId } from "@lifeline/shared";
import { ai, auth, db, rc } from "../firebase";

export type TaskId = "d1" | "d2" | "d3" | "d4" | "d5" | "w1" | "w2";
export type Source = "on_device" | "cloud" | "rules";

const TASKS: Record<TaskId, { prompt: PromptId; schema: SchemaId; image?: boolean; maxTokens: number }> = {
  d1: { prompt: "d1_sos", schema: "SosFields", maxTokens: 256 },
  d2: { prompt: "d2_photo", schema: "PhotoReading", image: true, maxTokens: 128 },
  d3: { prompt: "d3_note", schema: "NoteShort", maxTokens: 64 },
  d4: { prompt: "d4_risk", schema: "RiskExplanation", maxTokens: 200 },
  d5: { prompt: "d5_guidance", schema: "GuidanceSelection", maxTokens: 256 },
  w1: { prompt: "w1_digest", schema: "ReportDigest", maxTokens: 200 },
  w2: { prompt: "w2_reply", schema: "ReplyDraft", maxTokens: 120 },
};

const MODES: Record<string, InferenceMode> = {
  PREFER_ON_DEVICE: InferenceMode.PREFER_ON_DEVICE,
  ONLY_ON_DEVICE: InferenceMode.ONLY_ON_DEVICE,
  PREFER_IN_CLOUD: InferenceMode.PREFER_IN_CLOUD,
  ONLY_IN_CLOUD: InferenceMode.ONLY_IN_CLOUD,
};

const cache = new Map<string, GenerativeModel>();

function schemaFor(id: SchemaId): Record<string, unknown> {
  const remote = rc.json<Record<string, object>>("schemas", SCHEMAS as unknown as Record<string, object>);
  return (remote[id] ?? SCHEMAS[id]) as Record<string, unknown>;
}

export function promptFor(id: PromptId): string {
  return rc.str(`prompt_${id}`) || PROMPTS[id];
}

export function modeFor(task: TaskId): InferenceMode {
  return MODES[rc.str(`mode_${task}`)] ?? InferenceMode.PREFER_ON_DEVICE;
}

export function modelFor(task: TaskId, override?: InferenceMode): GenerativeModel {
  const mode = override ?? modeFor(task);
  const key = `${task}:${mode}:${rc.str("cloud_model")}`;
  let m = cache.get(key);
  if (!m) {
    const t = TASKS[task];
    const schema = schemaFor(t.schema);
    m = getGenerativeModel(ai, {
      mode,
      inCloudParams: {
        model: rc.str("cloud_model") || "gemini-3.5-flash-lite",
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, temperature: 0.1, maxOutputTokens: t.maxTokens * 2 },
      },
      onDeviceParams: {
        createOptions: {
          expectedInputs: t.image ? [{ type: "text", languages: ["en"] }, { type: "image" }] : [{ type: "text", languages: ["en"] }],
          expectedOutputs: [{ type: "text", languages: ["en"] }],
        },
        promptOptions: { responseConstraint: schema },
      },
    });
    cache.set(key, m);
  }
  return m;
}

export type DeviceAvailability = "available" | "downloadable" | "downloading" | "unavailable";

/** Chrome Prompt API availability (Gemini Nano). */
export async function deviceModelStatus(): Promise<DeviceAvailability> {
  const LM = (globalThis as unknown as { LanguageModel?: { availability: (o?: object) => Promise<string> } }).LanguageModel;
  if (!LM) return "unavailable";
  try {
    const a = await LM.availability({ expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] });
    return (a === "available" || a === "downloadable" || a === "downloading" ? a : "unavailable") as DeviceAvailability;
  } catch { return "unavailable"; }
}

/** Must be called from a user gesture (Chrome requirement). */
export async function prepareOnDeviceModel(onProgress: (p: number) => void) {
  await modelFor("d1").initializeDeviceModel(onProgress);
}

export interface TaskResult<T> { data: T; source: Source; latencyMs: number; model: string }

/**
 * Run one task. Returns null when every model path failed — the caller then uses its
 * deterministic fallback (tap form, bundled text, …) and reports source "rules".
 */
export async function runTask<T>(
  task: TaskId,
  vars: { context?: unknown; input?: string; lang?: string },
  opts: { image?: Blob; mode?: InferenceMode } = {},
): Promise<TaskResult<T> | null> {
  const t = TASKS[task];
  const text = renderPrompt(promptFor(t.prompt), vars);
  const parts: Array<string | Part> = [text];
  if (opts.image) parts.push({ inlineData: { mimeType: opts.image.type || "image/jpeg", data: await blobToBase64(opts.image) } });
  const mode = opts.mode ?? modeFor(task);
  const t0 = performance.now();
  let ok = false, source: Source = "rules", model = "";
  try {
    const res = await modelFor(task, mode).generateContent(parts);
    const r = res.response;
    source = r.inferenceSource === "on_device" ? "on_device" : "cloud";
    model = source === "on_device" ? "gemini-nano (chrome)" : rc.str("cloud_model");
    const data = parseJsonLoose<T>(r.text());
    if (data == null) throw new Error("unparseable");
    ok = true;
    return { data, source, latencyMs: Math.round(performance.now() - t0), model };
  } catch (e) {
    console.warn(`[Lifeline AI] ${task} failed (${mode})`, e);
    return null;
  } finally {
    if (auth.currentUser) {
      addDoc(collection(db, "aiTelemetry"), {
        platform: "web", task, extractedBy: ok ? source : "rules", model, latencyMs: Math.round(performance.now() - t0), ok, at: Date.now(), mode,
      }).catch(() => {});
    }
  }
}

async function blobToBase64(b: Blob): Promise<string> {
  const buf = new Uint8Array(await b.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Downscale a photo to ≤ 768 px JPEG so it fits the on-device image budget. */
export async function shrinkImage(file: File, max = 768): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
}
