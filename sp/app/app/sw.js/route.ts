import type { RouteResponse } from "spacepress/server";

export const access = "anyone";

const SW_JS = `"use strict";
const CACHE_NAME = "clm-pwa-shell-v1";
const SHELL_URLS = ["/app/client", "/app/client.js", "/app/manifest.webmanifest"];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      return cache.addAll(SHELL_URLS);
    }).catch(function () {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE_NAME; }).map(function (k) { return caches.delete(k); })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener("fetch", function (event) {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname.indexOf("/app/") !== 0 || url.pathname.indexOf("/clm-mobile/") === 0 || url.pathname.indexOf("/clm-hall-bridge/") === 0) {
    return;
  }
  event.respondWith(
    caches.match(req).then(function (cached) {
      return cached || fetch(req);
    })
  );
});
`;

export async function GET(): Promise<RouteResponse> {
  return {
    status: 200,
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-cache",
      "service-worker-allowed": "/app",
      "x-content-type-options": "nosniff",
    },
    body: SW_JS,
  };
}
