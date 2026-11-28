import { useEffect, useState } from "react";
import { LANGS, type Household } from "@lifeline/shared";
import { useI18n, LANG_NAMES } from "../lib/i18n";
import { deviceModelStatus, prepareOnDeviceModel, type DeviceAvailability } from "../ai/hybrid";
import { DEMO_PLACES, type Profile } from "./profile";
import { Brand } from "../ui/Brand";

function Stepper({ label, value, onChange, min = 0 }: { label: string; value: number; onChange: (v: number) => void; min?: number }) {
  return (
    <div className="stepper">
      <span>{label}</span>
      <button aria-label={`fewer ${label}`} onClick={() => onChange(Math.max(min, value - 1))}>−</button>
      <output aria-live="polite">{value}</output>
      <button aria-label={`more ${label}`} onClick={() => onChange(value + 1)}>+</button>
    </div>
  );
}

export function Onboarding({ profile, setProfile }: { profile: Profile; setProfile: (p: Profile) => void }) {
  const { t, lang, setLang } = useI18n();
  const [step, setStep] = useState(0);
  const [hh, setHh] = useState<Household>(profile.household);
  const [consent, setConsent] = useState(profile.consent);
  const [status, setStatus] = useState<DeviceAvailability>("unavailable");
  const [progress, setProgress] = useState<number | null>(null);
  const [demo, setDemo] = useState(profile.demoPoint ? DEMO_PLACES.findIndex((p) => p.point.lat === profile.demoPoint!.lat) : 0);

  useEffect(() => { deviceModelStatus().then(setStatus); }, []);

  const finish = () => setProfile({ ...profile, onboarded: true, household: hh, consent, demoPoint: demo >= 0 ? DEMO_PLACES[demo].point : null });

  return (
    <div className="onboard">
      <header className="cbar"><Brand /></header>
      <div className="dots" aria-hidden>{[0, 1, 2, 3].map((i) => <span key={i} className={i === step ? "on" : ""} />)}</div>
      {step === 0 && (
        <section>
          <h1>{t("lang_title")}</h1>
          <div className="stack">
            {LANGS.map((l) => (
              <button key={l} className={`big choice ${lang === l ? "on" : ""}`} onClick={() => { setLang(l); setStep(1); }}>{LANG_NAMES[l]}</button>
            ))}
          </div>
        </section>
      )}
      {step === 1 && (
        <section>
          <h1>{t("household_title")}</h1>
          <Stepper label={t("people")} value={hh.people} min={1} onChange={(v) => setHh({ ...hh, people: v })} />
          <Stepper label={t("children")} value={hh.children} onChange={(v) => setHh({ ...hh, children: v })} />
          <Stepper label={t("elderly")} value={hh.elderly} onChange={(v) => setHh({ ...hh, elderly: v })} />
          <Stepper label={t("mobility")} value={hh.mobilityImpaired} onChange={(v) => setHh({ ...hh, mobilityImpaired: v })} />
          <Stepper label={t("pets")} value={hh.pets} onChange={(v) => setHh({ ...hh, pets: v })} />
          <button className="big primary" onClick={() => setStep(2)}>{t("continue")}</button>
        </section>
      )}
      {step === 2 && (
        <section>
          <h1>{t("consent_title")}</h1>
          <p className="lead">{t("consent_body")}</p>
          <div className="stack">
            <button className={`big choice ${consent ? "on" : ""}`} onClick={() => { setConsent(true); setStep(3); }}>{t("consent_yes")}</button>
            <button className={`big choice ${!consent ? "on" : ""}`} onClick={() => { setConsent(false); setStep(3); }}>{t("consent_no")}</button>
          </div>
        </section>
      )}
      {step === 3 && (
        <section>
          <h1>{t("prepare_title")}</h1>
          <p className="lead">{t("prepare_body")}</p>
          <p className="muted">On-device model: <b>{status}</b>{status === "unavailable" && " — Lifeline will use the cloud model when online and the quick form offline."}</p>
          {(status === "downloadable" || status === "downloading") && (
            <button className="big" onClick={() => prepareOnDeviceModel((p) => setProgress(p)).then(() => deviceModelStatus().then(setStatus)).catch(() => setProgress(null))}>
              {t("prepare_btn")} {progress != null && `· ${Math.round(progress * 100)}%`}
            </button>
          )}
          <label className="field">
            <span>Location for this demo</span>
            <select value={demo} onChange={(e) => setDemo(Number(e.target.value))}>
              {DEMO_PLACES.map((p, i) => <option key={p.name} value={i}>{p.name}</option>)}
              <option value={-1}>Use my real GPS</option>
            </select>
          </label>
          <button className="big primary" onClick={finish}>{t("continue")}</button>
        </section>
      )}
    </div>
  );
}
