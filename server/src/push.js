// Web Push (VAPID). Если ключей нет, пуши выключены: приложение работает как раньше, события приходят по сокету.
import webpush from 'web-push';

export function makePush({ publicKey, privateKey, subject = 'mailto:admin@example.com' }) {
  if (!publicKey || !privateKey) return null;
  webpush.setVapidDetails(subject, publicKey, privateKey);
  return {
    publicKey,
    // sub: { endpoint, p256dh, auth }. 404/410 от push-сервиса = подписка мертва, сервер её удалит
    async send(sub, payload) {
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), { TTL: 86400, urgency: 'normal' });
      } catch (e) { const g = e && (e.statusCode === 404 || e.statusCode === 410); const x = new Error(g ? 'gone' : 'push_failed'); x.gone = g; throw x; }
    },
  };
}

// Declarative Web Push (Safari 18.4+, приложение на экране «Домой»): уведомление описано в самом сообщении,
// iOS показывает его даже без service worker. Наш service worker всё равно получает событие и показывает то же самое.
// Остальные браузеры читают те же поля верхнего уровня, как раньше. Нужен полный адрес приложения (PUBLIC_URL).
export function declarative(p, appUrl) {
  if (!appUrl || !p || !p.title) return p;
  const base = appUrl.replace(/\/+$/, '') + '/';
  let nav; try { nav = new URL(p.url || './', base).href; } catch { return p; }
  const n = { title: String(p.title).slice(0, 80), body: String(p.body || '').slice(0, 200), navigate: nav, lang: 'ru', dir: 'ltr' };
  if (p.tag) n.tag = p.tag;
  if (Number.isInteger(p.badge) && p.badge >= 0) n.app_badge = String(p.badge);
  return { web_push: 8030, notification: n, ...p };
}
