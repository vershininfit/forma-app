// Forma service worker: приложение открывается из кэша и обновляется в фоне; остальные страницы с сети, оффлайн — из кэша.
const V="20261226-1430";
const C = "forma-" + V;
const NAV_MS = 3500;   // сколько ждём сервер при открытии, дальше показываем копию из кэша
const PRE = ["./", "./index.html", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon-180.png", "./fonts/fonts.css", "./lib/zxing.min.js", "./lib/jsQR.js", "./data/base_products.json", "./data/ru_products.json", "./fonts/onest-cyrillic-wght-normal.woff2", "./fonts/onest-latin-wght-normal.woff2", "./landing.html", "./img/landing/f_base.webp", "./img/landing/m_base.webp"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(PRE.map(x => new Request(x, { cache: "reload" })))).catch(() => {})); });
// Старые копии удаляем, только если новая копия приложения действительно скачалась (иначе при сбое сервера офлайн-копии не останется).
self.addEventListener("activate", e => { e.waitUntil(caches.open(C).then(c => c.match("./index.html")).then(ok => ok ? caches.keys().then(k => Promise.all(k.filter(n => n !== C).map(n => caches.delete(n)))) : null).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return;
  if (/^\/(v1\/|health$)/.test(new URL(r.url).pathname)) return;   // API и проверка живости: всегда с сети, не из кэша
  const nav = r.mode === "navigate" || /\.(html|webmanifest)$/.test(new URL(r.url).pathname);
  const u = new URL(r.url), app = r.mode === "navigate" && /\/(index\.html)?$/.test(u.pathname);
  if (app) {
    // Само приложение открываем сразу из сохранённой копии, свежую версию качаем в фоне: она включится при следующем открытии.
    const net = fetch("./index.html", { cache: "no-store" }).then(res => {
      if (res.ok && !res.redirected) { const cp = res.clone(); return caches.open(C).then(c => c.put("./index.html", cp)).then(() => res); }
      return res;
    });
    e.respondWith(caches.open(C).then(c => c.match("./index.html")).then(m => m || net.catch(() => caches.match("./index.html")).then(x => x || Response.error())));
    e.waitUntil(net.catch(() => {}));
  } else if (nav) {
    // Сеть с ограничением по времени: если сервер молчит дольше NAV_MS или отвечает ошибкой (5xx, страница хостинга),
    // открываем сохранённую копию. Ошибочные ответы в кэш не пишем, чтобы не затереть рабочую версию.
    const cached = () => caches.match(r).then(m => m || caches.match("./index.html"));
    const net = fetch(r, { cache: "no-store" }).then(res => {
      if (res.ok) { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); return res; }
      return cached().then(m => m || res);
    });
    e.respondWith(new Promise(resolve => {
      let done = false; const fin = x => { if (!done && x) { done = true; clearTimeout(tm); resolve(x); } };
      const tm = setTimeout(() => cached().then(fin), NAV_MS);
      net.then(fin, () => cached().then(m => fin(m || Response.error())));
    }));
  } else {
    e.respondWith(caches.match(r).then(m => m || fetch(r).then(res => { if (res.ok) { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); } return res; })));
  }
});

/* Push: уведомление всегда показываем (iOS требует). Нажатие открывает приложение на нужном экране. */
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: "Forma", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(String(d.title || "Forma").slice(0, 80), {
    body: String(d.body || "").slice(0, 200), tag: d.tag || undefined, renotify: !!d.tag,
    icon: "./icons/icon-192.png", badge: "./icons/icon-192.png", data: d
  }));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const d = e.notification.data || {};
  const url = new URL(d.url || "./", self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if (c.url.indexOf(self.registration.scope) === 0) { c.postMessage({ t: "push-open", d }); return c.focus(); }
    }
    return self.clients.openWindow(url);
  }));
});
