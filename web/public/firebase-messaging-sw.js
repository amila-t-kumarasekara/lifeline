/* FCM background handler. Config is passed in the registration URL query string. */
importScripts("https://www.gstatic.com/firebasejs/12.6.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/12.6.0/firebase-messaging-compat.js");

const params = Object.fromEntries(new URL(self.location.href).searchParams.entries());
firebase.initializeApp(params);
const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  // Data-only message: this worker is the only thing that shows it (same tag as the page's live-alert notification).
  const d = payload.data || {};
  const n = payload.notification || {};
  const title = d.type === "broadcast" && d.level ? `${d.level} · ${d.title || n.title || ""}` : (d.title || n.title || "Lifeline");
  self.registration.showNotification(title, {
    body: d.body || n.body || "",
    icon: "/icon.svg",
    tag: (payload.data && payload.data.type) || "risk",
    requireInteraction: payload.data && payload.data.level === "DANGER",
    data: { url: "/me" },
  });
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(clients.openWindow((e.notification.data && e.notification.data.url) || "/me"));
});
