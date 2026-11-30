import { useEffect, useMemo, useRef, useState } from "react";
import { collection, doc, setDoc, GeoPoint } from "firebase/firestore";
import { geohashForLocation } from "geofire-common";
import {
  coerceSosFields, decodePacket, encodePacket, eventNow, humanReadable, rulesExtract, sanitizeNote, withHouseholdDefaults,
  type MissingField, type Packet, type RiskPack, type RiskState, type Situation, type SosFields, SITUATIONS,
} from "@lifeline/shared";
import { auth, db, rc } from "../firebase";
import { runTask, shrinkImage, type Source } from "../ai/hybrid";
import { useDoc, useOnline } from "../lib/hooks";
import { useI18n } from "../lib/i18n";
import { SourceBadge } from "../ui/SourceBadge";
import type { Profile } from "./profile";

const WATER_ICON = ["🟫", "🦶", "🦵", "🧍", "🏠"];
const SIT_ICON: Record<Situation, string> = { home: "🏠", roof: "🛖", vehicle: "🚗", trapped: "🚪", landslide: "⛰️", injury: "🩹", other: "❓" };
const SPEECH_LANG = { en: "en-US", si: "si-LK", ta: "ta-LK" } as const;

type Stage = "input" | "understanding" | "confirm" | "sent";

interface Props { profile: Profile; point: { point: { lat: number; lng: number }; accuracy: number } | null; pack: RiskPack | null; risk: RiskState | null; onBack: () => void }

