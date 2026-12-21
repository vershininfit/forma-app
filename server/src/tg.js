import crypto from 'node:crypto';
import { T, fill, nameMid, nameHead } from './tg-texts.js';
import { weekText, validTz, shiftDate, dayDiff } from './sched.js';

// Telegram-бот приложения (@Appforma_bot): привязка аккаунта, вход в мини-приложение, сообщения по расписанию, кнопки, вес ответом.
// Правила (утверждены 21 дек 2026): не больше одного сообщения в день от приложения (вес и замеры по согласию — отдельно,
// человек сам их включил); тихие часы 22:00–08:00 (итоги недели в 07:00 приходят без звука); одно событие — один канал
// (если push уже отправил сообщение дня, бот молчит); о пропуске — не раньше 7 дней, дни 7, 14, 30, потом тишина.

const DEFAULT_TZ = 'Europe/Moscow';
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const PREFS = { rem: true, remAt: '', wt: false, wtAt: '08:00', ms: false, msDow: 0, week: true, back: true, coach: true };
// rem — напоминание о тренировке в дни плана; remAt — час, выбранный человеком ('' = за час до времени тренировки по плану);
// wt/ms — вес каждый день и замеры раз в неделю (по согласию), wtAt — во сколько, msDow — день замеров (0 = понедельник);
// week — итоги недели; back — бережное возвращение; coach — сообщения тренера (пакет B).
export function cleanPrefs(p, base = PREFS) {
  const o = { ...PREFS, ...(base || {}) };
  if (p && typeof p === 'object') {
    for (const k of ['rem', 'wt', 'ms', 'week', 'back', 'coach']) if (typeof p[k] === 'boolean') o[k] = p[k];
    if (p.remAt === '' || (typeof p.remAt === 'string' && HM.test(p.remAt))) o.remAt = p.remAt;
    if (typeof p.wtAt === 'string' && HM.test(p.wtAt)) o.wtAt = p.wtAt;
    if (Number.isInteger(p.msDow) && p.msDow >= 0 && p.msDow <= 6) o.msDow = p.msDow;
  }
  return o;
}
const toMin = (hm) => +hm.slice(0, 2) * 60 + +hm.slice(3, 5);
const fromMin = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const clampDay = (m) => Math.min(21 * 60, Math.max(8 * 60, m));     // тихие часы: только 08:00–21:00
export function remindAt(prefs, planAt) {
  if (prefs.remAt && HM.test(prefs.remAt)) return fromMin(clampDay(toMin(prefs.remAt)));
  if (planAt && HM.test(planAt)) return fromMin(clampDay(toMin(planAt) - 60));
  return '18:00';
}
// местное время: дата, минуты от полуночи, день недели (0 = понедельник, как в приложении)
export function local(tz, now = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  const wd = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[p.weekday];
  return { date: p.year + '-' + p.month + '-' + p.day, min: +p.hour * 60 + +p.minute, dow: wd };
}
// окно срабатывания: от назначенной минуты в течение часа (проверка раз в 5 минут, повтор исключает отметка в push_sent)
const due = (lt, hm) => lt.min >= toMin(hm) && lt.min < toMin(hm) + 60;

// подпись мини-приложения: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
export function checkInitData(initData, token, maxAgeSec = 86400, now = Date.now()) {
  if (typeof initData !== 'string' || initData.length > 4096 || !token) return null;
  const q = new URLSearchParams(initData); const hash = q.get('hash'); if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  q.delete('hash');
  const dcs = [...q.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => k + '=' + v).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const calc = crypto.createHmac('sha256', key).update(dcs).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(calc), Buffer.from(hash))) return null;
  const ad = +q.get('auth_date'); if (!(ad > 0) || now / 1000 - ad > maxAgeSec) return null;
  let user = null; try { user = JSON.parse(q.get('user') || 'null'); } catch {}
  if (!user || !user.id) return null;
  return { user, startParam: q.get('start_param') || '' };
}

const rnd = (n) => crypto.randomBytes(n).toString('base64url');
const fmtKg = (v) => String(Math.round(v * 10) / 10).replace('.', ',');

