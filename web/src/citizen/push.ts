import { getMessaging, getToken, isSupported } from "firebase/messaging";
import { app, firebaseConfig } from "../firebase";
import { addFcmToken } from "./profile";

/**
 * Ask for notification permission and register this browser for FCM (background) warnings.
 * While the page is open, warnings arrive over the live alerts listener (see alerts.ts), which also
 * raises the system notification — so foreground FCM messages are deliberately not shown twice.
 */
export async function enablePush() {
  if (!("Notification" in window)) throw new Error("Notifications not supported");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Permission denied");
  if (!(await isSupported())) return;
  const vapidKey = import.meta.env.VITE_FB_VAPID_KEY;
  if (!vapidKey) return; // no FCM (e.g. emulator): live alerts + the offline risk engine still notify while open
  const qs = new URLSearchParams(firebaseConfig as Record<string, string>).toString();
  const reg = await navigator.serviceWorker.register(`/firebase-messaging-sw.js?${qs}`, { scope: "/firebase-cloud-messaging-push-scope" });
  const token = await getToken(getMessaging(app), { vapidKey, serviceWorkerRegistration: reg });
  if (token) await addFcmToken(token);
}
