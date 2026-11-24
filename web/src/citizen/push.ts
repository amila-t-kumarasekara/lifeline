import { getMessaging, getToken, isSupported, onMessage } from "firebase/messaging";
import { app, firebaseConfig } from "../firebase";
import { addFcmToken } from "./profile";

/** Ask for notification permission and register this browser for FCM risk alerts. */
export async function enablePush() {
  if (!("Notification" in window)) throw new Error("Notifications not supported");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Permission denied");
  if (!(await isSupported())) return;
  const vapidKey = import.meta.env.VITE_FB_VAPID_KEY;
  if (!vapidKey) return; // local notifications from the offline risk engine still work
  const qs = new URLSearchParams(firebaseConfig as Record<string, string>).toString();
  const reg = await navigator.serviceWorker.register(`/firebase-messaging-sw.js?${qs}`, { scope: "/firebase-cloud-messaging-push-scope" });
  const token = await getToken(getMessaging(app), { vapidKey, serviceWorkerRegistration: reg });
  if (token) await addFcmToken(token);
  onMessage(getMessaging(app), (m) => {
    if (m.notification?.title) new Notification(m.notification.title, { body: m.notification.body, tag: "risk" });
  });
}