export function Sos({ profile, point, pack, risk, onBack }: Props) {
  const { t, lang } = useI18n();
  const online = useOnline();
  const [stage, setStage] = useState<Stage>("input");
  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [fields, setFields] = useState<SosFields>({ missing: ["people", "injured", "waterLevel", "situation"] });
  const [source, setSource] = useState<Source>("rules");
  const [latency, setLatency] = useState<number | undefined>();
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const [reportId, setReportId] = useState<string | null>(null);
  const [packet, setPacket] = useState("");
  const [copied, setCopied] = useState(false);
  const recRef = useRef<{ stop: () => void } | null>(null);
  const createdAt = useRef(0);

  // ---- Speech: platform recognizer (on-device where Chrome supports it), never the model.
  const SR = (window as unknown as { SpeechRecognition?: new () => SpeechRec; webkitSpeechRecognition?: new () => SpeechRec }).SpeechRecognition
    ?? (window as unknown as { webkitSpeechRecognition?: new () => SpeechRec }).webkitSpeechRecognition;
  const startTalk = () => {
    if (!SR) return;
    const r = new SR();
    r.lang = SPEECH_LANG[lang];
    r.interimResults = true;
    r.continuous = true;
    try { (r as unknown as { processLocally?: boolean }).processLocally = true; } catch { /* older Chrome */ }
    const base = text ? text + " " : "";
    r.onresult = (e) => setText(base + Array.from(e.results).map((x) => x[0].transcript).join(" "));
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    r.start();
    recRef.current = r;
    setListening(true);
  };
  const stopTalk = () => recRef.current?.stop();

  async function understand() {
    setStage("understanding");
    createdAt.current = pack ? eventNow(pack.clock) : Date.now();
    const hh = profile.household;
    let f: SosFields | null = null;
    const onDeviceOk = rc.json<string[]>("ondevice_langs", ["en"]).includes(lang);
    if (text.trim() && (onDeviceOk || online)) {
      const r = await runTask<unknown>("d1", { context: { householdDefaults: { people: hh.people, children: hh.children, elderly: hh.elderly, mobilityImpaired: hh.mobilityImpaired } }, input: text });
      const c = r ? coerceSosFields(r.data) : null;
      if (c) { f = c; setSource(r!.source); setLatency(r!.latencyMs); }
    }
    if (!f) { f = text.trim() ? rulesExtract(text) : { missing: ["people", "injured", "waterLevel", "situation"] }; setSource("rules"); setLatency(undefined); }
    f = withHouseholdDefaults(f, hh);

    if (photo && rc.bool("feature_photo")) {
      const r = await runTask<{ waterLevel: number; hazards: string[] }>("d2", {}, { image: photo });
      if (r && typeof r.data.waterLevel === "number") {
        const wl = Math.max(0, Math.min(4, Math.round(r.data.waterLevel)));
        setPhotoNote(`Photo: water ${t(`water_${wl}` as never)}${r.data.hazards?.length ? ` · ${r.data.hazards.join(", ")}` : ""}`);
        if (f.waterLevel == null || wl > f.waterLevel) f = { ...f, waterLevel: wl, missing: f.missing.filter((m) => m !== "waterLevel") };
      }
    }
    setFields(f);
    setStage("confirm");
  }

  const setField = <K extends keyof SosFields>(k: K, v: SosFields[K]) =>
    setFields((p) => ({ ...p, [k]: v, missing: p.missing.filter((m) => m !== (k as MissingField)) }));

  async function send() {
    if (!point) return;
    const u = auth.currentUser;
    const deviceCreatedAt = createdAt.current || Date.now();
    // D3: shorten the note to ≤ 40 ASCII chars for the SMS packet.
    let note = fields.landmark ? sanitizeNote(fields.landmark) : "";
    const raw = text.trim();
    if (raw) {
      const ascii = sanitizeNote(raw);
      if (ascii.length >= 8 && ascii === raw.slice(0, ascii.length) && raw.length <= 40) note = ascii;
      else {
        const r = await runTask<{ note: string }>("d3", { input: raw });
        note = r?.data?.note ? sanitizeNote(r.data.note) : note || ascii;
      }
    }
    const p: Packet = {
      kind: "R", lat: point.point.lat, lng: point.point.lng, accuracyM: point.accuracy, createdAt: deviceCreatedAt,
      people: fields.people, children: fields.children, elderly: fields.elderly, mobilityImpaired: fields.mobilityImpaired,
      injured: fields.injured, waterLevel: fields.waterLevel, situation: fields.situation, note,
    };
    const enc = encodePacket(p);
    setPacket(enc);

    // Channel 1: Firestore write — queued by offline persistence, flushes on any data signal.
    const ref = doc(collection(db, "reports"));
    setReportId(ref.id);
    setDoc(ref, {
      eventId: pack?.eventId ?? "none", uid: u?.uid, source: "app",
      raw: { text: raw || undefined, packet: enc, lang },
      fields: { ...fields, note },
      point: new GeoPoint(point.point.lat, point.point.lng), geohash: geohashForLocation([point.point.lat, point.point.lng]),
      accuracyM: Math.round(point.accuracy), deviceCreatedAt,
      ai: { extractedBy: source, model: source === "on_device" ? "gemini-nano (chrome)" : source === "cloud" ? rc.str("cloud_model") : undefined, latencyMs: latency },
      status: "new",
    }).catch((e) => console.warn("report write failed", e));
    setStage("sent");
  }

  if (stage === "sent") return <Sent reportId={reportId!} packet={packet} pack={pack} onBack={onBack} copied={copied} setCopied={setCopied} />;

  return (
    <div className="citizen sos">
      <header className="cbar"><button className="link" onClick={onBack} aria-label="back">←</button><b>{t("sos_title")}</b><a className="btn danger" href="tel:117">117</a></header>

      {stage === "input" && (
        <section className="card">
          {SR ? (
            <button className={`talk ${listening ? "on" : ""}`} onPointerDown={startTalk} onPointerUp={stopTalk} onPointerLeave={() => listening && stopTalk()}>
              🎙️ {t("hold_to_talk")}
            </button>
          ) : null}
          <textarea rows={4} placeholder={t("or_type")} value={text} onChange={(e) => setText(e.target.value)} />
          {rc.bool("feature_photo") && (
            <label className="btn">📷 Photo{photo ? " ✓" : ""}<input hidden type="file" accept="image/*" capture="environment" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setPhoto(await shrinkImage(f)); }} /></label>
          )}
          <button className="big primary" onClick={understand}>{text.trim() ? t("continue") : t("tap_form")}</button>
          {risk && risk.level !== "SAFE" && <p className="muted small">{t(`level_${risk.level}`)} · {pack?.eventName}</p>}
        </section>
      )}

      {stage === "understanding" && <section className="card center"><div className="spinner" /><p>{t("understanding")}</p></section>}

      {stage === "confirm" && (
        <section className="card">
          <h3>{t("check_details")} <SourceBadge source={source} ms={latency} /></h3>
          {photoNote && <p className="muted">{photoNote}</p>}
          <Question label={t("q_people")}>
            {[1, 2, 3, 4, 5, 6, 8, 10].map((n) => <Chip key={n} on={fields.people === n} onClick={() => setField("people", n)}>{n}</Chip>)}
          </Question>
          <Question label={t("q_waterLevel")}>
            {[0, 1, 2, 3, 4].map((w) => <Chip key={w} big on={fields.waterLevel === w} onClick={() => setField("waterLevel", w)}><span className="pic">{WATER_ICON[w]}</span>{t(`water_${w}` as never)}</Chip>)}
          </Question>
          <Question label={t("q_situation")}>
            {SITUATIONS.map((s) => <Chip key={s} big on={fields.situation === s} onClick={() => setField("situation", s)}><span className="pic">{SIT_ICON[s]}</span>{t(`sit_${s}` as never)}</Chip>)}
          </Question>
          <Question label={t("q_injured")}>
            {[0, 1, 2, 3].map((n) => <Chip key={n} on={fields.injured === n} onClick={() => setField("injured", n)}>{n === 0 ? t("none") : n}</Chip>)}
          </Question>
          <div className="counters">
            <Counter label={t("children")} v={fields.children ?? 0} set={(v) => setField("children", v)} />
            <Counter label={t("elderly")} v={fields.elderly ?? 0} set={(v) => setField("elderly", v)} />
            <Counter label={t("mobility")} v={fields.mobilityImpaired ?? 0} set={(v) => setField("mobilityImpaired", v)} />
          </div>
          <label className="field"><span>{t("q_landmark")}</span><input value={fields.landmark ?? ""} maxLength={60} onChange={(e) => setField("landmark", e.target.value)} /></label>
          {fields.missing.length > 0 && <p className="warn">Still unknown: {fields.missing.join(", ")}</p>}
          <button className="big danger" disabled={!point} onClick={send}>{t("send")}</button>
          {!point && <p className="warn">Waiting for location…</p>}
        </section>
      )}
    </div>
  );
}

