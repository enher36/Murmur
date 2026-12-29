const cacheName = "murmur-shell-v1";
const shell = ["/", "/icon.svg", "/manifest.webmanifest"];
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      const html = await fetch("/", { credentials: "omit", cache: "reload" });
      if (!html.ok) throw Error("Shell unavailable");
      const assets = [
        ...(await html.text()).matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:css|js))"/g),
      ].map((m) => m[1]);
      await cache.addAll(
        [...shell, ...new Set(assets)].map(
          (path) => new Request(path, { credentials: "omit", cache: "reload" }),
        ),
      );
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const r = event.request,
    url = new URL(r.url);
  if (
    r.method !== "GET" ||
    url.origin !== location.origin ||
    url.search ||
    r.headers.has("authorization") ||
    r.headers.has("range") ||
    !(shell.includes(url.pathname) || /^\/assets\/[\w.-]+\.(js|css)$/.test(url.pathname))
  )
    return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(cacheName);
      try {
        const response = await fetch(url.href, {
          credentials: "omit",
          redirect: "error",
          cache: "no-store",
        });
        if (
          response.ok &&
          !response.redirected &&
          !/private|no-store/i.test(response.headers.get("cache-control") || "")
        ) {
          await cache.put(url.href, response.clone()).catch(() => {});
        }
        return response;
      } catch {
        return (await cache.match(r)) || Response.error();
      }
    })(),
  );
});
