// Сквозная проверка пакета A: приложение на телефоне (A) + мини-приложение Telegram (B) + бот (имитация).
// Нужны: статический сервер приложения на :8765 и server/test/e2e-server.mjs на :8787.
const { chromium } = require('playwright');
const fs = require('fs');
const API = 'http://127.0.0.1:8787', APP = 'http://127.0.0.1:8765/';
const base = JSON.parse(fs.readFileSync(process.env.STATE || '/root/qa-run/state-base.json'));
const dt = (o) => { const d = new Date(Date.now() + 3 * 3600e3 - o * 864e5); return d.toISOString().slice(0, 10); };
const hist = [1, 3, 5].map((o, i) => ({ d: dt(o), k: 'w' + i, wn: 'Тренировка ' + (i + 1), t: '18:0' + i, sec: 1800 + i * 60, pct: 100, kcal: 200, ex: [{ id: '63', n: 'Присед', sets: [{ v: 10, w: 40, done: true }] }] }));
const stateA = { ...base, 'forma.hist': JSON.stringify(hist), 'forma.wt': JSON.stringify([{ d: dt(2), v: 63.2 }, { d: dt(1), v: 63 }]), 'forma.meas': JSON.stringify([{ d: dt(4), waist: 71 }]), 'fnet.api': API };
const post = async (p, b) => (await fetch(API + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) })).json();
const sentNow = () => fetch(API + '/__tg/sent').then((r) => r.json());
const res = []; const ok = (t, c, x) => { res.push([c ? '✓' : '✗', t, x || '']); console.log((c ? '  ✓ ' : '  ✗ ') + t + (x ? ' — ' + x : '')); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function ctxWith(b, state) {
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU', timezoneId: 'Europe/Moscow', serviceWorkers: 'block' });
  await ctx.route(/telegram\.org/, (r) => r.abort());
  if (state) await ctx.addInitScript((st) => { if (!sessionStorage.getItem('__s')) { for (const k in st) localStorage.setItem(k, st[k]); sessionStorage.setItem('__s', '1'); } }, state);
  const p = await ctx.newPage(); const log = [];
  p.on('pageerror', (e) => log.push('pageerror ' + e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/telegram\.org|ERR_FAILED|404|navigator\.vibrate|409/.test(m.text())) log.push('console ' + m.text().slice(0, 200)); });
  return { ctx, p, log };
}
const ls = (p, k) => p.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null'), k);
const frame = async (p, id) => (await p.$('iframe[title="' + id + '"]')).contentFrame();

