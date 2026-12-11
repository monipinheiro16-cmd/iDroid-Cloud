self.addEventListener("push", event => {
  const data = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(data.title || "iDroid Cloud", {
    body: data.body || "",
    data: data.data || {},
    icon: "/icon.svg"
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow("/notifications"));
});
