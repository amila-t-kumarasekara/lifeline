import { useEffect, useState } from "react";
import { doc, updateDoc, type GeoPoint } from "firebase/firestore";
import type { ReportDoc } from "@lifeline/shared";
import { auth, db } from "../firebase";
import { runTask, type Source } from "../ai/hybrid";
import { SourceBadge } from "../ui/SourceBadge";
import { fmtTime } from "../lib/hooks";

export type ReportRow = Omit<ReportDoc, "point"> & { id: string; point: GeoPoint; smsFrom?: string; synthetic?: boolean; mergedCount?: number };

const WATER = ["none", "ankle", "knee", "waist", "chest/roof"];
const ACTIONS = ["Boat team dispatched, ETA unknown — stay on the roof and keep a light on", "Added to rescue queue — move to highest point, conserve battery", "Medical team informed — keep the injured person warm and still", "Please reply with a landmark near you so the team can find you"];

export function ReportDetail({ r, onClose }: { r: ReportRow; onClose: () => void }) {
  const [digest, setDigest] = useState<{ oneLine: string; missingInfo: string[]; source: Source; ms: number } | null>(null);
  const [reply, setReply] = useState<{ text: string; source: Source } | null>(null);
  const [action, setAction] = useState(ACTIONS[0]);
  const [busy, setBusy] = useState(false);

  // W1: on-device digest in Chrome — victim text stays on the coordinator's laptop, free at volume.
  useEffect(() => {
    setDigest(null); setReply(null);
    const ctx = { text: r.translation?.en ?? r.raw?.text, fields: r.fields, urgency: r.urgency, source: r.source, accuracyM: r.accuracyM };
    runTask<{ oneLine: string; missingInfo: string[] }>("w1", { context: ctx }).then((res) => {
      if (res?.data?.oneLine) setDigest({ ...res.data, missingInfo: (res.data.missingInfo ?? []).slice(0, 5), source: res.source, ms: res.latencyMs });
      else {
        // No model available: deterministic digest from the structured fields.
        const f = r.fields ?? { missing: [] };
        const bits = [f.injured ? `${f.injured} injured` : null, f.waterLevel != null ? `water ${WATER[f.waterLevel]}` : null,
          f.situation ? `at ${f.situation}` : null, f.people ? `${f.people} people` : null, f.elderly ? `${f.elderly} elderly` : null].filter(Boolean);
        setDigest({ oneLine: bits.join(", ") || "Unstructured request — read original", missingInfo: [...f.missing, ...(r.accuracyM > 1000 ? ["exact location"] : [])], source: "rules", ms: 0 });
      }
    });
  }, [r.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function draft() {
    setBusy(true);
    const res = await runTask<{ smsText: string }>("w2", { context: { fields: r.fields, text: r.translation?.en ?? r.raw?.text }, input: action });
    setReply(res?.data?.smsText ? { text: res.data.smsText.slice(0, 160), source: res.source } : { text: `Lifeline: ${action}`.slice(0, 160), source: "rules" });
    setBusy(false);
  }

  const setStatus = (status: string) => updateDoc(doc(db, "reports", r.id), { status, ...(status === "assigned" ? { assignedTo: auth.currentUser?.email ?? auth.currentUser?.uid } : {}), statusAt: Date.now() });
  const f = r.fields ?? { missing: [] };

  return (
    <aside className="detail" aria-label="report detail">
      <header>
        <b className={`urg u${Math.floor((r.urgency ?? 0) / 25)}`}>{r.urgency ?? "…"}</b>
        <div><b>{f.situation ?? "unknown"}</b> · {r.source.toUpperCase()} · {fmtTime(r.deviceCreatedAt)}{r.synthetic ? " · synthetic" : ""}</div>
        <button className="link" onClick={onClose} aria-label="close">✕</button>
      </header>
      <div className="kv">
        <span>People</span><b>{f.people ?? "?"}</b>
        <span>Children / elderly / can't walk</span><b>{f.children ?? 0} / {f.elderly ?? 0} / {f.mobilityImpaired ?? 0}</b>
        <span>Injured</span><b>{f.injured ?? "?"}</b>
        <span>Water</span><b>{f.waterLevel != null ? WATER[f.waterLevel] : "?"}</b>
        <span>Landmark</span><b>{f.landmark ?? "—"}</b>
        <span>Location</span><b><a href={`https://maps.google.com/?q=${r.point.latitude},${r.point.longitude}`} target="_blank" rel="noreferrer">{r.point.latitude.toFixed(5)}, {r.point.longitude.toFixed(5)}</a> ±{r.accuracyM} m</b>
        <span>Extracted by</span><b><SourceBadge source={(r.ai?.extractedBy ?? "rules") as Source} ms={r.ai?.latencyMs} /> {r.ai?.model ?? ""}</b>
        {r.urgencyReasons?.length ? <><span>Why urgent</span><b>{r.urgencyReasons.join(", ")}</b></> : null}
        {r.mergedCount ? <><span>Merged</span><b>{r.mergedCount} duplicate report(s)</b></> : null}
        {r.smsFrom ? <><span>SMS from</span><b>{r.smsFrom}</b></> : null}
      </div>

      <h4>AI digest {digest && <SourceBadge source={digest.source} ms={digest.ms} />}</h4>
      {digest ? <><p>{digest.oneLine}</p>{digest.missingInfo.length > 0 && <p className="warn">Missing: {digest.missingInfo.join("; ")}</p>}</> : <p className="muted">thinking…</p>}

      {r.raw?.text && <><h4>Original {r.raw.lang ? `(${r.raw.lang})` : ""}</h4><blockquote>{r.raw.text}</blockquote></>}
      {r.translation?.en && r.translation.en !== r.raw?.text && <><h4>Translation</h4><blockquote>{r.translation.en}</blockquote></>}
      {r.raw?.packet && <><h4>Packet</h4><pre className="packet">{r.raw.packet}</pre></>}

      <div className="status-row">
        {(["triaged", "assigned", "resolved"] as const).map((s) => <button key={s} className={r.status === s ? "primary" : ""} onClick={() => setStatus(s)}>{s}</button>)}
        <button className="link" onClick={() => setStatus("duplicate")}>false / duplicate</button>
      </div>

      <h4>Reply by SMS</h4>
      <select value={action} onChange={(e) => setAction(e.target.value)}>{ACTIONS.map((a) => <option key={a}>{a}</option>)}</select>
      <button disabled={busy} onClick={draft}>{busy ? "Drafting…" : "Draft reply"}</button>
      {reply && (
        <div className="reply">
          <textarea rows={3} maxLength={160} value={reply.text} onChange={(e) => setReply({ ...reply, text: e.target.value })} />
          <div className="row"><SourceBadge source={reply.source} /><span className="muted">{reply.text.length}/160</span>
            <button onClick={() => navigator.clipboard.writeText(reply.text)}>Copy</button></div>
        </div>
      )}
    </aside>
  );
}
