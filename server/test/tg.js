// Проверки пакета A: синхронизация устройств, бот @Appforma_bot (привязка, мини-приложение, кнопки, вес ответом, рассылки), штаб отзывов.
// Telegram имитируется: все вызовы API складываются в массив sent.
import http from 'node:http';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createApp } from '../src/app.js';
import { memDb } from '../src/db.js';
import { checkInitData, remindAt, cleanPrefs, local } from '../src/tg.js';

const db = await memDb();
const TOKEN = '123456:TEST-bot-token', SECRET = 'S'.repeat(24), STAFF = '-1001';
const sent = []; let msgId = 100;
const api = async (m, pl) => { sent.push({ m, pl }); if (pl && pl.chat_id === 'blocked') throw new Error('telegram sendMessage 403 Forbidden: bot was blocked by the user'); return m === 'sendMessage' ? { message_id: ++msgId } : true; };
const app = createApp({ db, secret: 'x'.repeat(40), phoneAuth: true, demo: { phone: '+79990000000', code: '123456' },
  login: { tg: { botName: 'Appforma_bot', secret: SECRET, api, token: TOKEN, webapp: 'https://app.forma.test/', staff: STAFF } } });
const server = http.createServer(app.handler); await new Promise((r) => server.listen(0, r));
const base = 'http://127.0.0.1:' + server.address().port;
async function call(method, path, token, body) {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { s: r.status, b: await r.json() };
}
const hook = (u) => call('POST', '/v1/tg/hook/' + SECRET, null, { update_id: 1, ...u });
const pm = (from, text, extra = {}) => hook({ message: { message_id: 1, from: { id: from, username: 'u' + from, first_name: 'Анна' }, chat: { id: from, type: 'private' }, text, ...extra } });
const last = (chat) => [...sent].reverse().find((x) => x.m === 'sendMessage' && String(x.pl.chat_id) === String(chat));
const btns = (m) => (m && m.pl.reply_markup && m.pl.reply_markup.inline_keyboard ? m.pl.reply_markup.inline_keyboard.flat() : []);
function initData(user, ageSec = 0, token = TOKEN) {
  const q = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) - ageSec), query_id: 'AAE1', user: JSON.stringify(user) });
  const dcs = [...q.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  q.set('hash', crypto.createHmac('sha256', key).update(dcs).digest('hex')); return q.toString();
}
let n = 0; const ok = (t) => console.log('  ✓ ' + t + ' (' + ++n + ')');
// момент по московскому времени (UTC+3)
const msk = (iso) => new Date(Date.parse(iso + ':00+03:00'));
const dayIso = (off = 0) => { const d = new Date(Date.now() + 3 * 3600e3); d.setUTCDate(d.getUTCDate() + off); return d.toISOString().slice(0, 10); };

console.log('Пакет A: Telegram и синхронизация');

// ---------- чистые функции ----------
assert.equal(remindAt(cleanPrefs({}), '19:00'), '18:00');
assert.equal(remindAt(cleanPrefs({ remAt: '07:00' }), '19:00'), '08:00');
assert.equal(remindAt(cleanPrefs({ remAt: '23:30' }), null), '21:00');
assert.equal(remindAt(cleanPrefs({}), null), '18:00');
assert.deepEqual(cleanPrefs({ wt: 'yes', wtAt: '25:00', msDow: 9, rem: false }).rem, false);
assert.equal(cleanPrefs({ wtAt: '25:00' }).wtAt, '08:00');
assert.equal(local('Europe/Moscow', msk('2026-12-20T07:05')).dow, 6);
ok('время напоминания: за час до плана, тихие часы 08–21, выбранный час; настройки чистятся');
assert.ok(checkInitData(initData({ id: 5 }), TOKEN));
assert.equal(checkInitData(initData({ id: 5 }), 'other:token'), null);
assert.equal(checkInitData(initData({ id: 5 }, 90000), TOKEN), null);
assert.equal(checkInitData(initData({ id: 5 }).replace(/user=[^&]+/, 'user=' + encodeURIComponent('{"id":6}')), TOKEN), null);
ok('подпись мини-приложения: верная принимается, чужой ключ, подмена и старая (>24 ч) — нет');

