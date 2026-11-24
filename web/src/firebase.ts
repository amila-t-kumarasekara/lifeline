import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider, type AppCheck } from "firebase/app-check";
import { getAuth, connectAuthEmulator } from "firebase/auth";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
} from "firebase/firestore";
import { getFunctions, connectFunctionsEmulator, httpsCallable } from "firebase/functions";
import { getRemoteConfig, fetchAndActivate, getValue } from "firebase/remote-config";
import { getAI, GoogleAIBackend } from "firebase/ai";
import { PROMPTS, SCHEMAS } from "@lifeline/shared";

const env = import.meta.env;

export const firebaseConfig = {
  apiKey: env.VITE_FB_API_KEY || "demo-key",
  authDomain: env.VITE_FB_AUTH_DOMAIN || "lifeline-hybrid.firebaseapp.com",
  projectId: env.VITE_FB_PROJECT_ID || "lifeline-hybrid",
  appId: env.VITE_FB_APP_ID || "1:000000000000:web:0000000000000000",
  messagingSenderId: env.VITE_FB_MESSAGING_SENDER_ID || "000000000000",
  storageBucket: env.VITE_FB_STORAGE_BUCKET || "lifeline-hybrid.appspot.com",
};

export const useEmulators = env.VITE_USE_EMULATORS === "true";
export const app = initializeApp(firebaseConfig);

// App Check (required): reCAPTCHA Enterprise in production, debug token in dev/emulator.
export let appCheck: AppCheck | null = null;
if (env.DEV || env.VITE_APPCHECK_DEBUG_TOKEN || useEmulators) {
  (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = env.VITE_APPCHECK_DEBUG_TOKEN || true;
}
if (env.VITE_RECAPTCHA_ENTERPRISE_KEY || env.DEV) {
  appCheck = initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(env.VITE_RECAPTCHA_ENTERPRISE_KEY || "debug"),
    isTokenAutoRefreshEnabled: true,
  });
}

export const auth = getAuth(app);
// Offline persistence: SOS writes queue locally and flush the moment any signal returns.
export const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  ignoreUndefinedProperties: true,
});
export const functions = getFunctions(app, env.VITE_FUNCTIONS_REGION || "asia-south1");

if (useEmulators) {
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
}

export const ai = getAI(app, { backend: new GoogleAIBackend() });

// Remote Config: prompts, schemas, model names and per-task inference modes (same keys on all platforms).
export const remoteConfig = getRemoteConfig(app);
remoteConfig.settings.minimumFetchIntervalMillis = env.DEV ? 30_000 : 10 * 60_000;
remoteConfig.defaultConfig = {
  cloud_model: "gemini-3.5-flash-lite",
  prompt_version: PROMPTS.version,
  ...Object.fromEntries(Object.entries(PROMPTS).filter(([k]) => k !== "version").map(([k, v]) => [`prompt_${k}`, v as string])),
  schemas: JSON.stringify(SCHEMAS),
  mode_d1: "PREFER_ON_DEVICE", mode_d2: "PREFER_ON_DEVICE", mode_d3: "PREFER_ON_DEVICE", mode_d4: "PREFER_ON_DEVICE",
  mode_d5: "PREFER_ON_DEVICE", mode_w1: "PREFER_ON_DEVICE", mode_w2: "PREFER_ON_DEVICE",
  ondevice_langs: '["en"]',
  risk_buffer_min_default: 60, risk_buffer_min_vulnerable: 120,
  location_upload_interval_min: 5,
  coord_sms_number: "+94770000000",
  feature_photo: true, feature_family_sms: true,
};
export const rcReady = useEmulators ? Promise.resolve(false) : fetchAndActivate(remoteConfig).catch(() => false);
export const rc = {
  str: (k: string) => getValue(remoteConfig, k).asString(),
  num: (k: string) => getValue(remoteConfig, k).asNumber(),
  bool: (k: string) => getValue(remoteConfig, k).asBoolean(),
  json: <T,>(k: string, fallback: T): T => { try { return JSON.parse(getValue(remoteConfig, k).asString()) as T; } catch { return fallback; } },
};

export const call = <Req, Res>(name: string) => httpsCallable<Req, Res>(functions, name);
