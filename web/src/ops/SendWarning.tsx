import { useMemo, useState } from "react";
import { collection, limit, orderBy, query } from "firebase/firestore";
import type { Level } from "@lifeline/shared";
import { call, db } from "../firebase";
import { useQuery, fmtTime } from "../lib/hooks";

type Area = { lat: number; lng: number; radiusKm: number } | null;
interface Req { level: Level; title: string; body: string; area: Area; eventId: string | null }
interface Res { broadcastId: string; recipients: number }
interface BroadcastRow { level: Level; title: string; body: string; area: Area; sentAt: number; recipients: number; localizedBy: string }

const AREAS: { label: string; area: Area }[] = [
  { label: "Everyone with the app", area: null },
  { label: "Kolonnawa (Kelani flood plain) · 5 km", area: { lat: 6.9445, lng: 79.899, radiusKm: 5 } },
  { label: "Greater Colombo · 20 km", area: { lat: 6.9271, lng: 79.8612, radiusKm: 20 } },
  { label: "Kandy hills · 25 km", area: { lat: 7.2906, lng: 80.6337, radiusKm: 25 } },
  { label: "Batticaloa coast · 30 km", area: { lat: 7.7102, lng: 81.6924, radiusKm: 30 } },
];

const TEMPLATES: Record<Level, { title: string; body: string }> = {
  SAFE: { title: "All clear", body: "The danger has passed for your area. Stay alert for damaged roads, fallen power lines and flood water." },
  WATCH: { title: "Cyclone watch", body: "A cyclone may affect your area in the next 24–48 hours. Charge your phone, prepare water, food and medicines." },
  WARNING: { title: "Cyclone warning", body: "Strong winds and heavy rain are expected soon. Get ready to leave; know your nearest shelter." },
  DANGER: { title: "Evacuate now", body: "Life-threatening flooding is expected. Leave now for higher ground or the nearest shelter. Take medicines and ID." },
};

export function SendWarning({ eventId }: { eventId: string }) {
  const [level, setLevel] = useState<Level>("WARNING");
  const [areaIdx, setAreaIdx] = useState(1);
  const [custom, setCustom] = useState({ lat: 6.9271, lng: 79.8612, radiusKm: 10 });
  const [title, setTitle] = useState(TEMPLATES.WARNING.title);
  const [body, setBody] = useState(TEMPLATES.WARNING.body);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const recent = useQuery<BroadcastRow>(useMemo(() => query(collection(db, "broadcasts"), orderBy("sentAt", "desc"), limit(10)), []), "broadcasts");

  const area: Area = areaIdx === -1 ? custom : AREAS[areaIdx].area;

  const pickLevel = (l: Level) => { setLevel(l); setTitle(TEMPLATES[l].title); setBody(TEMPLATES[l].body); };

  const send = async () => {
    const where = area ? `within ${area.radiusKm} km of ${area.lat.toFixed(3)}, ${area.lng.toFixed(3)}` : "EVERYONE";
    if (level === "DANGER" && !window.confirm(`Send a DANGER warning to ${where}?`)) return;
    setBusy(true); setMsg(null);
    try {
      const r = await call<Req, Res>("sendWarning")({ level, title, body, area, eventId });
      setMsg({ ok: true, text: `Sent to ${r.data.recipients} user${r.data.recipients === 1 ? "" : "s"}.` });
    } catch (e) {
      setMsg({ ok: false, text: String((e as Error).message ?? e) });
    } finally { setBusy(false); }
  };

  return (
    <div className="card">
      <h1>Send warning</h1>
      <p className="muted">Pushes an official warning to citizens on web, Android and iOS. Open apps get it instantly over their live connection; closed apps get a push notification (FCM, production only). Sinhala and Tamil are added automatically when cloud AI is configured.</p>
      <div className="warn-form">
        <div className="row">
          <span>Level</span>
          {(["WATCH", "WARNING", "DANGER", "SAFE"] as Level[]).map((l) => (
            <button key={l} className={level === l ? (l === "DANGER" ? "danger" : "primary") : ""} onClick={() => pickLevel(l)}>{l === "SAFE" ? "ALL CLEAR" : l}</button>
          ))}
        </div>
        <label className="field"><span>Area</span>
          <select value={areaIdx} onChange={(e) => setAreaIdx(Number(e.target.value))}>
            {AREAS.map((a, i) => <option key={a.label} value={i}>{a.label}</option>)}
            <option value={-1}>Custom radius…</option>
          </select>
        </label>
        {areaIdx === -1 && (
          <div className="row">
            <label>Lat <input type="number" step="0.001" value={custom.lat} onChange={(e) => setCustom({ ...custom, lat: Number(e.target.value) })} style={{ width: 100 }} /></label>
            <label>Lng <input type="number" step="0.001" value={custom.lng} onChange={(e) => setCustom({ ...custom, lng: Number(e.target.value) })} style={{ width: 100 }} /></label>
            <label>Radius km <input type="number" min={1} max={500} value={custom.radiusKm} onChange={(e) => setCustom({ ...custom, radiusKm: Number(e.target.value) })} style={{ width: 70 }} /></label>
          </div>
        )}
        <label className="field"><span>Title</span><input value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="field"><span>Message</span><textarea value={body} maxLength={400} onChange={(e) => setBody(e.target.value)} /></label>
        <div className="row">
          <button className={`big ${level === "DANGER" ? "danger" : "primary"}`} disabled={busy || !title.trim() || !body.trim()} onClick={send}>{busy ? "Sending…" : "Send warning"}</button>
          {msg && <span className={msg.ok ? "" : "warn"}>{msg.text}</span>}
        </div>
      </div>

      <h3>Recent warnings</h3>
      {recent.length === 0 ? <p className="muted">None sent yet.</p> : (
        <ol className="recent-warnings">
          {recent.map((b) => (
            <li key={b.id}>
              <b>{b.level}</b> · {b.title} <small className="muted">· {fmtTime(b.sentAt)} · {b.recipients} recipients · {b.area ? `${b.area.radiusKm} km radius` : "everyone"}{b.localizedBy === "cloud" ? " · si/ta" : ""}</small>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