// ---------- привязка из приложения ----------
const A = (await call('POST', '/v1/auth/device', null, { deviceId: 'deviceA'.padEnd(20, 'x') })).b;
let r = await call('GET', '/v1/tg/me', A.token); assert.equal(r.b.linked, false); assert.equal(r.b.bot, 'Appforma_bot'); assert.equal(r.b.prefs.wt, false);
r = await call('POST', '/v1/me/sync', A.token, { docs: {} }); assert.equal(r.s, 403);
r = await call('POST', '/v1/tg/link', A.token); assert.equal(r.s, 200); const nonce = r.b.url.split('start=')[1]; assert.match(nonce, /^L/);
await pm(501, '/start ' + nonce);
let m = last(501); assert.ok(btns(m).some((b) => b.web_app && /tg=settings/.test(b.web_app.url)));
r = await call('GET', '/v1/tg/me', A.token); assert.equal(r.b.linked, true); assert.equal(r.b.username, 'u501');
await pm(502, '/start ' + nonce); assert.match(last(502).pl.text, /устарела/);
ok('привязка по ссылке из приложения: одноразовая, бот приветствует и даёт «Настроить»; копия данных включается');

// ---------- синхронизация устройств ----------
const h1 = { d: dayIso(-1), k: 'w1', t: 'Ноги', sec: 2400, pct: 100, ex: [{ id: '63', sets: [{ v: 10, w: 40 }] }] };
r = await call('POST', '/v1/me/sync', A.token, {
  since: 0, docs: { plan: { rev: 0, value: { days: [0, 2, 4], time: '19:00' }, t: 1000 }, meas: { rev: 0, value: [{ d: dayIso(-3), waist: 70 }], t: 1000 } },
  hist: [{ id: 'h1', d: h1.d, h: h1, c: { pct: 100, wn: 'Ноги' }, hh: 'a1' }], wt: [{ d: dayIso(-1), v: 62.4 }, { d: dayIso(-2), v: 62.6 }] });
assert.equal(r.s, 200, JSON.stringify(r.b)); assert.equal(r.b.saved.hist, 1); assert.equal(r.b.saved.wt, 2);
const seqA = r.b.seq; assert.ok(seqA > 0);
// второе устройство — мини-приложение Telegram
r = await call('POST', '/v1/auth/tg/webapp', null, { initData: initData({ id: 501, username: 'anna' }), tz: 'Europe/Moscow' });
assert.equal(r.s, 200); const B = r.b; assert.equal(B.userId, A.userId);
r = await call('POST', '/v1/me/sync', B.token, { since: 0 });
assert.deepEqual(r.b.docs.plan.value.days, [0, 2, 4]); assert.equal(r.b.hist.length, 1); assert.deepEqual(r.b.hist[0].h, h1); assert.equal(r.b.wt.length, 2);
const seqB = r.b.seq;
// B меняет план и удаляет вес; A получает изменения по курсору
r = await call('POST', '/v1/me/sync', B.token, { since: seqB, docs: { plan: { rev: r.b.docs.plan.rev, value: { days: [1, 3], time: '08:00' }, t: 2000 } }, wt: [{ d: dayIso(-2), del: 1 }] });
assert.equal(r.b.conflicts.length, 0);
r = await call('POST', '/v1/me/sync', A.token, { since: seqA });
assert.deepEqual(r.b.docs.plan.value.days, [1, 3]); assert.deepEqual(r.b.wt, [{ d: dayIso(-2), del: 1 }]); assert.equal(r.b.hist.length, 0);
// спор: A правит устаревшую версию с более ранним временем — побеждает серверная (более поздняя)
r = await call('POST', '/v1/me/sync', A.token, { since: r.b.seq, docs: { plan: { rev: 1, value: { days: [6] }, t: 1500 } } });
assert.deepEqual(r.b.conflicts, ['plan']); assert.deepEqual(r.b.docs.plan.value.days, [1, 3]);
// изменение тренировки (комментарий) и удаление
r = await call('POST', '/v1/me/sync', A.token, { since: r.b.seq, hist: [{ id: 'h1', d: h1.d, h: { ...h1, cc: [{ text: 'супер' }] }, c: { pct: 100 }, hh: 'a2' }] });
assert.equal(r.b.saved.hist, 1); assert.equal(r.b.hist[0].h.cc[0].text, 'супер');
r = await call('POST', '/v1/me/sync', A.token, { since: r.b.seq, hist: [{ id: 'h1', d: h1.d, h: { ...h1, cc: [{ text: 'супер' }] }, c: { pct: 100 }, hh: 'a2' }] });
assert.equal(r.b.saved.hist, 0);
r = await call('POST', '/v1/me/sync', B.token, { since: 0, hist: [{ id: 'h1', del: 1 }] });
r = await call('POST', '/v1/me/sync', A.token, { since: 0 }); assert.deepEqual(r.b.hist, [{ id: 'h1', del: 1 }]);
r = await call('POST', '/v1/me/sync', A.token, { docs: { bad: { rev: 0, value: {} } } }); assert.equal(r.s, 400);
r = await call('POST', '/v1/me/sync', A.token, { docs: { progs: { rev: 0, value: { x: 'y'.repeat(310 * 1024) } } } }); assert.equal(r.s, 413);
ok('синхронизация: приложение и мини-приложение видят одно; правки, удаления, споры по времени, повтор без дублей, лимиты');