export function installTelegram({ db, route, auth, bad, HttpError, lim, ip, normPhone, audit, emit, deliver, mirror, issue, cfg, log = () => {} }) {
  const on = !!(cfg && cfg.botName && cfg.api);
  const staff = cfg && cfg.staff ? String(cfg.staff) : '';
  const webapp = cfg && cfg.webapp ? cfg.webapp.replace(/\/+$/, '/') : '';

  // ---------- отправка ----------
  async function call(method, payload) {
    if (!on) return null;
    try { return await cfg.api(method, payload); }
    catch (e) {
      const m = String(e && e.message || '');
      if (/\b403\b|blocked|deactivated|chat not found/i.test(m) && payload && payload.chat_id) await db.query('UPDATE tg_accounts SET blocked=true WHERE chat_id=$1', [String(payload.chat_id)]).catch(() => {});
      log('tg', method, m); return null;
    }
  }
  const send = (chat, text, markup, extra = {}) => call('sendMessage', { chat_id: chat, text, ...(markup ? { reply_markup: markup } : {}), ...extra });
  const app = (text, q) => (webapp ? { text, web_app: { url: webapp + (q ? '?' + q : '') } } : null);
  const kb = (...rows) => ({ inline_keyboard: rows.map((r) => r.filter(Boolean)).filter((r) => r.length) });
  const cb = (text, data) => ({ text, callback_data: data });

  async function acc(where, val) {
    return (await db.query(`SELECT a.*, u.name, u.role FROM tg_accounts a JOIN users u ON u.id=a.user_id AND u.deleted_at IS NULL WHERE a.${where}=$1`, [String(val)])).rows[0] || null;
  }
  const firstName = (a) => String((a && a.name) || '').trim().split(/\s+/)[0] || '';

  // привязка: один Telegram — один аккаунт Forma; данные включаются в синхронизацию устройств
  async function link(userId, from, chat, username) {
    await db.tx(async (t) => {
      await t.query('DELETE FROM tg_accounts WHERE (tg_id=$1 AND user_id<>$2)', [String(from), userId]);
      const prev = (await t.query('SELECT prefs FROM tg_accounts WHERE user_id=$1', [userId])).rows[0];
      await t.query(`INSERT INTO tg_accounts(user_id, tg_id, chat_id, username, prefs) VALUES($1,$2,$3,$4,$5::jsonb)
        ON CONFLICT (user_id) DO UPDATE SET tg_id=EXCLUDED.tg_id, chat_id=EXCLUDED.chat_id, username=EXCLUDED.username, blocked=false, linked_at=now()`,
      [userId, String(from), String(chat), username ? String(username).slice(0, 64) : null, JSON.stringify(cleanPrefs(prev && prev.prefs))]);
      await t.query('UPDATE users SET backup=true WHERE id=$1', [userId]);
    });
    await audit(userId, 'tg.link', null, {});
    try { const ev = await emit(db, userId, 'self.tg', { linked: true }); deliver(userId, ev); } catch {}
  }
  async function welcome(chat, userId) {
    const a = await acc('user_id', userId);
    await send(chat, fill(T.linked, { name: nameMid(firstName(a)) }), { remove_keyboard: true });
    await send(chat, T.tune, kb([app(T.open, 'tg=home')], [app(T.tuneBtn, 'tg=settings')]));
  }

  // ---------- вход в Forma по номеру прямо в боте (без приложения) ----------
  async function userByPhone(phone) {
    const r = (await db.query('SELECT id FROM users WHERE phone=$1 AND deleted_at IS NULL', [phone])).rows[0];
    if (r) return r.id;
    const id = crypto.randomUUID();
    await db.query('INSERT INTO users(id, phone) VALUES($1,$2)', [id, phone]);
    await audit(id, 'phone.login', null, { via: 'telegram-bot' });
    return id;
  }

  // ---------- обработка обновлений (вызывается webhook'ом из login.js до логики входа) ----------
  async function handle(u) {
    if (!on || !u) return false;
    if (u.my_chat_member) {
      const st = u.my_chat_member.new_chat_member && u.my_chat_member.new_chat_member.status;
      if (u.my_chat_member.chat && u.my_chat_member.chat.type === 'private') await db.query('UPDATE tg_accounts SET blocked=$2 WHERE chat_id=$1', [String(u.my_chat_member.chat.id), st === 'kicked']);
      return true;
    }
    if (u.callback_query) return onCallback(u.callback_query);
    const msg = u.message; if (!msg || !msg.chat || !msg.from) return false;
    if (staff && String(msg.chat.id) === staff) { if (cfg.onStaffReply) await cfg.onStaffReply(msg); return true; }
    if (msg.chat.type !== 'private') return true;
    const chat = String(msg.chat.id), from = String(msg.from.id), text = typeof msg.text === 'string' ? msg.text.trim() : '';

    const lk = text.match(/^\/start\s+L([A-Za-z0-9_-]{16,64})$/);
    if (lk) {
      const r = (await db.query('DELETE FROM tg_nonces WHERE nonce=$1 RETURNING user_id, (expires_at > now()) AS live', [lk[1]])).rows[0];
      if (!r || !r.live) { await send(chat, T.linkExpired); return true; }
      await link(r.user_id, from, chat, msg.from.username); await welcome(chat, r.user_id); return true;
    }
    if (/^\/start$/.test(text)) {
      const a = await acc('tg_id', from);
      if (a) { await db.query('UPDATE tg_accounts SET blocked=false, chat_id=$2 WHERE user_id=$1', [a.user_id, chat]); await send(chat, fill(T.linkedAgain, { name: nameMid(firstName(a)) }), kb([app(T.open, 'tg=home')])); return true; }
      await send(chat, T.hello, { keyboard: [[{ text: T.helloBtn, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true, input_field_placeholder: 'Нажмите «' + T.helloBtn + '»' });
      return true;
    }
    if (/^\/stop$/.test(text)) {
      const a = await acc('tg_id', from);
      if (a) await db.query("UPDATE tg_accounts SET prefs = prefs || '{\"rem\":false,\"wt\":false,\"ms\":false,\"week\":false,\"back\":false}'::jsonb WHERE user_id=$1", [a.user_id]);
      await send(chat, T.stopped); return true;
    }
    if (/^\/settings$/.test(text)) { await send(chat, T.settingsHint, kb([app(T.tuneBtn, 'tg=settings')])); return true; }
    if (msg.contact) {
      // вход ждёт подтверждения номера из приложения (login.js) — пусть его обработает логика входа
      const pend = (await db.query("SELECT 1 FROM tg_logins WHERE chat_id=$1 AND from_id=$2 AND status='wait' AND expires_at>now() LIMIT 1", [chat, from])).rows.length;
      if (pend) return false;
      if (String(msg.contact.user_id || '') !== from) { await send(chat, T.contactOnlyOwn); return true; }
      const phone = normPhone(msg.contact.phone_number); if (!phone) { await send(chat, T.contactOnlyOwn); return true; }
      if (!lim.hit('tgc:' + from, 10, 3600e3)) return true;
      const uid = await userByPhone(phone);
      await link(uid, from, chat, msg.from.username); await welcome(chat, uid); return true;
    }
    if (text.startsWith('/start')) return false;            // /start <nonce> — вход из приложения (login.js)
    const num = text.match(/^(\d{2,3}(?:[.,]\d{1,2})?)\s*(?:кг|kg)?\.?$/i);
    if (num) {
      const a = await acc('tg_id', from); if (!a) { await send(chat, T.needLink); return true; }
      const v = parseFloat(num[1].replace(',', '.'));
      if (!(v > 20 && v < 400)) { await send(chat, T.weightBad); return true; }
      const lt = local(tzOf(a)), d = lt.date;
      await mirror.putWeight(a.user_id, d, v);
      const old = (await db.query('SELECT v::float8 AS v FROM weights WHERE user_id=$1 AND NOT deleted AND d BETWEEN $2::date AND $3::date ORDER BY d DESC LIMIT 1', [a.user_id, shiftDate(d, -9), shiftDate(d, -6)])).rows[0];
      const dl = old ? Math.round((v - old.v) * 10) / 10 : null;
      await send(chat, fill(T.weightSaved, { v: fmtKg(v), delta: dl != null && dl !== 0 ? fill(T.weightDelta, { d: (dl > 0 ? '+' : '−') + fmtKg(Math.abs(dl)) }) : '' }));
      return true;
    }
    if (text) { await send(chat, T.unknown, kb([app(T.open, 'tg=home')])); return true; }
    return true;
  }
  const tzOf = (a) => (a && validTz(a.tz) ? a.tz : DEFAULT_TZ);

  async function onCallback(q) {
    const chat = q.message && q.message.chat ? String(q.message.chat.id) : '';
    const ack = (text) => call('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text } : {}) });
    if (staff && chat === staff) { if (cfg.onStaffCallback) await cfg.onStaffCallback(q, call); else await ack(); return true; }
    const a = await acc('tg_id', q.from && q.from.id); if (!a) { await ack(); return true; }
    const data = String(q.data || ''), lt = local(tzOf(a));
    const done = () => call('editMessageReplyMarkup', { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
    const last = await lastTrained(a.user_id);
    const answered = () => (last ? db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1,'tg:bans',$2) ON CONFLICT DO NOTHING", [a.user_id, last]) : null);
    if (data === 'mv') {
      const tomorrow = shiftDate(lt.date, 1);
      await db.query('UPDATE tg_accounts SET moved=$2::date WHERE user_id=$1', [a.user_id, tomorrow]);
      const ps = (await db.query('SELECT at FROM push_state WHERE user_id=$1', [a.user_id])).rows[0];
      await ack(); await done(); await send(chat, fill(T.moved, { time: remindAt(cleanPrefs(a.prefs), ps && ps.at) }));
    } else if (data === 'ws') { await ack(); await done(); await send(chat, T.skipped); }
    else if (data === 'b:t') { await answered(); await ack(); await done(); await send(chat, T.tired, kb([app(T.startBtn, 'tg=light&min=20')])); }
    else if (data === 'b:n') { await answered(); await ack(); await done(); await send(chat, T.noTime, kb([app(T.startBtn, 'tg=light&min=15')])); }
    else if (data === 'b:p') { await answered(); await ack(); await done(); await send(chat, T.painAsk, kb([cb(T.zones.back, 'z:back'), cb(T.zones.knee, 'z:knee')], [cb(T.zones.shoulder, 'z:shoulder'), cb(T.zones.other, 'z:other')])); }
    else if (data === 'b:s') {
      await answered(); await db.query('UPDATE tg_accounts SET back_mute=$2::date WHERE user_id=$1', [a.user_id, shiftDate(lt.date, 7)]);
      await ack(); await done(); await send(chat, T.soon);
    } else if (/^z:(back|knee|shoulder|other)$/.test(data)) {
      const zone = data.slice(2); await ack(); await done();
      if (zone === 'other') await send(chat, T.painOther, kb([app(T.painMap, 'tg=health')]));
      else await send(chat, T.painOk, kb([app(T.painOpen, 'tg=light&min=20&avoid=' + zone)]));
      // отметка тренеру (только сам факт и зона; подробности — в приложении)
      const lk = (await db.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [a.user_id])).rows[0];
      if (lk) { try { const ev = await emit(db, lk.coach_id, 'client.flag', { clientId: a.user_id, name: a.name || '', zone, d: lt.date }); deliver(lk.coach_id, ev); } catch {} }
    } else await ack();
    return true;
  }

  // ---------- маршруты приложения ----------
  route('GET', /^\/v1\/tg\/me$/, async ({ req }) => {
    const u = await auth(req);
    if (!on) return { on: false };
    const a = await acc('user_id', u.id);
    return { on: true, bot: cfg.botName, linked: !!a, username: a ? a.username : null, blocked: a ? a.blocked : false, prefs: cleanPrefs(a && a.prefs) };
  });
  route('POST', /^\/v1\/tg\/link$/, async ({ req }) => {
    const u = await auth(req); if (!on) throw new HttpError(404, 'tg_disabled');
    if (!lim.hit('tglink:' + u.id, 20, 3600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 3600 });
    const nonce = rnd(18);
    await db.query("INSERT INTO tg_nonces(nonce, user_id, expires_at) VALUES($1,$2, now() + interval '15 minutes')", [nonce, u.id]);
    await db.query('DELETE FROM tg_nonces WHERE expires_at < now()').catch(() => {});
    return { url: 'https://t.me/' + cfg.botName + '?start=L' + nonce, ttlSec: 900 };
  });
  route('PUT', /^\/v1\/tg\/prefs$/, async ({ req, body }) => {
    const u = await auth(req); const a = await acc('user_id', u.id); if (!a) throw new HttpError(404, 'not_linked');
    const p = cleanPrefs(body.prefs, a.prefs), tz = validTz(body.tz) ? body.tz : a.tz;
    await db.query('UPDATE tg_accounts SET prefs=$2::jsonb, tz=$3 WHERE user_id=$1', [u.id, JSON.stringify(p), tz]);
    return { ok: true, prefs: p };
  });
  route('DELETE', /^\/v1\/tg\/link$/, async ({ req }) => {
    const u = await auth(req);
    const r = await db.query('DELETE FROM tg_accounts WHERE user_id=$1 RETURNING chat_id', [u.id]);
    await audit(u.id, 'tg.unlink', null, {});
    return { ok: true, was: r.rows.length > 0 };
  });
  // вход из мини-приложения: подпись initData проверяется ключом бота; аккаунт — по привязанному Telegram
  route('POST', /^\/v1\/auth\/tg\/webapp$/, async ({ req, body }) => {
    if (!on || !cfg.token) throw new HttpError(404, 'tg_disabled');
    if (!lim.hit('tgwa:' + ip(req), 120, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 60 });
    const v = checkInitData(body.initData, cfg.token); if (!v) throw new HttpError(401, 'bad_init_data');
    const a = await acc('tg_id', v.user.id);
    if (!a) throw new HttpError(409, 'not_linked', { bot: cfg.botName });
    const tz = validTz(body.tz) ? body.tz : null;
    await db.query('UPDATE tg_accounts SET username=COALESCE($2, username), tz=COALESCE($3, tz) WHERE user_id=$1', [a.user_id, v.user.username || null, tz]);
    return { ...(await issue(a.user_id)), tg: { username: v.user.username || null, first: v.user.first_name || '' } };
  });

  // ---------- рассылки по расписанию ----------
  async function lastTrained(userId) {
    const s = (await db.query("SELECT max(d)::text AS d FROM sessions WHERE user_id=$1 AND NOT deleted AND COALESCE((payload->>'pct')::numeric,0) > 0", [userId])).rows[0];
    const p = (await db.query('SELECT last::text AS d FROM push_state WHERE user_id=$1', [userId])).rows[0];
    const a = s && s.d, b = p && p.d; return a && b ? (a > b ? a : b) : a || b || null;
  }
  const mark = async (userId, kind, key) => (await db.query('INSERT INTO push_sent(user_id, kind, key) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING key', [userId, kind, key])).rows.length > 0;
  const was = async (userId, kind, key) => (await db.query('SELECT 1 FROM push_sent WHERE user_id=$1 AND kind=$2 AND key=$3', [userId, kind, key])).rows.length > 0;
  async function countSessions(userId, from, to) {
    return (await db.query("SELECT count(*)::int AS n FROM sessions WHERE user_id=$1 AND NOT deleted AND d BETWEEN $2::date AND $3::date AND COALESCE((payload->>'pct')::numeric,0) > 0", [userId, from, to])).rows[0].n;
  }

  async function tick(now = new Date()) {
    if (!on) return { sent: 0 };
    const rows = (await db.query(`SELECT a.user_id, a.chat_id, a.prefs, a.tz, a.back_mute::text AS back_mute, a.moved::text AS moved, u.name,
        s.days, s.at, s.mins, (SELECT p.tz FROM push_subs p WHERE p.user_id=a.user_id AND p.tz IS NOT NULL ORDER BY created_at DESC LIMIT 1) AS ptz
      FROM tg_accounts a JOIN users u ON u.id=a.user_id AND u.deleted_at IS NULL LEFT JOIN push_state s ON s.user_id=a.user_id
      WHERE NOT a.blocked`)).rows;
    let sent = 0;
    for (const r of rows) {
      try { sent += await one(r, now); } catch (e) { log('tg tick', e && e.message); }
    }
    return { sent };
  }
  async function one(r, now) {
    const p = cleanPrefs(r.prefs), tz = validTz(r.tz) ? r.tz : validTz(r.ptz) ? r.ptz : DEFAULT_TZ, lt = local(tz, now), uid = r.user_id, chat = r.chat_id;
    const name = String(r.name || '').trim().split(/\s+/)[0] || '';
    let n = 0;
    const dayFree = async () => mark(uid, 'day', lt.date);         // общий с push лимит «одно сообщение в день»

    // 1. итоги недели: воскресенье 07:00, без звука (тихие часы)
    if (p.week && lt.dow === 6 && due(lt, '07:00')) {
      if (await mark(uid, 'week', lt.date)) {
        await mark(uid, 'day', lt.date);
        const any = (await db.query('SELECT 1 FROM sessions WHERE user_id=$1 AND NOT deleted LIMIT 1', [uid])).rows.length > 0;
        const mon = shiftDate(lt.date, -6);
        const w = weekText(any ? await countSessions(uid, mon, lt.date) : null, any ? await countSessions(uid, shiftDate(mon, -7), shiftDate(mon, -1)) : null);
        if (await send(chat, w.title + '\n' + w.body, kb([app(T.weekBtn, 'push=week')]), { disable_notification: true })) n++;
      }
      return n;
    }
    if (lt.min < 8 * 60 || lt.min >= 22 * 60) return n;            // тихие часы

    // 2. вес и замеры (по согласию; отдельно от лимита — человек сам попросил)
    if ((p.wt || p.ms) && due(lt, p.wtAt)) {
      const wDue = p.wt && !(await was(uid, 'tg:wt', lt.date)) && !(await db.query('SELECT 1 FROM weights WHERE user_id=$1 AND d=$2::date AND NOT deleted', [uid, lt.date])).rows.length;
      let mDue = p.ms && lt.dow === p.msDow && !(await was(uid, 'tg:ms', lt.date));
      if (mDue) {   // замеры уже внесены на этой неделе — не просим
        const m = (await db.query("SELECT value FROM docs WHERE user_id=$1 AND key='meas'", [uid])).rows[0];
        const from = shiftDate(lt.date, -lt.dow);
        const L = m && m.value ? (Array.isArray(m.value) ? m.value : m.value.list) : null;   // приложение хранит замеры как {list:[...]}
        if (Array.isArray(L) && L.some((x) => x && typeof x.d === 'string' && x.d >= from)) mDue = false;
      }
      if (wDue || mDue) {
        if (wDue) await mark(uid, 'tg:wt', lt.date);
        if (mDue) await mark(uid, 'tg:ms', lt.date);
        const text = wDue && mDue ? T.weightAndMeas : wDue ? T.weight : T.meas;
        const k = wDue && mDue ? kb([app(T.weightBtn, 'tg=weight')], [app(T.measBtn, 'tg=meas')]) : wDue ? kb([app(T.weightBtn, 'tg=weight')], [cb(T.skipBtn, 'ws')]) : kb([app(T.measBtn, 'tg=meas')]);
        if (await send(chat, text, k)) n++;
      }
    }

    // 3–4. возвращение и напоминание — в час напоминания, одно в день
    const at = remindAt(p, r.at);
    if (!due(lt, at)) return n;
    const last = await lastTrained(uid);
    if (last && last >= lt.date) return n;                            // сегодня уже тренировался
    const gap = last ? dayDiff(last, lt.date) : null;
    if (p.back && gap != null && (gap === 7 || gap === 14 || gap === 30) && !(r.back_mute && r.back_mute >= lt.date)) {
      if (gap === 14 && (await was(uid, 'tg:bans', last))) return n;   // на «Как вы?» уже ответили
      if (await was(uid, 'tg:back', last + ':' + gap)) return n;
      if (!(await dayFree())) return n;
      await mark(uid, 'tg:back', last + ':' + gap);
      let ok;
      if (gap === 7) ok = await send(chat, fill(T.back7, { Name: nameHead(name) }).replace(/^([a-zа-яё])/, (c) => c.toUpperCase()), kb([cb(T.bTired, 'b:t'), cb(T.bTime, 'b:n')], [cb(T.bPain, 'b:p'), cb(T.bSoon, 'b:s')]));
      else if (gap === 14) ok = await send(chat, T.back14, kb([app(T.back14Btn, 'tg=light&min=15')]));
      else ok = await send(chat, T.back30, kb([app(T.back30Btn, 'tg=today')]));
      return ok ? n + 1 : n;
    }
    if (gap != null && gap >= 7) return n;                            // в паузе — только сообщения возвращения
    const days = Array.isArray(r.days) ? r.days : [];
    if (!p.rem || !(days.includes(lt.dow) || r.moved === lt.date)) return n;
    if (await was(uid, 'tg:rem', lt.date)) return n;
    if (!(await dayFree())) return n;                                 // push уже напомнил сегодня
    await mark(uid, 'tg:rem', lt.date);
    const what = Number.isInteger(r.mins) && r.mins >= 5 ? ' · ' + r.mins + ' мин' : '';
    if (await send(chat, fill(T.today, { what }), kb([app(T.todayBtn, 'tg=today')], [cb(T.moveBtn, 'mv')]))) n++;
    return n;
  }

  // меню бота: кнопка слева от поля ввода открывает мини-приложение
  async function setup() {
    if (!on) return;
    if (webapp) await call('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Forma', web_app: { url: webapp } } });
    await call('setMyCommands', { commands: [{ command: 'start', description: 'Войти в Forma' }, { command: 'settings', description: 'Что присылать' }, { command: 'stop', description: 'Не присылать сообщения' }] });
  }
  // после входа в приложении через бота (login.js): этот Telegram сразу привязан
  async function onLogin(userId, from, chat) { if (on && from && chat) { await link(userId, from, chat, null); } }

  return { handle, tick, setup, onLogin, send, call, link, on };
}
