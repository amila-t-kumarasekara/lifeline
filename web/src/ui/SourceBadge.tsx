import type { Source } from "../ai/hybrid";

const LABEL: Record<Source, string> = { on_device: "on-device", cloud: "cloud", rules: "no AI" };
const TITLE: Record<Source, string> = {
  on_device: "Answered by the on-device model (works offline, text stays on this device)",
  cloud: "Answered by the cloud model through Firebase AI Logic",
  rules: "Deterministic fallback — no model involved",
};

export function SourceBadge({ source, ms }: { source: Source; ms?: number }) {
  return <span className={`src src-${source}`} title={TITLE[source]}>{LABEL[source]}{ms != null ? ` · ${ms} ms` : ""}</span>;
}