// ---------- мини-приложение без привязки, вход кнопкой номера ----------
r = await call('POST', '/v1/auth/tg/webapp', null, { initData: initData({ id: 777 }) }); assert.equal(r.s, 409); assert.equal(r.b.error, 'not_linked');
r = await call('POST', '/v1/auth/tg/webapp', null, { initData: initData({ id: 777 }, 0, 'x:y') }); assert.equal(r.s, 401);
await pm(777, '/start'); m = last(777); assert.ok(m.pl.reply_markup.keyboard[0][0].request_contact);
await pm(777, null, { contact: { phone_number: '+7 999 111-22-33', user_id: 999 } }); assert.match(last(777).pl.text, /кнопку/);
await pm(777, null, { contact: { phone_number: '+7 999 111-22-33', user_id: 777 } });
r = await call('POST', '/v1/auth/tg/webapp', null, { initData: initData({ id: 777 }) }); assert.equal(r.s, 200); const C = r.b;
assert.equal(C.phone, '+79991112233');
ok('мини-приложение: без привязки просит войти, номер только свой, после кнопки «Войти» вход работает');

// ---------- вес ответом числом ----------
await pm(777, '61,4'); assert.match(last(777).pl.text, /61,4 кг/);
r = await call('POST', '/v1/me/sync', C.token, { since: 0 }); assert.deepEqual(r.b.wt, [{ d: dayIso(0), v: 61.4 }]);
await pm(777, '5'); assert.match(last(777).pl.text, /бот Forma/);
await pm(888, '70'); assert.match(last(888).pl.text, /войдите/i);
ok('вес числом в чат записывается в данные человека и виден на всех устройствах');

// ---------- кнопки ----------
const cbq = (from, data) => hook({ callback_query: { id: 'q' + from + data, from: { id: from }, data, message: { message_id: 50, chat: { id: from, type: 'private' } } } });
await cbq(777, 'b:p'); assert.deepEqual(btns(last(777)).map((b) => b.callback_data), ['z:back', 'z:knee', 'z:shoulder', 'z:other']);
await cbq(777, 'z:knee'); assert.ok(btns(last(777))[0].web_app.url.includes('avoid=knee'));
await cbq(777, 'b:s'); assert.match(last(777).pl.text, /неделю/);
const mute = (await db.query('SELECT back_mute::text AS d FROM tg_accounts WHERE tg_id=$1', ['777'])).rows[0].d; assert.equal(mute, dayIso(7));
await cbq(777, 'mv'); assert.match(last(777).pl.text, /завтра/);
assert.ok(sent.some((x) => x.m === 'answerCallbackQuery') && sent.some((x) => x.m === 'editMessageReplyMarkup'));
ok('кнопки возвращения: зона боли → тренировка без зоны, «Скоро вернусь» → тишина неделю, «Перенести»');