function Sent({ reportId, packet, pack, onBack, copied, setCopied }: { reportId: string; packet: string; pack: RiskPack | null; onBack: () => void; copied: boolean; setCopied: (b: boolean) => void }) {
  const { t, lang } = useI18n();
  const ref = useMemo(() => doc(db, "reports", reportId), [reportId]);
  const { data, meta } = useDoc<{ status: string }>(ref);
  const delivered = meta ? !meta.hasPendingWrites && !meta.fromCache : false;
  const aware = data && ["triaged", "assigned", "resolved"].includes(data.status);
  const number = rc.str("coord_sms_number");
  const smsHref = `sms:${number}${/iPhone|iPad/.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(packet)}`;
  const family = humanReadable(decodePacket(packet));
  const tips = (pack?.guidance[lang] ?? []).filter((c) => c.when.includes("WAITING" as never)).slice(0, 3);

  return (
    <div className="citizen sos">
      <header className="cbar"><button className="link" onClick={onBack} aria-label="back">←</button><b>{t("sos")}</b><a className="btn danger" href="tel:117">117</a></header>
      <section className="card">
        <ul className="channels">
          <li className={delivered ? "ok" : "wait"}>{t("channel_data")}: {delivered ? `✓ ${t("delivered")}` : `⏳ ${t("queued")}`}</li>
          <li className="ok">{t("channel_sms")}: <a href={smsHref}>{t("sms_ready")}</a></li>
          <li className="ok">{t("channel_copy")}: <button className="link" onClick={() => navigator.clipboard.writeText(packet).then(() => setCopied(true))}>{copied ? `✓ ${t("copied")}` : "Copy"}</button></li>
          {rc.bool("feature_family_sms") && <li className="ok">Family: <a href={`sms:?body=${encodeURIComponent(family)}`}>send readable message</a></li>}
        </ul>
        {aware && <p className="good">✓ {t("help_aware")}</p>}
        <pre className="packet" aria-label="rescue packet">{packet}</pre>
        <p className="muted small">{packet.length} / 160 {t("packet_chars")}</p>
      </section>
      {tips.length > 0 && <section className="card guidance"><ol>{tips.map((c) => <li key={c.id}><b>{c.title}</b><span>{c.text}</span></li>)}</ol></section>}
    </div>
  );
}

function Question({ label, children }: { label: string; children: React.ReactNode }) {
  return <fieldset className="q"><legend>{label}</legend><div className="chips">{children}</div></fieldset>;
}
function Chip({ on, big, onClick, children }: { on: boolean; big?: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button className={`chip ${on ? "on" : ""} ${big ? "pic-chip" : ""}`} aria-pressed={on} onClick={onClick}>{children}</button>;
}
function Counter({ label, v, set }: { label: string; v: number; set: (n: number) => void }) {
  return <div className="stepper sm"><span>{label}</span><button onClick={() => set(Math.max(0, v - 1))}>−</button><output>{v}</output><button onClick={() => set(v + 1)}>+</button></div>;
}

interface SpeechRec {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onend: () => void; onerror: () => void; start: () => void; stop: () => void;
}
