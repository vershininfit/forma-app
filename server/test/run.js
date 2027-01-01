import http from 'node:http';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { memDb, pgPool } from '../src/db.js';
import { hashCode } from '../src/auth.js';
import { weekText, remindHour, todayText } from '../src/sched.js';
import { declarative } from '../src/push.js';
import { softKey } from './softkey.js';

// TEST_DATABASE_URL=postgres://... прогоняет те же проверки на настоящем PostgreSQL (схема пересоздаётся)
let db;
if (process.env.TEST_DATABASE_URL) {
  const { default: pg } = await import('pg'); const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL }); await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public'); await c.end(); db = await pgPool(process.env.TEST_DATABASE_URL);
} else db = await memDb();
const tgSent = []; const oauthCalls = []; const oauthId = { vk: 111, yandex: '1001' }; let oauthPhone = { vk: '+7 (912) 000-11-22', yandex: '+79120001122' };
async function fakeFetch(url, o = {}) {
  const u = String(url); const body = o.body ? Object.fromEntries(new URLSearchParams(o.body)) : {}; oauthCalls.push({ u, body, h: o.headers });
  const J = (x, st = 200) => ({ ok: st < 400, status: st, json: async () => x });
  if (u === 'https://id.vk.ru/oauth2/auth') return body.code === 'good' ? J({ access_token: 'vkt' }) : J({ error: 'invalid_grant' }, 400);
  if (u === 'https://id.vk.ru/oauth2/user_info') return J({ user: { user_id: oauthId.vk, first_name: 'Анна', ...(oauthPhone.vk === null ? {} : { phone: oauthPhone.vk }) } });
  if (u === 'https://oauth.yandex.ru/token') return body.code === 'good' ? J({ access_token: 'yat' }) : J({ error: 'bad' }, 400);
  if (u.startsWith('https://login.yandex.ru/info')) return J({ id: oauthId.yandex, ...(oauthPhone.yandex === null ? {} : { default_phone: { id: 1, number: oauthPhone.yandex } }) });
  return J({}, 404);
}
let lastSms = null; const pushed = [];
const mockPush = { publicKey: 'PUBKEY', send: async (s, p) => { if (s.endpoint.includes('/gone/')) { const e = new Error('gone'); e.gone = true; throw e; } pushed.push({ s, p }); } };
let clockAt = '2026-12-21T09:00:00Z';   // полдень по Москве: тесты пушей не зависят от времени запуска
const app = createApp({ clock: () => new Date(clockAt), db, secret: 'x'.repeat(40), sms: { send: async (p, t) => { lastSms = { p, t }; } }, demo: { phone: '+79990000000', code: '123456' }, phoneAuth: true, push: mockPush,
  login: { tg: { botName: 'forma_test_bot', secret: 'S'.repeat(24), api: async (m, pl) => { tgSent.push({ m, pl }); } }, oauth: { redirect: 'https://appforma.test/', vk: { clientId: '777' }, yandex: { clientId: 'yid', clientSecret: 'ysec' }, fetch: fakeFetch } } });
const server = http.createServer(app.handler); const wsh = app.attachWs(server);
await new Promise((r) => server.listen(0, r));
const base = 'http://127.0.0.1:' + server.address().port;
const CODE = 'Test-Coach-Code-1';
const { salt, hash } = hashCode(CODE);
await db.query('INSERT INTO coach_codes(label,salt,hash,max_uses,owner) VALUES($1,$2,$3,2,true)', ['test', salt, hash]);

