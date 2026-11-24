import { useState } from "react";
import { InferenceMode } from "firebase/ai";
import { coerceSosFields, rulesExtract } from "@lifeline/shared";
import evalSet from "../../../shared/eval/sos-eval.json";
import { scoreCase } from "../../../shared/eval/score";
import { runTask, deviceModelStatus } from "../ai/hybrid";

type Cell = { score: number; ms: number } | null;
type Row = { id: number; lang: string; text: string; rules: number; device: Cell; cloud: Cell };

/** D1 eval in the browser: Chrome Gemini Nano (ONLY_ON_DEVICE) vs cloud (ONLY_IN_CLOUD) vs rules. */
export function Eval() {
  const [rows, setRows] = useState<Row[]>([]);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("");

  async function run() {
    setRunning(true);
    setStatus(`on-device model: ${await deviceModelStatus()}`);
    const out: Row[] = [];
    for (const c of evalSet.cases) {
      const one = async (mode: InferenceMode): Promise<Cell> => {
        const r = await runTask<unknown>("d1", { context: { householdDefaults: {} }, input: c.text }, { mode });
        const f = r ? coerceSosFields(r.data) : null;
        return f ? { score: scoreCase(c.expected, f), ms: r!.latencyMs } : null;
      };
      const row: Row = { id: c.id, lang: c.lang, text: c.text, rules: scoreCase(c.expected, rulesExtract(c.text)), device: await one(InferenceMode.ONLY_ON_DEVICE), cloud: await one(InferenceMode.ONLY_IN_CLOUD) };
      out.push(row);
      setRows([...out]);
    }
    setRunning(false);
  }

  const agg = (k: "device" | "cloud" | "rules", lang?: string) => {
    const rs = rows.filter((r) => !lang || r.lang === lang);
    const vals = rs.map((r) => (k === "rules" ? r.rules : r[k]?.score)).filter((x): x is number => x != null);
    return vals.length ? `${Math.round((100 * vals.reduce((a, b) => a + b, 0)) / vals.length)}% (${vals.length})` : "—";
  };
  const p50 = (k: "device" | "cloud") => {
    const ms = rows.map((r) => r[k]?.ms).filter((x): x is number => x != null).sort((a, b) => a - b);
    return ms.length ? `${ms[Math.floor(ms.length / 2)]} ms` : "—";
  };

  return (
    <div className="card">
      <h1>AI eval — D1 SOS extraction</h1>
      <p className="muted">30 messy messages (English, romanized Sinhala/Tamil, Sinhala, Tamil). Same prompt + schema + scorer as the CLI and mobile apps. {status}</p>
      <button className="primary" disabled={running} onClick={run}>{running ? `Running ${rows.length}/30…` : "Run eval"}</button>
      <table className="eval">
        <thead><tr><th>Set</th><th>Rules (no AI)</th><th>On-device (Chrome Nano)</th><th>Cloud</th></tr></thead>
        <tbody>
          {[undefined, "en", "mixed", "si", "ta"].map((l) => <tr key={l ?? "all"}><td>{l ?? "all"}</td><td>{agg("rules", l)}</td><td>{agg("device", l)}</td><td>{agg("cloud", l)}</td></tr>)}
          <tr><td>latency p50</td><td>~0 ms</td><td>{p50("device")}</td><td>{p50("cloud")}</td></tr>
        </tbody>
      </table>
      <details><summary>Per message</summary>
        <table className="eval small"><tbody>{rows.map((r) => (
          <tr key={r.id}><td>{r.id}</td><td>{r.lang}</td><td>{r.text}</td><td>{Math.round(r.rules * 100)}</td><td>{r.device ? `${Math.round(r.device.score * 100)} · ${r.device.ms}ms` : "×"}</td><td>{r.cloud ? `${Math.round(r.cloud.score * 100)} · ${r.cloud.ms}ms` : "×"}</td></tr>
        ))}</tbody></table>
      </details>
    </div>
  );
}
