const CACHE_NAME = "signs-and-locations-v13";
const CORE_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.json",
  "./js/config.js",
  "./js/audio.js",
  "./js/renderer.js",
  "./js/globe3d.js",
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
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(
          CORE_ASSETS.map((url) => new Request(url, { cache: "no-cache" })),
        ),
      ),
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

// Network-first with HTTP cache revalidation (ETag / Last-Modified),
// falling back to offline cache only when the network fails
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request, { cache: "no-cache" })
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