async function api(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, b: await r.json() };
}
const dev = async (n) => { const r = await api('POST', '/v1/auth/device', null, { deviceId: ('dev' + n).padEnd(20, 'x') }); assert.equal(r.s, 200); return r.b; };
function wsOpen(token, since = 0) {
  return new Promise((res) => {
    const ws = new WebSocket(base.replace('http', 'ws') + '/v1/ws'); const got = [];
    ws.on('open', () => ws.send(JSON.stringify({ t: 'auth', token, since })));
    ws.on('message', (m) => { const o = JSON.parse(m); if (o.t === 'ready') res({ ws, got }); else got.push(o); });
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 1500) => { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return true; await wait(10); } return false; };
let n = 0; const ok = (name) => console.log('  ✓ ' + name + ' (' + ++n + ')');

// 1. вход устройства, идемпотентность
const A = await dev(1); const A2 = await dev(1);
assert.equal(A.userId, A2.userId); assert.equal(A.role, 'client'); ok('устройство получает один и тот же аккаунт');
assert.equal((await api('GET', '/v1/me')).s, 401); assert.equal((await api('GET', '/v1/me', 'bad.token')).s, 401); ok('без токена и с подделкой: 401');

// 2. код тренера
let r = await api('POST', '/v1/coach/claim', A.token, { code: 'wrong-code-1' });
assert.equal(r.s, 403); assert.equal(r.b.error, 'bad_code'); assert.equal(r.b.attemptsLeft, 4); ok('неверный код: 403 и счётчик попыток');
r = await api('POST', '/v1/coach/claim', A.token, { code: CODE.toLowerCase() });
assert.equal(r.s, 403); ok('регистр кода важен');
for (let i = 0; i < 3; i++) await api('POST', '/v1/coach/claim', A.token, { code: 'wrong-code-' + i });
r = await api('POST', '/v1/coach/claim', A.token, { code: CODE });
assert.equal(r.s, 429); assert.equal(r.b.error, 'locked'); ok('после 5 ошибок блокировка, даже верный код не проходит');
const B = await dev(2);
r = await api('POST', '/v1/coach/claim', B.token, { code: CODE, displayName: 'Валерий' });
assert.equal(r.s, 200); assert.equal(r.b.role, 'coach'); assert.match(r.b.invite, /^[A-Z2-9]{8}$/); const INV = r.b.invite;
assert.equal((await api('GET', '/v1/me', B.token)).b.role, 'coach'); ok('верный код: роль тренера и приглашение клиентам');
r = await api('POST', '/v1/coach/claim', B.token, { code: CODE }); assert.equal(r.s, 200); assert.equal(r.b.invite, INV); ok('повторный ввод тем же тренером идемпотентен');
assert.equal((await api('GET', '/v1/coach/clients', A.token)).s, 403); ok('клиент не попадает в методы тренера');

// 3. привязка клиента, realtime тренеру
const C = await dev(3);
const wB = await wsOpen(B.token);
r = await api('POST', '/v1/link', C.token, { code: INV }); assert.equal(r.s, 400); assert.equal(r.b.error, 'consent_required'); ok('привязка без согласия отклонена');
assert.equal((await api('POST', '/v1/link', C.token, { code: 'ZZZZZZZZ', consent: 'v1' })).s, 404); ok('несуществующий код: 404');
r = await api('POST', '/v1/sync', C.token, { docs: { profile: { rev: 0, value: { name: 'Анна', w: 62 } } } }); assert.equal(r.s, 403); assert.equal(r.b.error, 'sync_not_enabled'); ok('клиент без тренера и без включённой копии: данные на сервер не принимаются');
r = await api('POST', '/v1/link', C.token, { code: inv(INV), consent: 'v1' });
function inv(x) { return ' ' + x.toLowerCase() + ' '; }
assert.equal(r.s, 200); ok('привязка по коду (регистр и пробелы не важны)');
await api('POST', '/v1/sync', C.token, { docs: { profile: { rev: 0, value: { name: 'Анна', w: 62 } } } });
assert.ok(await until(() => wB.got.some((e) => e.type === 'client.linked'))); ok('тренер увидел подключение в реальном времени');
const D = await dev(4);
assert.equal((await api('POST', '/v1/link', C.token, { code: INV, consent: 'v1' })).b.again, true); ok('повторная привязка к тому же тренеру безопасна');

// 4. синхронизация клиента → тренер мгновенно
const t0 = Date.now(); wB.got.length = 0;
const sess = { id: 's1', d: new Date().toISOString().slice(0, 10), name: 'Ноги', ex: [{ id: 'sq', pain: 1 }] };
r = await api('POST', '/v1/sync', C.token, { sessions: [sess], weights: [{ d: sess.d, v: 61.4 }] });
assert.equal(r.s, 200); assert.equal(r.b.sessions, 1);
assert.ok(await until(() => wB.got.some((e) => e.type === 'client.updated' && e.payload.sessions === 1)));
ok('тренер получил обновление клиента за ' + (Date.now() - t0) + ' мс');
r = await api('POST', '/v1/sync', C.token, { sessions: [sess] }); assert.equal(r.b.sessions, 0);
await wait(100); assert.equal(wB.got.filter((e) => e.type === 'client.updated').length, 1); ok('повторная отправка той же тренировки не дублируется и не шумит');
r = await api('GET', '/v1/coach/clients', B.token);
const row = r.b.clients[0]; assert.equal(row.name, 'Анна'); assert.equal(row.n7, 1); assert.equal(row.pain7, 1); assert.equal(row.weight, 61.4); ok('список клиентов: имя, неделя, сигнал боли, вес');
r = await api('GET', '/v1/coach/clients/' + C.userId, B.token); assert.equal(r.b.sessions.length, 1); assert.equal(r.b.docs.profile.value.name, 'Анна'); ok('карточка клиента с историей');
assert.equal((await api('GET', '/v1/coach/clients/' + D.userId, B.token)).s, 403); ok('чужой (не привязанный) клиент недоступен');

// 5. конфликты версий документа
r = await api('POST', '/v1/sync', C.token, { docs: { profile: { rev: 1, value: { name: 'Анна', w: 61 } } } }); assert.deepEqual(r.b.docs.profile, { rev: 2 });
r = await api('POST', '/v1/sync', C.token, { docs: { profile: { rev: 1, value: { name: 'Устар', w: 1 } } } }); assert.deepEqual(r.b.conflicts, ['profile']); assert.equal(r.b.docs.profile.value.w, 61); ok('устаревшая версия профиля: конфликт, сервер отдаёт актуальную');
assert.equal((await api('POST', '/v1/sync', C.token, { docs: { evil: { rev: 0, value: {} } } })).s, 400); ok('неизвестный ключ документа отклонён');
assert.equal((await api('POST', '/v1/sync', C.token, { sessions: [{ id: 'x', d: 'вчера' }] })).s, 400); ok('кривая дата тренировки отклонена');
assert.equal((await api('POST', '/v1/sync', C.token, { weights: [{ d: sess.d, v: 5 }] })).s, 400); ok('нереальный вес отклонён');

// 6. заметка и программа тренера → клиент (онлайн и после обрыва)
const wC = await wsOpen(C.token);
r = await api('POST', '/v1/coach/clients/' + C.userId + '/notes', B.token, { text: 'Следи за коленом' }); assert.equal(r.s, 200);
assert.ok(await until(() => wC.got.some((e) => e.type === 'coach.note' && e.payload.text === 'Следи за коленом'))); ok('заметка тренера дошла клиенту онлайн');
wC.ws.close(); await wait(50);
r = await api('POST', '/v1/coach/clients/' + C.userId + '/programs', B.token, { program: { name: 'Низ тела', days: [] } }); assert.equal(r.s, 200);
r = await api('POST', '/v1/sync', C.token, { since: 0 }); assert.ok(r.b.events.some((e) => e.type === 'coach.program')); ok('программа тренера получена после возвращения в сеть (по курсору)');
const last = r.b.cursor; const w2 = await wsOpen(C.token, last); await wait(100); assert.equal(w2.got.length, 0); ok('повтор по курсору не дублирует уже полученное');
assert.equal((await api('POST', '/v1/coach/clients/' + D.userId + '/notes', B.token, { text: 'hi' })).s, 403); ok('чужому клиенту заметку отправить нельзя');
assert.equal((await api('POST', '/v1/coach/clients/' + C.userId + '/notes', B.token, { text: ' ' })).s, 400); ok('пустая заметка отклонена');

// 7. отзыв доступа клиентом
wB.got.length = 0;
r = await api('DELETE', '/v1/link', C.token); assert.equal(r.b.was, true);
assert.ok(await until(() => wB.got.some((e) => e.type === 'client.unlinked'))); ok('отзыв клиентом: тренер получил событие');
assert.equal((await api('GET', '/v1/coach/clients/' + C.userId, B.token)).s, 403); assert.equal((await api('GET', '/v1/coach/clients', B.token)).b.clients.length, 0); ok('после отзыва данные клиента закрыты для тренера сразу');
r = await api('POST', '/v1/sync', C.token, { sessions: [{ id: 's2', d: sess.d }] }); assert.equal(r.b.error, 'sync_not_enabled'); await wait(100);
assert.equal(wB.got.filter((e) => e.type === 'client.updated').length, 0); ok('после отзыва тренер не получает обновления клиента, сервер новые данные не принимает');
assert.equal((await db.query('SELECT (SELECT count(*) FROM docs WHERE user_id=$1)+(SELECT count(*) FROM sessions WHERE user_id=$1)+(SELECT count(*) FROM weights WHERE user_id=$1) AS n', [C.userId])).rows[0].n | 0, 0); ok('после отзыва данные клиента удалены с сервера (основная копия остаётся на телефоне)');

// 8. тренер убирает клиента, смена тренера
await api('POST', '/v1/link', C.token, { code: INV, consent: 'v1' });
const E = await dev(5); const rr = await api('POST', '/v1/coach/claim', E.token, { code: CODE, displayName: 'Второй' }); assert.equal(rr.s, 200);
r = await api('POST', '/v1/link', C.token, { code: rr.b.invite, consent: 'v1' }); assert.equal(r.s, 409); assert.equal(r.b.error, 'already_linked'); ok('второго тренера без отвязки от первого не подключить');
assert.equal((await api('DELETE', '/v1/coach/clients/' + C.userId, B.token)).s, 200);
assert.equal((await api('POST', '/v1/link', C.token, { code: rr.b.invite, consent: 'v1' })).s, 200); ok('тренер убрал клиента, клиент перешёл ко второму');
const F = await dev(6); r = await api('POST', '/v1/coach/claim', F.token, { code: CODE }); assert.equal(r.b.error, 'code_used'); ok('лимит устройств на код: третье устройство отклонено');
assert.equal((await api('POST', '/v1/link', E.token, { code: INV, consent: 'v1' })).b.error, 'coach_cannot_be_client'); ok('тренер не может быть клиентом');

// 9. отзыв кода тренера и удаление аккаунта
await db.query("UPDATE coach_codes SET revoked_at=now()"); const D2 = await dev(7);
r = await api('POST', '/v1/coach/claim', D2.token, { code: CODE }); assert.equal(r.s, 403); ok('отозванный код не работает');
const wCc = await wsOpen(C.token); const wE = await wsOpen(E.token); wE.got.length = 0;
r = await api('DELETE', '/v1/account', C.token); assert.equal(r.s, 200);
assert.ok(await until(() => wE.got.some((e) => e.type === 'client.unlinked' && e.payload.by === 'deleted'))); ok('удаление аккаунта клиента: тренеру пришло событие');
assert.equal((await api('GET', '/v1/me', C.token)).s, 401); ok('удалённый аккаунт: токен больше не работает');
assert.equal((await db.query('SELECT count(*)::int AS n FROM sessions WHERE user_id=$1', [C.userId])).rows[0].n | 0, 0); ok('данные клиента удалены из базы');

// 10. сокеты: без авторизации закрывается
const lone = await new Promise((res) => { const ws = new WebSocket(base.replace('http', 'ws') + '/v1/ws'); ws.on('close', (c) => res(c)); ws.on('open', () => ws.send(JSON.stringify({ t: 'auth', token: 'bad' }))); });
assert.equal(lone, 4401); ok('сокет с поддельным токеном закрыт');
await api('POST', '/v1/me/backup', E.token, { on: true });
assert.equal((await api('POST', '/v1/sync', E.token, { docs: { profile: { rev: 0, value: { x: 'x'.repeat(210000) } } } })).s, 413); ok('слишком большой документ: 413');

// 11. вход по телефону
r = await api('POST', '/v1/auth/phone/start', null, { phone: '123' }); assert.equal(r.s, 400); ok('кривой номер отклонён');
r = await api('POST', '/v1/auth/phone/start', null, { phone: '8 (916) 123-45-67' }); assert.equal(r.s, 200);
assert.equal(lastSms.p, '+79161234567'); const otp1 = lastSms.t.match(/\d{6}/)[0]; ok('номер нормализуется к +7…, код ушёл в SMS');
assert.equal((await api('POST', '/v1/auth/phone/start', null, { phone: '+79161234567' })).b.error, 'wait'); ok('повторная отправка раньше чем через минуту запрещена');
r = await api('POST', '/v1/auth/phone/verify', null, { phone: '+79161234567', code: otp1 === '000000' ? '111111' : '000000' }); assert.equal(r.s, 403); assert.equal(r.b.attemptsLeft, 4); ok('неверный код входа: 403 и счётчик');
const G = await dev(8);
r = await api('POST', '/v1/auth/phone/verify', G.token, { phone: '+79161234567', code: otp1 }); assert.equal(r.s, 200); assert.equal(r.b.userId, G.userId); assert.equal(r.b.restored, false); ok('телефон привязан к текущему аккаунту устройства');
assert.equal((await api('POST', '/v1/auth/phone/verify', null, { phone: '+79161234567', code: otp1 })).s, 403); ok('использованный код повторно не работает');
// новая установка, тот же телефон: вернулся тот же аккаунт
lim_reset();
function lim_reset() { app._lim.reset('otp:cool:+79161234567'); }
await api('POST', '/v1/auth/phone/start', null, { phone: '+7 916 123 45 67' }); const otp2 = lastSms.t.match(/\d{6}/)[0];
const G2 = await dev(9);
r = await api('POST', '/v1/auth/phone/verify', G2.token, { phone: '+79161234567', code: otp2 }); assert.equal(r.b.userId, G.userId); assert.equal(r.b.restored, true); ok('после переустановки вход по телефону возвращает прежний аккаунт');
// тренер восстанавливает роль по телефону
// бриут-форс кода входа: 5 неверных и код сгорает
app._lim.reset('otp:cool:+79165550000'); await api('POST', '/v1/auth/phone/start', null, { phone: '+79165550000' }); const otp3 = lastSms.t.match(/\d{6}/)[0]; const wrong = otp3 === '999999' ? '888888' : '999999';
for (let i = 0; i < 5; i++) await api('POST', '/v1/auth/phone/verify', null, { phone: '+79165550000', code: wrong });
r = await api('POST', '/v1/auth/phone/verify', null, { phone: '+79165550000', code: otp3 }); assert.equal(r.s, 403); assert.equal(r.b.error, 'code_expired'); ok('после 5 неверных вводов код сгорает, верный уже не принимается');
lastSms = null; r = await api('POST', '/v1/auth/phone/start', null, { phone: '+79990000000' }); assert.equal(r.s, 200); assert.equal(lastSms, null);
r = await api('POST', '/v1/auth/phone/verify', null, { phone: '+79990000000', code: '123456' }); assert.equal(r.s, 200); ok('демо-номер для проверки App Store работает без SMS');

// 12. персональные промокоды программ
await db.query("UPDATE coach_codes SET revoked_at=NULL, max_uses=10");
const T = await dev(11); r = await api('POST', '/v1/coach/claim', T.token, { code: CODE, displayName: 'Валерий' }); assert.equal(r.s, 200);
const P1 = { name: 'Ноги дома', days: [{ ex: ['sq'] }] };
app._lim.reset('otp:cool:+79160001122'); await api('POST', '/v1/auth/phone/start', null, { phone: '+79160001122' }); const otp5 = lastSms.t.match(/\d{6}/)[0];
await api('POST', '/v1/auth/phone/verify', T.token, { phone: '+79160001122', code: otp5 });
app._lim.reset('otp:cool:+79160001122'); await api('POST', '/v1/auth/phone/start', null, { phone: '+79160001122' }); const otp6 = lastSms.t.match(/\d{6}/)[0];
const T2 = await dev(17); r = await api('POST', '/v1/auth/phone/verify', T2.token, { phone: '+79160001122', code: otp6 });
assert.equal(r.b.userId, T.userId); assert.equal(r.b.role, 'coach'); ok('тренер после переустановки входит по телефону и сразу получает роль и своих клиентов');
assert.equal((await api('POST', '/v1/coach/codes', G.token, { code: 'anna-legs-1', program: P1 })).s, 403); ok('клиент не создаёт промокоды');
r = await api('POST', '/v1/coach/codes', T.token, { code: 'anna-legs-1', label: 'Анна, ноги', program: P1 }); assert.equal(r.s, 200); assert.equal(r.b.code, 'ANNA-LEGS-1'); const pid = r.b.id; ok('тренер придумал код для клиента (хранится в верхнем регистре)');
assert.equal((await api('POST', '/v1/coach/codes', T.token, { code: 'ANNA-LEGS-1', program: P1 })).s, 409); ok('занятый код: 409');
assert.equal((await api('POST', '/v1/coach/codes', T.token, { code: 'abc', program: P1 })).s, 400); ok('слишком короткий код отклонён');
r = await api('POST', '/v1/coach/codes', T.token, { program: P1 }); assert.match(r.b.code, /^[A-Z2-9]{10}$/); ok('без кода сервер генерирует случайный');
const K = await dev(12); const wK = await wsOpen(K.token); const wT = await wsOpen(T.token);
r = await api('POST', '/v1/redeem', K.token, { code: ' anna-legs-1 ' }); assert.equal(r.s, 200); assert.equal(r.b.program.name, 'Ноги дома');
assert.ok(await until(() => wK.got.some((e) => e.type === 'coach.program' && e.payload.source === 'code' && e.payload.program.name === 'Ноги дома'))); ok('клиент ввёл код: программа пришла в приложение (событие в «Мои»)');
assert.ok(await until(() => wT.got.some((e) => e.type === 'code.redeemed' && e.payload.label === 'Анна, ноги'))); ok('тренер увидел, что код активирован');
assert.equal((await api('POST', '/v1/redeem', K.token, { code: 'ANNA-LEGS-1' })).b.again, true); ok('повторный ввод тем же клиентом безопасен');
const K2 = await dev(13); r = await api('POST', '/v1/redeem', K2.token, { code: 'ANNA-LEGS-1' }); assert.equal(r.s, 409); ok('код одноразовый: у другого человека не работает');
wK.got.length = 0; r = await api('PUT', '/v1/coach/codes/' + pid + '/program', T.token, { program: { name: 'Ноги дома v2', days: [] } }); assert.equal(r.b.delivered, true);
assert.ok(await until(() => wK.got.some((e) => e.payload.update && e.payload.ver === 2))); ok('тренер обновил программу: клиент получил версию 2');
r = await api('GET', '/v1/coach/codes', T.token); assert.equal(r.b.codes.find((c) => c.id === pid).status, 'redeemed'); ok('список кодов тренера со статусами');
r = await api('POST', '/v1/coach/codes', T.token, { code: 'REVOKE-ME-1', program: P1 }); await api('DELETE', '/v1/coach/codes/' + r.b.id, T.token);
assert.equal((await api('POST', '/v1/redeem', K2.token, { code: 'REVOKE-ME-1' })).s, 410); ok('отозванный код: 410');
r = await api('POST', '/v1/coach/codes', T.token, { code: 'OLD-CODE-1', program: P1 }); await db.query("UPDATE program_codes SET expires_at=now()-interval '1 day' WHERE code='OLD-CODE-1'");
assert.equal((await api('POST', '/v1/redeem', K2.token, { code: 'OLD-CODE-1' })).s, 410); ok('просроченный код: 410');
// привязка к телефону
await api('POST', '/v1/coach/codes', T.token, { code: 'ONLY-FOR-OLGA', program: P1, bindPhone: '8 916 777 00 11' });
const L = await dev(14); r = await api('POST', '/v1/redeem', L.token, { code: 'ONLY-FOR-OLGA' }); assert.equal(r.s, 403); assert.equal(r.b.error, 'phone_mismatch'); ok('код, выданный под номер, у чужого человека не работает (даже если подобран)');
app._lim.reset('otp:cool:+79167770011'); await api('POST', '/v1/auth/phone/start', null, { phone: '+79167770011' }); const otp4 = lastSms.t.match(/\d{6}/)[0];
await api('POST', '/v1/auth/phone/verify', L.token, { phone: '+79167770011', code: otp4 });
assert.equal((await api('POST', '/v1/redeem', L.token, { code: 'ONLY-FOR-OLGA' })).s, 200); ok('тот же код у клиента с нужным телефоном работает');
// подключение вместе с кодом
await api('POST', '/v1/coach/codes', T.token, { code: 'LINK-AND-GO-1', program: P1, autoLink: true });
const M = await dev(15); r = await api('POST', '/v1/redeem', M.token, { code: 'LINK-AND-GO-1' }); assert.equal(r.b.linked, false); assert.equal(r.b.linkNote, 'consent_required');
ok('программа выдана, а подключение к тренеру без согласия не произошло');
await api('POST', '/v1/coach/codes', T.token, { code: 'LINK-AND-GO-2', program: P1, autoLink: true });
const M2 = await dev(16); r = await api('POST', '/v1/redeem', M2.token, { code: 'LINK-AND-GO-2', consent: 'v1' }); assert.equal(r.b.linked, true);
assert.ok((await api('GET', '/v1/coach/clients', T.token)).b.clients.some((c) => c.id === M2.userId)); ok('код с подключением и согласием: клиент появился у тренера');
assert.equal((await api('POST', '/v1/redeem', T.token, { code: 'ANNA-LEGS-1' })).s, 409); ok('тренер не вводит промокоды как клиент');
let lastS = 0; for (let i = 0; i < 9; i++) lastS = (await api('POST', '/v1/redeem', K2.token, { code: 'GUESS-' + i + 'ABC' })).s;
assert.equal(lastS, 429); ok('перебор кодов ограничен: 8 попыток за 10 минут');

// 13. облачная копия по желанию клиента
const Q = await dev(18);
assert.equal((await api('POST', '/v1/sync', Q.token, { weights: [{ d: sess.d, v: 70 }] })).s, 403);
r = await api('POST', '/v1/me/backup', Q.token, { on: true }); assert.equal(r.b.backup, true);
assert.equal((await api('POST', '/v1/sync', Q.token, { weights: [{ d: sess.d, v: 70 }] })).s, 200); ok('клиент без тренера включил копию: данные принимаются');
r = await api('POST', '/v1/me/backup', Q.token, { on: false }); assert.equal(r.b.purged, true);
assert.equal((await db.query('SELECT count(*)::int AS n FROM weights WHERE user_id=$1', [Q.userId])).rows[0].n | 0, 0); ok('копию выключили: данные с сервера удалены');
const Q2 = await dev(19); await api('POST', '/v1/me/backup', Q2.token, { on: true }); await api('POST', '/v1/sync', Q2.token, { weights: [{ d: sess.d, v: 71 }] });
await api('POST', '/v1/link', Q2.token, { code: rr.b.invite, consent: 'v1' }); await api('DELETE', '/v1/link', Q2.token);
assert.equal((await db.query('SELECT count(*)::int AS n FROM weights WHERE user_id=$1', [Q2.userId])).rows[0].n, 1); ok('при включённой копии разрыв связи с тренером данные не удаляет');
r = await api('POST', '/v1/sync', Q2.token, { docs: { nutr: { rev: 0, value: { x: 'y'.repeat(62000) } } } }); assert.equal(r.s, 413); ok('питание: документ больше 60 КБ отклонён (только итоги по дням)');

// 13б. питание: итоги по дням идут тренеру, норму корректирует только тренер
r = await api('POST', '/v1/sync', M2.token, { docs: { nsum: { rev: 0, value: { norm: { k: 1500, p: 100 }, days: { [sess.d]: { k: 1480, p: 95 } } } } } }); assert.equal(r.s, 200);
r = await api('GET', '/v1/coach/clients/' + M2.userId, T.token); assert.equal(r.b.docs.nsum.value.days[sess.d].k, 1480); ok('тренер видит итоги питания клиента по дням');
r = await api('POST', '/v1/sync', M2.token, { docs: { cnorm: { rev: 0, value: { adj: 900 } } } }); assert.equal(r.s, 400); ok('клиент не может сам записать корректировку нормы');
assert.equal((await api('POST', '/v1/coach/clients/' + M2.userId + '/norm', T.token, { adj: 900 })).s, 400);
assert.equal((await api('POST', '/v1/coach/clients/' + M2.userId + '/norm', T.token, { adj: 55 })).s, 400); ok('корректировка нормы: только шаг 10 ккал и не больше ±500');
assert.equal((await api('POST', '/v1/coach/clients/' + M2.userId + '/norm', M2.token, { adj: -100 })).s, 403); ok('клиент не может менять норму через тренерский маршрут');
assert.equal((await api('POST', '/v1/coach/clients/' + K2.userId + '/norm', T.token, { adj: -100 })).s >= 400, true); ok('чужому клиенту норму менять нельзя');
r = await api('POST', '/v1/coach/clients/' + M2.userId + '/norm', T.token, { adj: -100 }); assert.equal(r.s, 200);
r = await api('POST', '/v1/sync', M2.token, { since: 0 }); assert.equal(r.b.cnorm.adj, -100); assert.ok(r.b.events.some((e) => e.type === 'coach.norm' && e.payload.adj === -100)); ok('клиент получил событие и значение нормы при синхронизации');
r = await api('GET', '/v1/coach/clients/' + M2.userId, T.token); assert.equal(r.b.docs.cnorm.value.adj, -100); ok('тренер видит действующую корректировку');

// 13в. push: тренеру о завершённой тренировке, клиенту о новой программе и комментарии
const EP = (x) => 'https://fcm.googleapis.com/fcm/send/' + x, KEYS = { p256dh: 'BNc'.padEnd(40, 'a'), auth: 'au'.padEnd(16, 'b') };
r = await api('GET', '/v1/push/key'); assert.equal(r.b.key, 'PUBKEY'); ok('публичный ключ push отдаётся без входа');
assert.equal((await api('POST', '/v1/push/subscribe', T.token, { endpoint: 'https://evil.example.com/x', keys: KEYS })).s, 400);
assert.equal((await api('POST', '/v1/push/subscribe', T.token, { endpoint: 'http://fcm.googleapis.com/x', keys: KEYS })).s, 400);
assert.equal((await api('POST', '/v1/push/subscribe', T.token, { endpoint: EP('t1'), keys: { p256dh: '', auth: 'x' } })).s, 400); ok('подписка: чужие адреса, http и пустые ключи отклоняются (защита от SSRF)');
assert.equal((await api('POST', '/v1/push/subscribe', null, { endpoint: EP('t1'), keys: KEYS })).s, 401);
assert.equal((await api('POST', '/v1/push/subscribe', T.token, { endpoint: EP('t1'), keys: KEYS })).s, 200);
assert.equal((await api('POST', '/v1/push/subscribe', M2.token, { endpoint: EP('c1'), keys: KEYS })).s, 200); ok('тренер и клиент подписались');
const todayMsk = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10), oldD = '2024-01-05';
const S1 = { id: 'push-s1', d: todayMsk, wn: 'Ноги и ягодицы', pct: 92, sec: 2400 };
pushed.length = 0; r = await api('POST', '/v1/sync', M2.token, { sessions: [S1] }); assert.equal(r.s, 200);
await until(() => pushed.length >= 1);
assert.equal(pushed.length, 1); assert.equal(pushed[0].s.endpoint, EP('t1')); assert.equal(pushed[0].p.k, 'session'); assert.equal(pushed[0].p.cid, M2.userId); assert.equal(pushed[0].p.d, todayMsk); assert.equal(pushed[0].p.sid, 'push-s1');
assert.match(pushed[0].p.body, /Ноги и ягодицы.*92%/); assert.match(pushed[0].p.url, /push=session&cid=/); ok('тренер получил push о завершённой тренировке клиента, с адресом перехода');
pushed.length = 0; await api('POST', '/v1/sync', M2.token, { sessions: [S1] }); await wait(80); assert.equal(pushed.length, 0); ok('повторная отправка той же тренировки push не дублирует');
await api('POST', '/v1/sync', M2.token, { sessions: [{ id: 'push-skip', d: todayMsk, wn: 'Пропуск', pct: 0 }, { id: 'push-old', d: oldD, wn: 'Старая', pct: 100 }] }); await wait(80);
assert.equal(pushed.length, 0); ok('пропуск (0%) и старые записи при догрузке истории push тренеру не вызывают');
await api('POST', '/v1/sync', M2.token, { docs: { profile: { rev: 0, value: { name: 'Анна', note: 'не пришёл' } } } }); await wait(80);
assert.equal(pushed.length, 0); ok('обновление профиля или заметки клиента не вызывает push тренеру');
r = await api('POST', '/v1/sync', T.token, { since: 0 }); assert.ok(r.b.events.some((e) => e.type === 'client.session' && e.payload.sessions[0].id === 'push-s1' && e.payload.clientId === M2.userId)); ok('то же событие приходит в приложение тренера (баннер внутри приложения)');
pushed.length = 0; r = await api('POST', '/v1/coach/clients/' + M2.userId + '/notes', T.token, { text: 'Отлично сработал, добавь вес в приседе', ref: 'push-s1' }); assert.equal(r.s, 200);
await until(() => pushed.length >= 1); assert.equal(pushed[0].s.endpoint, EP('c1')); assert.equal(pushed[0].p.k, 'note'); assert.match(pushed[0].p.body, /Комментарий к тренировке: Отлично/); ok('клиент получил push о комментарии тренера');
pushed.length = 0; r = await api('POST', '/v1/coach/clients/' + M2.userId + '/programs', T.token, { title: 'Сила 4 недели', program: { kind: 'prog', name: 'Сила 4 недели', data: { workouts: [] } } }); assert.equal(r.s, 200);
await until(() => pushed.length >= 1); assert.equal(pushed[0].s.endpoint, EP('c1')); assert.equal(pushed[0].p.k, 'program'); assert.match(pushed[0].p.body, /Сила 4 недели/); ok('клиент получил push о новой программе');
pushed.length = 0; r = await api('POST', '/v1/coach/clients/' + M2.userId + '/programs', T.token, { title: 'Сила 4 недели', key: 'prog:abc', program: { kind: 'prog', name: 'Сила 4 недели', data: { workouts: [] } } }); assert.equal(r.s, 200);
await until(() => pushed.length >= 1); assert.match(pushed[0].p.body, /Новая программа/);
pushed.length = 0; r = await api('POST', '/v1/coach/clients/' + M2.userId + '/programs', T.token, { title: 'Сила 4 недели', key: 'prog:abc', program: { kind: 'prog', name: 'Сила 4 недели', data: { workouts: [] } } }); assert.equal(r.s, 200);
await until(() => pushed.length >= 1); assert.match(pushed[0].p.body, /Обновление программы/);
r = await api('POST', '/v1/sync', M2.token, { since: 0 }); assert.equal(r.b.events.filter((e) => e.type === 'coach.program' && e.payload.key === 'prog:abc').length, 2); ok('повторная отправка программы с тем же ключом: клиент получает ключ в событии, push «Обновление программы»');
pushed.length = 0; await api('POST', '/v1/coach/clients/' + M2.userId + '/norm', T.token, { adj: -50 }); await wait(80); assert.equal(pushed.length, 0); ok('корректировка нормы push не отправляет (только событие)');
assert.equal((await api('POST', '/v1/push/subscribe', M2.token, { endpoint: 'https://fcm.googleapis.com/gone/dead', keys: KEYS })).s, 200);
pushed.length = 0; await api('POST', '/v1/coach/clients/' + M2.userId + '/notes', T.token, { text: 'ещё' }); await until(() => pushed.length >= 1); await wait(80);
assert.equal((await db.query("SELECT count(*)::int AS n FROM push_subs WHERE endpoint LIKE '%/gone/%'")).rows[0].n | 0, 0); ok('мёртвая подписка (410) удаляется, живая продолжает работать');
for (let i = 0; i < 7; i++) await api('POST', '/v1/push/subscribe', M2.token, { endpoint: EP('many' + i), keys: KEYS });
assert.equal((await db.query('SELECT count(*)::int AS n FROM push_subs WHERE user_id=$1', [M2.userId])).rows[0].n, 5); ok('на одного человека не больше 5 подписок');
pushed.length = 0; await api('POST', '/v1/push/subscribe', M2.token, { endpoint: EP('c2'), keys: KEYS }); r = await api('POST', '/v1/push/test', M2.token); assert.equal(r.b.sent >= 1, true); assert.equal(pushed[0].p.k, 'test'); ok('кнопка «Проверить»: тестовый push приходит себе');
await api('POST', '/v1/push/unsubscribe', M2.token, {}); assert.equal((await db.query('SELECT count(*)::int AS n FROM push_subs WHERE user_id=$1', [M2.userId])).rows[0].n | 0, 0); ok('отписка удаляет подписки');
// 13г. итоги недели по расписанию: воскресенье 07:00 по местному поясу, один раз, текст по правилам тона Forma
await db.query("DELETE FROM sessions WHERE user_id=$1", [M2.userId]);   // тест не зависит от сегодняшней даты и тренировок прошлых проверок
await api('POST', '/v1/sync', M2.token, { sessions: [{ id: 'wk-a', d: '2026-12-08', wn: 'A', pct: 100 }, { id: 'wk-b', d: '2026-12-14', wn: 'B', pct: 90 }, { id: 'wk-c', d: '2026-12-16', wn: 'C', pct: 80 }, { id: 'wk-z', d: '2026-12-17', wn: 'Z', pct: 0 }] }); await wait(80);
assert.equal((await api('POST', '/v1/push/subscribe', M2.token, { endpoint: EP('wk1'), keys: KEYS, tz: 'Asia/Vladivostok' })).s, 200);
assert.equal((await api('POST', '/v1/push/subscribe', M2.token, { endpoint: EP('wk2'), keys: KEYS, tz: 'Not/AZone' })).s, 200);
assert.equal((await db.query("SELECT tz FROM push_subs WHERE endpoint=$1", [EP('wk2')])).rows[0].tz, null); ok('неверный часовой пояс не сохраняется, подписка работает');
pushed.length = 0; await app.tick(new Date('2026-12-19T21:00:00Z'));   // суббота 00:00 по Москве, воскресенье 07:00 во Владивостоке
assert.equal(pushed.length, 2); assert.ok(pushed.every((x) => x.p.tag === 'week' && x.p.title === 'Ваши итоги недели готовы'));
assert.equal(pushed[0].p.body, 'Вы провели 2 тренировки. Посмотрите за 20 секунд.'); ok('итоги недели пришли в воскресенье 07:00 по поясу человека (пропуск 0% не считается)');
pushed.length = 0; await app.tick(new Date('2026-12-19T21:20:00Z')); assert.equal(pushed.length, 0); ok('повторная проверка в тот же час итоги не дублирует');
pushed.length = 0; await app.tick(new Date('2026-12-20T04:00:00Z'));   // воскресенье 07:00 по Москве
assert.equal(pushed.length, 1); assert.equal(pushed[0].s.endpoint, EP('t1')); assert.equal(pushed[0].p.body, 'Посмотрите за 20 секунд.'); ok('если сервер не знает тренировок человека, текст нейтральный; подписка без пояса считается по Москве');
pushed.length = 0; await app.tick(new Date('2026-12-16T04:00:00Z')); await app.tick(new Date('2026-12-20T05:00:00Z')); assert.equal(pushed.length, 0); ok('в другие дни и часы итоги не отправляются');
assert.equal(weekText(0, 3).title, 'Ваша новая неделя'); assert.equal(weekText(0, 3).body, 'Вернуться можно с 10 минут. Ваша форма ждёт.');
assert.equal(weekText(1, 3).body, 'Вы продолжаете, и это главное. Внутри ваш короткий шаг на неделю.');
assert.equal(weekText(1, 0).body, 'Вы провели 1 тренировку. Посмотрите за 20 секунд.');
assert.equal(weekText(5, 5).body, 'Вы провели 5 тренировок. Посмотрите за 20 секунд.'); ok('тексты пушей совпадают с текстами итогов в приложении: ноль, спад и обычная неделя');
const appNo = createApp({ db, secret: 'z'.repeat(40) }); const srvNo = http.createServer(appNo.handler); await new Promise((rs) => srvNo.listen(0, rs));
const rNo = await fetch('http://127.0.0.1:' + srvNo.address().port + '/v1/push/key'); assert.equal((await rNo.json()).key, null); ok('без ключей VAPID push выключен, сервер работает как раньше');
srvNo.close(); appNo.close();

