/// <reference lib="webworker" />
import { clientsClaim } from "workbox-core";
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute, type PrecacheEntry } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: PrecacheEntry[] };

void self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
registerRoute(new NavigationRoute(createHandlerBoundToURL("/index.html"), { denylist: [/^\/api(?:\/|$)/, /^\/ws(?:\/|$)/] }));

self.addEventListener("push", event => {
  const payload = event.data?.json() as { title?: string; body?: string; tag?: string } | undefined;
  if (payload?.title && payload.body) {
    event.waitUntil(self.registration.showNotification(payload.title, {
      body: payload.body, tag: payload.tag, icon: "/icon-192.png",
    }));
  }
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const match = windows.find(window => new URL(window.url).pathname === "/");
    if (match) await match.focus();
    else await self.clients.openWindow("/");
  })());
});