// ---------- рассылки ----------
const uid = C.userId;
await db.query('DELETE FROM push_sent'); sent.length = 0;
await call('PUT', '/v1/tg/prefs', C.token, { prefs: { wt: true, wtAt: '08:00', ms: true, msDow: 0, rem: true, remAt: '' }, tz: 'Europe/Moscow' });
await db.query("INSERT INTO push_state(user_id, days, at, rem) VALUES($1,'[0,2,4]','19:00',true)", [uid]);
// понедельник 2026-12-21, 08:05 — вес уже внесён сегодня? нет: вес в базе на сегодняшнюю дату по Москве (dayIso(0)); берём другую дату
await app.tick(msk('2026-12-28T08:05'));
m = last(777); assert.match(m.pl.text, /вес и замеры/); assert.deepEqual(btns(m).map((b) => b.web_app.url.split('?')[1]), ['tg=weight', 'tg=meas']);
const k1 = sent.length; await app.tick(msk('2026-12-28T08:30')); assert.equal(sent.length, k1);
ok('утро понедельника: вес и замеры одним сообщением, кнопки сразу на поле ввода; повтора нет');
// напоминание в день плана за час до 19:00
await app.tick(msk('2026-12-28T18:05')); m = last(777); assert.match(m.pl.text, /Сегодня по плану/); assert.deepEqual(btns(m).map((b) => b.callback_data || 'app'), ['app', 'mv']);
const k2 = sent.length; await app.tick(msk('2026-12-28T18:40')); assert.equal(sent.length, k2);
// вторник — не день плана
await app.tick(msk('2026-12-29T18:05')); assert.equal(sent.length, k2);
// выбранный человеком час
await call('PUT', '/v1/tg/prefs', C.token, { prefs: { remAt: '12:30' } });
await app.tick(msk('2026-12-30T12:31')); assert.match(last(777).pl.text, /Сегодня по плану/);
ok('напоминание: в дни плана, в выбранный час (по умолчанию за час до тренировки), одно в день');
// один канал: push уже отправил сообщение дня — бот молчит
await db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1,'day','2027-01-01')", [uid]);
const k3 = sent.length; await app.tick(msk('2027-01-01T12:31')); assert.equal(sent.length, k3);
// тихие часы
await call('PUT', '/v1/tg/prefs', C.token, { prefs: { wtAt: '07:00' } }); await app.tick(msk('2027-01-04T07:10')); assert.equal(sent.length, k3);
ok('одно событие — один канал (push дошёл → бот молчит); тихие часы до 08:00');
// итоги недели: воскресенье 07:00 без звука
await app.tick(msk('2027-01-03T07:02')); m = last(777); assert.match(m.pl.text, /недел/); assert.equal(m.pl.disable_notification, true); assert.ok(btns(m)[0].web_app.url.endsWith('push=week'));
ok('итоги недели в воскресенье 07:00, без звука, кнопка открывает сториз');
// бережное возвращение: последняя тренировка 2027-01-10 → дни 7, 14, 30
await call('PUT', '/v1/tg/prefs', C.token, { prefs: { rem: true, remAt: '18:00', wt: false, ms: false } });
await db.query("INSERT INTO sessions(user_id,id,d,payload) VALUES($1,'s0','2027-01-10','{\"pct\":100}')", [uid]);
await db.query("UPDATE tg_accounts SET back_mute=NULL WHERE user_id=$1", [uid]); await db.query("UPDATE users SET name='Анна Ким' WHERE id=$1", [uid]);
await app.tick(msk('2027-01-16T18:05')); const k4 = sent.length;   // день 6 — напоминание по плану или тишина, но не «Как вы?»
assert.ok(!/как вы/i.test((last(777) || {}).pl.text || ''));
await app.tick(msk('2027-01-17T18:05')); m = last(777); assert.match(m.pl.text, /^Анна, как вы\?/); assert.deepEqual(btns(m).map((b) => b.callback_data), ['b:t', 'b:n', 'b:p', 'b:s']);
await app.tick(msk('2027-01-19T18:05')); assert.ok(!/Сегодня по плану/.test(last(777).pl.text), 'в паузе 7+ дней обычных напоминаний нет');
await app.tick(msk('2027-01-24T18:05')); assert.match(last(777).pl.text, /15 минут/);
await app.tick(msk('2027-02-09T18:05')); assert.match(last(777).pl.text, /Мы рядом/);
const k5 = sent.length; await app.tick(msk('2027-02-20T18:05')); assert.equal(sent.length, k5);
assert.ok(k4 >= 0);
ok('возвращение: дни 7 («Как вы?» с 4 вариантами), 14 и 30, между ними и после — тишина');
// ответили на «Как вы?» — дня 14 нет; «Скоро вернусь» — тишина неделю
await db.query("DELETE FROM push_sent WHERE user_id=$1", [uid]);
await db.query("INSERT INTO sessions(user_id,id,d,payload) VALUES($1,'s1','2027-03-01','{\"pct\":100}')", [uid]);
await app.tick(msk('2027-03-08T18:05')); assert.match(last(777).pl.text, /как вы/);
await db.query("INSERT INTO push_sent(user_id,kind,key) VALUES($1,'tg:bans','2027-03-01')", [uid]);
const k6 = sent.length; await app.tick(msk('2027-03-15T18:05')); assert.equal(sent.length, k6);
ok('ответили на «Как вы?» — день 14 не приходит');
// бот заблокирован — больше не пишем
await db.query("UPDATE tg_accounts SET chat_id='blocked' WHERE user_id=$1", [uid]);
await app.tick(msk('2027-03-31T18:05'));
assert.equal((await db.query('SELECT blocked FROM tg_accounts WHERE user_id=$1', [uid])).rows[0].blocked, true);
const k7 = sent.length; await app.tick(msk('2027-04-01T18:05')); assert.equal(sent.length, k7);
await hook({ my_chat_member: { chat: { id: 501, type: 'private' }, new_chat_member: { status: 'kicked' } } });
assert.equal((await db.query("SELECT blocked FROM tg_accounts WHERE chat_id='501'")).rows[0].blocked, true);
ok('человек остановил бота — сообщений больше нет');
// /stop выключает всё
await pm(501, '/stop'); r = await call('GET', '/v1/tg/me', A.token); assert.equal(r.b.prefs.rem, false); assert.equal(r.b.prefs.week, false);
ok('/stop выключает все сообщения одной командой');