// 13д. напоминания «Сегодня по плану» и «Ваш план ждёт» (пояс Владивостока: UTC+10, 18:00 местного = 08:00 UTC)
{
const st = (o) => api('POST', '/v1/push/state', M2.token, o);
const tickN = async (iso) => { pushed.length = 0; await app.tick(new Date(iso)); return pushed.filter((x) => x.s.endpoint === EP('wk1') || x.s.endpoint === EP('wk2')); };
await db.query("DELETE FROM sessions WHERE user_id=$1", [M2.userId]);
assert.equal((await st({ days: [0, 2, 4, 9, 'x', 2], at: '19:00', mins: 45, rem: true, last: '2026-12-19' })).s, 200);
assert.deepEqual((await db.query('SELECT days FROM push_state WHERE user_id=$1', [M2.userId])).rows[0].days, [0, 2, 4]); ok('состояние напоминаний: лишние и неверные дни отброшены');
assert.equal((await tickN('2026-12-21T07:00:00Z')).length, 0); ok('за два часа до тренировки напоминания нет');
let pp = await tickN('2026-12-21T08:10:00Z');
assert.equal(pp.length, 2); assert.equal(pp[0].p.title, 'Сегодня по плану'); assert.equal(pp[0].p.body, 'В 19:00 уделите 45 минут своей форме 💚'); assert.equal(pp[0].p.badge, 1); ok('в день плана за час до тренировки приходит «Сегодня по плану» на все устройства');
assert.equal((await tickN('2026-12-21T08:40:00Z')).length, 0); ok('повторная проверка в тот же час напоминание не дублирует');
assert.equal((await tickN('2026-12-22T08:10:00Z')).length, 0); ok('в день без тренировки по плану напоминания нет');
await st({ days: [0, 2, 4], at: '19:00', last: '2026-12-23' });
assert.equal((await tickN('2026-12-23T08:10:00Z')).length, 0); ok('если сегодня уже тренировался, напоминания нет');
await api('POST', '/v1/sync', M2.token, { sessions: [{ id: 'rm-a', d: '2026-12-25', wn: 'A', pct: 60 }] }); await wait(80);
assert.equal((await tickN('2026-12-25T08:10:00Z')).length, 0); ok('тренировка, пришедшая синхронизацией, тоже отменяет напоминание');
await st({ days: [0, 2, 4], at: '19:00', last: '2026-12-01' });
assert.equal((await db.query('SELECT last::text FROM push_state WHERE user_id=$1', [M2.userId])).rows[0].last, '2026-12-23'); ok('дата последней тренировки назад не откатывается');
await db.query("DELETE FROM sessions WHERE user_id=$1", [M2.userId]);
pp = await tickN('2026-12-27T08:10:00Z');   // воскресенье, не день плана, 4 дня без тренировок
assert.equal(pp.length, 2); assert.equal(pp[0].p.title, 'Ваша форма ждёт'); assert.equal(pp[0].p.body, 'Вернуться можно с 10 минут.'); ok('после 4 дней паузы приходит мягкое «Ваша форма ждёт»');
assert.equal((await tickN('2026-12-29T08:10:00Z')).length, 0); ok('о той же паузе второй раз не напоминает');
pp = await tickN('2026-12-30T08:10:00Z'); assert.equal(pp.length, 2); assert.equal(pp[0].p.title, 'Сегодня по плану'); ok('в день плана во время паузы — обычное напоминание');
await st({ days: [0, 1, 2, 3, 4, 5, 6], at: 'bad', rem: false, last: '2026-12-30' });
assert.equal((await tickN('2026-12-31T08:10:00Z')).length, 0); ok('напоминания выключены в приложении — пушей нет');
await st({ days: [6], at: '08:00', rem: true, last: '2027-01-02' });
pp = await tickN('2027-01-02T21:00:00Z'); assert.equal(pp.length, 2); assert.equal(pp[0].p.tag, 'week');   // воскресенье 07:00: итоги недели
assert.equal((await tickN('2027-01-02T22:10:00Z')).length, 0); ok('не больше одного пуша в день: в воскресенье итоги недели заменяют напоминание');
assert.equal(remindHour('07:30'), 7); assert.equal(remindHour('23:00'), 21); assert.equal(remindHour(null), 18); assert.equal(todayText(null).body, 'Ваша форма ждёт 💚'); assert.equal(todayText('07:00', 21).body, 'В 07:00 уделите 21 минуту своей форме 💚'); assert.equal(todayText(null, 20).body, 'Уделите 20 минут своей форме 💚'); assert.equal(todayText('19:00', 999).body, 'Тренировка в 19:00. Ваша форма ждёт 💚'); ok('час напоминания: за час до тренировки, с 7:00 до 21:00');
assert.equal((await api('POST', '/v1/push/state', null, { days: [1] })).s, 401); ok('без входа состояние не принимается');
}
// 13ж. переключатели, дискомфорт, рекорд, тихие часы, пропавший клиент, взвешивание
{
const mine = () => pushed.filter((x) => x.s.endpoint === EP('t1'));
const send = async (id, pct, ex) => { pushed.length = 0; await api('POST', '/v1/sync', M2.token, { sessions: [{ id, d: todayMsk, wn: 'Силовая', pct, ex }] }); await wait(150); return mine(); };
const squat = (w, pain) => [{ id: '7', n: 'Присед', mode: 'kg', pain, sets: [{ v: 10, w, done: true }] }];
await api('POST', '/v1/link', M2.token, { code: T.invite || (await api('GET', '/v1/me', T.token)).b.invite, consent: 'v1' });
let g = await api('GET', '/v1/push/prefs', T.token); assert.equal(g.b.prefs.pain, true); assert.equal(g.b.prefs.weight, true); assert.equal((await api('GET', '/v1/push/prefs', M2.token)).b.prefs.weight, false); ok('настройки пушей: взвешивание по умолчанию только у тренера');
await send('pr-0', 80, squat(18));
let pp = await send('pr-1', 90, squat(20)); assert.equal(pp.length, 1); assert.match(pp[0].p.title, /новый рекорд/); assert.match(pp[0].p.body, /Присед: 20 кг × 10 · тренировка 90%/); ok('личный рекорд клиента: один пуш тренеру');
pp = await send('pain-1', 70, squat(22, 1)); assert.equal(pp.length, 1); assert.match(pp[0].p.title, /дискомфорт/); assert.match(pp[0].p.body, /Присед/); ok('дискомфорт важнее рекорда и приходит одним пушем');
await api('POST', '/v1/push/prefs', T.token, { session: false, pain: false, pr: false });
assert.equal((await send('off-1', 70, squat(30, 1))).length, 0); ok('выключенные переключатели: пушей нет');
await api('POST', '/v1/push/prefs', T.token, { session: true, pain: true, pr: true });
clockAt = '2026-12-21T20:30:00Z';   // 23:30 по Москве
assert.equal((await send('q-1', 60, squat(10))).length, 0);
pushed.length = 0; await app.tick(new Date('2026-12-22T01:00:00Z')); assert.equal(mine().length, 0);
pushed.length = 0; await app.tick(new Date('2026-12-22T05:02:00Z')); assert.equal(mine().length, 1); ok('тихие часы: событие клиента ждёт 8:00');
clockAt = '2026-12-21T09:00:00Z';
await db.query('DELETE FROM sessions WHERE user_id=$1', [M2.userId]);
await db.query("INSERT INTO sessions(user_id,id,d,payload) VALUES($1,'old','2027-03-01','{\"pct\":50}')", [M2.userId]);
pushed.length = 0; await app.tick(new Date('2027-03-07T08:05:00Z')); assert.equal(mine().filter((x) => /нет тренировок 6 дней/.test(x.p.title)).length, 1);
pushed.length = 0; await app.tick(new Date('2027-03-08T08:05:00Z')); assert.equal(mine().filter((x) => /нет тренировок/.test(x.p.title)).length, 0); ok('клиент пропал на 6 дней: один пуш тренеру в 11:00');
await api('POST', '/v1/push/state', T.token, { days: [], rem: false, wlast: '2027-04-01', wmode: 'daily' });
pushed.length = 0; await app.tick(new Date('2027-04-02T05:35:00Z')); assert.equal(mine().filter((x) => x.p.k === 'weight').length, 1);
pushed.length = 0; await app.tick(new Date('2027-04-02T05:45:00Z')); assert.equal(mine().length, 0);
await api('POST', '/v1/push/state', T.token, { days: [], rem: false, wlast: '2027-04-03' });
pushed.length = 0; await app.tick(new Date('2027-04-03T05:35:00Z')); assert.equal(mine().filter((x) => x.p.k === 'weight').length, 0); ok('взвешивание: утром один раз и только если вес не внесён');
await api('POST', '/v1/push/prefs', T.token, { weightAt: '10:00' });
pushed.length = 0; await app.tick(new Date('2027-04-05T05:35:00Z')); assert.equal(mine().filter((x) => x.p.k === 'weight').length, 0);
pushed.length = 0; await app.tick(new Date('2027-04-05T07:05:00Z')); assert.equal(mine().filter((x) => x.p.k === 'weight').length, 1); ok('взвешивание приходит в выбранное время');
}
// 13е. «Отдых окончен» при свёрнутом приложении
{
pushed.length = 0;
assert.equal((await api('POST', '/v1/push/rest', M2.token, { at: Date.now() + 1700, next: '  Складка\n(V-up)  ' })).b.set, true);
await wait(2100); let rp = pushed.filter((x) => x.p.tag === 'rest');
assert.equal(rp.length, 2); assert.equal(rp[0].p.title, 'Отдых окончен'); assert.equal(rp[0].p.body, 'Дальше: Складка (V-up)'); ok('push «Отдых окончен» приходит в момент конца отдыха');
pushed.length = 0; await api('POST', '/v1/push/rest', M2.token, { at: Date.now() + 1700 }); await api('POST', '/v1/push/rest', M2.token, { at: 0 });
await wait(2100); assert.equal(pushed.filter((x) => x.p.tag === 'rest').length, 0); ok('вернулся в приложение — push об отдыхе отменён');
assert.equal((await api('POST', '/v1/push/rest', M2.token, { at: Date.now() + 3600e3 })).b.set, false); assert.equal((await api('POST', '/v1/push/rest', M2.token, { at: Date.now() - 5 })).b.set, false); ok('слишком далёкое или прошедшее время отдыха не планируется');
const rr = await fetch(base + '/v1/push/rest', { method: 'POST', headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ token: M2.token, at: Date.now() + 60e3 }) });
assert.equal(rr.status, 200); assert.equal((await rr.json()).set, true); assert.equal(app._rest.size, 1); ok('простой запрос с токеном в теле (keepalive при сворачивании) принимается');
assert.equal((await fetch(base + '/v1/push/rest', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ token: 'bad', at: Date.now() + 60e3 }) })).status, 401); ok('с чужим токеном — 401');
await api('POST', '/v1/push/rest', M2.token, { at: 0 });
assert.equal(app._rest.size, 0);
}
// 13ж. Declarative Web Push: формат сообщения для Safari 18.4+
{
const d = declarative({ k: 'today', title: 'Сегодня по плану', body: 'В 19:00 уделите 45 минут своей форме 💚', tag: 'today', url: './?push=today', badge: 1 }, 'https://appforma.pro/');
assert.equal(d.web_push, 8030); assert.equal(d.notification.navigate, 'https://appforma.pro/?push=today'); assert.equal(d.notification.app_badge, '1'); assert.equal(d.notification.title, 'Сегодня по плану');
assert.equal(d.title, 'Сегодня по плану'); assert.equal(d.k, 'today'); ok('Declarative Web Push: уведомление описано в сообщении, старые поля на месте для service worker и Android');
assert.equal(declarative({ title: 'x' }, '').web_push, undefined); assert.equal(declarative({ title: 'x', url: './' }, 'https://a.b/app').notification.navigate, 'https://a.b/app/'); ok('без адреса приложения формат прежний; адрес с подпапкой учитывается');
}

