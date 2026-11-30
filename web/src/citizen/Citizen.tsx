import { useEffect, useMemo, useRef, useState } from "react";
import { doc } from "firebase/firestore";
import {
  eventNow, evaluateRisk, filterGuidanceSteps, isEscalation, DEFAULT_RISK_CONFIG,
  type LatLng, type Level, type RiskPack, type RiskState,
} from "@lifeline/shared";
import { db, rc } from "../firebase";
import { runTask, type Source } from "../ai/hybrid";
import { useDoc, useInterval, useLocalState, useNow, useOnline, useUser, fmtTime, fmtDur } from "../lib/hooks";
import { useI18n, LANG_NAMES } from "../lib/i18n";
import { Onboarding } from "./Onboarding";
import { Sos } from "./Sos";
import { DEFAULT_PROFILE, DEMO_PLACES, shareLocation, syncProfile, type Profile } from "./profile";
import { enablePush } from "./push";
import { showSystemNotification, useAlerts } from "./alerts";
import { SourceBadge } from "../ui/SourceBadge";
import { Brand } from "../ui/Brand";

const LEVEL_ICON: Record<Level, string> = { SAFE: "✓", WATCH: "👁", WARNING: "⚠", DANGER: "⛔" };

function useLocation(demo: LatLng | null, battery: boolean) {
  const [gps, setGps] = useState<{ point: LatLng; accuracy: number } | null>(null);
  useEffect(() => {
    if (demo || !("geolocation" in navigator)) return;
    const id = navigator.geolocation.watchPosition(
      (p) => setGps({ point: { lat: p.coords.latitude, lng: p.coords.longitude }, accuracy: p.coords.accuracy }),
      () => {}, { enableHighAccuracy: !battery, maximumAge: battery ? 300_000 : 60_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [demo, battery]);
  return demo ? { point: demo, accuracy: 15 } : gps;
}

export default function Citizen() {
  const { user } = useUser(true);
  const { t, lang, setLang } = useI18n();
  const [profile, setProfile] = useLocalState<Profile>("ll.profile", DEFAULT_PROFILE);
  const [view, setView] = useState<"home" | "sos">("home");
  const online = useOnline();
  const loc = useLocation(profile.demoPoint, profile.battery);
  const packRef = useMemo(() => (user ? doc(db, "users", user.uid, "riskPack", "current") : null), [user]);
  const { data: pack, meta } = useDoc<RiskPack>(packRef);
  const now = useNow(profile.battery ? 30_000 : 1000);
  const { latest: alert, dismiss: dismissAlert } = useAlerts(user?.uid ?? null);

  // Keep the server copy of the profile in sync (coarse location only).
  const lastSync = useRef("");
  useEffect(() => {
    if (!user || !profile.onboarded) return;
    const key = JSON.stringify([lang, profile.household, profile.consent, profile.intent, loc ? [loc.point.lat.toFixed(2), loc.point.lng.toFixed(2)] : null]);
    if (key === lastSync.current) return;
    lastSync.current = key;
    syncProfile(profile, lang, loc?.point ?? null).catch(console.warn);
  }, [user, profile, lang, loc]);

  // Offline risk engine: evaluate GPS against cached zones on the device. No network, no model.
  const evNow = pack ? eventNow(pack.clock, now) : now;
  const risk: RiskState | null = useMemo(() => {
    if (!pack || !loc) return null;
    return evaluateRisk(loc.point, profile.household, pack.zones, pack.shelters, evNow, {
      ...DEFAULT_RISK_CONFIG,
      bufferDefaultMin: rc.num("risk_buffer_min_default") || 60,
      bufferVulnerableMin: rc.num("risk_buffer_min_vulnerable") || 120,
    });
    // re-evaluate every 30 s of real time (or on new pack/location)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pack, loc?.point.lat, loc?.point.lng, profile.household, Math.floor(now / 30_000)]);

  // D4: phrase the risk on-device when the level changes; fall back to the cloud-localized pack text.
  const [explain, setExplain] = useState<{ title: string; body: string; source: Source } | null>(null);
  const lastLevel = useRef<string | null>(null);
  useEffect(() => {
    if (!risk || !pack) return;
    const key = `${risk.level}|${lang}|${risk.zoneId}`;
    if (lastLevel.current === key) return;
    const escalated = isEscalation(lastLevel.current?.split("|")[0] as Level | null, risk.level);
    lastLevel.current = key;
    const fallback = { ...(pack.messages[lang] ?? pack.messages.en), source: "rules" as Source };
    setExplain(fallback);
    // Same tag as server "risk" alerts, so an on-device escalation and the pushed one collapse into one notification.
    if (escalated && risk.level !== "SAFE") showSystemNotification(`${t(`level_${risk.level}`)} · ${fallback.title}`, fallback.body, "risk", risk.level === "DANGER");
    // English on-device; si/ta use the cloud-prepared pack text (see plan §12).
    if (lang !== "en" && !rc.json<string[]>("ondevice_langs", ["en"]).includes(lang)) return;
    runTask<{ title: string; body: string }>("d4", {
      lang: LANG_NAMES[lang],
      context: {
        level: risk.level, hazard: risk.hazard, etaMin: risk.etaMin, minutesToLeave: risk.minutesToLeave,
        leaveByLocal: risk.leaveBy ? fmtTime(risk.leaveBy) : null, shelter: risk.nearestShelter?.name,
        shelterKm: risk.nearestShelter ? +risk.nearestShelter.distanceKm.toFixed(1) : null, reasons: risk.reasons,
        household: profile.household, officialMessage: fallback.body,
      },
    }).then((r) => { if (r?.data?.title && r.data.body) setExplain({ title: r.data.title.slice(0, 80), body: r.data.body.slice(0, 300), source: r.source }); });
  }, [risk, pack, lang, profile.household, t]);

  // D5: pick + personalize vetted cards (output must cite card ids from the input).
  const [steps, setSteps] = useState<{ items: { cardId: string; text: string }[]; source: Source } | null>(null);
  useEffect(() => {
    if (!pack || !risk) return;
    const cards = (pack.guidance[lang] ?? pack.guidance.en).filter((c) => c.when.includes(risk.level as never)).slice(0, 6);
    setSteps({ items: cards.slice(0, 4).map((c) => ({ cardId: c.id, text: c.text })), source: "rules" });
    if (lang !== "en" || !cards.length) return;
    runTask<unknown>("d5", { context: { level: risk.level, hazard: risk.hazard, household: profile.household, minutesToLeave: risk.minutesToLeave, intent: profile.intent }, input: JSON.stringify(cards.map(({ id, title, text }) => ({ id, title, text }))) })
      .then((r) => {
        const ok = r ? filterGuidanceSteps(r.data, cards) : [];
        if (ok.length) setSteps({ items: ok, source: r!.source });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pack?.version, risk?.level, lang, profile.intent]);

  // Share precise location with responders only with consent and only inside a zone.
  useInterval(() => {
    if (!profile.consent || !pack || !risk || !loc || risk.level === "SAFE") return;
    shareLocation(pack.eventId, loc.point, loc.accuracy, risk.level, profile.intent, evNow).catch(console.warn);
  }, (rc.num("location_upload_interval_min") || 5) * 60_000);
  useEffect(() => {
    if (profile.consent && pack && risk && loc && risk.level !== "SAFE") shareLocation(pack.eventId, loc.point, loc.accuracy, risk.level, profile.intent, evNow).catch(console.warn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [risk?.level, profile.intent]);

  if (!profile.onboarded) return <Onboarding profile={profile} setProfile={setProfile} />;
  if (view === "sos") return <Sos profile={profile} point={loc} pack={pack} risk={risk} onBack={() => setView("home")} />;

  const level = risk?.level ?? "SAFE";
  const shelter = risk?.nearestShelter;
  const shelterName = shelter ? (lang === "si" ? shelter.nameSi : lang === "ta" ? shelter.nameTa : undefined) ?? shelter.name : null;

  return (
    <div className={`citizen level-${level.toLowerCase()} ${profile.battery ? "battery" : ""}`}>
      <header className="cbar">
        <Brand />
        <span className={`net ${online ? "on" : "off"}`}>{online ? "online" : "offline"}{meta?.fromCache && online ? " · cached" : ""}</span>
        <select aria-label="language" value={lang} onChange={(e) => setLang(e.target.value as typeof lang)}>
          {Object.entries(LANG_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </header>

      {alert && (
        <section className={`alert-banner lv-${alert.level.toLowerCase()}`} role="alert">
          <div>
            <span className="level-pill">{LEVEL_ICON[alert.level]} {t(`level_${alert.level}`)}</span>
            <small className="muted">{alert.source === "broadcast" ? "Official warning" : "Risk alert"} · {fmtTime(alert.createdAt)}</small>
          </div>
          <b>{alert.title.replace(/^(SAFE|WATCH|WARNING|DANGER) · /, "")}</b>
          <p>{alert.body}</p>
          <button onClick={() => dismissAlert(alert.id)}>OK</button>
        </section>
      )}

      {!pack && (
        <section className="risk card lv-safe">
          <div className="risk-top"><span className="level-pill">{LEVEL_ICON.SAFE} {t("level_SAFE")}</span><span className="muted">{loc ? `${loc.point.lat.toFixed(3)}, ${loc.point.lng.toFixed(3)}` : "Waiting for location…"}</span></div>
          <h2>{t("no_event")}</h2>
          <p>Lifeline is watching for you. You'll get a warning here, and as a notification, the moment your area is at risk.</p>
        </section>
      )}

      {pack && risk && (
        <section className={`risk card lv-${level.toLowerCase()}`} aria-live="polite">
          <div className="risk-top">
            <span className="level-pill">{LEVEL_ICON[level]} {t(`level_${level}`)}</span>
            <span className="muted">{pack.eventName}</span>
          </div>
          {explain && <><h2>{explain.title}</h2><p>{explain.body}</p><SourceBadge source={explain.source} /></>}
          {risk.leaveBy && risk.minutesToLeave != null && (
            <div className={`countdown ${risk.minutesToLeave <= 0 ? "now" : ""}`}>
              {risk.minutesToLeave > 0
                ? <><small>{t("leave_by")}</small><strong>{fmtTime(risk.leaveBy)}</strong><small>{fmtDur(risk.minutesToLeave)}</small></>
                : <strong>{t("leave_now")}</strong>}
            </div>
          )}
          {risk.etaMin != null && <p className="muted">{risk.etaMin > 0 ? `${t("impact_in")} ${fmtDur(risk.etaMin)}` : t("impact_now")}</p>}
          {shelter && (
            <div className="shelter">
              <span className="arrow" aria-hidden><i style={{ transform: `rotate(${shelter.bearingDeg}deg)` }}>↑</i></span>
              <div><small>{t("nearest_shelter")}</small><b>{shelterName}</b><span>{shelter.distanceKm.toFixed(1)} {t("km")} · ~{risk.travelMin} {t("min")}</span></div>
              <a className="btn" href={`https://www.google.com/maps/dir/?api=1&destination=${shelter.lat},${shelter.lng}&travelmode=walking`} target="_blank" rel="noreferrer">Map</a>
            </div>
          )}
          {level !== "SAFE" && (
            <div className="intent">
              {(["evacuating", "staying", "at_shelter"] as const).map((i) => (
                <button key={i} className={profile.intent === i ? "primary" : ""} onClick={() => setProfile({ ...profile, intent: i })}>
                  {t(i === "evacuating" ? "im_leaving" : i === "staying" ? "im_staying" : "at_shelter")}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {steps && steps.items.length > 0 && (
        <section className="card guidance">
          <h3>{t("guidance")} <span className="badge">{t("offline_badge")}</span> <SourceBadge source={steps.source} /></h3>
          <ol>
            {steps.items.map((s) => {
              const card = pack?.guidance[lang]?.find((c) => c.id === s.cardId);
              return <li key={s.cardId}><b>{card?.title}</b><span>{s.text}</span></li>;
            })}
          </ol>
        </section>
      )}

      {/* Docked below the content (not floating over it), so SOS never covers "Leave now" or the shelter card. */}
      <div className="sos-dock">
        <button className="sos-dock-label" onClick={() => setView("sos")} tabIndex={-1} aria-hidden="true">{t("sos_title")}</button>
        <button className="sos-fab" onClick={() => setView("sos")} aria-label={t("sos_title")}>{t("sos")}</button>
      </div>

      <footer className="cfoot">
        <a className="btn" href="tel:117">📞 {t("call_emergency")}</a>
        <div className="settings">
          <button onClick={() => enablePush().catch((e) => alertLater(String(e)))}><span>🔔 Enable alerts</span><span className="chev">›</span></button>
          <label><span>🔋 {t("battery_mode")}</span><input type="checkbox" checked={profile.battery} onChange={(e) => setProfile({ ...profile, battery: e.target.checked })} /></label>
          <label><span>📍 Location</span>
            <select aria-label="demo location" value={DEMO_PLACES.findIndex((p) => p.point.lat === profile.demoPoint?.lat)}
              onChange={(e) => { const i = Number(e.target.value); setProfile({ ...profile, demoPoint: i >= 0 ? DEMO_PLACES[i].point : null }); }}>
              {DEMO_PLACES.map((p, i) => <option key={p.name} value={i}>{p.name}</option>)}
              <option value={-1}>My GPS</option>
            </select>
          </label>
          <button onClick={() => setProfile({ ...profile, onboarded: false })}><span>⚙️ {t("settings")}</span><span className="chev">›</span></button>
        </div>
        <p className="muted small">{t("not_replacement")}</p>
      </footer>
    </div>
  );
}

function alertLater(msg: string) { console.warn(msg); }
