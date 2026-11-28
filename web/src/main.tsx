import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import { I18nProvider, useI18n } from "./lib/i18n";
import "./styles.css";
import { Brand } from "./ui/Brand";

const Citizen = lazy(() => import("./citizen/Citizen"));
const Ops = lazy(() => import("./ops/Ops"));

function Landing() {
  const { t } = useI18n();
  return (
    <div className="landing">
      <header className="landing-nav">
        <Brand />
        <nav><Link className="btn link" to="/me">Citizen app</Link><Link className="btn link" to="/ops">Dashboard</Link></nav>
      </header>
      <section className="hero">
        <span className="pill"><i /> Hybrid AI for cyclone response · Web · Android · iOS</span>
        <h1>Warn early. Guide offline. Rescue faster.</h1>
        <p className="lead">{t("tagline")}</p>
        <div className="row center wrap">
          <Link className="btn big primary" to="/me">Open the citizen app</Link>
          <Link className="btn big" to="/ops">Coordinator dashboard</Link>
        </div>
      </section>
      <div className="cards3">
        <div className="card"><span className="num">1</span><h3>Warn</h3><p>The cloud turns the cyclone track into a personal risk level and a <b>leave-by time</b> for your household, and downloads a risk pack to your phone.</p></div>
        <div className="card"><span className="num">2</span><h3>Guide offline</h3><p>When towers fail the phone keeps checking GPS against cached danger zones. On-device AI explains and personalizes vetted guidance.</p></div>
        <div className="card"><span className="num">3</span><h3>Rescue</h3><p>A panicked voice note becomes a structured SOS and a 160-char packet that leaves the moment any signal appears — data, SMS or satellite.</p></div>
      </div>
      <section className="card judge">
        <h3>For judges</h3>
        <ol>
          <li>Open <b>/ops</b> and sign in with the demo coordinator account from the README.</li>
          <li>Go to <b>Replay → Start replay</b> (speed ×60), then <b>Jump to: Landfall −2h</b>.</li>
          <li>In another window open <b>/me</b>, pick “Kolonnawa” as the demo location and watch the level change. Toggle DevTools → offline and send an SOS — it queues and delivers when you go back online.</li>
          <li>Chrome 139+ with Gemini Nano enabled shows the <span className="src src-on_device">on-device</span> badge; otherwise the same calls run in the <span className="src src-cloud">cloud</span>.</li>
        </ol>
      </section>
      <p className="muted small">Replay data is simulated, based on Cyclone Ditwah (Nov 2025). Hazard layers are illustrative. Lifeline supports official warnings and emergency services; it does not replace them.</p>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider>
      <BrowserRouter>
        <Suspense fallback={<div className="center pad">Loading…</div>}>
          <Routes>
            <Route path="/" element={<Landing />} />
            <Route path="/me" element={<Citizen />} />
            <Route path="/ops/*" element={<Ops />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </I18nProvider>
  </StrictMode>,
);
