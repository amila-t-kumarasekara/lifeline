import { useMemo, useState } from "react";
import { Link, Route, Routes } from "react-router-dom";
import { collection, doc, limit, orderBy, query, where } from "firebase/firestore";
import { signInWithEmailAndPassword, signOut } from "firebase/auth";
import { eventNow, type EventClock } from "@lifeline/shared";
import { auth, db, call } from "../firebase";
import { useDoc, useNow, useQuery, useUser, useOnline, fmtDur, fmtTime } from "../lib/hooks";
import { OpsMap, type MapData } from "./OpsMap";
import { ReportDetail, type ReportRow } from "./ReportDetail";
import { Replay } from "./Replay";
import { Eval } from "./Eval";
import { SendWarning } from "./SendWarning";
import { SourceBadge } from "../ui/SourceBadge";
import type { Source } from "../ai/hybrid";

const EVENT_ID = "ditwah-replay";

interface EventRow { name: string; status: string; mode: string; clock: EventClock; landfallAt: number; trackT0: number; atRiskCount?: number; honesty?: string }

export default function Ops() {
  const { user, claims } = useUser(false);
  if (user === undefined) return <div className="center pad">Loading…</div>;
  if (!user || user.isAnonymous || !claims.coordinator) return <Login denied={!!user && !user.isAnonymous && !claims.coordinator} />;
  return (
    <Routes>
      <Route path="replay" element={<Shell><Replay eventId={EVENT_ID} /></Shell>} />
      <Route path="eval" element={<Shell><Eval /></Shell>} />
      <Route path="warn" element={<Shell><SendWarning eventId={EVENT_ID} /></Shell>} />
      <Route path="*" element={<Dashboard />} />
    </Routes>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="ops-page"><nav className="opsnav"><Link to="/ops">← Dashboard</Link><Link to="/ops/replay">Replay</Link><Link to="/ops/warn">Send warning</Link><Link to="/ops/eval">AI eval</Link></nav>{children}</div>;
}

function Login({ denied }: { denied: boolean }) {
  const [email, setEmail] = useState("judge@lifeline.demo");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  return (
    <form className="login card" onSubmit={(e) => { e.preventDefault(); setErr(""); signInWithEmailAndPassword(auth, email, pw).catch((x) => setErr(String(x.code ?? x))); }}>
      <h1>Lifeline Ops</h1>
      <p className="muted">Coordinator sign-in. Judges: see README for the demo account.</p>
      {denied && <p className="warn">This account is not a coordinator. <button type="button" className="link" onClick={() => signOut(auth)}>Sign out</button></p>}
      <label className="field"><span>Email</span><input value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="username" /></label>
      <label className="field"><span>Password</span><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></label>
      {err && <p className="warn">{err}</p>}
      <button className="big primary">Sign in</button>
    </form>
  );
}

function Dashboard() {
  const online = useOnline();
  const now = useNow(1000);
  const { data: ev } = useDoc<EventRow>(useMemo(() => doc(db, "events", EVENT_ID), []));
  const evNow = ev ? eventNow(ev.clock, now) : now;

  const track = useQuery<MapData["track"][number]>(useMemo(() => collection(db, "events", EVENT_ID, "track"), []), "track");
  const zones = useQuery<MapData["zones"][number]>(useMemo(() => collection(db, "events", EVENT_ID, "zones"), []), "zones");
  const reports = useQuery<ReportRow>(useMemo(() => query(collection(db, "reports"), where("eventId", "==", EVENT_ID), orderBy("urgency", "desc"), limit(400)), []), "reports");
  const atRisk = useQuery<MapData["atRisk"][number]>(useMemo(() => query(collection(db, "atRisk"), where("eventId", "==", EVENT_ID)), []), "atRisk");
  const shelters = useQuery<MapData["shelters"][number]>(useMemo(() => collection(db, "shelters"), []), "shelters");
  const sitreps = useQuery<{ text: string; createdAt: number; eventTime: number; model: string }>(useMemo(() => query(collection(db, "sitreps"), where("eventId", "==", EVENT_ID), orderBy("createdAt", "desc"), limit(1)), []), "sitreps");
  const telemetry = useQuery<{ extractedBy: Source; ok: boolean; platform: string; task: string }>(useMemo(() => query(collection(db, "aiTelemetry"), orderBy("at", "desc"), limit(500)), []), "telemetry");

  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState<"open" | "all" | "resolved">("open");
  const [busySitrep, setBusySitrep] = useState(false);

  const visible = reports.filter((r) => r.status !== "duplicate" && (filter === "all" || (filter === "open" ? r.status !== "resolved" : r.status === "resolved")));
  const counts = {
    reports: reports.filter((r) => r.status !== "duplicate").length,
    urgent: reports.filter((r) => r.status !== "duplicate" && r.status !== "resolved" && (r.urgency ?? 0) >= 70).length,
    atRisk: atRisk.length,
    resolved: reports.filter((r) => r.status === "resolved").length,
    merged: reports.filter((r) => r.status === "duplicate").length,
  };
  const deviceTasks = telemetry.filter((t) => t.ok && t.platform !== "functions");
  const onDevicePct = deviceTasks.length ? Math.round((100 * deviceTasks.filter((t) => t.extractedBy === "on_device").length) / deviceTasks.length) : null;
  const sel = reports.find((r) => r.id === selected) ?? null;
  const toLandfall = ev ? (ev.landfallAt - evNow) / 60_000 : null;

  return (
    <div className="ops">
      <header className="opsbar">
        <b>Lifeline Ops</b>
        <span>{ev?.name ?? "No event"}</span>
        {ev && <span className={`status st-${ev.status}`}>● {ev.status.toUpperCase()}</span>}
        {toLandfall != null && <span className="clock">{toLandfall > 0 ? `T-${fmtDur(toLandfall)} to landfall` : `T+${fmtDur(-toLandfall)} since landfall`} · {fmtTime(evNow)}{ev?.clock.speed && ev.clock.speed > 1 ? ` · ×${ev.clock.speed}` : ""}{ev?.clock.paused ? " · paused" : ""}</span>}
        {!online && <span className="warn">offline — showing cached data</span>}
        <nav><Link to="/ops/replay">Replay</Link><Link to="/ops/warn">Send warning</Link><Link to="/ops/eval">AI eval</Link><button className="link" onClick={() => signOut(auth)}>Sign out</button></nav>
      </header>
      <div className="kpis">
        <div><b>{counts.reports}</b><span>Reports</span></div>
        <div className="k-urgent"><b>{counts.urgent}</b><span>Urgent</span></div>
        <div className="k-atrisk"><b>{counts.atRisk}</b><span>Didn't evacuate</span></div>
        <div><b>{counts.resolved}</b><span>Resolved</span></div>
        <div><b>{counts.merged}</b><span>Duplicates merged</span></div>
        <div><b>{onDevicePct == null ? "—" : `${onDevicePct}%`}</b><span>AI on-device</span></div>
      </div>
      <main className="ops-main">
        <OpsMap data={{ track, zones, reports, atRisk, shelters, eventTime: evNow }} onSelect={setSelected}
          focus={sel ? { lat: sel.point.latitude, lng: sel.point.longitude } : null} />
        <section className="queue">
          <div className="qhead">
            <b>Triage queue</b>
            <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}><option value="open">Open</option><option value="resolved">Resolved</option><option value="all">All</option></select>
          </div>
          <ol>
            {visible.map((r) => {
              const f = r.fields ?? { missing: [] };
              const ageMin = Math.max(0, Math.round((evNow - r.deviceCreatedAt) / 60_000));
              return (
                <li key={r.id} className={`${selected === r.id ? "sel" : ""} st-${r.status}`} onClick={() => setSelected(r.id)}>
                  <b className={`urg u${Math.floor((r.urgency ?? 0) / 25)}`}>{r.urgency ?? "…"}</b>
                  <div>
                    <div>{[f.situation, f.waterLevel != null ? `w${f.waterLevel}` : null, f.people ? `${f.people} ppl` : null, f.elderly ? `${f.elderly} elderly` : null, f.injured ? `${f.injured} injured` : null].filter(Boolean).join(", ")}</div>
                    <small className="muted">{f.landmark ? `"${f.landmark}" · ` : ""}{r.source}{r.mergedCount ? ` · merged ${r.mergedCount}` : ""} · {fmtDur(ageMin)} ago</small>
                    <div><SourceBadge source={(r.ai?.extractedBy ?? "rules") as Source} /> {r.status !== "new" && <span className="badge">{r.status}</span>}{r._pending && <span className="badge">saving…</span>}</div>
                  </div>
                </li>
              );
            })}
            {!visible.length && <li className="muted empty">No reports yet. Start the replay from the Replay tab.</li>}
          </ol>
        </section>
        {sel && <ReportDetail r={sel} onClose={() => setSelected(null)} />}
      </main>
      <footer className="sitrep">
        <b>SITREP {sitreps[0] ? fmtTime(sitreps[0].eventTime ?? sitreps[0].createdAt) : ""}</b>
        <p>{sitreps[0]?.text ?? "No situation report yet — generated every 15 minutes after landfall."}</p>
        <button disabled={busySitrep} onClick={() => { setBusySitrep(true); call<{ eventId: string }, { text: string }>("generateSitrepNow")({ eventId: EVENT_ID }).finally(() => setBusySitrep(false)); }}>{busySitrep ? "Writing…" : "Generate now"}</button>
        {ev?.honesty && <small className="muted">{ev.honesty}</small>}
      </footer>
    </div>
  );
}