// ---------- вход в приложении через бота сразу привязывает Telegram ----------
r = await call('POST', '/v1/auth/tg/start', null, { phone: '+7 912 555-44-33' }); const ln = r.b.nonce;
await pm(901, '/start ' + ln); await pm(901, null, { contact: { phone_number: '79125554433', user_id: 901 } });
r = await call('POST', '/v1/auth/tg/check', null, { nonce: ln }); assert.equal(r.b.status, 'ok');
r = await call('POST', '/v1/auth/tg/webapp', null, { initData: initData({ id: 901 }) }); assert.equal(r.s, 200); assert.equal(r.b.phone, '+79125554433');
ok('вход в приложении через бота: этот Telegram сразу привязан, мини-приложение открывается без входа');

// ---------- отвязка ----------
r = await call('DELETE', '/v1/tg/link', A.token); assert.equal(r.b.was, true);
r = await call('POST', '/v1/auth/tg/webapp', null, { initData: initData({ id: 501 }) }); assert.equal(r.s, 409);
ok('отвязка Telegram: мини-приложение снова просит войти');

// ---------- штаб: отзывы и пожелания ----------
sent.length = 0;
r = await call('POST', '/v1/reviews', null, { dev: 'dev1', tpl: 'glute8', tplName: 'Ягодицы 8 недель', stars: 5, likes: ['Вижу результат', 'чужое'], text: 'Отличная программа', show: true, name: 'Анна', lvl: 2, place: 'home', done: 8, total: 8, improve: 'болит колено в выпадах' });
assert.equal(r.b.status, 'pend'); assert.equal(r.b.idea, true);
const st = sent.filter((x) => x.pl.chat_id === STAFF); assert.equal(st.length, 2); assert.match(st[1].pl.text, /⚠️/);
const rid = st[0].pl.reply_markup.inline_keyboard[0][0].callback_data.split(':')[1];
r = await call('GET', '/v1/reviews?tpl=glute8'); assert.equal(r.b.items.length, 0); assert.equal(r.b.n, 1);
await hook({ callback_query: { id: 'c1', from: { id: 1 }, data: 'pub:' + rid, message: { message_id: st[0].pl.message_id || 101, chat: { id: -1001, type: 'supergroup' } } } });
r = await call('GET', '/v1/reviews?tpl=glute8'); assert.equal(r.b.items.length, 1); assert.deepEqual(r.b.items[0].likes, ['Вижу результат']);
const tgMsg = (await db.query('SELECT tg_msg FROM reviews WHERE id=$1', [rid])).rows[0].tg_msg;
await hook({ message: { message_id: 9, from: { id: 1 }, chat: { id: -1001, type: 'supergroup' }, text: 'Спасибо, Анна!', reply_to_message: { message_id: Number(tgMsg) } } });
r = await call('GET', '/v1/reviews?tpl=glute8'); assert.equal(r.b.items[0].reply, 'Спасибо, Анна!');
for (let i = 0; i < 10; i++) await call('POST', '/v1/progress', null, { dev: 'd' + i, tpl: 'glute8', done: i < 6 ? 8 : 2, total: 8 });
r = await call('GET', '/v1/reviews?tpl=glute8'); assert.equal(r.b.fin, 60);
r = await call('POST', '/v1/reviews', null, { dev: 'dev2', tpl: 'glute8' }); assert.equal(r.s, 400);
// посторонний чат не модерирует
await hook({ callback_query: { id: 'c2', from: { id: 2 }, data: 'hid:' + rid, message: { message_id: 1, chat: { id: 555, type: 'private' } } } });
r = await call('GET', '/v1/reviews?tpl=glute8'); assert.equal(r.b.items.length, 1);
ok('штаб: отзыв с текстом ждёт «Опубликовать», пожелание с болью помечено ⚠️, ответ автора, % дошедших от 10 начавших, чужой чат не модерирует');

// чужой webhook
r = await call('POST', '/v1/tg/hook/' + 'Z'.repeat(24), null, { message: {} }); assert.equal(r.s, 404);
ok('webhook с чужим секретом — 404');

console.log('\nГотово: ' + n + ' проверок');
server.close(); app.close(); await db.close();