{ // 13а. вход без платных SMS: Telegram-бот, VK ID, Яндекс ID, анкета по номеру
const HOOK = '/v1/tg/hook/' + 'S'.repeat(24);
const tgMsg = (o) => api('POST', HOOK, null, { message: { chat: { id: 501, type: 'private' }, from: { id: 501 }, ...o } });
r = await api('GET', '/v1/auth/methods'); assert.deepEqual(r.b, { telegram: true, vk: true, yandex: true }); ok('сервер сообщает, какие способы входа включены');
const G = await dev(40);
r = await api('POST', '/v1/auth/tg/start', G.token, { phone: '8 (912) 000-11-22' }); assert.equal(r.s, 200); assert.match(r.b.url, /^https:\/\/t\.me\/forma_test_bot\?start=[A-Za-z0-9_-]{16,}$/); const NONCE = r.b.nonce;
assert.equal((await api('POST', '/v1/auth/tg/start', G.token, { phone: '123' })).b.error, 'bad_phone'); ok('Telegram: вход начинается с введённого номера, плохой номер отклоняется');
r = await api('POST', '/v1/auth/tg/check', G.token, { nonce: NONCE }); assert.equal(r.b.status, 'wait'); ok('пока человек не поделился номером, проверка отвечает «ждём»');
assert.equal((await api('POST', '/v1/tg/hook/' + 'X'.repeat(24), null, { message: {} })).s, 404); ok('webhook с чужим секретом: 404');
tgSent.length = 0; await tgMsg({ text: '/start ' + NONCE }); assert.equal(tgSent.length, 1); assert.equal(tgSent[0].pl.reply_markup.keyboard[0][0].request_contact, true); ok('бот просит поделиться номером кнопкой');
await tgMsg({ contact: { phone_number: '79120001122', user_id: 999 } });
assert.equal((await api('POST', '/v1/auth/tg/check', G.token, { nonce: NONCE })).b.status, 'wait'); ok('чужой контакт (user_id не автора) не засчитывается');
await tgMsg({ contact: { phone_number: '79990009999', user_id: 501 } });
r = await api('POST', '/v1/auth/tg/check', G.token, { nonce: NONCE }); assert.equal(r.s, 403); assert.equal(r.b.error, 'mismatch'); ok('номер в Telegram не совпал с введённым: отказ');
r = await api('POST', '/v1/auth/tg/start', G.token, { phone: '+79120001122' }); const N2 = r.b.nonce;
await tgMsg({ text: '/start ' + N2 }); await tgMsg({ contact: { phone_number: '+7 912 000-11-22', user_id: 501 } });
r = await api('POST', '/v1/auth/tg/check', G.token, { nonce: N2 }); assert.equal(r.s, 200); assert.equal(r.b.status, 'ok'); assert.equal(r.b.phone, '+79120001122'); assert.equal(r.b.restored, false); assert.equal(r.b.hasProfile, false);
assert.equal(r.b.userId, G.userId); ok('номер совпал: гостевой аккаунт устройства получает этот телефон');
assert.equal((await api('POST', '/v1/auth/tg/check', G.token, { nonce: N2 })).s, 410); ok('вход по одному nonce работает один раз');
{ const D = await dev(42); const s = await api('POST', '/v1/auth/tg/start', D.token, {}); assert.equal(s.s, 200);
  await tgMsg({ text: '/start ' + s.b.nonce }); await tgMsg({ contact: { phone_number: '79125550011', user_id: 501 } });
  const c = await api('POST', '/v1/auth/tg/check', D.token, { nonce: s.b.nonce }); assert.equal(c.b.status, 'ok'); assert.equal(c.b.phone, '+79125550011'); ok('Telegram: вход без ввода номера, номер берётся из своего контакта'); }
r = await api('GET', '/v1/me/profile', G.token); assert.equal(r.b.phone, '+79120001122'); assert.equal(r.b.profile, null);
const PROF = { name: 'Анна', sex: 'f', birth: '1990-05-17', h: 168, w: 62, goal: 'shape', lvl: 2, where: 'home', eq: ['body', 'trx'], cau: ['колени'], coach: { mode: 'self', code: '' }, evil: '<script>', hm: { a: 1 } };
r = await api('PUT', '/v1/me/profile', G.token, { profile: PROF }); assert.equal(r.s, 200);
r = await api('GET', '/v1/me/profile', G.token); assert.equal(r.b.profile.name, 'Анна'); assert.equal(r.b.profile.birth, '1990-05-17'); assert.equal(r.b.profile.evil, undefined); assert.deepEqual(r.b.profile.eq, ['body', 'trx']); ok('анкета сохраняется по номеру, лишние поля отбрасываются');
assert.equal((await api('PUT', '/v1/me/profile', G.token, { profile: { hm: { a: 'x'.repeat(40000) } } })).s, 400);
assert.equal((await api('PUT', '/v1/me/profile', G.token, {})).s, 400);
const Gst = await dev(41); assert.equal((await api('PUT', '/v1/me/profile', Gst.token, { profile: PROF })).s, 403); ok('анкету нельзя записать без номера, слишком большая анкета отклоняется');
// новый телефон/переустановка: другое устройство входит тем же номером и получает свою анкету
const G2 = await dev(42);
r = await api('POST', '/v1/auth/tg/start', G2.token, { phone: '+79120001122' }); await tgMsg({ text: '/start ' + r.b.nonce }); await tgMsg({ contact: { phone_number: '79120001122', user_id: 501 } });
r = await api('POST', '/v1/auth/tg/check', G2.token, { nonce: r.b.nonce }); assert.equal(r.b.userId, G.userId); assert.equal(r.b.restored, true); assert.equal(r.b.hasProfile, true);
r = await api('GET', '/v1/me/profile', r.b.token); assert.equal(r.b.profile.name, 'Анна'); ok('вход тем же номером с другого телефона: «как к себе домой», анкета на месте');
r = await api('POST', '/v1/auth/tg/start', G2.token, { phone: '+79120001122' }); await tgMsg({ text: '/start ' + r.b.nonce });
await db.query("UPDATE tg_logins SET expires_at = now() - interval '1 second' WHERE nonce=$1", [r.b.nonce]);
assert.equal((await api('POST', '/v1/auth/tg/check', G2.token, { nonce: r.b.nonce })).s, 410); ok('просроченный вход через Telegram не проходит');
// VK ID и Яндекс ID: вход завершает сервер, приложение забирает результат по ticket
const raw = (path, o = {}) => fetch(base + path, { redirect: 'manual', ...o });
const begin = async (provider, token, ck) => { const q = await raw('/v1/auth/oauth/start', { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(ck ? { cookie: ck } : {}), 'user-agent': 'iPhone' }, body: JSON.stringify({ provider }) }); assert.equal(q.status, 200); const b = await q.json(); const u = new URL(b.url); return { ...b, u, state: u.searchParams.get('state'), ck: q.headers.get('set-cookie').split(';')[0], sc: q.headers.get('set-cookie') }; };
const cb = (st, q = 'code=good&device_id=vkdev', ck = null) => raw('/v1/auth/cb?' + q + '&state=' + st, { headers: ck ? { cookie: ck } : {} });
const chk = (token, ticket, x = {}) => api('POST', '/v1/auth/oauth/check', token, { ticket, ...x });
const login = async (provider, token, x = {}) => { const g = await begin(provider, token); const c = await cb(g.state, undefined, g.ck); assert.equal(c.status, 302); return chk(token, g.ticket, x); };
const Gv = await dev(43);
let g = await begin('vk', Gv.token);
assert.equal(g.u.origin + g.u.pathname, 'https://id.vk.ru/authorize'); assert.equal(g.u.searchParams.get('client_id'), '777'); assert.equal(g.u.searchParams.get('scope'), 'vkid.personal_info'); assert.equal(g.u.searchParams.get('redirect_uri'), 'https://appforma.test/v1/auth/cb');
assert.match(g.sc, /HttpOnly; Secure; SameSite=Lax/); assert.equal(g.u.search.includes(g.ticket), false); ok('вход начинается: секрет приложения не попадает в адрес провайдера, cookie защищена');
assert.equal((await chk(Gv.token, g.ticket)).b.status, 'wait'); assert.equal((await chk(Gv.token, 'Z'.repeat(43))).s, 410); ok('до подтверждения «ждём», чужой ticket отклоняется');
oauthCalls.length = 0; r = await cb(g.state, undefined, g.ck); assert.equal(r.status, 302); assert.equal(r.headers.get('location'), 'https://appforma.test/?login=1');
const ex = oauthCalls.find((c) => c.u === 'https://id.vk.ru/oauth2/auth').body; assert.equal(ex.device_id, 'vkdev'); assert.equal(crypto.createHash('sha256').update(ex.code_verifier).digest('base64url'), g.u.searchParams.get('code_challenge')); ok('VK ID: обмен кода с PKCE-проверкой, человек возвращается в приложение');
assert.equal((await cb(g.state, undefined, g.ck)).status, 200); assert.equal(oauthCalls.filter((c) => c.u === 'https://id.vk.ru/oauth2/auth').length, 1); ok('адрес возврата одноразовый');
r = await chk(Gv.token, g.ticket, { deviceId: 'dev43'.padEnd(20, 'x'), consent: '2027-01' }); assert.equal(r.b.status, 'ok'); assert.equal(r.b.userId, G.userId); assert.equal(r.b.restored, true); assert.equal(r.b.hasProfile, true); ok('телефон из VK ID совпал: человек попадает в свой прежний кабинет');
const again = await chk(Gv.token, g.ticket); assert.equal(again.b.userId, G.userId); ok('ответ потерялся: повторный запрос возвращает тот же кабинет');
assert.equal((await db.query("SELECT count(*)::int AS n FROM consents WHERE user_id=$1 AND version='2027-01'", [G.userId])).rows[0].n, 1); ok('согласие записано: версия и время');
r = await api('GET', '/v1/me/logins', again.b.token); assert.deepEqual([r.b.bound, r.b.vk, r.b.yandex], [true, true, false]);
{ const d = await api('POST', '/v1/auth/device', null, { deviceId: 'dev43'.padEnd(20, 'x') }); assert.equal(d.b.userId, G.userId); ok('телефон запомнен: токен истёк, кабинет остаётся'); }
// без телефона от провайдера
oauthPhone.yandex = null; oauthId.yandex = '2002'; const Y1 = await dev(50);
r = await login('yandex', Y1.token); assert.equal(r.b.status, 'ok'); assert.equal(r.b.userId, Y1.userId); assert.equal(r.b.bound, true); assert.equal(r.b.phone, null); ok('Яндекс ID без телефона: вход проходит, гостевой кабинет закрепляется за человеком');
r = await api('PUT', '/v1/me/profile', r.b.token, { profile: PROF }); assert.equal(r.s, 200);
const Y2 = await dev(51); r = await login('yandex', Y2.token, { returning: true }); assert.equal(r.b.userId, Y1.userId); assert.equal(r.b.restored, true); assert.equal(r.b.hasProfile, true); ok('новый телефон, тот же Яндекс: прежний кабинет');
// вернувшийся выбрал не тот способ
oauthPhone.vk = null; oauthId.vk = '3003'; const V1 = await dev(52); g = await begin('vk', V1.token); await cb(g.state, undefined, g.ck);
r = await chk(V1.token, g.ticket, { returning: true }); assert.equal(r.b.status, 'new'); assert.equal((await db.query("SELECT count(*)::int AS n FROM identities WHERE subject='3003'")).rows[0].n, 0); ok('кабинета с этим способом нет: двойник не создаётся');
r = await chk(V1.token, g.ticket, { returning: true, create: true }); assert.equal(r.b.status, 'ok'); assert.equal(r.b.userId, V1.userId); ok('«Начать новый кабинет» тем же подтверждением');
// второй способ к тому же кабинету
oauthId.vk = '4004'; const yTok = (await login('yandex', (await dev(53)).token)).b.token;
r = await login('vk', yTok, { link: true }); assert.equal(r.b.status, 'ok'); assert.equal(r.b.userId, Y1.userId); r = await login('vk', (await dev(54)).token, { returning: true }); assert.equal(r.b.userId, Y1.userId); ok('второй способ входа привязан к тому же кабинету');
oauthId.vk = '3003'; r = await login('vk', yTok, { link: true }); assert.equal(r.b.status, 'taken'); ok('чужой привязанный аккаунт к себе не добавить');
assert.equal((await login('vk', (await dev(55)).token, { link: true })).s, 401); ok('добавить способ может только вошедший');
// клиент подключился кодом тренера, потренировался и вошёл в прежний кабинет: у тренера один клиент, тренировки на месте
{ const Cc = await dev(60); const cd = hashCode('Merge-Coach-1'); await db.query('INSERT INTO coach_codes(label,salt,hash) VALUES($1,$2,$3)', ['m', cd.salt, cd.hash]);
  const cl = await api('POST', '/v1/coach/claim', Cc.token, { code: 'Merge-Coach-1', displayName: 'Т' }); assert.equal(cl.s, 200);
  const M = await dev(61); await api('POST', '/v1/link', M.token, { code: cl.b.invite, consent: 'v1' }); await api('POST', '/v1/sync', M.token, { sessions: [{ id: 'm1', d: '2026-12-20', pct: 100, ex: [] }], weights: [{ d: '2026-12-20', v: 61 }] });
  oauthId.yandex = '2002'; r = await login('yandex', M.token); assert.equal(r.b.userId, Y1.userId); assert.equal(r.b.restored, true);
  const l = await api('GET', '/v1/coach/clients', cl.b.token); assert.equal(l.b.clients.length, 1); assert.equal(l.b.clients[0].id, Y1.userId); const d = await api('GET', '/v1/me/data', r.b.token); assert.equal(d.b.sessions.length, 1); assert.equal(d.b.weights.length, 1); ok('вход после кода тренера: один клиент у тренера, тренировки и вес переехали');
  // исправленная тренировка
  const fix = await api('POST', '/v1/sync', r.b.token, { sessions: [{ id: 'm1', d: '2026-12-20', pct: 80, ex: [] }] }); assert.deepEqual([fix.b.sessions, fix.b.updated], [0, 1]); assert.equal((await api('GET', '/v1/me/data', r.b.token)).b.sessions[0].pct, 80);
  assert.equal((await api('POST', '/v1/sync', r.b.token, { sessions: [{ id: 'm1', d: '2026-12-20', pct: 80, ex: [] }] })).b.updated, 0); ok('исправленная тренировка обновляется на сервере, одинаковая не трогается');
  // тренер без входа не теряет кабинет
  const q = await login('yandex', cl.b.token); assert.equal(q.b.status, 'taken'); assert.equal((await api('GET', '/v1/me', cl.b.token)).b.role, 'coach'); ok('тренер не теряет свой кабинет, если аккаунт занят другим');
  oauthId.yandex = '9009'; const co = await login('yandex', cl.b.token); assert.equal(co.b.role, 'coach'); assert.equal(co.b.userId, Cc.userId); ok('тренер закрепляет свой кабинет входом'); oauthId.yandex = '2002'; }
