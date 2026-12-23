const CACHE_NAME = "signs-and-locations-v5";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.json",
  "./js/config.js",
  "./js/audio.js",
  "./js/renderer.js",
  "./js/app.js",
  "./img/icon.svg",
  "./img/borders.svg",
  "./img/regions.png",
  "./img/mask_ara.png",
  "./img/mask_arm.png",
  "./img/mask_chi.png",
  "./img/mask_cyr.png",
  "./img/mask_eth.png",
  "./img/mask_geo.png",
  "./img/mask_gre.png",
  "./img/mask_heb.png",
  "./img/mask_jap.png",
  "./img/mask_kor.png",
  "./img/mask_lat.png",
  "./img/mask_san.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)),
        ),
      ),
  );
  self.clients.claim();
});

// Network-first so local updates appear immediately, falling back to cache offline
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && response.type === "basic") {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return response;
      })
      .catch(() =>
        caches
          .match(event.request)
          .then((cached) => cached || caches.match("./index.html")),
      ),
  );
});
