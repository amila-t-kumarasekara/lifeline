import { Fragment, useMemo, useState } from "react";
import { doc } from "firebase/firestore";
import { eventNow, type EventClock } from "@lifeline/shared";
import { call, db, rc } from "../firebase";
import { useDoc, useInterval, useNow, fmtDur, fmtTime } from "../lib/hooks";

type Action = { action: string; [k: string]: unknown };
const send = (a: Action) => call<Action, { eventId: string }>("advanceReplay")(a);

export function Replay({ eventId }: { eventId: string }) {
  const { data: ev } = useDoc<{ name: string; status: string; clock: EventClock; trackT0: number; landfallAt: number; zonesVersion: number; atRiskCount?: number }>(useMemo(() => doc(db, "events", eventId), [eventId]));
  const now = useNow(1000);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [speed, setSpeed] = useState(60);
  const [autoTick, setAutoTick] = useState(true);

  const run = async (label: string, a: Action) => {
    setBusy(label); setErr("");
    try { await send(a); } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setBusy(null); }
  };

  // The scheduled function ticks every minute in production; while this page is open we tick faster.
  useInterval(() => { if (ev && !ev.clock.paused && ev.status !== "closed" && !busy) send({ action: "tick" }).catch(() => {}); }, autoTick ? 10_000 : null);

  const sim = ev ? eventNow(ev.clock, now) : null;
  const offsetH = ev && sim ? (sim - ev.trackT0) / 3600_000 : 0;

  return (
    <div className="replay card">
      <h1>Replay controller</h1>
      <p className="muted">Runs a simulated cyclone "based on Cyclone Ditwah" through the real pipeline: zones → risk packs → push → synthetic residents & SOS → triage → sitreps.</p>
      {ev ? (
        <div className="kv">
          <span>Event</span><b>{ev.name} · {ev.status}</b>
          <span>Event clock</span><b>{sim ? fmtTime(sim) : "—"} · T{offsetH >= 0 ? "+" : ""}{offsetH.toFixed(1)} h on track · ×{ev.clock.speed}{ev.clock.paused ? " (paused)" : ""}</b>
          <span>Landfall</span><b>{sim ? (ev.landfallAt > sim ? `in ${fmtDur((ev.landfallAt - sim) / 60000)}` : `${fmtDur((sim - ev.landfallAt) / 60000)} ago`) : ""}</b>
          <span>Zones version</span><b>{ev.zonesVersion}</b>
          <span>Didn't evacuate</span><b>{ev.atRiskCount ?? 0}</b>
        </div>
      ) : <p>No replay yet.</p>}

      <div className="row wrap">
        <label>Speed ×<input type="number" min={1} max={600} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} style={{ width: 70 }} /></label>
        <button className="primary" disabled={!!busy} onClick={() => run("start", { action: "start", speed })}>{busy === "start" ? "Starting…" : ev ? "Restart replay" : "Start replay"}</button>
        <button disabled={!ev || !!busy} onClick={() => run("speed", { action: "speed", speed })}>Set speed</button>
        <button disabled={!ev || !!busy} onClick={() => run("pause", { action: ev?.clock.paused ? "resume" : "pause" })}>{ev?.clock.paused ? "Resume" : "Pause"}</button>
      </div>
      <div className="row wrap">
        <span>Jump to:</span>
        {[["Watch (T+0)", 0], ["Warning (T+6)", 6], ["Landfall −2h", 10], ["Landfall", 12], ["Kandy impact", 18], ["Colombo flood", 22], ["Aftermath", 30]].map(([l, h]) => (
          <button key={l as string} disabled={!ev || !!busy} onClick={() => run(String(l), { action: "jump", toOffsetH: h as number })}>{l}</button>
        ))}
      </div>
      <div className="row wrap">
        <button disabled={!ev || !!busy} onClick={() => run("tick", { action: "tick" })}>Tick now</button>
        <label><input type="checkbox" checked={autoTick} onChange={(e) => setAutoTick(e.target.checked)} /> auto-tick every 10 s</label>
        <button className="link" disabled={!ev || !!busy} onClick={() => run("close", { action: "close" })}>Close event</button>
      </div>
      {busy && <p className="muted">{busy}…</p>}
      {err && <p className="warn">{err}</p>}

      <h3>Live AI configuration (Remote Config)</h3>
      <div className="kv">
        <span>Cloud model</span><b>{rc.str("cloud_model")}</b>
        {["d1", "d2", "d3", "d4", "d5", "w1", "w2"].map((t) => <Fragment key={t}><span>mode_{t}</span><b>{rc.str(`mode_${t}`)}</b></Fragment>)}
        <span>On-device languages</span><b>{rc.str("ondevice_langs")}</b>
        <span>Prompt version</span><b>{rc.str("prompt_version")}</b>
      </div>
    </div>
  );
}