(async () => {
  const b = await chromium.launch();
  // ---------- A: приложение с данными ----------
  const A = await ctxWith(b, stateA);
  await A.p.goto(APP); await A.p.waitForTimeout(3500);
  let syncA = await ls(A.p, 'forma.sync');
  ok('A: сервер виден, Telegram не подключён', syncA && syncA.tg && syncA.tg.on && !syncA.tg.linked, JSON.stringify(syncA && syncA.tg));
  await A.p.evaluate(() => window.__forma.show('prof')); await A.p.waitForTimeout(1200);
  let pf = await frame(A.p, 'prof');
  const cardVisible = await pf.locator('#cTg').isVisible();
  await pf.locator('#tgH').click(); await A.p.waitForTimeout(600);
  ok('A: в профиле карточка «Telegram» с кнопкой «Подключить»', cardVisible && await pf.locator('#tgOn').isVisible());
  await A.p.screenshot({ path: '/home/claude/tg/shot-A-tg-off.png' });
  let url = ''; await A.ctx.route(/t\.me\//, (r) => { url = r.request().url(); r.fulfill({ body: 'telegram' }); });
  const popP = A.ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null);
  await pf.locator('#tgOn').click(); const pop = await popP; await A.p.waitForTimeout(800);
  if (pop) await pop.close().catch(() => {});
  const nonce = (url.match(/start=(L[\w-]+)/) || [])[1];
  ok('A: «Подключить» открывает бота по одноразовой ссылке', !!nonce, url);
  // человек нажимает «Старт» в боте
  await post('/__tg/update', { update_id: 1, message: { message_id: 1, from: { id: 4242, username: 'anna_k', first_name: 'Анна' }, chat: { id: 4242, type: 'private' }, text: '/start ' + nonce } });
  await A.p.waitForTimeout(7000);
  syncA = await ls(A.p, 'forma.sync');
  ok('A: приложение само увидело привязку (без перезагрузки)', syncA.tg && syncA.tg.linked && syncA.tg.username === 'anna_k');
  const srvHist = await post('/__sql', { q: 'SELECT count(*)::int n FROM sessions' });
  const srvWt = await post('/__sql', { q: 'SELECT count(*)::int n FROM weights' });
  const srvDocs = await post('/__sql', { q: 'SELECT key FROM docs ORDER BY key' });
  ok('A: данные ушли на сервер (тренировки, вес, документы)', srvHist[0].n === 3 && srvWt[0].n === 2 && srvDocs.length >= 5, JSON.stringify({ h: srvHist[0].n, w: srvWt[0].n, d: srvDocs.map((x) => x.key) }));
  pf = await frame(A.p, 'prof'); await A.p.waitForTimeout(500);
  await A.p.screenshot({ path: '/home/claude/tg/shot-A-tg-on.png' });
  ok('A: карточка показывает «Подключён: @anna_k» и переключатели', await pf.locator('#tgWt').isVisible() && /anna_k/.test(await pf.locator('#tgSub').innerText()));
  // включить вес каждое утро
  await pf.locator('#tgWt').click(); await A.p.waitForTimeout(1200);
  const pr = await post('/__sql', { q: "SELECT prefs FROM tg_accounts WHERE tg_id='4242'" });
  ok('A: переключатель «Вес каждое утро» сохранён на сервере', pr[0].prefs.wt === true);
  const s1 = await sentNow(); const wel = s1.filter((x) => x.m === 'sendMessage' && x.pl.chat_id === '4242');
  ok('Бот: приветствие с кнопками «Открыть Forma» и «Настроить»', wel.length >= 2 && JSON.stringify(wel[1].pl.reply_markup).includes('tg=settings'));

  // ---------- B: мини-приложение в Telegram, пустое устройство ----------
  const id = (await post('/__initdata', { user: { id: 4242, username: 'anna_k', first_name: 'Анна' } })).initData;
  const B = await ctxWith(b, { 'fnet.api': API });
  await B.p.goto(APP + '#tgWebAppData=' + encodeURIComponent(id) + '&tgWebAppVersion=8.0&tgWebAppPlatform=ios');
  await B.p.waitForTimeout(5000);
  const hB = await ls(B.p, 'forma.hist'), obB = await ls(B.p, 'forma.ob'), prB = await ls(B.p, 'forma.profile'), msB = await ls(B.p, 'forma.meas');
  ok('B: мини-приложение вошло без пароля и получило те же данные', Array.isArray(hB) && hB.length === 3 && obB === 1 && prB && prB.name === JSON.parse(base['forma.profile']).name && Array.isArray(msB) && msB.length === 1, 'hist ' + (hB && hB.length) + ', ob ' + obB);
  const landing = await B.p.$('#land'); ok('B: без онбординга и посадочной', !landing);
  await B.p.screenshot({ path: '/home/claude/tg/shot-B-home.png' });

  // ---------- B: «Внести вес» из сообщения бота ----------
  await B.p.goto(APP + '?tg=weight#tgWebAppData=' + encodeURIComponent(id) + '&tgWebAppVersion=8.0'); await B.p.waitForTimeout(4500);
  let hf = await frame(B.p, 'home');
  const sheetOn = await hf.locator('#shW.on').count();
  ok('B: кнопка «Внести вес» открывает шторку веса сразу', sheetOn === 1);
  await B.p.screenshot({ path: '/home/claude/tg/shot-B-weight.png' });
  await hf.locator('#wv').fill('62,4'); await hf.locator('#wv').dispatchEvent('input'); await hf.locator('#wsave').click(); await B.p.waitForTimeout(4500);
  const wA = await ls(A.p, 'forma.wt');
  ok('A: вес, внесённый в Telegram, появился в приложении сам', wA.some((x) => +x.v === 62.4 && x.d === dt(0)), JSON.stringify(wA.slice(-2)));

  // ---------- бот: вес ответом числом ----------
  await post('/__tg/update', { update_id: 2, message: { message_id: 2, from: { id: 4242 }, chat: { id: 4242, type: 'private' }, text: '62.1' } });
  await A.p.waitForTimeout(3500); await B.p.waitForTimeout(500);
  const wA2 = await ls(A.p, 'forma.wt'), wB2 = await ls(B.p, 'forma.wt');
  ok('Вес числом в чат: обновился и в приложении, и в мини-приложении', wA2.some((x) => +x.v === 62.1 && x.d === dt(0)) && wB2.some((x) => +x.v === 62.1 && x.d === dt(0)));

  // ---------- A удаляет тренировку — у B она тоже пропадает ----------
  await (await frame(A.p, 'home')).evaluate(() => { const h = FS.get('hist').slice(); h.shift(); FS.set('hist', h); });
  await A.p.waitForTimeout(5000);
  const hB2 = await ls(B.p, 'forma.hist');
  ok('Удаление тренировки на одном устройстве доходит до другого', hB2.length === 2, 'B hist ' + hB2.length);

  // ---------- B меняет план — A получает ----------
  await (await frame(B.p, 'home')).evaluate(() => { const p = JSON.parse(JSON.stringify(FS.get('plan'))); p.time = '07:30'; FS.set('plan', p); });
  await B.p.waitForTimeout(5000);
  const plA = await ls(A.p, 'forma.plan');
  ok('Правка плана в мини-приложении видна в приложении', plA && plA.time === '07:30');

  // ---------- переходы из сообщений бота ----------
  await B.p.goto(APP + '?tg=meas#tgWebAppData=' + encodeURIComponent(id)); await B.p.waitForTimeout(5000);
  const wf = await frame(B.p, 'work'); const pg = await (await wf.$('iframe[title="Прогресс"]')).contentFrame();
  ok('«Внести замеры» открывает форму замеров', await pg.locator('#npDlg.on').count() === 1);
  await B.p.screenshot({ path: '/home/claude/tg/shot-B-meas.png' });
  await B.p.goto(APP + '?tg=settings#tgWebAppData=' + encodeURIComponent(id)); await B.p.waitForTimeout(4500);
  const pfB = await frame(B.p, 'prof');
  ok('«Настроить» открывает карточку Telegram в профиле', await pfB.locator('#cTg.open').count() === 1);
  await B.p.screenshot({ path: '/home/claude/tg/shot-B-settings.png' });
  await B.p.goto(APP + '?tg=light&min=20#tgWebAppData=' + encodeURIComponent(id)); await B.p.waitForTimeout(4500);
  const wf2 = await frame(B.p, 'work');
  ok('«Начать» (лёгкая) открывает «Быструю тренировку»', /Быстрая тренировка/.test(await wf2.locator('body').innerText()));

  // ---------- мини-приложение без привязки ----------
  const id2 = (await post('/__initdata', { user: { id: 5151, first_name: 'Ира' } })).initData;
  const C = await ctxWith(b, { 'fnet.api': API });
  await C.ctx.addInitScript(() => { window.Telegram = { WebApp: { initData: '', ready() {}, expand() {}, requestContact(cb) { window.__rc = 1; cb(false); } } }; });
  await C.p.goto(APP + '#tgWebAppData=' + encodeURIComponent(id2)); await C.p.waitForTimeout(5000);
  ok('Новый человек в мини-приложении: экран «Войти по номеру Telegram»', await C.p.locator('#tgIn').isVisible());
  await C.p.screenshot({ path: '/home/claude/tg/shot-C-login.png' });

  // ---------- рассылка: утро с весом, кнопка ведёт в мини-приложение ----------
  await post('/__tick', { at: new Date(Date.now()).toISOString().slice(0, 10) + 'T05:05:00Z' });   // 08:05 МСК
  const s2 = await sentNow(); const wm = [...s2].reverse().find((x) => x.m === 'sendMessage' && x.pl.chat_id === '4242');
  ok('Бот: утреннее сообщение о весе не приходит, если вес уже внесён', !/Взвеситься/.test(wm.pl.text), wm.pl.text.slice(0, 40));

  // ---------- ошибки страниц ----------
  const errs = [...A.log, ...B.log, ...C.log];
  ok('Ошибок JavaScript нет', errs.length === 0, errs.slice(0, 5).join(' | '));
  await b.close();
  const bad = res.filter((r) => r[0] === '✗').length;
  console.log('\nИтого: ' + (res.length - bad) + ' из ' + res.length);
  process.exit(bad ? 1 : 0);
})();
