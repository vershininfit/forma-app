// Forma service worker: HTML всегда с сети (правки приходят сразу), оффлайн — из кэша.
const V="20270101-1900";
const C = "forma-" + V;
const NAV_MS = 3500;   // сколько ждём сервер при открытии, дальше показываем копию из кэша
const PRE = ["./", "./index.html", "./cab.js", "./share.js", "./card.js", "./pay.js", "./lock.js", "./privacy.html", "./manifest.webmanifest", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon-180.png", "./fonts/fonts.css", "./lib/zxing.min.js", "./data/base_products.json", "./data/ru_products.json", "./fonts/onest-cyrillic-wght-normal.woff2", "./fonts/onest-latin-wght-normal.woff2", "./landing.html", "./img/landing/f_body.webp", "./img/landing/f_mask.webp", "./img/landing/m_body.webp", "./img/landing/m_mask.webp"];
self.addEventListener("install", e => { self.skipWaiting(); e.waitUntil(caches.open(C).then(c => c.addAll(PRE)).catch(() => {})); });
// Старые копии удаляем, только если новая копия приложения действительно скачалась (иначе при сбое сервера офлайн-копии не останется).
self.addEventListener("activate", e => { e.waitUntil(caches.open(C).then(c => c.match("./index.html")).then(ok => ok ? caches.keys().then(k => Promise.all(k.filter(n => n !== C).map(n => caches.delete(n)))) : null).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return;
  if (/^\/(v1\/|health$)/.test(new URL(r.url).pathname)) return;   // API и проверка живости: всегда с сети, не из кэша
  if (r.headers.has("range") || /\.mp4$/.test(new URL(r.url).pathname)) return;   // видео: всегда с сети, в кэш не кладём
  const nav = r.mode === "navigate" || /\.(html|webmanifest)$/.test(new URL(r.url).pathname);
  if (nav) {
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

/* Push: уведомление всегда показываем (iOS требует). Нажатие открывает приложение на нужном экране.
   Сообщение может быть в формате Declarative Web Push (Safari 18.4+): {web_push:8030, notification:{title, body, navigate, app_badge}, ...старые поля}.
   Тогда показываем то же уведомление сами: так одинаково и на iOS, и в Chrome на Android. */
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: "Forma", body: e.data ? e.data.text() : "" }; }
  const n = d && d.notification && typeof d.notification === "object" ? d.notification : {};
  const title = String(d.title || n.title || "Forma").slice(0, 80), body = String(d.body || n.body || "").slice(0, 200), tag = d.tag || n.tag || undefined;
  if (!d.url && n.navigate) d.url = n.navigate;
  const badge = d.badge != null ? +d.badge : (n.app_badge != null ? +n.app_badge : NaN);
  const setBadge = () => { try { if (isFinite(badge) && self.navigator.setAppBadge) return (badge > 0 ? self.navigator.setAppBadge(badge) : self.navigator.clearAppBadge()).catch(() => {}); } catch (_) {} };
  e.waitUntil(Promise.all([self.registration.showNotification(title, {
    body, tag, renotify: !!tag, lang: "ru",
    icon: "./icons/icon-192.png", badge: "./icons/icon-192.png", data: d
  }), setBadge()]));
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
/* подписку обновил браузер: новая подписка уйдёт на сервер при следующем открытии приложения (проверка в профиле и при запуске) */
self.addEventListener("pushsubscriptionchange", e => {
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(list => list.forEach(c => c.postMessage({ t: "push-resub" }))));
});
