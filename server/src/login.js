import crypto from 'node:crypto';

// Вход по номеру телефона без платных SMS и звонков:
//   1) Telegram-бот: человек вводит номер, открывается бот, кнопка «Поделиться номером»; сервер сверяет contact.user_id с автором сообщения и номер с введённым;
//   2) VK ID и Яндекс ID (OAuth): человека узнаём по постоянному номеру аккаунта у провайдера, телефон нужен только для объединения кабинетов.
// Профиль человека (анкета) хранится на сервере по номеру: GET/PUT /v1/me/profile.
// Всё выключено, пока не заданы ключи (см. server.js и deploy/README.md); без ключей маршруты отвечают 404.

const PROFILE_KEYS = ['name', 'sex', 'birth', 'h', 'w', 'bf', 'neck', 'waist', 'hip', 'act', 'fm', 'fz', 'goal', 'clar', 'where', 'eq', 'lvl', 'cau', 'cx', 'preg', 'hm', 'coach', 'rem'];
const PROFILE_MAX = 30 * 1024;
const rnd = (n) => crypto.randomBytes(n).toString('base64url');
const sha256b64u = (s) => crypto.createHash('sha256').update(s).digest('base64url');
const eqSecret = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// Оставляем только известные поля анкеты, чужие ключи и мусор отбрасываем.
export function cleanProfile(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const o = {};
  for (const k of PROFILE_KEYS) if (p[k] !== undefined) o[k] = p[k];
  if (typeof o.name === 'string') o.name = o.name.slice(0, 60);
  if (o.coach && typeof o.coach === 'object') o.coach = { mode: String(o.coach.mode || 'self').slice(0, 10), code: String(o.coach.code || '').slice(0, 12), name: String(o.coach.name || '').slice(0, 60) };
  const json = JSON.stringify(o);
  return json.length > PROFILE_MAX ? null : o;
}