// вход открылся в другом окне (iPhone: Safari вместо значка) или по чужой ссылке
g = await begin('yandex', (await dev(56)).token); r = await cb(g.state); assert.equal(r.status, 200); let htm = await r.text(); assert.match(htm, /Это вы входите/); assert.match(htm, /iPhone/); assert.equal(/<script/i.test(htm), false); assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
assert.equal((await chk(null, g.ticket)).b.status, 'wait'); ok('другое окно: без «Да, войти» вход не открывается');
const form = (k) => raw('/v1/auth/cb', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ state: g.state, key: k }) });
await form('bad'); assert.equal((await chk(null, g.ticket)).b.status, 'wait'); assert.match(await (await form(htm.match(/name="key" value="([^"]+)"/)[1])).text(), /Готово/); assert.equal((await chk(null, g.ticket)).b.userId, Y1.userId); ok('после «Да, войти» приложение само получает кабинет');
// отказ, сбой, просрочка
g = await begin('yandex', null); await cb(g.state, 'error=access_denied', g.ck); assert.equal((await chk(null, g.ticket)).b.status, 'denied');
g = await begin('vk', null); r = await cb(g.state, 'code=wrong', g.ck); assert.equal(r.status, 302); assert.equal((await chk(null, g.ticket)).b.status, 'error'); ok('отказ и сбой провайдера: приложение узнаёт об этом сразу');
g = await begin('vk', null); await db.query("UPDATE oauth_logins SET expires_at=now() - interval '1 second' WHERE state=$1", [g.state]); assert.equal((await cb(g.state, undefined, g.ck)).status, 200); assert.equal((await chk(null, g.ticket)).s, 410); assert.equal((await cb('x')).status, 200); ok('просроченный вход не проходит');
// выход
{ const D = 'dev70'.padEnd(20, 'x'); const a1 = (await login('yandex', null, { deviceId: D })).b, a2 = (await login('yandex', null)).b;
  assert.equal((await api('POST', '/v1/auth/logout', a1.token, { deviceId: D })).s, 200); assert.notEqual((await api('POST', '/v1/auth/device', null, { deviceId: D })).b.userId, Y1.userId); assert.equal((await api('GET', '/v1/me', a2.token)).s, 200); ok('выход на одном телефоне не трогает другие');
  await api('POST', '/v1/auth/logout', a2.token, { all: true }); assert.equal((await api('GET', '/v1/me', a1.token)).s, 401); assert.equal((await api('GET', '/v1/me', a2.token)).s, 401); assert.equal((await api('POST', '/v1/auth/device', null, { deviceId: 'dev50'.padEnd(20, 'x'), only: true })).s, 404);
  const a3 = (await login('yandex', null)).b; assert.equal(a3.userId, Y1.userId); assert.equal((await api('GET', '/v1/me', a3.token)).s, 200); assert.equal((await api('GET', '/v1/me', (await api('GET', '/v1/me', a3.token)).b.token)).s, 200); ok('«Выйти везде» закрывает все входы, новый вход работает'); }
assert.equal((await api('POST', '/v1/auth/oauth/start', null, { provider: 'google' })).s, 400); ok('неизвестный провайдер отклоняется');
// без настройки способы входа выключены
const appOff = createApp({ db, secret: 'q'.repeat(40) }); const srvOff = http.createServer(appOff.handler); await new Promise((rs) => srvOff.listen(0, rs)); const bo = 'http://127.0.0.1:' + srvOff.address().port;
assert.deepEqual(await (await fetch(bo + '/v1/auth/methods')).json(), { telegram: false, vk: false, yandex: false });
assert.equal((await fetch(bo + '/v1/auth/tg/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '+79120001122' }) })).status, 404);
assert.equal((await fetch(bo + '/v1/auth/oauth/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'vk' }) })).status, 404); srvOff.close(); appOff.close(); ok('без ключей Telegram, VK ID и Яндекс ID выключены');
// удаление аккаунта стирает анкету
r = await api('DELETE', '/v1/account', G.token); assert.equal(r.s, 200); assert.equal((await db.query('SELECT pprofile IS NULL AS n, phone IS NULL AS p FROM users WHERE id=$1', [G.userId])).rows[0].n, true); ok('удаление аккаунта стирает анкету и номер');
}

// 14. вход по телефону выключен по умолчанию
const app2 = createApp({ db, secret: 'y'.repeat(40) }); const srv2 = http.createServer(app2.handler); await new Promise((r) => srv2.listen(0, r));
const r2 = await fetch('http://127.0.0.1:' + srv2.address().port + '/v1/auth/phone/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '+79161234567' }) });
assert.equal(r2.status, 404); assert.equal((await r2.json()).error, 'phone_login_disabled'); ok('без флага вход по телефону недоступен, гостевой вход работает');
srv2.close(); app2.close();

// подписка на календарь
{
  const C = await dev(77);
  assert.equal((await api('POST', '/v1/cal', null, { events: [] })).s, 401); ok('календарь: без входа ссылку не получить');
  let q = await api('POST', '/v1/cal', C.token, { events: [{ uid: 'p-base-2027-01-05', d: '2027-01-05', t: '23:30', mins: 60, title: 'Тренировка: Ноги, спина; кор', desc: '1. Присед\n2. Тяга на TRX с длинным названием, чтобы строка точно переносилась по правилам', rem: true }, { uid: 'bad', d: 'не дата' }] });
  assert.equal(q.s, 200); const path = q.b.path; assert.match(path, /^\/v1\/cal\/[\w-]{32}\.ics$/);
  let f = await fetch(base + path); assert.equal(f.status, 200); assert.match(f.headers.get('content-type'), /text\/calendar/); let t = await f.text();
  assert.equal(t.split('BEGIN:VEVENT').length, 2); assert.ok(t.includes('DTSTART:20270105T233000')); assert.ok(t.includes('DTEND:20270106T003000'));
  assert.ok(t.includes('Ноги\\, спина\\; кор')); assert.ok(t.includes('TRIGGER:-PT30M')); for (const l of t.split('\r\n')) assert.ok(Buffer.byteLength(l) <= 75, l); ok('календарь: лента .ics, переход через полночь, экранирование, перенос строк');
  q = await api('POST', '/v1/cal', C.token, {}); assert.equal(q.b.path, path); assert.ok((await (await fetch(base + path)).text()).includes('BEGIN:VEVENT')); ok('календарь: ссылка постоянная, пустой запрос не стирает тренировки');
  await api('POST', '/v1/cal', C.token, { events: [] }); assert.ok(!(await (await fetch(base + path)).text()).includes('BEGIN:VEVENT')); ok('календарь: отменённые тренировки исчезают');
  assert.equal((await api('DELETE', '/v1/cal', C.token)).s, 200); assert.equal((await fetch(base + path)).status, 404); ok('календарь: после отключения ссылка не работает');
  const one = Buffer.from(JSON.stringify({ uid: 'x1', d: '2027-01-05', t: '19:00', mins: 45, title: 'Ноги https://evil.example/a', desc: 'www.evil.example кор', rr: 'FREQ=WEEKLY;INTERVAL=2' })).toString('base64url');
  const o = await fetch(base + '/v1/ics?e=' + one); assert.equal(o.status, 200); assert.match(o.headers.get('content-type'), /text\/calendar/); const ot = await o.text();
  assert.ok(ot.includes('RRULE:FREQ=WEEKLY;INTERVAL=2')); assert.ok(!ot.includes('evil')); assert.equal((await fetch(base + '/v1/ics?e=junk')).status, 400); ok('кнопка «В календарь»: одна тренировка по ссылке, повтор, без чужих адресов');
  q = await api('POST', '/v1/cal', C.token, {}); assert.notEqual(q.b.path, path); await api('DELETE', '/v1/account', C.token); assert.equal((await fetch(base + q.b.path)).status, 404); ok('календарь: удаление аккаунта убивает ссылку');
}
// 15. личная ссылка клиенту
{
  const app3 = createApp({ db, secret: 'z'.repeat(40), sms: { send: async (p, t) => { lastSms = { p, t }; } }, phoneAuth: true });
  const s3 = http.createServer(app3.handler); await new Promise((r) => s3.listen(0, r)); const b3 = 'http://127.0.0.1:' + s3.address().port;
  const call = async (m, p, tok, body) => { const r = await fetch(b3 + p, { method: m, headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { s: r.status, b: await r.json().catch(() => ({})) }; };
  const device = async (n) => (await call('POST', '/v1/auth/device', null, { deviceId: ('lnk' + n).padEnd(20, 'x') })).b;
  const T = await device('coach'); const cid = crypto.randomUUID();
  await db.query("UPDATE users SET role='coach' WHERE id=$1", [T.userId]); await db.query("INSERT INTO coaches(user_id, display_name, invite_code) VALUES($1,'Валерий','LNKCOACH')", [T.userId]);
  const prog = { key: 'prog:p1', kind: 'prog', name: 'Сила', data: { name: 'Сила', workouts: [{ name: 'День 1', ex: [] }] } };
  let r = await call('POST', '/v1/coach/invites', T.token, { localKey: 'loc1', name: 'Анна', items: [prog] });
  assert.equal(r.s, 200); assert.match(r.b.code, /^[A-Z2-9]{10}$/); const code = r.b.code, cab = r.b.userId;
  assert.equal((await call('POST', '/v1/coach/invites', T.token, { localKey: 'loc1', name: 'Анна', items: [prog] })).b.code, code); ok('ссылка клиенту: повторная отправка даёт ту же ссылку и тот же кабинет');
  r = await call('GET', '/v1/join/' + code); assert.equal(r.b.state, 'open'); assert.equal(r.b.coach, 'Валерий'); assert.equal(r.b.items[0].name, 'Сила');
  assert.equal((await call('GET', '/v1/coach/invites', T.token)).b.invites[0].openedAt, null); ok('предпросмотр не тратит открытия и не считается «открыл»');
  const P1 = await device('p1');
  assert.equal((await call('POST', '/v1/join', P1.token, { code })).s, 400);
  assert.equal((await call('POST', '/v1/join', T.token, { code, consent: 'v1' })).b.error, 'coach_cannot_join');
  r = await call('POST', '/v1/join', P1.token, { code, consent: 'v1', deviceId: 'lnkp1'.padEnd(20, 'x') });
  assert.equal(r.s, 200); assert.equal(r.b.userId, cab); assert.equal(r.b.mode, 'cabinet'); assert.equal(r.b.linked, true); const K = r.b.token; ok('без согласия и тренеру нельзя; клиент попадает в свой кабинет');
  assert.equal((await device('p1')).userId, cab); ok('устройство запомнено: после истечения токена тот же кабинет');
  let inv = (await call('GET', '/v1/coach/invites', T.token)).b.invites[0]; assert.ok(inv.openedAt); assert.equal(inv.linked, true); assert.equal(inv.last, null); ok('тренер видит «открыл»');
  r = await call('GET', '/v1/coach/clients', T.token); assert.equal(r.b.clients.length, 1); assert.equal(r.b.clients[0].sent.title, 'Сила'); assert.equal(r.b.clients[0].sent.seenAt, null);
  await call('POST', '/v1/me/seen', K, {}); assert.ok((await call('GET', '/v1/coach/clients', T.token)).b.clients[0].sent.seenAt); ok('отметка «увидел» у отправленной программы');
  await call('POST', '/v1/sync', K, { sessions: [{ id: 's1', d: new Date().toISOString().slice(0, 10), wn: 'День 1', pct: 100, ex: [] }], weights: [{ d: '2026-01-10', v: 71 }] });
  assert.ok((await call('GET', '/v1/coach/invites', T.token)).b.invites[0].last); ok('тренер видит, что клиент тренировался');
  await call('POST', '/v1/coach/invites', T.token, { localKey: 'loc1', name: 'Анна', items: [{ ...prog, key: 'prog:p2', name: 'Ноги' }] });
  r = await call('GET', '/v1/events?since=0', K); assert.equal(r.b.events.filter((e) => e.type === 'coach.program').length, 2); ok('подключённому клиенту новая программа приходит сразу, без повторов старой');
  const P2 = await device('p2'); r = await call('POST', '/v1/join', P2.token, { code, consent: 'v1' }); assert.equal(r.b.userId, cab);
  r = await call('GET', '/v1/me/data', r.b.token); assert.equal(r.b.sessions.length, 1); assert.equal(r.b.weights[0].v, 71); ok('второе открытие (другой телефон): тот же кабинет с историей');
  assert.equal((await call('POST', '/v1/join', (await device('p3')).token, { code, consent: 'v1' })).s, 200);
  assert.equal((await call('POST', '/v1/join', (await device('p4')).token, { code, consent: 'v1' })).b.error, 'link_used'); ok('не больше 3 открытий');
  assert.equal((await call('GET', '/v1/coach/clients', T.token)).b.clients.length, 1); ok('повторные открытия не задваивают клиента');
  // вход по номеру закрывает ссылку и возвращает всё на новом устройстве
  const login = async (tok, phone) => {   // свежий экземпляр: защита от частых СМС не мешает повторному входу в тесте
    await db.query('DELETE FROM otps');
    const ap = createApp({ db, secret: 'z'.repeat(40), sms: { send: async (p, t) => { lastSms = { p, t }; } }, phoneAuth: true }); const sv = http.createServer(ap.handler); await new Promise((r) => sv.listen(0, r));
    const post = async (p, tk, body) => (await fetch('http://127.0.0.1:' + sv.address().port + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(tk ? { authorization: 'Bearer ' + tk } : {}) }, body: JSON.stringify(body) })).json();
    await post('/v1/auth/phone/start', null, { phone }); const out = await post('/v1/auth/phone/verify', tok, { phone, code: String(lastSms.t).match(/\d{4,6}/)[0] }); sv.close(); ap.close(); return out;
  };
  let L = await login(K, '+79161112233'); assert.equal(L.userId, cab);
  r = await call('POST', '/v1/coach/invites', T.token, { localKey: 'loc1', name: 'Анна', items: [prog] }); assert.equal(r.b.bound, true);
  assert.equal((await call('POST', '/v1/join', (await device('p5')).token, { code: r.b.code, consent: 'v1' })).b.error, 'login_required'); ok('после входа кабинет по ссылке не открыть чужому');
  L = await login((await device('p6')).token, '+79161112233'); assert.equal(L.userId, cab); assert.equal((await call('GET', '/v1/me/data', L.token)).b.sessions.length, 1); ok('вход на новом телефоне возвращает кабинет и историю');
  // у человека уже был аккаунт с этим номером: кабинет из ссылки вливается в него
  const OLD = await login((await device('old')).token, '+79162223344');
  r = await call('POST', '/v1/coach/invites', T.token, { localKey: 'loc2', name: 'Борис', items: [prog] });
  const j = (await call('POST', '/v1/join', (await device('new')).token, { code: r.b.code, consent: 'v1' })).b;
  await call('POST', '/v1/sync', j.token, { sessions: [{ id: 'sB', d: '2026-02-02', ex: [] }] });
  const m = await login(j.token, '+79162223344'); assert.equal(m.userId, OLD.userId);
  assert.equal((await call('GET', '/v1/me/data', m.token)).b.sessions.length, 1);
  assert.equal((await call('GET', '/v1/me', m.token)).b.coach.name, 'Валерий'); ok('прежний аккаунт получает тренировки, программу и связь с тренером');
  // человек со своими данными не теряет их: программа приходит в его аккаунт
  const own = await device('own'); r = await call('POST', '/v1/coach/invites', T.token, { localKey: 'loc3', name: 'Вера', items: [prog] });
  const a = (await call('POST', '/v1/join', own.token, { code: r.b.code, consent: 'v1', hasData: true })).b; assert.equal(a.mode, 'attach'); assert.equal(a.userId, own.userId); ok('устройство с данными: остаётся свой аккаунт, программа добавлена');
  // удаление клиента тренером гасит ссылку
  await call('DELETE', '/v1/coach/clients/' + own.userId, T.token); assert.equal((await call('GET', '/v1/join/' + r.b.code)).s, 404); ok('удалённый клиент: ссылка не работает');
  s3.close(); app3.close();
}

{
  const T = await dev(41), K = await dev(42);
  const tc = await api('POST', '/v1/coach/claim', T.token, { code: CODE, displayName: 'Валерий' });
  let q = tc.s === 200 ? tc : null;
  if (!q) { q = await api('POST', '/v1/coach/claim', B.token, { code: CODE }); }
  const tt = q.b.token || T.token, inviteCode = q.b.invite;
  await api('POST', '/v1/link', K.token, { code: inviteCode, consent: 'v1' });
  const kid = (await api('GET', '/v1/me', K.token)).b.userId || (await api('GET', '/v1/me', K.token)).b.id;
  const day = new Date(Date.now() + 2 * 86400e3).toISOString().slice(0, 10);
  const path = '/v1/coach/clients/' + kid + '/online', body = { d: day, t: '19:00', mins: 60, link: 'https://zoom.us/j/123456', note: 'Петли TRX' };
  assert.equal((await api('POST', path, tt, { ...body, link: 'javascript:alert(1)' })).s, 400);
  assert.equal((await api('POST', path, tt, { ...body, d: '2020-01-01' })).s, 400);
  assert.equal((await api('POST', path, K.token, body)).s, 403);
  assert.equal((await api('POST', path, tt, body)).s, 200);
  assert.equal((await api('POST', path, tt, body)).s, 409);
  let l = (await api('GET', '/v1/online', K.token)).b.list; assert.equal(l.length, 1); assert.equal(l[0].coach, false); assert.equal(l[0].link, 'https://zoom.us/j/123456');
  assert.equal((await api('GET', '/v1/online', tt)).b.list.filter((x) => x.id === l[0].id)[0].coach, true); ok('онлайн-тренировка: назначение, проверки, видна обоим');
  const feed = await api('POST', '/v1/cal', K.token, { events: [] });
  const txt = (await (await fetch(base + feed.b.path)).text()).replace(/\r\n /g, '');
  assert.ok(txt.includes('URL:https://zoom.us/j/123456')); assert.ok(txt.includes('DTSTART:' + day.replace(/-/g, '') + 'T160000Z'));
  assert.equal((await fetch(base + '/v1/online/' + l[0].key + '.ics')).status, 200); ok('онлайн-тренировка в календаре: ссылка и московское время');
  assert.equal((await api('DELETE', '/v1/coach/online/' + l[0].id, K.token)).s, 403);
  assert.equal((await api('DELETE', '/v1/coach/online/' + l[0].id, tt)).s, 200);
  assert.equal((await api('GET', '/v1/online', K.token)).b.list.length, 0);
  assert.ok(!(await (await fetch(base + feed.b.path)).text()).includes('zoom.us')); ok('отмена убирает тренировку у клиента и из календаря');
}

// ===== Видео: загрузка частями, обработка, доступ =====
{
  const { spawnSync, execFile } = await import('node:child_process'); const fs = await import('node:fs'); const os = await import('node:os'); const pth = await import('node:path');
  if (spawnSync('ffmpeg', ['-version']).status !== 0) console.log('— видео: ffmpeg не установлен, проверки пропущены');
  else {
    const dir = fs.mkdtempSync(pth.join(os.tmpdir(), 'fv-')), src = (n, size, extra = []) => { const f = pth.join(dir, n); spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=' + size + ':rate=30:duration=4', '-f', 'lavfi', '-i', 'sine=duration=4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', ...extra, '-shortest', f]); return fs.readFileSync(f); };
    const A2 = createApp({ db, secret: 'x'.repeat(40), video: { dir: pth.join(dir, 'store') }, log: () => {} }); await A2.video.ready;
    const S2 = http.createServer(A2.handler); await new Promise((r) => S2.listen(0, r)); const B2 = 'http://127.0.0.1:' + S2.address().port;
    const jar = new Map(), ck = (t) => Object.entries(jar.get(t) || {}).map(([k, v]) => k + '=' + v).join('; ');      // у каждого устройства свои cookie
    const q = async (method, p, tok, body, raw) => { const r = await fetch(B2 + p, { method, headers: { ...(raw ? {} : { 'content-type': 'application/json' }), ...(tok ? { authorization: 'Bearer ' + tok } : {}), cookie: ck(tok) }, body: raw || (body ? JSON.stringify(body) : undefined) }); const b = await r.json().catch(() => ({})), sc = r.headers.get('set-cookie'); if (sc) { assert.match(sc, /HttpOnly; Secure; SameSite=Strict/); const t = tok || b.token, [k, v] = sc.split(';')[0].split('='); jar.set(t, { ...jar.get(t), [k]: v }); } return { s: r.status, b }; };
    const dev = async (d) => (await q('POST', '/v1/auth/device', null, { deviceId: d })).b.token;
    const ct = await dev('video-coach-device-000001'), kt = await dev('video-client-device-00001');
    const cid = JSON.parse(Buffer.from(ct.split('.')[0], 'base64url')).sub; await db.query("UPDATE users SET role='coach' WHERE id=$1", [cid]); await db.query("INSERT INTO coaches(user_id, code_id, invite_code) SELECT $1, min(id), 'VIDEOQA2' FROM coach_codes", [cid]);
    // владелец закрепляет студию за телефоном
    const K1 = softKey(); await db.query('UPDATE coach_codes SET owner=(id=(SELECT min(id) FROM coach_codes))');
    assert.equal((await q('GET', '/v1/studio', ct)).b.error, 'owner_setup'); assert.deepEqual((await q('GET', '/v1/owner', ct)).b, { owner: true, setup: false, open: false, fresh: false });
    assert.equal((await q('POST', '/v1/owner/key/start', ct, {})).b.error, 'bad_code'); assert.equal((await q('POST', '/v1/owner/key/start', kt, { code: CODE })).b.error, 'owner_only'); ok('ключ владельца: без кода и у клиента не создаётся');
    const mk = async (t, K, code) => q('POST', '/v1/owner/key', t, { response: K.create((await q('POST', '/v1/owner/key/start', t, { code })).b) });
    const openS = async (t, K) => q('POST', '/v1/owner/open', t, { response: K.get((await q('POST', '/v1/owner/open/start', t, {})).b) });
    assert.equal((await mk(ct, softKey({ uv: false }), CODE)).s, 403); assert.equal((await mk(ct, softKey({ origin: 'https://appf0rma.pro' }), CODE)).s, 403); ok('ключ владельца: без Face ID и с поддельного сайта не принимается');
    const made = await mk(ct, K1, CODE); assert.equal(made.s, 200); assert.equal(made.b.codes.length, 8); const CODES = made.b.codes; assert.equal((await q('GET', '/v1/studio', ct)).s, 200); ok('ключ владельца: создан, студия открыта на этом телефоне, выданы 8 запасных кодов');
    const put = async (tok, name, buf, meta) => { const u = await q('POST', '/v1/video/up', tok, { name, size: buf.length }); assert.equal(u.s, 200); const half = buf.length >> 1; let r = await q('PUT', '/v1/video/up/' + u.b.id + '?off=0', tok, null, buf.subarray(0, half)); assert.equal(r.b.off, half);
      assert.equal((await q('PUT', '/v1/video/up/' + u.b.id + '?off=0', tok, null, buf.subarray(0, 10))).s, 409); assert.equal((await q('POST', '/v1/video/up/' + u.b.id + '/done', tok, meta)).s, 409);
      const again = await q('POST', '/v1/video/up', tok, { name, size: buf.length }); assert.equal(again.b.id, u.b.id); assert.equal(again.b.off, half);
      r = await q('PUT', '/v1/video/up/' + u.b.id + '?off=' + half, tok, null, buf.subarray(half)); assert.equal(r.b.off, buf.length); assert.equal((await q('POST', '/v1/video/up/' + u.b.id + '/done', tok, meta)).s, 200); return u.b.id; };
    const wait = async (id) => { for (let i = 0; i < 240; i++) { const v = (await q('GET', '/v1/coach/video', ct)).b.list.find((x) => x.id === id); if (v.status === 'ready' || v.status === 'error') return v; await new Promise((r) => setTimeout(r, 250)); } throw new Error('обработка не закончилась'); };
    assert.equal((await q('POST', '/v1/video/up', kt, { name: 'a.mov', size: 5 })).s, 403); assert.equal((await q('GET', '/v1/coach/video', kt)).s, 403); ok('видео: загружать и смотреть список может только тренер');
    await db.query('UPDATE coach_codes SET owner=false'); for (const [m, p] of [['GET', '/v1/coach/video'], ['POST', '/v1/coach/video/pair'], ['POST', '/v1/video/up']]) assert.equal((await q(m, p, ct, m === 'POST' ? { name: 'a.mov', size: 5 } : undefined)).s, 403);
    assert.equal((await q('GET', '/v1/video', ct)).b.own, false); await db.query('UPDATE coach_codes SET owner=true'); assert.equal((await q('GET', '/v1/video', ct)).b.own, true); ok('видео: другой тренер без прав владельца ничего не видит и не загружает');
    const ex = await put(ct, 'Присед.mov', src('a.mov', '360x640'), { kind: 'ex', exId: '77', title: 'Присед' }); const ev = await wait(ex); assert.equal(ev.status, 'ready', ev.err); ok('видео: загрузка частями продолжается после обрыва, техника обработана');
    assert.equal((await q('GET', '/v1/video', kt)).b.ex['77'], undefined); const link = (await q('GET', '/v1/video', ct)).b.ex['77'].src;
    assert.equal((await q('PUT', '/v1/coach/video/' + ex, ct, { pub: true })).s, 200); assert.ok((await q('GET', '/v1/video', kt)).b.ex['77'].src); ok('видео: клиент видит технику только после «Показать клиентам»');
    let r = await fetch(B2 + link, { headers: { range: 'bytes=0-99' } }); assert.equal(r.status, 206); assert.equal((await r.arrayBuffer()).byteLength, 100); assert.match(r.headers.get('content-range'), /^bytes 0-99\/\d+$/);
    assert.equal((await fetch(B2 + link.replace(/\/f\/./, '/f/x'))).status, 403); assert.equal((await fetch(B2 + link.replace('v.mp4', '..%2f..%2fup'))).status, 404); assert.equal((await q('GET', '/v1/me', link.split('/')[4])).s, 401); ok('видео: отдача частями; чужая подпись, обход папок и вход по ссылке не работают');
    const pc = (await q('POST', '/v1/coach/video/pair', ct)).b.code; assert.equal((await q('POST', '/v1/coach/video/pair', kt)).s, 403); const mt = (await q('POST', '/v1/video/pair', null, { code: pc.toLowerCase() })).b.token; assert.ok(mt); assert.equal((await q('POST', '/v1/video/pair', null, { code: pc })).s, 403); assert.equal((await q('GET', '/v1/me', mt)).s, 401); assert.equal((await q('GET', '/v1/coach/clients', mt)).s, 401); ok('видео: код для Mac одноразовый и даёт доступ только к видео');
    const ls = await put(mt, 'Урок 1.mp4', src('b.mp4', '1280x720'), { kind: 'lesson', course: 'TRX Mobility', title: 'Плечи', desc: 'Верх', sort: 1 }); const lv = await wait(ls); assert.equal(lv.status, 'ready', lv.err);
    assert.equal((await q('GET', '/v1/video', kt)).b.courses.length, 0); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 403); const op = (await q('GET', '/v1/video/open/' + ls, ct)).b; assert.deepEqual(op.q, ['720', '480']);
    const ms = await (await fetch(B2 + op.base + 'master.m3u8')).text(); assert.ok(ms.includes('RESOLUTION=1280x720')); const pl = await (await fetch(B2 + op.base + '720/index.m3u8')).text(); assert.ok(pl.includes('METHOD=AES-128,URI="../key"')); const CK = { cookie: ck(ct) }; assert.equal((await (await fetch(B2 + op.base + 'key', { headers: CK })).arrayBuffer()).byteLength, 16);
    const seg = Buffer.from(await (await fetch(B2 + op.base + '720/s0000.ts')).arrayBuffer()); assert.notEqual(seg[0], 0x47); const dec = await new Promise((ok2) => execFile('ffprobe', ['-v', 'error', '-headers', 'Cookie: ' + CK.cookie + '\r\n', '-allowed_extensions', 'ALL', '-show_entries', 'format=duration', '-of', 'csv=p=0', B2 + op.base + 'master.m3u8'], (e, o) => ok2(String(o || e)))); assert.ok(Math.abs(parseFloat(dec) - 4) < .5, dec); ok('видео: урок закрыт для клиента, кусочки зашифрованы, по ссылке тренера играет');
    const bd = await put(ct, 'плохой.mov', Buffer.from('это не видео, а текст'), { kind: 'ex', exId: '78' }); assert.equal((await wait(bd)).status, 'error');
    // студия: карточка, доступ, замок на содержимое
    {
      const st = async (id) => (await q('GET', '/v1/shop', kt)).b.list.find((x) => x.id === id); const kid = JSON.parse(Buffer.from(kt.split('.')[0], 'base64url')).sub;
      for (const [m, p] of [['GET', '/v1/studio'], ['POST', '/v1/studio/products'], ['PUT', '/v1/studio/products/x'], ['POST', '/v1/studio/products/x/grant'], ['DELETE', '/v1/studio/products/x'], ['POST', '/v1/studio/products/x/state'], ['GET', '/v1/studio/products/x/people'], ['POST', '/v1/studio/products/x/pic']]) assert.equal((await q(m, p, kt, m === 'GET' ? undefined : { type: 'gym', data: { name: 'a' } })).s, 403, m + p);
      ok('студия: клиенту закрыты все действия');
      const w = (id, wk) => ({ id, name: 'Тр ' + id, wk, ex: [{ id: '269', mode: 'kg', sets: [{ v: 12, w: '', t: 30, rest: 60 }] }] });
      const data = { name: 'База', pitch: 'П', gets: ['раз', ''], faq: [{ q: 'в', a: 'о' }, { q: 'x' }], price: '2490', workouts: [w('a', 1), w('b', 2)], free: true, junk: 1 };
      assert.equal((await q('POST', '/v1/studio/products', ct, { type: 'gym', data: { ...data, buy: 'javascript:alert(1)' } })).s, 400);
      const g = (await q('POST', '/v1/studio/products', ct, { type: 'gym', data })).b; assert.equal(g.st, 'me'); assert.deepEqual(g.gets, ['раз']); assert.equal(g.faq.length, 1); assert.equal(g.junk, undefined);
      assert.equal(await st(g.id), undefined); assert.equal((await q('PUT', '/v1/studio/products/' + g.id, ct, { rev: 1, data: { ...data, name: 'База 2' } })).b.rev, 2); assert.equal((await q('PUT', '/v1/studio/products/' + g.id, ct, { rev: 1, data })).s, 409); ok('студия: черновик не виден клиенту, правка с двух устройств не затирается');
      await q('POST', '/v1/studio/products/' + g.id + '/state', ct, { st: 'sale' }); let c = await st(g.id); assert.equal(c.own, false); assert.equal(c.workouts[0].ex.length, 1); assert.equal(c.workouts[1].ex.length, 0); assert.equal(c.workouts[1].n, 1); ok('студия: до покупки открыта только бесплатная тренировка, остальные приходят без упражнений');
      assert.equal((await q('POST', '/v1/studio/products/' + g.id + '/grant', ct, { userId: kid })).s, 404); await db.query("INSERT INTO links(coach_id,client_id,status,consent_v) VALUES($1,$2,'active','t')", [cid, kid]);
      assert.equal((await q('POST', '/v1/studio/products/' + g.id + '/grant', ct, { userId: kid, days: 30 })).s, 200); c = await st(g.id); assert.equal(c.own, true); assert.equal(c.workouts[1].ex.length, 1); assert.equal((await q('GET', '/v1/studio/products/' + g.id + '/people', ct)).b.list.find((x) => x.id === kid).on, true);
      assert.equal((await q('DELETE', '/v1/studio/products/' + g.id, ct)).s, 409); await db.query("UPDATE grants SET until=now()-interval '1 day'"); assert.equal((await st(g.id)).own, false); ok('студия: выданный доступ открывает программу и закрывается по сроку');
      const co = (await q('GET', '/v1/studio', ct)).b.list.find((x) => x.type === 'course'); assert.equal(co.lessons.length, 1); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 403); await q('POST', '/v1/studio/products/' + co.id + '/state', ct, { st: 'sale' }); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 403);
      await q('PUT', '/v1/coach/video/' + ls, ct, { free: true }); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 200); await q('PUT', '/v1/coach/video/' + ls, ct, { free: false }); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 403);
      await q('POST', '/v1/studio/products/' + co.id + '/grant', ct, { userId: kid }); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 200); assert.equal((await q('GET', '/v1/video', kt)).b.courses.length, 1); await q('POST', '/v1/studio/products/' + co.id + '/grant', ct, { userId: kid, on: false }); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 403); ok('студия: урок открывается бесплатно или по доступу, после закрытия снова заперт');
      const t1 = await put(ct, 'трейлер.mov', src('t.mov', '640x360'), { kind: 'trailer', prod: co.id }); assert.equal((await wait(t1)).status, 'ready'); assert.ok((await st(co.id)).trailer.src); assert.ok(fs.existsSync(pth.join(dir, 'store', 'programmy', co.id, 'treyler', t1, 'v.mp4'))); assert.ok(fs.existsSync(pth.join(dir, 'store', 'programmy', co.id, 'uroki', ls, 'master.m3u8'))); assert.ok(fs.existsSync(pth.join(dir, 'store', 'tehnika', '77', ex, 'v.mp4'))); ok('студия: техника, уроки и трейлер лежат в своих папках');
      const jp = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300)]); const pc2 = await q('POST', '/v1/studio/products/' + co.id + '/pic', ct, null, jp); assert.equal(pc2.s, 200); assert.equal((await fetch(B2 + pc2.b.url)).status, 200); assert.equal((await q('POST', '/v1/studio/products/' + co.id + '/pic', ct, null, Buffer.from('<svg onload=1>'.repeat(20)))).s, 400); ok('студия: фото только JPEG');
      const tp = (await q('POST', '/v1/studio/products', ct, { type: 'gym', data, id: 'tpl-core20' })).b; assert.equal(tp.st, 'sale'); await q('POST', '/v1/studio/products/tpl-core20/state', ct, { st: 'me' }); assert.deepEqual((await q('GET', '/v1/shop', kt)).b.hide, ['tpl-core20']); ok('студия: встроенную программу можно изменить и снять с продажи');
      // оборудование тренировки и Forma Плюс
      const cur = (await q('GET', '/v1/studio', ct)).b.list.find((x) => x.id === g.id); cur.workouts[1].eqs = ['dumbbell', 'bad']; cur.workouts[1].eqx = ['Скамья', '']; assert.equal((await q('PUT', '/v1/studio/products/' + g.id, ct, { rev: cur.rev, data: cur })).s, 200); const lk = (await st(g.id)).workouts[1]; assert.deepEqual([lk.eqs, lk.eqx, lk.ex.length], [['dumbbell'], ['Скамья'], 0]);
      await q('PUT', '/v1/coach/video/' + ls, ct, { eqs: ['trx'], eqx: ['Коврик'] }); assert.deepEqual((await st(co.id)).lessons[0].eqs, ['trx']); ok('студия: у каждой тренировки и урока своё оборудование, видно до покупки');
      assert.equal((await q('POST', '/v1/plus/trial', kt)).s, 409); assert.equal((await q('PUT', '/v1/studio/plus', kt, { trial: true })).s, 403); assert.equal((await q('PUT', '/v1/studio/plus', ct, { trial: true, price: 1490 })).s, 200);
      await db.query('UPDATE users SET phone=NULL WHERE id=$1', [kid]); assert.equal((await q('POST', '/v1/plus/trial', kt)).b.error, 'need_login'); await db.query("UPDATE users SET phone='+79990001122' WHERE id=$1", [kid]);
      assert.equal((await q('GET', '/v1/plus', kt)).b.trial, true); assert.equal((await q('POST', '/v1/plus/trial', kt)).s, 200); let pg = await st(g.id); assert.equal(pg.own, true); assert.ok(Math.abs(pg.until - Date.now() - 7 * 864e5) < 60000); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 200); assert.equal((await q('POST', '/v1/plus/trial', kt)).s, 409); ok('плюс: 7 дней открывают все программы и уроки, без входа не выдаётся');
      await db.query("UPDATE grants SET until=now()-interval '1 minute' WHERE product_id='*'"); assert.equal((await st(g.id)).own, false); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 403); assert.equal((await q('POST', '/v1/plus/trial', kt)).b.error, 'trial_used');
      await db.query("DELETE FROM grants WHERE user_id=$1", [kid]); assert.equal((await q('POST', '/v1/plus/trial', kt)).b.error, 'trial_used'); assert.equal((await q('GET', '/v1/plus', kt)).b.used, true); ok('плюс: через 7 дней всё закрывается само, второй раз на тот же номер не выдаётся');
      assert.equal((await q('POST', '/v1/studio/products/plus/grant', ct, { userId: kid, days: 30 })).s, 200); assert.equal((await st(g.id)).own, true); await q('POST', '/v1/studio/products/plus/grant', ct, { userId: kid, on: false }); assert.equal((await st(g.id)).own, false); ok('плюс: владелец может открыть и закрыть вручную');
      let pc = (await q('GET', '/v1/plus', kt)).b; assert.deepEqual([pc.price, pc.year, pc.trio, pc.buyTrio], [1490, 9900, 6900, '']);
      assert.equal((await q('PUT', '/v1/studio/plus', ct, { trial: true, price: 1490, buyYear: 'javascript:1' })).s, 400); assert.equal((await q('PUT', '/v1/studio/plus', ct, { trial: true, price: 1490, buyYear: 'https://pay.ru/y', buyTrio: 'https://pay.ru/3' })).s, 200);
      await q('PUT', '/v1/studio/plus', ct, { trial: true, price: 1490 }); pc = (await q('GET', '/v1/shop', kt)).b.plus; assert.deepEqual([pc.year, pc.buyYear, pc.trio, pc.buyTrio], [9900, 'https://pay.ru/y', 6900, 'https://pay.ru/3']); ok('плюс: год и три программы, ссылки проверяются, старая студия их не стирает');
      const sn = (await q('POST', '/v1/studio/products', ct, { type: 'course', id: 'tpl-start-home', st: 'soon', data: { name: 'Старт дома', price: 3900, free: true } })).b; assert.equal(sn.st, 'soon'); let sv = (await q('GET', '/v1/shop', kt)).b; const sc = sv.list.find((x) => x.id === sn.id); assert.deepEqual([sc.st, sc.own, sv.hide.includes(sn.id)], ['soon', false, false]);
      await q('POST', '/v1/studio/products/plus/grant', ct, { userId: kid, days: 30 }); assert.equal((await q('GET', '/v1/shop', kt)).b.list.find((x) => x.id === sn.id).own, false); await q('POST', '/v1/studio/products/plus/grant', ct, { userId: kid, on: false });
      const sg = (await q('POST', '/v1/studio/products', ct, { type: 'gym', st: 'soon', data: { name: 'Зал', free: true, workouts: [{ name: 'А', ex: [{ id: '1', sets: [{ v: 5 }] }] }] } })).b; const sw = (await q('GET', '/v1/shop', kt)).b.list.find((x) => x.id === sg.id).workouts[0]; assert.deepEqual([sw.name, sw.n, sw.ex.length, !!sw.free], ['А', 1, 0, false]);
      assert.equal((await q('POST', '/v1/studio/products/' + sn.id + '/state', ct, { st: 'sale' })).s, 409); assert.equal((await q('POST', '/v1/studio/products/' + sn.id + '/state', ct, { st: 'me' })).s, 200); assert.equal((await q('GET', '/v1/shop', kt)).b.hide.includes(sn.id), true); await q('DELETE', '/v1/studio/products/' + sn.id, ct); await q('DELETE', '/v1/studio/products/' + sg.id, ct); ok('скоро: карточку видят все, содержание закрыто, Плюс не открывает, пустой курс не продать');
      // CRM и подарки
      for (const [m, p] of [['GET', '/v1/studio/crm'], ['PUT', '/v1/studio/people/' + kid], ['POST', '/v1/studio/people/' + kid + '/msg'], ['POST', '/v1/studio/products/' + g.id + '/gift'], ['GET', '/v1/studio/products/' + g.id + '/gift']]) assert.equal((await q(m, p, kt, m === 'GET' ? undefined : { text: 'x' })).s, 403, m + p);
      for (let i = 0; i < 3; i++) await q('POST', '/v1/shop/ev', kt, { id: g.id, k: 'open' }); await q('POST', '/v1/shop/ev', ct, { id: g.id, k: 'open' }); assert.equal((await q('POST', '/v1/shop/ev', kt, { id: g.id, k: 'hack' })).s, 400);
      await q('POST', '/v1/studio/products/' + g.id + '/grant', ct, { userId: kid, amount: 2490 }); await q('POST', '/v1/shop/ev', kt, { id: g.id, k: 'done', ref: 'a' });
      let crm = (await q('GET', '/v1/studio/crm?days=30', ct)).b; assert.equal(crm.m.open.v, 1); assert.equal(crm.m.open.d.length, 30); assert.equal(crm.m.open.d[29], 1); assert.equal(crm.m.sale.v, 1); assert.equal(crm.m.sum.v, 2490); assert.equal(crm.m.trial.v, 1); ok('crm: повторные просмотры и просмотры владельца не накручивают числа, продажа и сумма учтены');
      const me = crm.people.find((x) => x.id === kid); assert.equal(me.st, 'go'); assert.equal(me.spent, 2490); assert.deepEqual([me.items[0].done, me.items[0].all], [1, 2]); assert.equal(crm.products.find((x) => x.id === g.id).reach[0].n, 1);
      await q('PUT', '/v1/studio/people/' + kid, ct, { note: 'Любит TRX', nextAt: '2020-01-01', nextText: 'Позвонить' }); crm = (await q('GET', '/v1/studio/crm', ct)).b; assert.equal(crm.people[0].why, 'Позвонить'); assert.equal((await q('POST', '/v1/studio/people/' + kid + '/msg', ct, { text: 'Как дела?' })).s, 200); ok('crm: прогресс, заметка, напоминание и сообщение клиенту');
      const xt = await dev('video-gift-device-0000001'), yt = await dev('video-gift-device-0000002'); await q('POST', '/v1/shop/ev', xt, { id: g.id, k: 'open' }); crm = (await q('GET', '/v1/studio/crm', ct)).b; assert.equal(crm.anon, 1); assert.equal(crm.people.length, 1); ok('crm: чужие люди видны только числом, без имён');
      const gf = (await q('POST', '/v1/studio/products/' + g.id + '/gift', ct, { days: 30, label: 'Ольга', amount: 1000 })).b.code; assert.equal((await q('GET', '/v1/gift/' + gf)).b.name, 'База 2'); assert.equal((await q('POST', '/v1/gift/' + gf + '/claim', ct)).s, 409);
      assert.equal((await q('POST', '/v1/gift/' + gf + '/claim', xt)).s, 200); assert.equal((await q('POST', '/v1/gift/' + gf + '/claim', xt)).s, 200); assert.equal((await q('POST', '/v1/gift/' + gf + '/claim', yt)).b.error, 'gift_used');
      const xs = (await q('GET', '/v1/shop', xt)).b.list.find((x) => x.id === g.id); assert.equal(xs.own, true); assert.ok(xs.until < Date.now() + 31 * 864e5); assert.equal((await q('GET', '/v1/shop', yt)).b.list.find((x) => x.id === g.id).own, false); assert.equal(Number((await db.query("SELECT count(*) AS n FROM sales WHERE src='gift'")).rows[0].n), 1); ok('подарок: открывает программу одному человеку и только один раз');
      const g2 = (await q('POST', '/v1/studio/products/plus/gift', ct, { days: 7 })).b.code; await q('DELETE', '/v1/studio/gift/' + g2, ct); assert.equal((await q('POST', '/v1/gift/' + g2 + '/claim', yt)).s, 404); const g3 = (await q('POST', '/v1/studio/products/' + g.id + '/gift', ct, {})).b.code; await q('POST', '/v1/gift/' + g3 + '/claim', xt); assert.equal((await q('GET', '/v1/shop', xt)).b.list.find((x) => x.id === g.id).until, 0); ok('подарок: отзывается владельцем, «навсегда» сильнее срока');
      // статистика программы и отзывы
      const sp = '/v1/studio/products/' + g.id + '/stats?days='; assert.equal((await q('GET', sp + '30', kt)).s, 403); assert.equal((await q('POST', '/v1/reviews', yt, { tpl: g.id, stars: 1, text: 'фу' })).s, 403);
      assert.equal((await q('POST', '/v1/reviews', kt, { tpl: g.id, stars: 4, text: 'Хорошо', likes: ['Хочу ещё', 'взлом'], show: true, name: 'Анна', eff: 7, improve: 'болит колено' })).s, 200); await q('POST', '/v1/reviews', xt, { tpl: g.id, stars: 1, text: 'Плохо' });
      let pub = (await q('GET', '/v1/reviews?tpl=' + g.id)).b; assert.equal(pub.n, 2); assert.equal(pub.avg, 2.5); assert.equal(pub.items.length, 0); let s1 = (await q('GET', sp + '30', ct)).b; assert.equal(s1.reviews.wait, 2); assert.equal(s1.reviews.ideas[0].flag, true); assert.deepEqual(s1.reviews.likes, [{ t: 'Хочу ещё', n: 1 }]);
      const [r1, r2] = ['Анна', ''].map((nm) => s1.reviews.items.find((x) => x.name === nm).id); assert.equal((await q('PUT', '/v1/studio/reviews/' + r1, kt, { status: 'pub' })).s, 403); await q('PUT', '/v1/studio/reviews/' + r1, ct, { status: 'pub', reply: 'Спасибо' }); await q('PUT', '/v1/studio/reviews/' + r2, ct, { status: 'hid' });
      pub = (await q('GET', '/v1/reviews?tpl=' + g.id)).b; assert.equal(pub.items.length, 1); assert.equal(pub.items[0].reply, 'Спасибо'); assert.equal(pub.avg, 2.5); ok('отзывы: только от владельцев программы, текст после проверки, скрытый отзыв не меняет средний балл');
      assert.equal(s1.money.sum, 3490); assert.equal(s1.money.sale, 2); assert.equal(s1.money.avg, 1745); assert.equal(s1.bars.length, 10); assert.deepEqual([s1.path[0].n, s1.path[0].again], [1, 0]); assert.equal(s1.series.sum.reduce((a, b) => a + b, 0), 3490); assert.equal(s1.funnel.open, 2); assert.equal(s1.learn.have, 2); assert.equal(s1.learn.started, 1); assert.equal(s1.learn.avg, 50); assert.equal(s1.path[0].done, 1); assert.equal(s1.toBuy, 0);
      await db.query("UPDATE sales SET created_at=now()-interval '200 days' WHERE amount=2490"); s1 = (await q('GET', sp + '30', ct)).b; assert.equal(s1.money.sum, 1000); assert.equal((await q('GET', sp + '365', ct)).b.money.sum, 3490); const sa = (await q('GET', sp + '0', ct)).b; assert.equal(sa.money.sum, 3490); assert.equal(sa.unit, 'month'); assert.equal(sa.series.sum.reduce((a, b) => a + b, 0), 3490); assert.equal(sa.prev, null); ok('статистика: деньги, путь покупателя, занятия за 30 дней, год и всё время сходятся'); assert.equal((await q('GET', sp + '365', ct)).b.bars.length, 12);
      // подписка: четыре человека с известной историей
      assert.equal((await q('GET', '/v1/studio/plus/stats?days=30', kt)).s, 403); await db.query('DELETE FROM plus_log'); await db.query("DELETE FROM sales WHERE product_id='*'"); await db.query("DELETE FROM grants WHERE product_id='*'"); await db.query("DELETE FROM shop_ev WHERE k='done'");
      const U = []; for (let i = 0; i < 4; i++) { const t = await dev('plus-stat-device-000000' + i); U.push((await db.query('SELECT id FROM users ORDER BY created_at DESC LIMIT 1')).rows[0].id); }
      const lg = async (u, src, amount, days, ago) => { await db.query(`INSERT INTO plus_log(user_id,src,amount,days,until,at) VALUES($1,$2,$3,$4,now()+make_interval(days=>$5::int),now()-make_interval(days=>$6::int))`, [u, src, amount, days, (days || 0) - ago, ago]); if (amount) await db.query("INSERT INTO sales(product_id,user_id,amount,src,created_at) VALUES('*',$1,$2,'hand',now()-make_interval(days=>$3::int))", [u, amount, ago]); };
      await lg(U[0], 'trial', 0, 7, 50); await lg(U[0], 'hand', 1490, 30, 43); await lg(U[0], 'hand', 1490, 30, 13); await lg(U[1], 'hand', 1490, 30, 40); await lg(U[2], 'trial', 0, 7, 3); await lg(U[3], 'gift', 0, 30, 5);
      for (const [u, ago] of [[U[0], 2], [U[0], 60], [U[2], 1]]) await db.query("INSERT INTO shop_ev VALUES($1,$2,'done','a',current_date-$3::int) ON CONFLICT DO NOTHING", [g.id, u, ago]);
      let ps = (await q('GET', '/v1/studio/plus/stats?days=30', ct)).b; assert.deepEqual(ps.now, { all: 3, paid: 1, trial: 1, gift: 1, month: 1490 }); assert.deepEqual(ps.total, { sum: 1490, neu: 0, gone: 1, trial: 1, all: 3 }); assert.deepEqual([ps.keep.due, ps.keep.again, ps.keep.pct], [2, 1, 50]); assert.equal(ps.prev.neu, 2); assert.equal(ps.prev.all, 2);
      assert.equal(ps.series.all.at(-1), 3); assert.equal(ps.series.sum.reduce((a, b) => a + b, 0), 1490); assert.deepEqual([ps.trial.n, ps.trial.used, ps.trial.paid], [1, 1, 0]); assert.deepEqual([ps.top[0].n, ps.top[0].people], [2, 2]); assert.deepEqual([ps.learn.active, ps.learn.never], [2, 1]);
      ps = (await q('GET', '/v1/studio/plus/stats?days=0', ct)).b; assert.equal(ps.total.sum, 4470); assert.equal(ps.trial.paid, 1); assert.equal(ps.keep.one, 2235); assert.equal(ps.total.neu, 2); assert.equal(ps.top[0].n, 2);
      await lg(U[0], 'gift', 0, 30, 1); assert.equal((await q('GET', '/v1/studio/plus/stats', ct)).b.now.paid, 1); await db.query("INSERT INTO plus_log(user_id,src,until) VALUES($1,'off',now())", [U[0]]); ps = (await q('GET', '/v1/studio/plus/stats?days=30', ct)).b; assert.equal(ps.now.paid, 0); assert.equal(ps.now.all, 2); assert.equal(ps.total.gone, 2); ok('плюс: люди, выручка, продления, уходы, пробные дни и занятия по подписке сходятся');
      await q('POST', '/v1/studio/products/plus/grant', ct, { userId: kid, days: 30, amount: 1490 }); assert.equal((await q('GET', '/v1/studio/plus/stats', ct)).b.now.paid, 1); await q('POST', '/v1/studio/products/plus/grant', ct, { userId: kid, on: false }); assert.equal((await q('GET', '/v1/studio/plus/stats', ct)).b.now.paid, 0); ok('плюс: доступ, открытый и закрытый вручную, попадает в историю подписки');
      await db.query('DELETE FROM grants'); 
      await db.query("DELETE FROM links WHERE client_id=$1", [kid]);
    }
    // ===== Защита: попытки взлома. Каждая проверка повторяет конкретную атаку =====
    {
      const sub = (t) => JSON.parse(Buffer.from(t.split('.')[0], 'base64url')).sub, kid = sub(kt);
      const ot = await dev('other-coach-device-000001'), oc = hashCode('Other-Coach-Code-77'); const ocid = (await db.query('INSERT INTO coach_codes(label,salt,hash,max_uses) VALUES($1,$2,$3,1) RETURNING id', ['другой', oc.salt, oc.hash])).rows[0].id;
      assert.equal((await q('POST', '/v1/coach/claim', ot, { code: 'Other-Coach-Code-77', displayName: 'Иван' })).s, 200);

      // 1. матрица прав: каждый адрес сервера, кто бы его ни вызвал
      const OPEN = ['/v1/auth/', '/v1/tg/hook/', '/v1/push/key', '/v1/join', '/v1/cal/', '/v1/online/', '/v1/ics', '/health', '/v1/video/f/', '/v1/video/pair', '/v1/studio/pic/', '/v1/gift/', '/v1/reviews'];
      const path = (re) => re.source.replace(/^\^|\$$/g, '').replace(/\\\//g, '/').replace(/\\\./g, '.').replace(/\(\[0-9a-f-\]\{36\}(\|others)?\)/g, '00000000-0000-4000-8000-000000000000').replace(/\(notes\|programs\)/, 'notes').replace(/\(\\d[^)]*\)/g, '1').replace(/\(\[\\w-\]\{\d+,\d+\}\)/g, 'xxxxxxxxxx').replace(/\(\[A-Z0-9\]\{12\}\)/, 'G23456789ABC').replace(/\(\[A-Za-z0-9\]\{12\}\)/, 'G23456789ABC');
      let all = 0, ownN = 0; const stray = [];
      for (const x of A2.routes) {
        const p = path(x.re); if (OPEN.some((o) => p.startsWith(o)) && !(p.startsWith('/v1/gift') && x.method === 'POST') && !(p === '/v1/reviews' && x.method === 'POST') && p !== '/v1/auth/logout') continue;
        assert.ok(x.re.test(p), 'путь не собран: ' + x.re); all++;
        const raw = x.raw ? Buffer.from('x') : null, b = x.method === 'GET' || x.method === 'DELETE' ? undefined : {};
        const a = await q(x.method, p, null, b, raw); if (a.s !== 401) stray.push(x.method + ' ' + p + ' без входа: ' + a.s);
        const fk = await q(x.method, p, kt.split('.')[0] + '.AAAA', b, raw); if (fk.s !== 401) stray.push(x.method + ' ' + p + ' с поддельным входом: ' + fk.s);
        if (/^\/v1\/(studio|coach\/video|owner\/|video\/up)/.test(p)) { ownN++; for (const [who, t] of [['клиент', kt], ['другой тренер', ot]]) { const z = await q(x.method, p, t, b, raw); if (z.s !== 403) stray.push(x.method + ' ' + p + ' ' + who + ': ' + z.s); } }
        else if (/^\/v1\/coach\/(?!claim)/.test(p)) { const z = await q(x.method, p, kt, b, raw); if (z.s !== 403) stray.push(x.method + ' ' + p + ' клиент: ' + z.s); }
      }
      assert.deepEqual(stray, []); assert.ok(all > 60 && ownN > 30, all + '/' + ownN); ok('права: ' + all + ' закрытых адресов не пускают без входа, ' + ownN + ' адресов владельца не пускают ни клиента, ни другого тренера');

      // 2. украден код владельца или весь кабинет: студия всё равно закрыта
      const thief = await dev('thief-device-00000000001'); await db.query('UPDATE coach_codes SET uses=max_uses WHERE owner'); assert.equal((await q('POST', '/v1/coach/claim', thief, { code: CODE })).s, 200);
      assert.equal((await q('GET', '/v1/studio', thief)).b.error, 'owner_locked'); assert.equal((await q('POST', '/v1/owner/key/start', thief, { code: CODE })).b.error, 'owner_locked'); assert.equal((await q('GET', '/v1/coach/clients', thief)).b.clients.length, 0); ok('украденный код владельца не открывает ни студию, ни список клиентов, ни новый ключ');
      const noCk = await fetch(B2 + '/v1/studio', { headers: { authorization: 'Bearer ' + ct } }); assert.equal(noCk.status, 403); assert.equal((await fetch(B2 + '/v1/studio', { headers: { cookie: ck(ct) } })).status, 401); assert.equal((await fetch(B2 + '/v1/studio', { headers: { authorization: 'Bearer ' + thief, cookie: ck(ct) } })).status, 403); ok('украденный вход без ключа, ключ без входа и чужой ключ не работают');
      const macCk = await fetch(B2 + '/v1/studio', { headers: { authorization: 'Bearer ' + mt } }); assert.equal(macCk.status, 403); assert.equal((await q('GET', '/v1/studio', mt)).s, 200); ok('Mac: скопированный вход без самого Mac бесполезен');

      // 3. подделка Face ID
      const ch = (await q('POST', '/v1/owner/open/start', thief, {})).b, good = K1.get(ch); K1.origin = 'https://forma-app.ru'; const phish = K1.get((await q('POST', '/v1/owner/open/start', thief, {})).b); K1.origin = 'http://localhost';
      assert.equal((await q('POST', '/v1/owner/open', thief, { response: phish })).s, 403); assert.equal((await openS(thief, softKey())).s, 403); const other = softKey(); other.id = K1.id; const fake = other.get((await q('POST', '/v1/owner/open/start', thief, {})).b); assert.equal((await q('POST', '/v1/owner/open', thief, { response: { ...fake, id: K1.id, rawId: K1.id } })).s, 403);
      assert.equal((await q('POST', '/v1/owner/open', ct, { response: good })).s, 403); ok('Face ID: поддельный сайт, чужой ключ, чужая подпись и чужое задание отклонены');
      const one = K1.get((await q('POST', '/v1/owner/open/start', ct, {})).b); assert.equal((await q('POST', '/v1/owner/open', ct, { response: one })).s, 200); assert.equal((await q('POST', '/v1/owner/open', ct, { response: one })).s, 403); ok('Face ID: перехваченный ответ второй раз не срабатывает');

      // 4. деньги, удаление и новые устройства: ещё раз Face ID
      const old = () => db.query("UPDATE owner_sessions SET fresh_at=now() - interval '11 minutes' WHERE user_id=$1", [sub(ct)]); await old();
      const g = (await q('POST', '/v1/studio/products', ct, { type: 'gym', data: { name: 'Цена', price: 2490, buy: 'https://pay.ru/a', workouts: [] } })).b; await old();
      for (const [m, p, b] of [['PUT', '/v1/studio/products/' + g.id, { rev: g.rev, data: { ...g, buy: 'https://vor.ru/pay' } }], ['PUT', '/v1/studio/products/' + g.id, { rev: g.rev, data: { ...g, price: 1 } }], ['DELETE', '/v1/studio/products/' + g.id], ['PUT', '/v1/studio/plus', { price: 1490, buy: 'https://vor.ru' }], ['PUT', '/v1/studio/plus', { price: 1490, buyYear: 'https://vor.ru' }], ['PUT', '/v1/studio/plus', { price: 1490, buyTrio: 'https://vor.ru' }], ['POST', '/v1/coach/video/pair', {}], ['POST', '/v1/owner/codes', {}], ['POST', '/v1/owner/key/start', {}], ['DELETE', '/v1/owner/key/' + K1.id]]) { const z = await q(m, p, ct, b); assert.equal(z.b.error, 'confirm', m + ' ' + p + ' ' + JSON.stringify(z.b)); }
      assert.equal((await q('PUT', '/v1/studio/products/' + g.id, ct, { rev: g.rev, data: { ...g, name: 'Цена 2' } })).s, 200); assert.equal((await openS(ct, K1)).s, 200); assert.equal((await q('DELETE', '/v1/studio/products/' + g.id, ct)).s, 200); ok('ссылка на оплату, цена, удаление, Mac, коды и ключи просят Face ID ещё раз, обычная правка нет');
      assert.equal((await q('DELETE', '/v1/owner/key/' + K1.id, ct)).b.error, 'last_key'); ok('последний ключ удалить нельзя');

      // 5. запасные коды
      assert.equal((await q('POST', '/v1/owner/rescue', thief, { code: 'AAAA-BBBB-CCCC' })).s, 403); assert.equal((await q('POST', '/v1/owner/rescue', kt, { code: CODES[0] })).s, 403);
      const np = await dev('new-phone-device-00000001'); assert.equal((await q('POST', '/v1/coach/claim', np, { code: CODE })).s, 200); assert.equal((await q('POST', '/v1/owner/rescue', np, { code: CODES[0].toLowerCase().replace(/-/g, ' ') })).s, 200); assert.equal((await q('GET', '/v1/studio', np)).s, 200); assert.equal((await q('POST', '/v1/owner/rescue', thief, { code: CODES[0] })).s, 403);
      const K2 = softKey(), m2 = await mk(np, K2); assert.equal(m2.s, 200); assert.equal(m2.b.codes, null); ok('новый телефон: запасной код открывает студию один раз и даёт создать новый ключ');
      for (let i = 0; i < 6; i++) r = await q('POST', '/v1/owner/rescue', thief, { code: 'AAAABBBBCC' + i + 'D' }); assert.equal(r.s, 429); ok('подбор запасных кодов блокируется');

      // 6. потерянный телефон
      const dv = (await q('GET', '/v1/owner/devices', np)).b; assert.ok(dv.devices.length >= 3); assert.equal(dv.codes, 7); assert.equal(dv.devices.filter((x) => x.me).length, 1); assert.ok(!JSON.stringify(dv).includes('token'));
      await q('DELETE', '/v1/owner/devices/others', np); assert.equal((await q('GET', '/v1/studio', ct)).b.error, 'owner_locked'); assert.equal((await q('GET', '/v1/studio', mt)).s, 403); assert.equal((await q('GET', '/v1/studio', np)).s, 200); ok('потерян телефон: «Закрыть на остальных» сразу отключает и его, и Mac');
      assert.equal((await q('DELETE', '/v1/owner/key/' + K1.id, np)).s, 200); assert.equal((await openS(ct, K1)).s, 403); assert.equal((await openS(ct, K2)).s, 200); ok('удалённый ключ больше не открывает студию');
      await db.query("UPDATE owner_sessions SET expires_at=now() - interval '1 second' WHERE user_id=$1", [sub(ct)]); assert.equal((await q('GET', '/v1/studio', ct)).b.error, 'owner_locked'); assert.equal((await openS(ct, K2)).s, 200); ok('срок устройства вышел: студия просит Face ID');
      const dump = JSON.stringify((await db.query('SELECT * FROM owner_sessions')).rows.concat((await db.query('SELECT * FROM owner_codes')).rows, (await db.query('SELECT * FROM owner_keys')).rows)); assert.ok(!CODES.some((c) => dump.includes(c.replace(/-/g, '')))); assert.ok(!dump.includes(jar.get(ct).fo)); ok('в базе нет ни кодов, ни входов: украденная копия базы не открывает студию');

      // 7. видео: картинка закрытого урока не открывает сам урок
      const co = (await q('GET', '/v1/studio', ct)).b.list.find((x) => x.type === 'course'); await db.query("UPDATE products SET st='sale' WHERE id=$1", [co.id]); await db.query('UPDATE videos SET free=false WHERE id=$1', [ls]);
      const po = (await q('GET', '/v1/shop', kt)).b.list.find((x) => x.id === co.id).lessons[0].poster; assert.equal((await fetch(B2 + po)).status, 200); for (const f of ['master.m3u8', 'key', '720/index.m3u8', '720/s0000.ts', 'v.mp4']) assert.equal((await fetch(B2 + po.replace('p.jpg', f), { headers: { cookie: ck(ct) } })).status, 404, f); ok('видео: по ссылке на картинку закрытого урока сам урок не скачать');
      await db.query("INSERT INTO grants(product_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [co.id, kid]); const ob = (await q('GET', '/v1/video/open/' + ls, kt)).b.base; assert.equal((await fetch(B2 + ob + 'key', { headers: { cookie: ck(kt) } })).status, 200); assert.equal((await fetch(B2 + ob + 'key')).status, 403); assert.equal((await fetch(B2 + ob + 'key', { headers: { cookie: 'fv=' + 'A'.repeat(32) } })).status, 403); assert.ok(Buffer.from(await (await fetch(B2 + ob + '720/s0000.ts')).arrayBuffer())[0] !== 0x47); ok('видео: пересланная ссылка на купленный урок у другого человека не играет');
      const many = []; for (let i = 0; i < 30; i++) { const id = crypto.randomUUID(); many.push(id); await db.query("INSERT INTO videos(id,coach_id,kind,status,prod,title) VALUES($1,$2,'lesson','ready',$3,'x')", [id, sub(ct), co.id]); }
      const codes = []; for (const id of many) codes.push((await q('GET', '/v1/video/open/' + id, kt)).s); assert.equal(codes.filter((x) => x === 200).length, 24); assert.equal(codes.at(-1), 429); assert.equal((await q('GET', '/v1/video/open/' + ls, kt)).s, 200); await db.query('DELETE FROM videos WHERE id = ANY($1::uuid[])', [many]); await db.query('DELETE FROM grants'); ok('видео: выкачивание курса подряд останавливается на 25 уроках в сутки');

      // 8. чужие данные и мусор в запросах
      assert.equal((await q('GET', '/v1/coach/clients/' + kid, ot)).s, 403); for (const p of ['notes', 'programs', 'norm', 'online']) assert.ok([403, 404].includes((await q('POST', '/v1/coach/clients/' + kid + '/' + p, ot, { text: 'x', adj: 100, program: {} })).s)); ok('другой тренер не читает и не пишет чужому клиенту');
      for (const b of ["' OR 1=1 --", { $gt: '' }, ['a'], null, 1e9]) assert.ok([400, 403, 404, 409, 429].includes((await q('POST', '/v1/redeem', kt, { code: b })).s)); for (const p of ["/v1/studio/products/x'%20OR%201=1", '/v1/video/f/../../etc/passwd', '/v1/studio/pic/..%2f..%2f/aaaaaaaaaaaaaaaaaaaaaaaa.jpg', '/v1/%00']) assert.ok([401, 403, 404].includes((await q('GET', p, ct)).s), p); ok('внедрение команд и обход папок не проходят');
      const fl = []; for (let i = 0; i < 1300; i += 50) fl.push(...await Promise.all(Array.from({ length: 50 }, () => q('GET', '/v1/push/key', null).then((x) => x.s)))); assert.ok(fl.includes(429)); assert.equal((await fetch(B2 + '/health')).status, 200); assert.equal((await fetch(B2 + po)).status, 200); A2._lim.reset('all:127.0.0.1'); A2._lim.reset('all:::ffff:127.0.0.1'); A2._lim.reset('all:::1'); ok('поток запросов с одного адреса притормаживается, видео и проверка здоровья работают');
      await db.query('DELETE FROM coaches WHERE code_id=$1', [ocid]); await db.query('DELETE FROM coach_codes WHERE id=$1', [ocid]);
    }
    for (const id of [ex, ls, bd]) assert.equal((await q('DELETE', '/v1/coach/video/' + id, ct)).s, 200); assert.equal(fs.existsSync(pth.join(dir, 'store', 'tehnika', '77', ex)), false); ok('видео: битый файл даёт понятную ошибку, удаление убирает файлы');
    A2.close(); S2.close(); fs.rmSync(dir, { recursive: true, force: true });
  }
}
// ===== Личный кабинет: полная копия, два телефона, объединение, любой способ входа =====
{
  const U = async (name) => { const g = await api('POST', '/v1/auth/device', null, { deviceId: ('cab-' + name).padEnd(24, 'x') }); return g.b; };
  const id = async (phone, tok) => { app._lim?.reset?.('otp:cool:' + phone); await api('POST', '/v1/auth/phone/start', tok, { phone }); const code = lastSms.t.match(/\d{6}/)[0]; const r = await api('POST', '/v1/auth/phone/verify', tok, { phone, code }); assert.equal(r.s, 200); await api('POST', '/v1/me/backup', r.b.token, { on: true }); return r.b; };
  const own = (tok, since = 0) => api('GET', '/v1/me/own?since=' + since, tok), put = (tok, b) => api('POST', '/v1/me/own', tok, b);
  const g = await U('guest'); assert.equal((await own(g.token)).s, 403); assert.equal((await put(g.token, { put: [['wt', '2026-12-01', { d: '2026-12-01', v: 70 }]] })).s, 403); assert.equal((await api('GET', '/v1/me/own')).s, 401); ok('кабинет: без входа полная копия не принимается и не отдаётся');
  const a = await id('+79035550001', g.token); const W = { d: '2026-12-01', k: 'k', wid: 'w1', sec: 5, ex: [{ sets: [{ v: 1, ds: [{ v: 2 }] }] }], note: 'нуль \u0000 и 💪' };
  let x = await put(a.token, { since: 0, put: [['hist', '2026-12-01|k||5', W], ['meas', '2026-12-01', { d: '2026-12-01', waist: 70 }], ['wt', '2026-12-01', { d: '2026-12-01', v: 70 }]] }); assert.equal(x.s, 200); assert.equal(x.b.cursor, 3); assert.deepEqual(x.b.stale, []);
  const b2 = await id('+79035550001', (await U('second')).token); assert.equal(b2.userId, a.userId); x = await own(b2.token); assert.deepEqual(x.b.items.find((q) => q[0] === 'hist')[3], W); assert.equal(x.b.items.length, 3); ok('кабинет: вход по номеру на другом телефоне отдаёт запись дословно');
  await put(a.token, { since: 3, put: [['meas', '2026-12-01', { d: '2026-12-01', waist: 69 }]] }); x = await put(b2.token, { since: 3, put: [['meas', '2026-12-01', { d: '2026-12-01', waist: 1 }], ['set', 'fk', { 1: 1 }]] }); assert.deepEqual(x.b.stale, [['meas', '2026-12-01']]); assert.equal(x.b.cursor, null); assert.equal((await own(a.token, 3)).b.items.find((q) => q[0] === 'meas')[3].waist, 69); ok('кабинет: чужую свежую правку второй телефон не затирает');
  await api('POST', '/v1/sync', a.token, { sessions: [{ id: '2026-12-01|k||5', d: '2026-12-01', pct: 100 }], weights: [{ d: '2026-12-01', v: 70 }] }); const top = (await own(a.token)).b.top;
  await put(a.token, { since: top, del: [['hist', '2026-12-01|k||5'], ['wt', '2026-12-01']] }); const md = (await api('GET', '/v1/me/data', a.token)).b; assert.equal(md.sessions.length + md.weights.length, 0); x = (await own(b2.token, top)).b; assert.deepEqual(x.items.map((q) => q[2]), [0, 0]); ok('кабинет: удаление доходит до второго телефона и до данных для тренера');
  assert.equal((await put(a.token, { since: 0, put: [['nope', '1', {}]] })).s, 400); x = await put(a.token, { since: 99, put: [['set', 'big', 'x'.repeat(390 * 1024)], ['set', 'ok', 1]] }); assert.equal(x.s, 200); assert.deepEqual(x.b.big, [['set', 'big']]); assert.ok((await own(a.token)).b.items.some((q) => q[1] === 'ok')); ok('кабинет: слишком большая запись не мешает остальным');
  const many = Array.from({ length: 400 }, (_, i) => ['nd', '2024-' + i, [{ id: 'e' + i }]]); for (let i = 0; i < 3; i++) await put(a.token, { since: 9999, put: many.map((q) => [q[0], q[1] + '-' + i, q[2]]) }); let c = 0, got = 0, more = true, pages = 0; while (more) { x = (await own(b2.token, c)).b; got += x.items.length; more = x.more; c = x.cursor; pages++; } assert.ok(pages > 1 && got >= 1200); assert.equal(c, x.top); ok('кабинет: большая история приходит частями без пропусков');
  // тренер полную копию не видит
  const cl = await api('GET', '/v1/coach/clients/' + a.userId, B.token); assert.equal(cl.s, 403); await api('POST', '/v1/link', a.token, { code: INV, consent: 'v1' }); const v = (await api('GET', '/v1/coach/clients/' + a.userId, B.token)); if (v.s === 200) assert.ok(!JSON.stringify(v.b).includes('"waist"')); ok('кабинет: замеры и дневник тренеру не уходят');
  // объединение двух кабинетов и удаление
  const c2 = crypto.randomUUID(); await db.query("INSERT INTO users(id,bound_at,backup,phone) VALUES($1,now(),true,'+79035550077')", [c2]); await db.query("INSERT INTO identities(provider,subject,user_id) VALUES('yandex','cab-y',$1)", [c2]); await db.query("INSERT INTO own(user_id,k,i,seq,v) VALUES($1,'meas','2020-01-01',1,'{\"d\":\"2020-01-01\"}'),($1,'meas','2026-12-01',2,'{\"waist\":5}')", [c2]);
  oauthId.yandex = 'cab-y'; oauthPhone.yandex = null; const st = (await api('POST', '/v1/auth/oauth/start', a.token, { provider: 'yandex' })).b; const sq = new URL(st.url).searchParams.get('state'); const pg = await (await fetch(base + '/v1/auth/cb?state=' + sq + '&code=good')).text(); const fk = pg.match(/name="key" value="([^"]+)"/)[1]; await fetch(base + '/v1/auth/cb', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'state=' + sq + '&key=' + fk });
  x = await api('POST', '/v1/auth/oauth/check', a.token, { ticket: st.ticket, link: true }); assert.equal(x.b.status, 'taken'); assert.equal(x.b.can, true); assert.equal((await db.query('SELECT deleted_at FROM users WHERE id=$1', [c2])).rows[0].deleted_at, null); x = await api('POST', '/v1/auth/oauth/check', a.token, { ticket: st.ticket, link: true, merge: true }); assert.equal(x.b.userId, a.userId);
  const all = []; c = 0; more = true; while (more) { x = (await own(a.token, c)).b; all.push(...x.items); more = x.more; c = x.cursor; } assert.ok(all.some((q) => q[1] === '2020-01-01')); assert.equal(all.find((q) => q[0] === 'meas' && q[1] === '2026-12-01')[3].waist, 69); assert.equal((await api('GET', '/v1/me/logins', a.token)).b.yandex, true); ok('кабинет: два кабинета объединяются только с согласия, свои записи главнее');
  await api('DELETE', '/v1/account', a.token); assert.equal(Number((await db.query('SELECT count(*) AS n FROM own WHERE user_id=$1', [a.userId])).rows[0].n), 0); ok('кабинет: удаление аккаунта стирает полную копию');
}
console.log('\nГотово: ' + n + ' проверок');
wsh.close(); app.close(); server.close(); await db.close(); process.exit(0);
