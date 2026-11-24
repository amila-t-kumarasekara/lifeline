// Builds remoteconfig.template.json from shared/prompts + shared/schemas + defaults (plan §17).
// Then: firebase deploy --only remoteconfig
// All three clients read the same keys, so every platform runs exactly the same AI contract.
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p: string) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const prompts = read("shared/prompts/prompts.json");
const schemas = read("shared/schemas/schemas.json");

const params: Record<string, { defaultValue: { value: string }; description?: string; valueType: "STRING" | "NUMBER" | "BOOLEAN" | "JSON" }> = {};
const set = (k: string, v: unknown, valueType: "STRING" | "NUMBER" | "BOOLEAN" | "JSON", description?: string) => {
  params[k] = { defaultValue: { value: typeof v === "string" ? v : JSON.stringify(v) }, valueType, ...(description ? { description } : {}) };
};

set("cloud_model", process.env.CLOUD_MODEL ?? "gemini-3.5-flash-lite", "STRING", "Client cloud fallback model");
set("prompt_version", String(prompts.version), "NUMBER", "Clients refetch prompts when changed");
for (const [k, v] of Object.entries(prompts)) if (k !== "version") set(`prompt_${k}`, v, "STRING");
set("schemas", schemas, "JSON", "Shared JSON schemas (version inside)");
for (const t of ["d1", "d2", "d3", "d4", "d5", "w1", "w2"]) set(`mode_${t}`, "PREFER_ON_DEVICE", "STRING", `Inference mode for ${t}`);
set("mode_d2_ios", "PREFER_IN_CLOUD", "STRING", "iOS has no on-device image input");
set("ondevice_langs", ["en"], "JSON", "Languages allowed for on-device D1 (Day-0 spike result)");
set("risk_buffer_min_default", "60", "NUMBER");
set("risk_buffer_min_vulnerable", "120", "NUMBER");
set("location_upload_interval_min", "5", "NUMBER");
set("coord_sms_number", process.env.COORD_SMS_NUMBER ?? "+94770000000", "STRING");
set("feature_photo", "true", "BOOLEAN");
set("feature_family_sms", "true", "BOOLEAN");

writeFileSync(new URL("remoteconfig.template.json", root), JSON.stringify({ parameters: params }, null, 2) + "\n");
console.log(`remoteconfig.template.json written (${Object.keys(params).length} keys). Deploy: firebase deploy --only remoteconfig`);