export function installLogin({ db, route, auth, bad, HttpError, lim, ip, normPhone, phoneSession, identitySession, sessionOut, curUser, deliver, logoutAll, audit, cfg = {}, log = () => {} }) {
  const tg = cfg.tg && cfg.tg.botName && cfg.tg.secret ? cfg.tg : null;
  const oa = cfg.oauth || {};
  const fetchFn = oa.fetch || globalThis.fetch;
  const home = oa.redirect || '';                         // адрес приложения
  const redirect = home ? home + 'v1/auth/cb' : '';       // адрес возврата: его вписывают в кабинеты Яндекс ID и VK ID
  const providers = {
    vk: oa.vk && oa.vk.clientId && redirect ? oa.vk : null,
    yandex: oa.yandex && oa.yandex.clientId && oa.yandex.clientSecret && redirect ? oa.yandex : null,
  };

  // что включено: приложение по этому ответу рисует экран входа
  route('GET', /^\/v1\/auth\/methods$/, async () => ({ telegram: !!tg, vk: !!providers.vk, yandex: !!providers.yandex }));

  // ---------- Telegram ----------
  route('POST', /^\/v1\/auth\/tg\/start$/, async ({ req, body }) => {
    if (!tg) throw new HttpError(404, 'tg_disabled');
    // номер можно не вводить: тогда аккаунт определяется контактом, которым человек поделился в боте
    const typed = body.phone !== undefined && body.phone !== null && body.phone !== '';
    const phone = typed ? normPhone(body.phone) : null; if (typed && !phone) throw bad('bad_phone');
    if (!lim.hit('tg:ip:' + ip(req), 60, 3600e3) || (phone && !lim.hit('tg:ph:' + phone, 6, 3600e3))) throw new HttpError(429, 'rate_limited', { retryAfterSec: 3600 });
    const nonce = rnd(16);
    await db.query("INSERT INTO tg_logins(nonce, phone, expires_at) VALUES($1,$2, now() + interval '10 minutes')", [nonce, phone]);
    return { nonce, url: 'https://t.me/' + tg.botName + '?start=' + nonce, ttlSec: 600 };
  });

  async function tgSend(chatId, text, markup) {
    if (!tg || !tg.api) return;
    try { await tg.api('sendMessage', { chat_id: chatId, text, ...(markup ? { reply_markup: markup } : {}) }); } catch (e) { log('tg send', e && e.message); }
  }
  // Webhook от Telegram. Адрес содержит секрет, чужие запросы получают 404.
  route('POST', /^\/v1\/tg\/hook\/([A-Za-z0-9_-]{16,64})$/, async ({ m, req, body }) => {
    if (!tg || !eqSecret(m[1], tg.secret)) throw new HttpError(404, 'not_found');
    const hdr = req.headers['x-telegram-bot-api-secret-token'];
    if (hdr !== undefined && !eqSecret(hdr, tg.secret)) throw new HttpError(404, 'not_found');
    const msg = body && body.message; if (!msg || !msg.from || !msg.chat) return { ok: true };
    const chat = String(msg.chat.id), from = String(msg.from.id);
    if (msg.chat.type !== 'private') return { ok: true };
    const start = typeof msg.text === 'string' && msg.text.match(/^\/start(?:\s+([A-Za-z0-9_-]{16,64}))?$/);
    if (start) {
      const nonce = start[1];
      if (!nonce) { await tgSend(chat, 'Это бот входа в Forma. Откройте приложение и нажмите «Войти через Telegram».'); return { ok: true }; }
      const r = await db.query("UPDATE tg_logins SET chat_id=$2, from_id=$3 WHERE nonce=$1 AND status='wait' AND expires_at>now() RETURNING nonce", [nonce, chat, from]);
      if (!r.rows.length) { await tgSend(chat, 'Ссылка устарела. Вернитесь в Forma и начните вход ещё раз.'); return { ok: true }; }
      await tgSend(chat, 'Привет! Это вход в Forma.\nНажмите кнопку ниже, и ваша анкета и тренировки будут с вами на любом телефоне.\nНажимайте, только если сами начали вход в Forma.', { keyboard: [[{ text: 'Войти в Forma', request_contact: true }]], resize_keyboard: false, one_time_keyboard: true, input_field_placeholder: 'Нажмите «Войти в Forma»' });
      return { ok: true };
    }
    if (msg.contact) {
      // номер принимается только свой: contact.user_id совпадает с автором сообщения
      if (String(msg.contact.user_id || '') !== from) { await tgSend(chat, 'Нажмите кнопку «Войти в Forma» ниже: так мы узнаем ваш номер.'); return { ok: true }; }
      const row = (await db.query("SELECT nonce, phone FROM tg_logins WHERE chat_id=$1 AND from_id=$2 AND status='wait' AND expires_at>now() ORDER BY created_at DESC LIMIT 1", [chat, from])).rows[0];
      if (!row) { await tgSend(chat, 'Нет ожидающего входа. Вернитесь в Forma и начните вход ещё раз.', { remove_keyboard: true }); return { ok: true }; }
      const shared = normPhone(msg.contact.phone_number);
      if (shared && (!row.phone || shared === row.phone)) {
        await db.query("UPDATE tg_logins SET status='ok', tg_phone=$2 WHERE nonce=$1 AND status='wait'", [row.nonce, shared]);
        await tgSend(chat, 'Вы вошли. Возвращайтесь в Forma.', { remove_keyboard: true });
      } else {
        await db.query("UPDATE tg_logins SET status='mismatch' WHERE nonce=$1 AND status='wait'", [row.nonce]);
        await tgSend(chat, 'Номер в Telegram не совпал с тем, что вы ввели в Forma. Вернитесь в приложение и проверьте номер.', { remove_keyboard: true });
      }
      return { ok: true };
    }
    return { ok: true };
  });

  route('POST', /^\/v1\/auth\/tg\/check$/, async ({ req, body }) => {
    if (!tg) throw new HttpError(404, 'tg_disabled');
    const nonce = typeof body.nonce === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(body.nonce) ? body.nonce : null; if (!nonce) throw bad('bad_nonce');
    if (!lim.hit('tgc:ip:' + ip(req), 400, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 60 });
    const row = (await db.query('SELECT status, tg_phone, (expires_at > now()) AS live FROM tg_logins WHERE nonce=$1', [nonce])).rows[0];
    if (!row || !row.live || row.status === 'used') throw new HttpError(410, 'expired');
    if (row.status === 'mismatch') throw new HttpError(403, 'mismatch');
    if (row.status !== 'ok') return { status: 'wait' };
    const taken = await db.query("UPDATE tg_logins SET status='used' WHERE nonce=$1 AND status='ok' RETURNING tg_phone", [nonce]);   // одноразово
    if (!taken.rows.length) throw new HttpError(410, 'expired');
    return { status: 'ok', ...(await phoneSession(req, taken.rows[0].tg_phone, 'telegram')) };
  });

  // ---------- VK ID и Яндекс ID ----------
  // 1) приложение: POST start -> {url, ticket}; 2) человек подтверждает у провайдера; 3) провайдер возвращает его на GET /v1/auth/cb,
  // вход завершает сервер; 4) приложение забирает результат: POST check {ticket}. Поэтому неважно, в каком окне открылся провайдер (на iPhone это бывает Safari, а не значок Forma).
  const h256 = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
  const cookieOf = (req) => { const m = String(req.headers.cookie || '').match(/(?:^|;\s*)fl=([A-Za-z0-9_-]{16,64})/); return m ? m[1] : null; };
  const deviceName = (ua) => { ua = String(ua || ''); return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'другого устройства'; };
  const NAMES = { vk: 'VK ID', yandex: 'Яндекс ID' };
  const page = (title, text, form = '') => ({ __page: { html: `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Вход в Forma</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center;background:#fff;color:#2A2A33;font-family:Onest,system-ui,-apple-system,sans-serif}main{padding:24px;max-width:340px}small{font-size:11px;letter-spacing:.18em;text-transform:uppercase;color:#C2482C}h1{font-size:25px;font-weight:300;margin:10px 0}p{font-size:15px;line-height:1.45;color:#6B6B75;margin:0 0 24px}button{width:100%;height:52px;border:0;border-radius:26px;background:#2A2A33;color:#fff;font:inherit;font-size:16px;cursor:pointer}</style></head><body><main><small>Вход в Forma</small><h1>${title}</h1><p>${text}</p>${form}</main></body></html>` } });

  route('POST', /^\/v1\/auth\/oauth\/start$/, async ({ req, body }) => {
    const p = body.provider === 'vk' || body.provider === 'yandex' ? body.provider : null; if (!p) throw bad('bad_provider');
    const cf = providers[p]; if (!cf) throw new HttpError(404, 'provider_disabled');
    if (!lim.hit('oa:ip:' + ip(req), 120, 3600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 3600 });   // в зале десятки людей могут выходить в сеть с одного адреса
    const state = rnd(24), ticket = rnd(32), verifier = p === 'vk' ? rnd(48) : null, browser = cookieOf(req) || rnd(24);
    await db.query("DELETE FROM oauth_logins WHERE expires_at < now() - interval '1 day'");
    await db.query("INSERT INTO oauth_logins(ticket_hash, state, provider, verifier, browser, device, expires_at) VALUES($1,$2,$3,$4,$5,$6, now() + interval '10 minutes')", [h256(ticket), state, p, verifier, h256(browser), deviceName(req.headers['user-agent'])]);
    const q = new URLSearchParams({ response_type: 'code', client_id: String(cf.clientId), redirect_uri: redirect, state });
    // Яндексу права не перечисляем: он отдаёт те, что включены в кабинете приложения. У VK запрос лишнего права недопустим, поэтому телефон добавляется переменной VK_SCOPE.
    if (p === 'vk') { q.set('code_challenge', sha256b64u(verifier)); q.set('code_challenge_method', 'S256'); q.set('scope', cf.scope || 'vkid.personal_info'); }
    return { url: (p === 'vk' ? 'https://id.vk.ru/authorize?' : 'https://oauth.yandex.ru/authorize?') + q, ticket, ttlSec: 600,
      __cookie: 'fl=' + browser + '; Path=/v1/auth; Max-Age=1800; HttpOnly; Secure; SameSite=Lax' };
  });

  async function post(url, form) {
    const r = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form), signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => ({})); if (!r.ok) { log('oauth http', url, r.status, String(j.error || '').slice(0, 80)); throw new Error('provider_failed'); } return j;
  }
  const str = (x, n) => (typeof x === 'string' ? x.trim().slice(0, n) : '');
  async function vkUser(cf, code, verifier, deviceId, state) {
    const t = await post('https://id.vk.ru/oauth2/auth', { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect, client_id: String(cf.clientId), device_id: deviceId, state });
    if (!t.access_token) throw new Error('provider_failed');
    const u = (await post('https://id.vk.ru/oauth2/user_info', { client_id: String(cf.clientId), access_token: t.access_token })).user || {};
    return { subject: u.user_id, phone: u.phone, name: u.first_name };
  }
  async function yandexUser(cf, code) {
    const t = await post('https://oauth.yandex.ru/token', { grant_type: 'authorization_code', code, client_id: String(cf.clientId), client_secret: String(cf.clientSecret) });
    if (!t.access_token) throw new Error('provider_failed');
    const r = await fetchFn('https://login.yandex.ru/info?format=json', { headers: { authorization: 'OAuth ' + t.access_token }, signal: AbortSignal.timeout(10000) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error('provider_failed');
    return { subject: j.id, phone: j.default_phone && j.default_phone.number, name: j.first_name };
  }

  // сюда Яндекс и VK возвращают человека
  route('GET', /^\/v1\/auth\/cb$/, async ({ req, url }) => {
    if (!lim.hit('cb:ip:' + ip(req), 240, 3600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 3600 });
    const state = url.searchParams.get('state') || '', code = url.searchParams.get('code') || '';
    const old = () => page('Время входа вышло', 'Вернитесь в Forma и начните вход ещё раз.');
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(state)) return old();
    const st = (await db.query("UPDATE oauth_logins SET status='busy' WHERE state=$1 AND status='wait' AND expires_at>now() RETURNING *", [state])).rows[0];   // одноразово
    if (!st) return old();
    const same = cookieOf(req) && h256(cookieOf(req)) === st.browser;
    const end = async (status, extra) => { await db.query('UPDATE oauth_logins SET status=$2, identity=$3::jsonb, confirm_key=$4, verifier=NULL WHERE state=$1', [state, status, extra ? JSON.stringify(extra.id) : null, extra ? extra.key : null]); };
    const back = { __page: { to: home + '?login=1' } };
    if (!code || code.length > 2000) { await end('denied'); return same ? back : page('Вход отменён', 'Вернитесь в Forma: можно выбрать другой способ.'); }
    let id;
    try {
      const cf = providers[st.provider]; if (!cf) throw new Error('provider_disabled');
      const u = st.provider === 'vk' ? await vkUser(cf, code, st.verifier, str(url.searchParams.get('device_id'), 200), state) : await yandexUser(cf, code);
      const subject = String(u.subject === undefined || u.subject === null ? '' : u.subject);
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(subject)) throw new Error('no_subject');
      id = { subject, phone: u.phone ? normPhone(u.phone) : null, name: str(u.name, 60) };
    } catch (e) { log('oauth', st.provider, e && e.message); await end('error'); return same ? back : page('Не получилось войти', 'Вернитесь в Forma и попробуйте ещё раз.'); }
    if (same) { await end('ok', { id, key: null }); return back; }
    // вход начат в другом окне или на другом устройстве: человек подтверждает, что это он (защита от чужой ссылки на вход)
    const key = rnd(24); await end('confirm', { id, key: h256(key) });
    return page('Это вы входите?', 'Вход начат с ' + st.device + ' через ' + NAMES[st.provider] + '. Если вы его не начинали, закройте страницу.',
      `<form method="post" action="/v1/auth/cb"><input type="hidden" name="state" value="${state}"><input type="hidden" name="key" value="${key}"><button>Да, войти</button></form>`);
  });
  route('POST', /^\/v1\/auth\/cb$/, async ({ body }) => {
    const r = await db.query("UPDATE oauth_logins SET status='ok', confirm_key=NULL WHERE state=$1 AND confirm_key=$2 AND status='confirm' AND expires_at>now() RETURNING state", [String(body.state || ''), h256(body.key || '')]);
    return r.rows.length ? page('Готово', 'Вернитесь в Forma: кабинет уже открыт.') : page('Время входа вышло', 'Вернитесь в Forma и начните вход ещё раз.');
  });

  // приложение забирает результат. Повтор с тем же ticket безопасен: ответ мог потеряться по дороге
  route('POST', /^\/v1\/auth\/oauth\/check$/, async ({ req, body }) => {
    const ticket = typeof body.ticket === 'string' && /^[A-Za-z0-9_-]{32,64}$/.test(body.ticket) ? body.ticket : null; if (!ticket) throw bad('bad_ticket');
    if (!lim.hit('oac:' + h256(ticket), 600, 900e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 60 });
    const cur = await curUser(req);
    const consent = typeof body.consent === 'string' && /^[a-z0-9.-]{1,20}$/i.test(body.consent) ? body.consent : null;
    const out = await db.tx(async (t) => {
      const st = (await t.query('SELECT *, (expires_at > now()) AS live FROM oauth_logins WHERE ticket_hash=$1 FOR UPDATE', [h256(ticket)])).rows[0];
      if (!st || !st.live) throw new HttpError(410, 'expired');
      if (st.status === 'done') return { status: 'ok', uid: st.user_id, restored: true, evs: [], via: st.provider };
      if (st.status !== 'ok') return { status: st.status === 'denied' || st.status === 'error' ? st.status : 'wait' };
      const r = await identitySession(t, cur, { provider: st.provider, ...st.identity }, { link: body.link === true, returning: body.returning === true, create: body.create === true, consent, merge: body.merge === true });
      if (r.status === 'ok') await t.query("UPDATE oauth_logins SET status='done', user_id=$2, identity=NULL WHERE ticket_hash=$1", [st.ticket_hash, r.uid]);
      return { ...r, via: st.provider };
    });
    if (out.status !== 'ok') return { status: out.status, ...(out.can ? { can: true, n: out.n } : {}) };
    for (const [to, ev] of out.evs) deliver(to, ev);
    return { status: 'ok', ...(await sessionOut(out.uid, { restored: out.restored, via: out.via, deviceId: body.deviceId })) };
  });

  // способы входа этого кабинета
  route('GET', /^\/v1\/me\/logins$/, async ({ req }) => {
    const u = await auth(req);
    const r = (await db.query('SELECT provider FROM identities WHERE user_id=$1', [u.id])).rows.map((x) => x.provider);
    const b = (await db.query('SELECT bound_at, phone FROM users WHERE id=$1', [u.id])).rows[0];
    return { bound: !!b.bound_at, yandex: r.includes('yandex'), vk: r.includes('vk'), phone: b.phone || null };
  });
  route('POST', /^\/v1\/auth\/logout$/, async ({ req, body }) => {
    const u = await auth(req);
    if (body.all === true) { await logoutAll(u.id); await audit(u.id, 'logout.all', null); return { ok: true }; }
    const dev = typeof body.deviceId === 'string' ? body.deviceId : '';
    await db.query('DELETE FROM user_devices WHERE device_id=$1 AND user_id=$2', [dev, u.id]);
    await db.query('UPDATE users SET device_id=NULL WHERE id=$1 AND device_id=$2 AND bound_at IS NOT NULL', [u.id, dev]);
    if (typeof body.endpoint === 'string') await db.query('DELETE FROM push_subs WHERE user_id=$1 AND endpoint=$2', [u.id, body.endpoint]);
    return { ok: true };
  });

  // ---------- анкета по номеру ----------
  route('GET', /^\/v1\/me\/profile$/, async ({ req }) => {
    const u = await auth(req);
    const r = (await db.query('SELECT phone, pprofile, pprofile_at FROM users WHERE id=$1', [u.id])).rows[0];
    return { phone: r.phone || null, profile: r.pprofile || null, at: r.pprofile_at ? new Date(r.pprofile_at).toISOString() : null };
  });
  route('PUT', /^\/v1\/me\/profile$/, async ({ req, body }) => {
    const u = await auth(req);
    const has = (await db.query('SELECT bound_at FROM users WHERE id=$1', [u.id])).rows[0];
    if (!has || !has.bound_at) throw new HttpError(403, 'phone_required');
    const p = cleanProfile(body.profile); if (!p) throw bad('bad_profile');
    await db.query('UPDATE users SET pprofile=$2::jsonb, pprofile_at=now() WHERE id=$1', [u.id, JSON.stringify(p)]);
    if (typeof p.name === 'string' && p.name) await db.query('UPDATE users SET name=$2 WHERE id=$1', [u.id, p.name]);
    return { ok: true };
  });
}
