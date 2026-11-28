import { useEffect, useMemo, useState } from "react";
import { collection, doc, limit, orderBy, query, updateDoc } from "firebase/firestore";
import type { Level } from "@lifeline/shared";
import { db } from "../firebase";
import { useQuery } from "../lib/hooks";

export interface Alert {
  id: string;
  source: "risk" | "broadcast";
  level: Level;
  title: string;
  body: string;
  eventId?: string | null;
  leaveBy?: number | null;
  createdAt: number;
  seenAt?: number;
}

const NOTIFIED_KEY = "ll.alertNotifiedAt";
/** Don't pop system notifications for alerts older than this when the app reopens (FCM covered them). */
const CATCH_UP_MS = 6 * 3600_000;

function getNotifiedAt(): number {
  try { return Number(localStorage.getItem(NOTIFIED_KEY)) || 0; } catch { return 0; }
}
function setNotifiedAt(t: number) {
  try { localStorage.setItem(NOTIFIED_KEY, String(t)); } catch { /* private mode */ }
}

/** System notification via the service worker when possible (required on Android Chrome), else the page API. */
export async function showSystemNotification(title: string, body: string, tag: string, urgent: boolean) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  const opts: NotificationOptions = { body, tag, icon: "/icon.svg", requireInteraction: urgent };
  try {
    const reg = await navigator.serviceWorker?.getRegistration?.("/firebase-cloud-messaging-push-scope")
      ?? await navigator.serviceWorker?.getRegistration?.();
    if (reg) { await reg.showNotification(title, opts); return; }
  } catch { /* fall through */ }
  try { new Notification(title, opts); } catch { /* unsupported in this context */ }
}

/**
 * Live warning inbox: a Firestore listener on users/{uid}/alerts (a persistent streaming connection),
 * so a warning shows up within a second while the app is open — and right after reconnecting if it was offline.
 * New alerts raise a system notification; the latest unseen one is returned for the in-app banner.
 */
export function useAlerts(uid: string | null) {
  const q = useMemo(() => (uid ? query(collection(db, "users", uid, "alerts"), orderBy("createdAt", "desc"), limit(10)) : null), [uid]);
  const rows = useQuery<Omit<Alert, "id">>(q, `alerts-${uid}`);
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!rows.length) return;
    const since = Math.max(getNotifiedAt(), Date.now() - CATCH_UP_MS);
    const fresh = rows.filter((a) => a.createdAt > since && !a.seenAt).sort((a, b) => a.createdAt - b.createdAt);
    if (!fresh.length) return;
    setNotifiedAt(Math.max(...fresh.map((a) => a.createdAt)));
    const a = fresh[fresh.length - 1]; // newest only: the tag would replace the others anyway
    showSystemNotification(a.title, a.body, a.source, a.level === "DANGER");
    if ("vibrate" in navigator && (a.level === "DANGER" || a.level === "WARNING")) navigator.vibrate?.([400, 200, 400, 200, 400]);
  }, [rows]);

  const latest = rows.find((a) => !a.seenAt && !dismissed.has(a.id) && Date.now() - a.createdAt < 24 * 3600_000) ?? null;
  const dismiss = (id: string) => {
    setDismissed((s) => new Set(s).add(id));
    if (uid) updateDoc(doc(db, "users", uid, "alerts", id), { seenAt: Date.now() }).catch(console.warn);
  };
  return { latest, dismiss };
}
