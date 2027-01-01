import { makeScheduler, validTz, loadPrefs, quietNow, userTz, isTime, PREF_KEYS, PREF_TIMES } from './sched.js';
import { cleanEvents, ics, oneEvent } from './cal.js';
import { startMs, when, cleanLink, SELECT as ONLINE, view as onlineView, calEvent } from './online.js';
import { declarative } from './push.js';
import crypto from 'node:crypto';
import { WebSocketServer } from 'ws';
import { signToken, readToken, checkCode, inviteCode, Limiter } from './auth.js';
import { installLogin } from './login.js';
import { installCabinet, purgeOwn, mergeOwn } from './cabinet.js';
import { installVideo } from './video.js';
import { installOwner } from './owner.js';
import { installStudio } from './studio.js';
import { installCrm } from './crm.js';
import { installStats } from './stats.js';

const TOKEN_TTL = 60 * 24 * 3600;        // 60 дней, обновляется при каждом заходе в /v1/me
const MAX_BODY = 512 * 1024;
const MAX_DOC = 200 * 1024;
const DOC_LIMIT = { nutr: 60 * 1024, nsum: 40 * 1024 };   // питание: только итоги по дням, не журнал продуктов
const DOC_KEYS = new Set(['profile', 'plan', 'progs', 'set', 'nutr', 'nsum']);   // cnorm пишет только тренер (отдельный маршрут)
const CONSENT_V = 'v1';
const ISO = /^\d{4}-\d{2}-\d{2}$/;

class HttpError extends Error {
  constructor(status, code, extra) { super(code); this.status = status; this.code = code; this.extra = extra; }
}
const bad = (code, extra) => new HttpError(400, code, extra);

export function createApp({ db, secret, trustProxy = false, log = () => {}, sms = { send: async () => {} }, demo = null, smsDailyCap = 500, phoneAuth = false, push = null, origins = null, login = {}, appUrl = '', video = null, clock = () => new Date() }) {
  if (!secret || secret.length < 32) throw new Error('SECRET must be at least 32 chars');
  const lim = new Limiter();
  const restT = new Map();   // таймеры «Отдых окончен» по пользователю
  const sockets = new Map();             // userId -> Set<ws>
  const sweeper = setInterval(() => lim.sweep(), 600e3); sweeper.unref?.();

  // ---------- события: запись в журнал + доставка онлайн ----------
  async function emit(q, to, type, payload = {}) {
    const r = await q.query('INSERT INTO events(to_user,type,payload) VALUES($1,$2,$3::jsonb) RETURNING id, created_at', [to, type, JSON.stringify(payload)]);
    const ev = { id: Number(r.rows[0].id), type, payload, at: new Date(r.rows[0].created_at).toISOString() };
    return ev;
  }
  function deliver(to, ev) {          // вызывается ПОСЛЕ коммита
    const set = sockets.get(to); if (!set) return;
    const msg = JSON.stringify({ t: 'event', ...ev });
    for (const ws of set) if (ws.readyState === 1) ws.send(msg);
  }
  async function emitTx(to, type, payload) {      // отдельная запись + доставка
    const ev = await emit(db, to, type, payload); deliver(to, ev); return ev;
  }
  function kick(userId, reason) {     // закрыть сокеты (удаление аккаунта, отзыв роли)
    const set = sockets.get(userId); if (!set) return;
    for (const ws of set) { try { ws.send(JSON.stringify({ t: 'bye', reason })); ws.close(4001, reason); } catch {} }
  }

  // push: не блокирует ответ, ошибки не ломают запрос. Мёртвые подписки удаляются.
  async function notify(to, payload) {
    if (!push) return 0;
    payload = declarative(payload, appUrl);
    let subs; try { subs = (await db.query('SELECT endpoint, p256dh, auth FROM push_subs WHERE user_id=$1', [to])).rows; } catch { return 0; }
    let n = 0;
    await Promise.all(subs.map(async (s) => {
      try { await push.send(s, payload); n++; }
      catch (e) { if (e && e.gone) db.query('DELETE FROM push_subs WHERE endpoint=$1', [s.endpoint]).catch(() => {}); }
    }));
    return n;
  }

  // событие клиента для тренера: в тихие часы (22:00–8:00) ждёт утра
  async function notifyEvent(to, payload, prefs) {
    if (prefs.quiet && quietNow(await userTz(db, to), clock())) { await db.query('INSERT INTO push_queue(user_id, payload) VALUES($1,$2::jsonb)', [to, JSON.stringify(payload)]); return 0; }
    return notify(to, payload);
  }

  // Личный рекорд: вес в упражнении больше всего, что было раньше (первое выполнение рекордом не считаем)
  async function newRecord(userId, list) {
    const top = (s) => { const m = new Map(); for (const x of s.ex || []) { if (!x || x.mode === 'time') continue; for (const q of x.sets || []) { const w = Number(q && q.w) || 0; if (q && q.done !== false && w > 0 && (!m.has(x.id) || w > m.get(x.id).w)) m.set(x.id, { w, v: q.v, n: x.n }); } } return m; };
    const old = (await db.query('SELECT payload FROM sessions WHERE user_id=$1 AND NOT (id = ANY($2::text[])) ORDER BY d DESC LIMIT 500', [userId, list.map((s) => s.id)])).rows;
    const best = new Map(); for (const r of old) for (const [id, v] of top(r.payload)) if (!best.has(id) || v.w > best.get(id)) best.set(id, v.w);
    for (const s of list) for (const [id, v] of top(s)) if (best.has(id) && v.w > best.get(id)) return String(v.n || 'Упражнение').slice(0, 60) + ': ' + String(v.w).replace('.', ',') + ' кг' + (Number(v.v) ? ' × ' + Number(v.v) : '');
    return null;
  }

  // ---------- вспомогательное ----------
  const audit = (actor, action, target, meta = {}) =>
    db.query('INSERT INTO audit_log(actor,action,target,meta) VALUES($1,$2,$3,$4::jsonb)', [actor, action, target, JSON.stringify(meta)]).catch(() => {});

  async function userFromToken(tok) {
    const p = readToken(secret, tok); if (!p) return null;
    const r = await db.query('SELECT id, role, name, token_ver FROM users WHERE id=$1 AND deleted_at IS NULL', [p.sub]);
    return r.rows[0] && r.rows[0].token_ver === (p.v || 0) ? r.rows[0] : null;   // после «Выйти везде» старые токены не действуют
  }
  async function auth(req) {
    const h = req.headers.authorization || '';
    const u = await userFromToken(h.startsWith('Bearer ') ? h.slice(7) : '');
    if (!u) throw new HttpError(401, 'unauthorized');
    return u;
  }
  // Минимизация данных: на сервер попадает только то, что нужно тренеру (или клиент сам включил копию).
  async function syncAllowed(q, userId) {
    const r = (await q.query("SELECT backup, EXISTS (SELECT 1 FROM links WHERE client_id=$1 AND status='active') AS linked FROM users WHERE id=$1", [userId])).rows[0];
    return !!r && (r.backup || r.linked);
  }
  // После разрыва связи данные клиента с сервера удаляются (если копия не включена): основная копия у клиента на телефоне.
  async function purgeIfNoBackup(q, userId) {
    const r = (await q.query('SELECT backup FROM users WHERE id=$1', [userId])).rows[0];
    if (!r || r.backup) return false;
    await q.query('DELETE FROM docs WHERE user_id=$1', [userId]);
    await q.query('DELETE FROM sessions WHERE user_id=$1', [userId]);
    await q.query('DELETE FROM weights WHERE user_id=$1', [userId]);
    await purgeOwn(q, userId);
    return true;
  }
  const needCoach = (u) => { if (u.role !== 'coach') throw new HttpError(403, 'coach_only'); };
  const ip = (req) => (trustProxy && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',').pop().trim() : req.socket.remoteAddress) || '?';
  const mint = (id, v = 0) => signToken(secret, { sub: id, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL, ...(v ? { v } : {}) });

  async function activeLink(coachId, clientId) {
    const r = await db.query("SELECT id FROM links WHERE coach_id=$1 AND client_id=$2 AND status='active'", [coachId, clientId]);
    return r.rows.length > 0;
  }

  function validDate(s) { return typeof s === 'string' && ISO.test(s) && !isNaN(Date.parse(s)); }

  // ---------- обработчики ----------
  const routes = [];
  const route = (method, re, fn, opt = {}) => routes.push({ method, re, fn, raw: !!opt.raw });   // raw: тело запроса читает сам маршрут (загрузка видео)

  route('POST', /^\/v1\/auth\/device$/, async ({ req, body }) => {
    if (!lim.hit('dev:' + ip(req), 200, 3600e3)) throw new HttpError(429, 'rate_limited');
    const id = typeof body.deviceId === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(body.deviceId) ? body.deviceId : null;
    if (!id) throw bad('bad_device');
    const found = await db.query('SELECT u.id, u.role, u.token_ver FROM user_devices d JOIN users u ON u.id=d.user_id AND u.deleted_at IS NULL WHERE d.device_id=$1', [id]);
    let u = found.rows[0] || (await db.query('SELECT id, role, token_ver FROM users WHERE device_id=$1 AND deleted_at IS NULL', [id])).rows[0];
    if (!u && body.only === true) throw new HttpError(404, 'no_account');   // кабинет был под входом, а вход закрыт: новый пустой не заводим
    if (!u) {
      const uid = crypto.randomUUID();
      await db.query("INSERT INTO users(id, device_id) VALUES($1,$2) ON CONFLICT (device_id) DO NOTHING", [uid, id]);
      u = (await db.query('SELECT id, role, token_ver FROM users WHERE device_id=$1', [id])).rows[0];
    }
    return { token: mint(u.id, u.token_ver), userId: u.id, role: u.role };
  });

  route('GET', /^\/v1\/me$/, async ({ req }) => {
    const u = await auth(req);
    const out = { userId: u.id, role: u.role, name: u.name, token: mint(u.id, u.token_ver) };
    if (u.role === 'coach') {
      const c = await db.query('SELECT invite_code, display_name FROM coaches WHERE user_id=$1', [u.id]);
      out.invite = c.rows[0]?.invite_code || null; out.displayName = c.rows[0]?.display_name || '';
    } else {
      const l = await db.query("SELECT l.coach_id, c.display_name, c.invite_code FROM links l JOIN coaches c ON c.user_id=l.coach_id WHERE l.client_id=$1 AND l.status='active'", [u.id]);
      out.coach = l.rows[0] ? { id: l.rows[0].coach_id, name: l.rows[0].display_name, code: l.rows[0].invite_code } : null;
    }
    return out;
  });

  route('POST', /^\/v1\/me\/backup$/, async ({ req, body }) => {
    const u = await auth(req); const on = body.on === true;
    await db.query('UPDATE users SET backup=$2 WHERE id=$1', [u.id, on]);
    let purged = false;
    if (!on && !(await activeLinkOf(u.id))) purged = await purgeIfNoBackup(db, u.id);
    return { ok: true, backup: on, purged };
  });
  async function activeLinkOf(clientId) { return (await db.query("SELECT 1 FROM links WHERE client_id=$1 AND status='active'", [clientId])).rows.length > 0; }

  // Секретный код тренера: проверка только на сервере, лимит попыток, журнал.
  route('POST', /^\/v1\/coach\/claim$/, async ({ req, body }) => {
    const u = await auth(req);
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (code.length < 6 || code.length > 64) throw new HttpError(403, 'bad_code');
    const kU = 'claim:u:' + u.id, kI = 'claim:ip:' + ip(req);
    if (lim.left(kU, 5, 900e3) === 0 || lim.left(kI, 20, 900e3) === 0 || lim.left('claim:all', 200, 3600e3) === 0) throw new HttpError(429, 'locked', { retryAfterSec: 900 });
    const name = typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 60) : '';
    const codes = (await db.query("SELECT * FROM coach_codes WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())")).rows;
    let hit = null;
    for (const c of codes) if (checkCode(code, c.salt, c.hash)) { hit = c; break; }   // перебор всех кодов, время не зависит от попадания
    if (!hit) {
      lim.hit(kU, 5, 900e3); lim.hit(kI, 20, 900e3); lim.hit('claim:all', 200, 3600e3);      // подбор с тысяч адресов упирается в общий предел
      await audit(u.id, 'coach.claim.fail', null, { ip: ip(req) });
      throw new HttpError(403, 'bad_code', { attemptsLeft: lim.left(kU, 5, 900e3) });
    }
    const out = await db.tx(async (t) => {
      const already = (await t.query('SELECT invite_code FROM coaches WHERE user_id=$1', [u.id])).rows[0];
      if (already) return { invite: already.invite_code, again: true };
      const upd = await t.query('UPDATE coach_codes SET uses=uses+1 WHERE id=$1 AND (uses<max_uses OR (owner AND EXISTS (SELECT 1 FROM owner_keys))) RETURNING id', [hit.id]);
      if (!upd.rows.length) throw new HttpError(403, 'code_used');      // код владельца после создания ключа не кончается: новый телефон всё равно упрётся в Face ID
      // клиент, у которого был тренер, при переходе в роль тренера отвязывается
      const prev = await t.query("UPDATE links SET status='revoked_by_client', ended_at=now() WHERE client_id=$1 AND status='active' RETURNING coach_id", [u.id]);
      let inv, tries = 0;
      for (;;) {
        inv = inviteCode();
        try { await t.query('INSERT INTO coaches(user_id, code_id, invite_code, display_name) VALUES($1,$2,$3,$4)', [u.id, hit.id, inv, name || u.name]); break; }
        catch (e) { if (++tries > 5 || !/unique|duplicate/i.test(String(e.message))) throw e; }
      }
      await t.query("UPDATE users SET role='coach' WHERE id=$1", [u.id]);
      return { invite: inv, notify: prev.rows.map((r) => r.coach_id) };
    });
    lim.reset(kU);
    await audit(u.id, 'coach.claim.ok', null, { codeId: hit.id, label: hit.label });
    for (const cid of out.notify || []) await emitTx(cid, 'client.unlinked', { clientId: u.id, by: 'client' });
    return { role: 'coach', invite: out.invite, token: mint(u.id, u.token_ver) };
  });

  // Клиент вводит публичный код тренера. Ввод = согласие на доступ (текст версии CONSENT_V показывает приложение).
  route('POST', /^\/v1\/link$/, async ({ req, body }) => {
    const u = await auth(req);
    if (u.role === 'coach') throw new HttpError(409, 'coach_cannot_be_client');
    if (body.consent !== CONSENT_V) throw bad('consent_required');
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{4,12}$/.test(code)) throw new HttpError(404, 'code_not_found');
    if (!lim.hit('link:u:' + u.id, 10, 600e3) || !lim.hit('link:ip:' + ip(req), 60, 600e3)) throw new HttpError(429, 'rate_limited');
    const c = (await db.query('SELECT c.user_id, c.display_name FROM coaches c JOIN users x ON x.id=c.user_id AND x.deleted_at IS NULL WHERE c.invite_code=$1', [code])).rows[0];
    if (!c) throw new HttpError(404, 'code_not_found');
    if (c.user_id === u.id) throw bad('self_link');
    const cur = (await db.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [u.id])).rows[0];
    if (cur && cur.coach_id === c.user_id) return { ok: true, coach: { id: c.user_id, name: c.display_name }, again: true };
    if (cur) throw new HttpError(409, 'already_linked');
    const prof = (await db.query("SELECT value->>'name' AS n FROM docs WHERE user_id=$1 AND key='profile'", [u.id])).rows[0];
    await db.query("INSERT INTO links(coach_id, client_id, status, consent_v) VALUES($1,$2,'active',$3)", [c.user_id, u.id, CONSENT_V]);
    await audit(u.id, 'link.create', c.user_id);
    await emitTx(c.user_id, 'client.linked', { clientId: u.id, name: (prof && prof.n) || u.name || 'Клиент' });
    return { ok: true, coach: { id: c.user_id, name: c.display_name } };
  });

  route('DELETE', /^\/v1\/link$/, async ({ req }) => {
    const u = await auth(req);
    const r = await db.query("UPDATE links SET status='revoked_by_client', ended_at=now() WHERE client_id=$1 AND status='active' RETURNING coach_id", [u.id]);
    for (const row of r.rows) { await audit(u.id, 'link.revoke', row.coach_id); await emitTx(row.coach_id, 'client.unlinked', { clientId: u.id, by: 'client' }); }
    const purged = r.rows.length ? await purgeIfNoBackup(db, u.id) : false;
    return { ok: true, was: r.rows.length > 0, purged };
  });

  // Единая синхронизация клиента: отправить накопленное, получить события после курсора.
  route('POST', /^\/v1\/sync$/, async ({ req, body }) => {
    const u = await auth(req);
    const docs = body.docs && typeof body.docs === 'object' ? body.docs : {};
    const sess = Array.isArray(body.sessions) ? body.sessions : [];
    const wts = Array.isArray(body.weights) ? body.weights : [];
    if (sess.length > 200 || wts.length > 400) throw new HttpError(413, 'batch_too_large');
    if ((Object.keys(docs).length || sess.length || wts.length) && !(await syncAllowed(db, u.id))) throw new HttpError(403, 'sync_not_enabled');
    const res = { docs: {}, conflicts: [], sessions: 0, updated: 0, weights: 0 };
    const touched = [], newSess = [];
    const evs = await db.tx(async (t) => {
      for (const key of Object.keys(docs)) {
        if (!DOC_KEYS.has(key)) throw bad('bad_doc_key', { key });
        const d = docs[key]; if (!d || typeof d !== 'object' || d.value == null) throw bad('bad_doc', { key });
        const json = JSON.stringify(d.value); if (json.length > (DOC_LIMIT[key] || MAX_DOC)) throw new HttpError(413, 'doc_too_large', { key });
        const base = Number.isInteger(d.rev) ? d.rev : 0;
        const cur = (await t.query('SELECT rev, value FROM docs WHERE user_id=$1 AND key=$2 FOR UPDATE', [u.id, key])).rows[0];
        if (!cur) {
          await t.query('INSERT INTO docs(user_id,key,rev,value) VALUES($1,$2,1,$3::jsonb) ON CONFLICT (user_id,key) DO NOTHING', [u.id, key, json]);
          res.docs[key] = { rev: 1 }; touched.push(key);
        } else if (cur.rev === base || d.force === true) {   // профиль/план: побеждает последняя запись; force — осознанная перезапись
          await t.query('UPDATE docs SET rev=rev+1, value=$3::jsonb, updated_at=now() WHERE user_id=$1 AND key=$2', [u.id, key, json]);
          res.docs[key] = { rev: cur.rev + 1 }; touched.push(key);
        } else {                                              // устаревшая версия: отдаём серверную, приложение решает
          res.conflicts.push(key); res.docs[key] = { rev: cur.rev, value: cur.value };
        }
        if (key === 'profile' && typeof d.value.name === 'string') await t.query('UPDATE users SET name=$2 WHERE id=$1', [u.id, d.value.name.slice(0, 60)]);
      }
      for (const s of sess) {
        if (!s || typeof s !== 'object' || typeof s.id !== 'string' || s.id.length > 300 || !validDate(s.d)) throw bad('bad_session');
        const json = JSON.stringify(s); if (json.length > 64 * 1024) throw new HttpError(413, 'session_too_large');
        const r = await t.query('INSERT INTO sessions(user_id,id,d,payload) VALUES($1,$2,$3::date,$4::jsonb) ON CONFLICT (user_id,id) DO UPDATE SET d=EXCLUDED.d, payload=EXCLUDED.payload WHERE sessions.payload IS DISTINCT FROM EXCLUDED.payload RETURNING (xmax = 0) AS fresh', [u.id, s.id, s.d, json]);
        if (r.rows.length && r.rows[0].fresh) { res.sessions++; newSess.push(s); } else if (r.rows.length) res.updated++;   // исправленная тренировка заменяет прежнюю, пуш тренеру второй раз не уходит
      }
      for (const w of wts) {
        const v = Number(w && w.v); if (!w || !validDate(w.d) || !(v > 20 && v < 400)) throw bad('bad_weight');
        const r = await t.query('INSERT INTO weights(user_id,d,v) VALUES($1,$2::date,$3) ON CONFLICT (user_id,d) DO UPDATE SET v=EXCLUDED.v RETURNING d', [u.id, w.d, Math.round(v * 10) / 10]);
        res.weights += r.rows.length;
      }
      const out = [];
      if (res.sessions || res.updated || res.weights || touched.length) {
        const lk = (await t.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [u.id])).rows[0];
        if (lk) out.push([lk.coach_id, await emit(t, lk.coach_id, 'client.updated', { clientId: u.id, sessions: res.sessions, weights: res.weights, docs: touched })]);
      }
      return out;
    });
    for (const [to, ev] of evs) deliver(to, ev);
    if (newSess.length) await sessionDone(u, newSess);
    // входящее клиенту: события после курсора
    const since = Number.isInteger(body.since) ? body.since : 0;
    res.events = await eventsSince(u.id, since);
    const cn = (await db.query("SELECT rev, value FROM docs WHERE user_id=$1 AND key='cnorm'", [u.id])).rows[0];
    if (cn && (await activeLinkOf(u.id))) res.cnorm = cn.value;
    res.cursor = res.events.length ? res.events[res.events.length - 1].id : since;
    return res;
  });

  // Тренеру: клиент завершил тренировку. Пропуск (pct=0) и старые записи (догрузка истории при привязке) пуш не вызывают.
  const todayMsk = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  async function sessionDone(u, list) {
    try {
      const lk = (await db.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [u.id])).rows[0]; if (!lk) return;
      const fresh = list.filter((s) => Number(s.pct) > 0 && s.d >= shift(todayMsk(), -1) && !s.demo);
      if (!fresh.length) return;
      const name = ((await db.query('SELECT name FROM users WHERE id=$1', [u.id])).rows[0] || {}).name || 'Клиент';
      const last = fresh[fresh.length - 1];
      const sessions = fresh.slice(-5).map((s) => ({ id: s.id, d: s.d, wn: String(s.wn || '').slice(0, 80), pct: Math.round(Number(s.pct) || 0) }));
      await emitTx(lk.coach_id, 'client.session', { clientId: u.id, name, sessions });
      const body = fresh.length === 1 ? 'Тренировка «' + (last.wn || 'без названия') + '» завершена · ' + Math.round(Number(last.pct)) + '%' : 'Завершено тренировок: ' + fresh.length;
      // одна тренировка — один пуш: дискомфорт важнее рекорда, рекорд важнее «завершил»
      const prefs = await loadPrefs(db, lk.coach_id);
      const sore = [...new Set(fresh.flatMap((s) => (s.ex || []).filter((x) => x && x.pain).map((x) => String(x.n || 'упражнение').slice(0, 60))))];
      const rec = prefs.pr ? await newRecord(u.id, fresh) : null;
      const done = 'тренировка ' + Math.round(Number(last.pct)) + '%';
      let title = name, text = body, on = prefs.session;
      if (prefs.pain && sore.length) { title = name + ': дискомфорт'; text = sore.join(', ') + ' · ' + done; on = true; }
      else if (rec) { title = name + ': новый рекорд'; text = rec + ' · ' + done; on = true; }
      if (on) await notifyEvent(lk.coach_id, { k: 'session', title, body: String(text).slice(0, 140), tag: 's-' + u.id, cid: u.id, d: last.d, sid: last.id, url: './?push=session&cid=' + u.id + '&d=' + last.d + '&sid=' + encodeURIComponent(last.id) }, prefs);
    } catch (e) { log('push session', e && e.message); }
  }

  const PUSH_HOST = /^https:\/\/(fcm\.googleapis\.com|android\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\//;
  route('GET', /^\/v1\/push\/key$/, async () => ({ key: push ? push.publicKey : null }));
  route('POST', /^\/v1\/push\/subscribe$/, async ({ req, body }) => {
    const u = await auth(req); if (!push) throw new HttpError(503, 'push_disabled');
    const ep = body && body.endpoint, k = body && body.keys;
    if (typeof ep !== 'string' || ep.length > 700 || !PUSH_HOST.test(ep)) throw bad('bad_endpoint');
    if (!k || typeof k.p256dh !== 'string' || typeof k.auth !== 'string' || k.p256dh.length > 200 || k.auth.length > 64 || !k.p256dh || !k.auth) throw bad('bad_keys');
    const tz = validTz(body.tz) ? body.tz : null;
    await db.query('INSERT INTO push_subs(endpoint,user_id,p256dh,auth,tz) VALUES($1,$2,$3,$4,$5) ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, tz=COALESCE(EXCLUDED.tz, push_subs.tz)', [ep, u.id, k.p256dh, k.auth, tz]);
    await db.query('DELETE FROM push_subs WHERE user_id=$1 AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 5)', [u.id]);
    return { ok: true };
  });
  route('POST', /^\/v1\/push\/test$/, async ({ req }) => {       // кнопка «Проверить» в профиле
    const u = await auth(req); if (!push) throw new HttpError(503, 'push_disabled');
    if (!lim.hit('ptest:' + u.id, 5, 600e3)) throw new HttpError(429, 'rate_limited');
    const n = await notify(u.id, { k: 'test', title: 'Forma', body: 'Уведомления работают', tag: 'test', url: './' });
    return { ok: true, sent: n };
  });
  route('GET', /^\/v1\/push\/prefs$/, async ({ req }) => { const u = await auth(req); return { prefs: await loadPrefs(db, u.id) }; });
  route('POST', /^\/v1\/push\/prefs$/, async ({ req, body }) => {
    const u = await auth(req);
    if (!lim.hit('pprefs:' + u.id, 120, 600e3)) throw new HttpError(429, 'rate_limited');
    const own = ((await db.query('SELECT prefs FROM push_prefs WHERE user_id=$1', [u.id])).rows[0] || {}).prefs || {};
    for (const k of PREF_KEYS) if (typeof (body && body[k]) === 'boolean') own[k] = body[k];
    for (const k of PREF_TIMES) if (body && (isTime(body[k]) || body[k] === '')) own[k] = body[k];
    await db.query('INSERT INTO push_prefs(user_id, prefs) VALUES($1,$2::jsonb) ON CONFLICT (user_id) DO UPDATE SET prefs=EXCLUDED.prefs', [u.id, JSON.stringify(own)]);
    return { prefs: await loadPrefs(db, u.id) };
  });
  // состояние для напоминаний: дни плана (0 = понедельник), время тренировки, включены ли напоминания, дата последней тренировки
  route('POST', /^\/v1\/push\/state$/, async ({ req, body }) => {
    const u = await auth(req); body = body || {};
    if (!lim.hit('pstate:' + u.id, 60, 600e3)) throw new HttpError(429, 'rate_limited');
    const days = Array.isArray(body.days) ? [...new Set(body.days.map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6))].sort() : [];
    const at = typeof body.at === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(body.at) ? body.at : null;
    const last = typeof body.last === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.last) && !isNaN(Date.parse(body.last)) ? body.last : null;
    const rem = body.rem !== false, mins = Number.isInteger(body.mins) && body.mins >= 5 && body.mins <= 240 ? body.mins : null;
    const day = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x) && !isNaN(Date.parse(x));
    const wlast = day(body.wlast) ? body.wlast : null, wmode = ['daily', 'weekly', 'off'].includes(body.wmode) ? body.wmode : null;
    const recent = Array.isArray(body.recent) ? JSON.stringify(body.recent.filter(day).slice(-30)) : null;
    await db.query('INSERT INTO push_state(user_id, days, at, rem, last, mins, wlast, wmode, recent, updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,now()) ON CONFLICT (user_id) DO UPDATE SET days=EXCLUDED.days, at=EXCLUDED.at, rem=EXCLUDED.rem, mins=EXCLUDED.mins, last=GREATEST(EXCLUDED.last, push_state.last), wlast=GREATEST(EXCLUDED.wlast, push_state.wlast), wmode=COALESCE(EXCLUDED.wmode, push_state.wmode), recent=COALESCE(EXCLUDED.recent, push_state.recent), updated_at=now()', [u.id, JSON.stringify(days), at, rem, last, mins, wlast, wmode, recent]);
    return { ok: true };
  });
  // «Отдых окончен», когда приложение свёрнуто: приложение сообщает время конца отдыха, сервер присылает push в этот момент.
  // at: время конца отдыха (мс с 1970), 0 — отменить. Таймеры в памяти: перезапуск сервера их сбрасывает (отдых короткий).
  route('POST', /^\/v1\/push\/rest$/, async ({ req, body }) => {
    // токен можно прислать в теле: тогда запрос «простой» (text/plain, без заголовка Authorization), браузер не делает
    // предварительный CORS-запрос и успевает отправить его keepalive-запросом в момент, когда iOS сворачивает приложение
    body = body || {};
    const u = req.headers.authorization ? await auth(req) : await userFromToken(typeof body.token === 'string' ? body.token : '');
    if (!u) throw new HttpError(401, 'unauthorized');
    if (!lim.hit('prest:' + u.id, 120, 600e3)) throw new HttpError(429, 'rate_limited');
    clearTimeout(restT.get(u.id)); restT.delete(u.id);
    const at = Number(body.at) || 0, ms = at - Date.now();
    if (!push || !(ms > 1500 && ms < 20 * 60e3)) return { ok: true, set: false };
    const next = typeof body.next === 'string' ? body.next.replace(/\s+/g, ' ').trim().slice(0, 80) : '';
    const t = setTimeout(() => { restT.delete(u.id); notify(u.id, { k: 'rest', title: 'Отдых окончен', body: next ? 'Дальше: ' + next : 'Пора к следующему подходу.', tag: 'rest', url: './?push=rest' }).catch(() => {}); }, ms);
    t.unref && t.unref(); restT.set(u.id, t);
    return { ok: true, set: true };
  });
  route('POST', /^\/v1\/push\/unsubscribe$/, async ({ req, body }) => {
    const u = await auth(req);
    if (body && typeof body.endpoint === 'string') await db.query('DELETE FROM push_subs WHERE user_id=$1 AND endpoint=$2', [u.id, body.endpoint]); else await db.query('DELETE FROM push_subs WHERE user_id=$1', [u.id]);
    return { ok: true };
  });

  async function eventsSince(userId, since, limit = 200) {
    const r = await db.query('SELECT id, type, payload, created_at FROM events WHERE to_user=$1 AND id>$2 ORDER BY id LIMIT $3', [userId, since, limit]);
    return r.rows.map((e) => ({ id: Number(e.id), type: e.type, payload: e.payload, at: new Date(e.created_at).toISOString() }));
  }
  route('GET', /^\/v1\/events$/, async ({ req, url }) => {
    const u = await auth(req);
    const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
    return { events: await eventsSince(u.id, since) };
  });

  // ---------- тренер ----------
  route('POST', /^\/v1\/me\/seen$/, async ({ req }) => {
    const u = await auth(req);
    const r = await db.query('UPDATE coach_items SET seen_at=now() WHERE client_id=$1 AND seen_at IS NULL RETURNING coach_id', [u.id]);
    for (const c of new Set(r.rows.map((x) => x.coach_id))) await emitTx(c, 'client.updated', { clientId: u.id, seen: true });
    return { ok: true, seen: r.rows.length };
  });
  route('GET', /^\/v1\/coach\/clients$/, async ({ req }) => {
    const u = await auth(req); needCoach(u);
    const cl = (await db.query("SELECT l.client_id AS id, l.created_at AS since, x.name FROM links l JOIN users x ON x.id=l.client_id AND x.deleted_at IS NULL WHERE l.coach_id=$1 AND l.status='active'", [u.id])).rows;
    const out = [];
    for (const c of cl) {
      const s = (await db.query(
        `SELECT max(d)::text AS last,
                count(*) FILTER (WHERE d >= msk_today()-6)  AS n7,
                count(*) FILTER (WHERE d >= msk_today()-29) AS n30,
                count(*) FILTER (WHERE d >= msk_today()-6 AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(payload->'ex','[]'::jsonb)) e WHERE (e->>'pain') IN ('1','true'))) AS pain7
         FROM sessions WHERE user_id=$1`, [c.id])).rows[0];
      const w = (await db.query('SELECT d::text AS d, v::float8 AS v FROM weights WHERE user_id=$1 ORDER BY d DESC LIMIT 60', [c.id])).rows;
      let wt = null, dl = null;
      if (w.length) { wt = w[0].v; const ref = w.find((r) => r.d <= shift(w[0].d, -30)) || w[w.length - 1]; if (ref !== w[0]) dl = Math.round((wt - ref.v) * 10) / 10; }
      const up = (await db.query('SELECT max(updated_at) AS t FROM docs WHERE user_id=$1', [c.id])).rows[0];
      const it = (await db.query("SELECT payload->>'title' AS title, created_at, seen_at FROM coach_items WHERE coach_id=$1 AND client_id=$2 AND kind='program' ORDER BY id DESC LIMIT 1", [u.id, c.id])).rows[0];
      const sent = it ? { title: it.title || '', at: new Date(it.created_at).toISOString(), seenAt: it.seen_at ? new Date(it.seen_at).toISOString() : null } : null;
      out.push({ sent, id: c.id, name: c.name || 'Клиент', since: new Date(c.since).toISOString(), last: s.last, n7: Number(s.n7), n30: Number(s.n30), pain7: Number(s.pain7), weight: wt, weightDelta30: dl, updated: up.t ? new Date(up.t).toISOString() : null });
    }
    return { clients: out };
  });
  function shift(iso, days) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }

  route('GET', /^\/v1\/coach\/clients\/([0-9a-f-]{36})$/, async ({ req, m, url }) => {
    const u = await auth(req); needCoach(u);
    const id = m[1];
    if (!(await activeLink(u.id, id))) throw new HttpError(403, 'not_your_client');
    const days = Math.min(3650, Math.max(1, parseInt(url.searchParams.get('days') || '90', 10) || 90));
    const docs = (await db.query("SELECT key, rev, value FROM docs WHERE user_id=$1 AND key IN ('profile','plan','nsum','cnorm')", [id])).rows;
    const sessions = (await db.query('SELECT payload FROM sessions WHERE user_id=$1 AND d >= msk_today()-$2::int ORDER BY d DESC, created_at DESC LIMIT 1000', [id, days])).rows.map((r) => r.payload);
    const weights = (await db.query('SELECT d::text AS d, v::float8 AS v FROM weights WHERE user_id=$1 ORDER BY d', [id])).rows;
    await audit(u.id, 'coach.view', id, { days });
    const o = { id, docs: {} }; for (const d of docs) o.docs[d.key] = { rev: d.rev, value: d.value };
    o.sessions = sessions; o.weights = weights;
    return o;
  });

  route('POST', /^\/v1\/coach\/clients\/([0-9a-f-]{36})\/(notes|programs)$/, async ({ req, m, body }) => {
    const u = await auth(req); needCoach(u);
    const id = m[1], kind = m[2] === 'notes' ? 'note' : 'program';
    if (!(await activeLink(u.id, id))) throw new HttpError(403, 'not_your_client');
    let payload;
    if (kind === 'note') {
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 2000) throw bad('bad_text');
      payload = { text, ref: typeof body.ref === 'string' ? body.ref.slice(0, 300) : undefined };
    } else {
      if (!body.program || typeof body.program !== 'object' || JSON.stringify(body.program).length > 100 * 1024) throw bad('bad_program');
      payload = { program: body.program, title: String(body.title || body.program.name || '').slice(0, 120), text: typeof body.text === 'string' ? body.text.slice(0, 2000) : '', key: typeof body.key === 'string' && body.key ? body.key.slice(0, 64) : undefined };
    }
    let resend = false;
    if (kind === 'program' && payload.key) resend = Number((await db.query("SELECT count(*) AS n FROM coach_items WHERE coach_id=$1 AND client_id=$2 AND kind='program' AND payload->>'key'=$3", [u.id, id, payload.key])).rows[0].n) > 0;
    const r = await db.query('INSERT INTO coach_items(coach_id,client_id,kind,payload) VALUES($1,$2,$3,$4::jsonb) RETURNING id', [u.id, id, kind, JSON.stringify(payload)]);
    await audit(u.id, 'coach.' + kind, id);
    const ev = await emitTx(id, 'coach.' + kind, { itemId: Number(r.rows[0].id), ...payload });
    const cn = ((await db.query('SELECT display_name FROM coaches WHERE user_id=$1', [u.id])).rows[0] || {}).display_name || 'Тренер';
    const snip = (x) => { x = String(x || '').replace(/\s+/g, ' ').trim(); return x.length > 110 ? x.slice(0, 109) + '…' : x; };
    notify(id, kind === 'note'
      ? { k: 'note', title: cn, body: (payload.ref ? 'Комментарий к тренировке: ' : '') + snip(payload.text), tag: 'c-' + u.id, url: './?push=note' }
      : { k: 'program', title: cn, body: (resend ? 'Обновление программы: «' : 'Новая программа: «') + snip(payload.title) + '»', tag: 'c-' + u.id, url: './?push=program' }).catch(() => {});
    return { ok: true, itemId: Number(r.rows[0].id), eventId: ev.id };
  });

  // корректировка калорийной нормы клиента тренером: сдвиг в ккал, клиент получает событие и применяет в дневнике
  route('POST', /^\/v1\/coach\/clients\/([0-9a-f-]{36})\/norm$/, async ({ req, m, body }) => {
    const u = await auth(req); needCoach(u);
    const id = m[1];
    if (!(await activeLink(u.id, id))) throw new HttpError(403, 'not_your_client');
    const adj = Number(body && body.adj);
    if (!Number.isInteger(adj) || adj < -500 || adj > 500 || adj % 10) throw bad('bad_adj');
    const value = { adj, t: Date.now() };
    await db.query("INSERT INTO docs(user_id,key,rev,value) VALUES($1,'cnorm',1,$2::jsonb) ON CONFLICT (user_id,key) DO UPDATE SET rev=docs.rev+1, value=EXCLUDED.value, updated_at=now()", [id, JSON.stringify(value)]);
    await audit(u.id, 'coach.norm', id, { adj });
    const ev = await emitTx(id, 'coach.norm', value);
    return { ok: true, adj, eventId: ev.id };
  });

  route('DELETE', /^\/v1\/coach\/clients\/([0-9a-f-]{36})$/, async ({ req, m }) => {
    const u = await auth(req); needCoach(u);
    const r = await db.query("UPDATE links SET status='removed_by_coach', ended_at=now() WHERE coach_id=$1 AND client_id=$2 AND status='active' RETURNING id", [u.id, m[1]]);
    if (!r.rows.length) throw new HttpError(404, 'not_found');
    await audit(u.id, 'link.remove', m[1]);
    await db.query('UPDATE invites SET revoked=true WHERE coach_id=$1 AND user_id=$2', [u.id, m[1]]);
    await emitTx(m[1], 'coach.removed', { coachId: u.id });
    await purgeIfNoBackup(db, m[1]);
    return { ok: true };
  });

  // Удаление аккаунта и всех данных (требование App Store).
  route('DELETE', /^\/v1\/account$/, async ({ req }) => {
    const u = await auth(req);
    if (u.role === 'coach' && await own.isOwner(u.id)) await own.ask(req, u);      // кабинет владельца чужой рукой не стереть: сначала студия по Face ID
    const lk = (await db.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [u.id])).rows;
    const cl = (await db.query("SELECT client_id FROM links WHERE coach_id=$1 AND status='active'", [u.id])).rows;
    await db.query('UPDATE users SET deleted_at=now(), device_id=NULL, email=NULL, phone=NULL, bound_at=NULL, pprofile=NULL, pprofile_at=NULL, name=$2 WHERE id=$1', [u.id, '']);
    await db.query('DELETE FROM docs WHERE user_id=$1', [u.id]);
    await db.query('DELETE FROM sessions WHERE user_id=$1', [u.id]);
    await db.query('DELETE FROM weights WHERE user_id=$1', [u.id]);
    await purgeOwn(db, u.id);
    await db.query('DELETE FROM cal_feeds WHERE user_id=$1', [u.id]);
    await db.query('DELETE FROM coach_items WHERE client_id=$1 OR coach_id=$1', [u.id]);
    await db.query('DELETE FROM online_sessions WHERE client_id=$1 OR coach_id=$1', [u.id]);
    await db.query('DELETE FROM invites WHERE coach_id=$1 OR user_id=$1', [u.id]);
    await db.query('DELETE FROM user_devices WHERE user_id=$1', [u.id]); await db.query('DELETE FROM owner_sessions WHERE user_id=$1', [u.id]);
    for (const x of ['grants', 'shop_ev', 'crm_notes', 'reviews', 'ideas', 'rv_progress', 'plus_log']) await db.query('DELETE FROM ' + x + ' WHERE user_id=$1', [u.id]);   // продажи остаются для учёта, имя уже стёрто
    await db.query('DELETE FROM identities WHERE user_id=$1', [u.id]);
    await db.query('DELETE FROM push_subs WHERE user_id=$1', [u.id]);
    await db.query("UPDATE links SET status=CASE WHEN client_id=$1 THEN 'revoked_by_client' ELSE 'removed_by_coach' END, ended_at=now() WHERE (client_id=$1 OR coach_id=$1) AND status='active'", [u.id]);
    await db.query('DELETE FROM coaches WHERE user_id=$1', [u.id]);
    await audit(u.id, 'account.delete', null);
    for (const r of lk) await emitTx(r.coach_id, 'client.unlinked', { clientId: u.id, by: 'deleted' });
    for (const r of cl) await emitTx(r.client_id, 'coach.removed', { coachId: u.id });
    kick(u.id, 'deleted');
    return { ok: true };
  });

  // ---------- вход по номеру телефона ----------
  // Код отправляет внешний канал (SMS, Telegram Gateway): интерфейс sms.send(phone, text). Хранится только HMAC кода.
  const normPhone = (raw) => {
    let d = String(raw || '').replace(/\D/g, '');
    if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
    if (d.length === 10) d = '7' + d;                       // 9XXXXXXXXX → +7
    return d.length >= 8 && d.length <= 15 && !/^0/.test(d) ? '+' + d : null;
  };
  const otpHash = (phone, code) => crypto.createHmac('sha256', secret).update('otp:' + phone + ':' + code).digest('hex');
  let smsDay = { d: '', n: 0 };
  route('POST', /^\/v1\/auth\/phone\/start$/, async ({ req, body }) => {
    if (!phoneAuth) throw new HttpError(404, 'phone_login_disabled');
    const phone = normPhone(body.phone); if (!phone) throw bad('bad_phone');
    if (!lim.hit('otp:ip:' + ip(req), 10, 3600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 3600 });
    if (!lim.hit('otp:cool:' + phone, 1, 60e3)) throw new HttpError(429, 'wait', { retryAfterSec: 60 });
    if (!lim.hit('otp:ph:' + phone, 5, 3600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 3600 });
    const day = new Date().toISOString().slice(0, 10); if (smsDay.d !== day) smsDay = { d: day, n: 0 };
    const isDemo = demo && phone === demo.phone;
    if (!isDemo && ++smsDay.n > smsDailyCap) throw new HttpError(503, 'sms_cap');   // защита от накрутки платных SMS
    const code = isDemo ? demo.code : String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await db.query('UPDATE otps SET used=true WHERE phone=$1 AND NOT used', [phone]);
    await db.query("INSERT INTO otps(phone, code_hash, expires_at) VALUES($1,$2, now() + interval '5 minutes')", [phone, otpHash(phone, code)]);
    if (!isDemo) { try { await sms.send(phone, 'Forma: код входа ' + code + '. Никому не сообщайте.'); } catch (e) { log('sms', e); throw new HttpError(502, 'sms_failed'); } }
    return { ok: true, ttlSec: 300 };
  });
  route('POST', /^\/v1\/auth\/phone\/verify$/, async ({ req, body }) => {
    if (!phoneAuth) throw new HttpError(404, 'phone_login_disabled');
    const phone = normPhone(body.phone); const code = String(body.code || '').trim();
    if (!phone || !/^\d{6}$/.test(code)) throw bad('bad_code_format');
    if (!lim.hit('otpv:ip:' + ip(req), 30, 3600e3)) throw new HttpError(429, 'rate_limited');
    const o = (await db.query('SELECT id, code_hash, attempts FROM otps WHERE phone=$1 AND NOT used AND expires_at>now() ORDER BY id DESC LIMIT 1', [phone])).rows[0];
    if (!o) throw new HttpError(403, 'code_expired');
    if (o.attempts >= 5) { await db.query('UPDATE otps SET used=true WHERE id=$1', [o.id]); throw new HttpError(403, 'code_expired'); }
    const want = Buffer.from(o.code_hash, 'hex'), got = Buffer.from(otpHash(phone, code), 'hex');
    if (!crypto.timingSafeEqual(want, got)) {
      await db.query('UPDATE otps SET attempts=attempts+1 WHERE id=$1', [o.id]);
      throw new HttpError(403, 'bad_code', { attemptsLeft: Math.max(0, 4 - o.attempts) });
    }
    await db.query('UPDATE otps SET used=true WHERE id=$1', [o.id]);
    return phoneSession(req, phone, 'sms');
  });
  // Гостевой кабинет (без входа) -> прежний кабинет человека: тренировки, вес, программы и связь с тренером переезжают.
  // both: человек доказал, что оба кабинета его (вошёл в один и подтвердил вход от другого), тогда переезжает и закреплённый кабинет со всеми способами входа.
  async function mergeCabinet(t, from, to, both = false) {
    const ok = (await t.query("SELECT 1 FROM users WHERE id=$1 AND (bound_at IS NULL OR $2) AND deleted_at IS NULL AND role<>'coach' FOR UPDATE", [from, both])).rows.length;
    if (!ok || from === to) return [];
    await moveShop(t, from, to);
    await t.query('INSERT INTO sessions(user_id,id,d,payload,created_at) SELECT $2,id,d,payload,created_at FROM sessions WHERE user_id=$1 ON CONFLICT (user_id,id) DO NOTHING', [from, to]);
    await t.query('INSERT INTO weights(user_id,d,v) SELECT $2,d,v FROM weights WHERE user_id=$1 ON CONFLICT (user_id,d) DO NOTHING', [from, to]);
    await t.query('INSERT INTO docs(user_id,key,rev,value) SELECT $2,key,rev,value FROM docs WHERE user_id=$1 ON CONFLICT (user_id,key) DO NOTHING', [from, to]);
    await t.query('UPDATE cal_feeds SET user_id=$2 WHERE user_id=$1 AND NOT EXISTS (SELECT 1 FROM cal_feeds WHERE user_id=$2)', [from, to]);   // подписка на календарь переезжает вместе с кабинетом
    await t.query('UPDATE push_subs SET user_id=$2 WHERE user_id=$1', [from, to]);
    await t.query('UPDATE coach_items SET client_id=$2 WHERE client_id=$1', [from, to]);
    await t.query('UPDATE program_codes SET redeemed_by=$2 WHERE redeemed_by=$1', [from, to]);
    await t.query('UPDATE online_sessions SET client_id=$2 WHERE client_id=$1', [from, to]);
    const evs = [];
    const old = (await t.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [from])).rows[0];
    const coachTo = (await t.query("SELECT 1 FROM users WHERE id=$1 AND role='coach'", [to])).rows.length > 0;
    if (!coachTo && !(await t.query("SELECT 1 FROM links WHERE client_id=$1 AND status='active'", [to])).rows.length) await t.query("UPDATE links SET client_id=$2 WHERE client_id=$1 AND status='active'", [from, to]);
    else if (old) {
      await t.query("UPDATE links SET status='revoked_by_client', ended_at=now() WHERE client_id=$1 AND status='active'", [from]);
      evs.push([old.coach_id, await emit(t, old.coach_id, 'client.unlinked', { clientId: from, by: 'merge' })]);
    }
    await t.query('UPDATE invites SET user_id=$2 WHERE user_id=$1', [from, to]);
    await t.query('UPDATE user_devices SET user_id=$2 WHERE user_id=$1', [from, to]);
    await t.query('DELETE FROM sessions WHERE user_id=$1', [from]);
    await t.query('DELETE FROM weights WHERE user_id=$1', [from]);
    await t.query('DELETE FROM docs WHERE user_id=$1', [from]);
    await mergeOwn(t, from, to);
    const f = (await t.query('SELECT phone, pprofile, pprofile_at FROM users WHERE id=$1', [from])).rows[0];
    await t.query('UPDATE users SET deleted_at=now(), device_id=NULL, phone=NULL, bound_at=NULL, pprofile=NULL WHERE id=$1', [from]);
    if (both) {
      await t.query('UPDATE identities SET user_id=$2 WHERE user_id=$1', [from, to]);
      if (f.phone) await t.query('UPDATE users SET phone=$2 WHERE id=$1 AND phone IS NULL', [to, f.phone]);
      if (f.pprofile) await t.query('UPDATE users SET pprofile=$2::jsonb, pprofile_at=$3 WHERE id=$1 AND pprofile IS NULL', [to, JSON.stringify(f.pprofile), f.pprofile_at]);
    }
    const lk = (await t.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [to])).rows[0];
    if (lk) evs.push([lk.coach_id, await emit(t, lk.coach_id, 'client.linked', { clientId: to })]);
    return evs;
  }
  // Открытые программы переезжают на аккаунт с телефоном, даже если остальной кабинет не переносится (подарок открыли до входа). Больший срок побеждает.
  async function moveShop(t, from, to) {
    await t.query('INSERT INTO grants(product_id,user_id,until,src,created_at) SELECT product_id,$2,until,src,created_at FROM grants WHERE user_id=$1 ON CONFLICT (product_id,user_id) DO UPDATE SET until=CASE WHEN grants.until IS NULL OR EXCLUDED.until IS NULL THEN NULL ELSE greatest(grants.until, EXCLUDED.until) END', [from, to]);
    await t.query('DELETE FROM grants WHERE user_id=$1', [from]);
    await t.query('INSERT INTO shop_ev SELECT product_id,$2,k,ref,d FROM shop_ev WHERE user_id=$1 ON CONFLICT DO NOTHING', [from, to]); await t.query('DELETE FROM shop_ev WHERE user_id=$1', [from]);
    await t.query('UPDATE sales SET user_id=$2 WHERE user_id=$1', [from, to]); await t.query('UPDATE gifts SET used_by=$2 WHERE used_by=$1', [from, to]);
    await t.query('UPDATE reviews r SET user_id=$2 WHERE user_id=$1 AND NOT EXISTS (SELECT 1 FROM reviews x WHERE x.user_id=$2 AND x.tpl=r.tpl)', [from, to]); await t.query('UPDATE ideas SET user_id=$2 WHERE user_id=$1', [from, to]); await t.query('UPDATE plus_log SET user_id=$2 WHERE user_id=$1', [from, to]);
  }
  const curUser = async (req) => { const h = req.headers.authorization || ''; return h.startsWith('Bearer ') ? userFromToken(h.slice(7)) : null; };
  // Что приложение получает после входа. Устройство запоминается, чтобы вход не слетал.
  async function sessionOut(uid, { restored, phone, via, deviceId }) {
    const dev = typeof deviceId === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(deviceId) ? deviceId : null;
    if (dev) await db.query('INSERT INTO user_devices(device_id,user_id) VALUES($1,$2) ON CONFLICT (device_id) DO UPDATE SET user_id=EXCLUDED.user_id', [dev, uid]);
    const u = (await db.query('SELECT role, name, phone, token_ver, pprofile IS NOT NULL AS has_profile FROM users WHERE id=$1', [uid])).rows[0];
    await audit(uid, 'login', null, { restored, via });
    if (restored && u.role === 'coach') notify(uid, { k: 'sec', title: 'Вход в кабинет тренера', body: 'С нового устройства. Если это не вы: Профиль, «Вход», «Выйти на всех устройствах».', tag: 'sec', url: './' }).catch(() => {});
    return { token: mint(uid, u.token_ver), userId: uid, role: u.role, name: u.name, bound: true, restored, phone: phone || u.phone || null, hasProfile: !!u.has_profile };   // restored: кабинет найден, данные с сервера возвращаются на телефон
  }
  // Вход по подтверждённому номеру (SMS-код, Telegram).
  // Кто входит: кабинет с этим телефоном, или текущий гостевой кабинет устройства, или новый.
  async function phoneSession(req, phone, via) {
    const cur = await curUser(req);
    const out = await db.tx(async (t) => {
      await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['phone:' + phone]);
      const owner = (await t.query('SELECT id, role FROM users WHERE phone=$1 AND deleted_at IS NULL', [phone])).rows[0];
      if (owner && cur && cur.id !== owner.id && cur.role === 'coach' && !(await t.query('SELECT 1 FROM users WHERE id=$1 AND bound_at IS NOT NULL', [cur.id])).rows.length) throw new HttpError(409, 'taken');
      if (owner) return { uid: owner.id, restored: !cur || cur.id !== owner.id, evs: cur && cur.id !== owner.id && owner.role !== 'coach' ? await mergeCabinet(t, cur.id, owner.id) : [] };
      const free = cur && (await t.query('SELECT 1 FROM users WHERE id=$1 AND phone IS NULL', [cur.id])).rows.length;
      const uid = free ? cur.id : crypto.randomUUID();
      if (free) await t.query('UPDATE users SET phone=$2, bound_at=COALESCE(bound_at, now()) WHERE id=$1', [uid, phone]);
      else await t.query('INSERT INTO users(id, phone, bound_at) VALUES($1,$2,now())', [uid, phone]);
      return { uid, restored: false, evs: [] };
    });
    for (const [to, ev] of out.evs) deliver(to, ev);
    return sessionOut(out.uid, { restored: out.restored, phone, via });
  }
  // Вход через Яндекс ID / VK ID. id = {provider, subject, phone, name}. Вызывается внутри транзакции t.
  //   1) аккаунт провайдера уже привязан -> его кабинет; 2) совпал телефон -> кабинет с этим телефоном, способ привязывается;
  //   3) иначе: link — привязать к текущему кабинету; гость -> кабинет закрепляется за человеком; «вернуться» без кабинета -> new (решает человек).
  async function identitySession(t, cur, id, { link, returning, create, consent, merge }) {
    await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id.provider + ':' + id.subject]);
    const mine = cur ? (await t.query('SELECT id, role, bound_at, phone FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [cur.id])).rows[0] : null;
    let evs = [];
    let owner = (await t.query('SELECT u.id, u.role, u.phone FROM identities i JOIN users u ON u.id=i.user_id AND u.deleted_at IS NULL WHERE i.provider=$1 AND i.subject=$2', [id.provider, id.subject])).rows[0];
    if (link) {
      if (!mine || !mine.bound_at) throw new HttpError(401, 'unauthorized');
      if (owner && owner.id !== mine.id) {                                         // у человека два кабинета: объединяем, только если он сам согласился
        if (owner.role === 'coach') return { status: 'taken' };
        if (!merge) return { status: 'taken', can: true, n: Number((await t.query('SELECT count(*) AS n FROM sessions WHERE user_id=$1', [owner.id])).rows[0].n) };
        evs = await mergeCabinet(t, owner.id, mine.id, true);
      }
      owner = mine;
    } else if (!owner && id.phone) owner = (await t.query('SELECT id, role, phone FROM users WHERE phone=$1 AND deleted_at IS NULL', [id.phone])).rows[0];
    let uid, restored = false;
    if (owner) {
      uid = owner.id; restored = !mine || mine.id !== owner.id;
      if (restored && mine && mine.role === 'coach' && !mine.bound_at) return { status: 'taken' };   // иначе тренер потерял бы свой кабинет без входа
      if (restored && mine && owner.role !== 'coach') evs = await mergeCabinet(t, mine.id, owner.id);
    } else {
      if (returning && !create) return { status: 'new' };
      if (mine && !mine.bound_at) { uid = mine.id; await t.query('UPDATE users SET bound_at=now() WHERE id=$1', [uid]); }
      else { uid = crypto.randomUUID(); await t.query('INSERT INTO users(id, bound_at) VALUES($1, now())', [uid]); }
    }
    await t.query('INSERT INTO identities(provider,subject,user_id) VALUES($1,$2,$3) ON CONFLICT (provider,subject) DO UPDATE SET user_id=EXCLUDED.user_id, last_at=now()', [id.provider, id.subject, uid]);
    if (id.phone) await t.query('UPDATE users SET phone=$2 WHERE id=$1 AND phone IS NULL AND NOT EXISTS (SELECT 1 FROM users WHERE phone=$2)', [uid, id.phone]);
    if (id.name) await t.query("UPDATE users SET name=$2 WHERE id=$1 AND name=''", [uid, id.name]);
    if (consent) await t.query("INSERT INTO consents(user_id,kind,version,via) VALUES($1,'privacy',$2,$3) ON CONFLICT DO NOTHING", [uid, consent, id.provider]);
    return { status: 'ok', uid, restored, evs };
  }
  async function logoutAll(uid) {
    await db.query('UPDATE users SET token_ver=token_ver+1, device_id=NULL WHERE id=$1', [uid]);
    await db.query('DELETE FROM user_devices WHERE user_id=$1', [uid]); await db.query('DELETE FROM owner_sessions WHERE user_id=$1', [uid]);
    await db.query('DELETE FROM push_subs WHERE user_id=$1', [uid]);
    kick(uid, 'logout');
  }
  installCabinet({ db, route, auth, bad, HttpError, lim, emit, deliver });
  installLogin({ db, route, auth, bad, HttpError, lim, ip, normPhone, phoneSession, identitySession, sessionOut, curUser, deliver, logoutAll, audit, cfg: login, log });

  // ---------- персональные промокоды программ ----------
  const CODE_RE = /^[A-ZА-ЯЁ0-9_-]{6,24}$/;
  const normCode = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '');
  route('POST', /^\/v1\/coach\/codes$/, async ({ req, body }) => {
    const u = await auth(req); needCoach(u);
    let code = normCode(body.code);
    if (!code) { code = ''; const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; for (let i = 0; i < 10; i++) code += A[crypto.randomInt(A.length)]; }
    if (!CODE_RE.test(code)) throw bad('bad_promo', { hint: 'от 6 до 24 символов: буквы, цифры, - и _' });
    if (!body.program || typeof body.program !== 'object' || JSON.stringify(body.program).length > 100 * 1024) throw bad('bad_program');
    const days = Math.min(365, Math.max(1, parseInt(body.expiresDays, 10) || 30));
    const bp = body.bindPhone ? normPhone(body.bindPhone) : null; if (body.bindPhone && !bp) throw bad('bad_phone');
    try {
      const r = await db.query("INSERT INTO program_codes(coach_id,code,label,title,program,bind_phone,auto_link,expires_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7, now() + ($8 || ' days')::interval) RETURNING id, expires_at",
        [u.id, code, String(body.label || '').slice(0, 80), String(body.title || body.program.name || '').slice(0, 120), JSON.stringify(body.program), bp, body.autoLink === true, String(days)]);
      await audit(u.id, 'promo.create', null, { id: Number(r.rows[0].id) });
      return { id: Number(r.rows[0].id), code, expiresAt: new Date(r.rows[0].expires_at).toISOString() };
    } catch (e) { if (/unique|duplicate/i.test(String(e.message))) throw new HttpError(409, 'code_taken'); throw e; }
  });
  route('GET', /^\/v1\/coach\/codes$/, async ({ req }) => {
    const u = await auth(req); needCoach(u);
    const r = await db.query("SELECT c.id, c.code, c.label, c.title, c.ver, c.status, c.bind_phone, c.auto_link, c.expires_at, c.redeemed_at, x.name AS client FROM program_codes c LEFT JOIN users x ON x.id=c.redeemed_by WHERE c.coach_id=$1 ORDER BY c.id DESC LIMIT 200", [u.id]);
    return { codes: r.rows.map((c) => ({ id: Number(c.id), code: c.code, label: c.label, title: c.title, ver: c.ver, status: c.status !== 'active' ? c.status : (new Date(c.expires_at) < new Date() ? 'expired' : 'active'), bindPhone: c.bind_phone, autoLink: c.auto_link, expiresAt: new Date(c.expires_at).toISOString(), redeemedAt: c.redeemed_at ? new Date(c.redeemed_at).toISOString() : null, client: c.client || null })) };
  });
  route('DELETE', /^\/v1\/coach\/codes\/(\d+)$/, async ({ req, m }) => {
    const u = await auth(req); needCoach(u);
    const r = await db.query("UPDATE program_codes SET status='revoked' WHERE id=$1 AND coach_id=$2 AND status='active' RETURNING id", [m[1], u.id]);
    if (!r.rows.length) throw new HttpError(404, 'not_found');
    return { ok: true };       // уже выданная программа у клиента остаётся: это его копия
  });
  // Тренер обновил программу: новая версия уходит клиенту, который уже ввёл код.
  route('PUT', /^\/v1\/coach\/codes\/(\d+)\/program$/, async ({ req, m, body }) => {
    const u = await auth(req); needCoach(u);
    if (!body.program || typeof body.program !== 'object' || JSON.stringify(body.program).length > 100 * 1024) throw bad('bad_program');
    const r = await db.query("UPDATE program_codes SET program=$3::jsonb, ver=ver+1, title=COALESCE(NULLIF($4,''), title) WHERE id=$1 AND coach_id=$2 AND status<>'revoked' RETURNING ver, redeemed_by, title", [m[1], u.id, JSON.stringify(body.program), String(body.title || '').slice(0, 120)]);
    if (!r.rows.length) throw new HttpError(404, 'not_found');
    const row = r.rows[0];
    if (row.redeemed_by) await emitTx(row.redeemed_by, 'coach.program', { codeId: Number(m[1]), ver: row.ver, update: true, title: row.title, program: body.program });
    return { ok: true, ver: row.ver, delivered: !!row.redeemed_by };
  });
  route('POST', /^\/v1\/redeem$/, async ({ req, body }) => {
    const u = await auth(req);
    if (u.role === 'coach') throw new HttpError(409, 'coach_cannot_redeem');
    if (!lim.hit('red:u:' + u.id, 8, 600e3) || !lim.hit('red:ip:' + ip(req), 40, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 600 });
    const code = normCode(body.code); if (!CODE_RE.test(code)) throw new HttpError(404, 'code_not_found');
    const out = await db.tx(async (t) => {
      const c = (await t.query('SELECT * FROM program_codes WHERE code=$1 FOR UPDATE', [code])).rows[0];
      if (!c) throw new HttpError(404, 'code_not_found');
      if (c.status === 'revoked') throw new HttpError(410, 'code_revoked');
      if (c.status === 'redeemed') { if (c.redeemed_by === u.id) return { again: true, c }; throw new HttpError(409, 'code_used'); }
      if (new Date(c.expires_at) < new Date()) throw new HttpError(410, 'code_expired');
      if (c.bind_phone) {
        const ph = (await t.query('SELECT phone FROM users WHERE id=$1', [u.id])).rows[0];
        if (!ph || ph.phone !== c.bind_phone) throw new HttpError(403, 'phone_mismatch');   // код выдан под другой номер
      }
      await t.query("UPDATE program_codes SET status='redeemed', redeemed_by=$2, redeemed_at=now() WHERE id=$1", [c.id, u.id]);
      const it = await t.query("INSERT INTO coach_items(coach_id,client_id,kind,payload) VALUES($1,$2,'program',$3::jsonb) RETURNING id", [c.coach_id, u.id, JSON.stringify({ title: c.title, program: c.program, codeId: Number(c.id), ver: c.ver })]);
      let linked = false, linkNote = null;
      if (c.auto_link) {
        if (body.consent !== CONSENT_V) linkNote = 'consent_required';
        else {
          const cur = (await t.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [u.id])).rows[0];
          if (cur) linkNote = cur.coach_id === c.coach_id ? null : 'already_linked';
          if (cur && cur.coach_id === c.coach_id) linked = true;
          else if (!cur) { await t.query("INSERT INTO links(coach_id,client_id,status,consent_v) VALUES($1,$2,'active',$3)", [c.coach_id, u.id, CONSENT_V]); linked = true; }
        }
      }
      const evs = [[u.id, await emit(t, u.id, 'coach.program', { codeId: Number(c.id), ver: c.ver, title: c.title, program: c.program, source: 'code' })],
        [c.coach_id, await emit(t, c.coach_id, 'code.redeemed', { codeId: Number(c.id), label: c.label, clientId: u.id, linked })]];
      return { c, evs, linked, linkNote };
    });
    for (const [to, ev] of out.evs || []) deliver(to, ev);
    await audit(u.id, 'promo.redeem', out.c.coach_id, { id: Number(out.c.id) });
    return { ok: true, again: !!out.again, title: out.c.title, program: out.c.program, ver: out.c.ver, linked: !!out.linked, linkNote: out.linkNote || null };
  });

  // ---------- подписка на календарь ----------
  route('POST', /^\/v1\/cal$/, async ({ req, body }) => {
    const u = await auth(req);
    if (!lim.hit('cal:' + u.id, 120, 600e3)) throw new HttpError(429, 'rate_limited');
    const events = Array.isArray(body.events) ? JSON.stringify(cleanEvents(body.events)) : null;
    const r = await db.query("INSERT INTO cal_feeds(user_id, token, events) VALUES($1,$2,COALESCE($3::jsonb,'[]'::jsonb)) ON CONFLICT (user_id) DO UPDATE SET events=COALESCE($3::jsonb, cal_feeds.events), updated_at=now() RETURNING token", [u.id, crypto.randomBytes(24).toString('base64url'), events]);
    return { path: '/v1/cal/' + r.rows[0].token + '.ics' };
  });
  route('DELETE', /^\/v1\/cal$/, async ({ req }) => {
    const u = await auth(req);
    await db.query('DELETE FROM cal_feeds WHERE user_id=$1', [u.id]);
    return { ok: true };
  });
  route('GET', /^\/v1\/cal\/([A-Za-z0-9_-]{32})\.ics$/, async ({ req, m }) => {   // читает приложение «Календарь», без входа: доступ по секретной ссылке
    if (!lim.hit('ics:' + ip(req), 600, 3600e3)) throw new HttpError(429, 'rate_limited');
    const f = (await db.query('SELECT user_id, events, updated_at FROM cal_feeds WHERE token=$1', [m[1]])).rows[0];
    if (!f) throw new HttpError(404, 'not_found');
    // онлайн-тренировки добавляет сам сервер: они видны, даже если приложение после назначения не открывали
    const on = (await db.query(ONLINE + 'WHERE (o.client_id=$1 OR o.coach_id=$1) AND o.d >= current_date - 30 ORDER BY o.d, o.t LIMIT 200', [f.user_id])).rows;
    return { __ics: ics(f.events.concat(on.map((r) => calEvent(r, f.user_id))), f.updated_at) };
  });
  // ---------- личная ссылка клиенту: кабинет создаётся заранее, ссылка открывает его ----------
  const INV_DAYS = 7, INV_OPENS = 3;
  const invCode = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = ''; for (let i = 0; i < 10; i++) c += A[crypto.randomInt(A.length)]; return c; };
  const cleanItems = (list) => {
    if (!Array.isArray(list) || !list.length || list.length > 10 || JSON.stringify(list).length > 150 * 1024) return null;
    const out = [];
    for (const x of list) {
      if (!x || (x.kind !== 'prog' && x.kind !== 'work') || !x.data || typeof x.data !== 'object') return null;
      out.push({ key: String(x.key || x.kind + ':' + x.name).slice(0, 64), kind: x.kind, name: String(x.name || 'Программа').slice(0, 120), data: x.data });
    }
    return out;
  };
  // выдать программы пользователю: тем же событием, что и обычная отправка
  async function giveItems(q, coachId, userId, items) {
    const evs = [];
    for (const x of items) {
      const payload = { title: x.name, key: x.key, program: { kind: x.kind, name: x.name, data: x.data }, text: '' };
      const has = (await q.query("SELECT 1 FROM coach_items WHERE coach_id=$1 AND client_id=$2 AND kind='program' AND payload->>'key'=$3 AND payload->'program'=$4::jsonb", [coachId, userId, x.key, JSON.stringify(payload.program)])).rows.length;
      if (has) continue;
      const r = await q.query("INSERT INTO coach_items(coach_id,client_id,kind,payload) VALUES($1,$2,'program',$3::jsonb) RETURNING id", [coachId, userId, JSON.stringify(payload)]);
      evs.push([userId, await emit(q, userId, 'coach.program', { itemId: Number(r.rows[0].id), ...payload })]);
    }
    return evs;
  }
  route('POST', /^\/v1\/coach\/invites$/, async ({ req, body }) => {
    const u = await auth(req); needCoach(u);
    const localKey = typeof body.localKey === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(body.localKey) ? body.localKey : null;
    if (!localKey) throw bad('bad_client');
    const items = cleanItems(body.items); if (!items) throw bad('bad_program');
    const name = String(body.name || '').trim().slice(0, 60);
    if (!lim.hit('inv:' + u.id, 60, 600e3)) throw new HttpError(429, 'rate_limited');
    const by = String(body.by || '').trim().slice(0, 60);   // имя тренера, если при входе по коду оно было пустым
    if (by) await db.query("UPDATE coaches SET display_name=$2 WHERE user_id=$1 AND COALESCE(display_name,'') IN ('','Тренер')", [u.id, by]);
    const out = await db.tx(async (t) => {
      let inv = (await t.query('SELECT *, (expires_at > now()) AS live FROM invites WHERE coach_id=$1 AND local_key=$2 FOR UPDATE', [u.id, localKey])).rows[0];
      let uid = inv && inv.user_id;
      if (uid && !(await t.query('SELECT 1 FROM users WHERE id=$1 AND deleted_at IS NULL', [uid])).rows.length) uid = null;   // клиент удалил аккаунт: заводим новый кабинет
      if (!uid) { uid = crypto.randomUUID(); await t.query('INSERT INTO users(id, name) VALUES($1,$2)', [uid, name]); }
      const bound = !!(await t.query('SELECT bound_at FROM users WHERE id=$1', [uid])).rows[0].bound_at;
      const keep = inv && inv.user_id === uid && !inv.revoked && inv.live && inv.opens < INV_OPENS;
      const code = keep ? inv.code : invCode();
      const r = await t.query(`INSERT INTO invites(coach_id,local_key,user_id,code,name,items,expires_at) VALUES($1,$2,$3,$4,$5,$6::jsonb, now() + ($7 || ' days')::interval)
        ON CONFLICT (coach_id,local_key) DO UPDATE SET user_id=EXCLUDED.user_id, code=EXCLUDED.code, name=EXCLUDED.name, items=EXCLUDED.items,
          expires_at=EXCLUDED.expires_at, revoked=false, opens=CASE WHEN invites.code=EXCLUDED.code THEN invites.opens ELSE 0 END RETURNING expires_at`,
        [u.id, localKey, uid, code, name, JSON.stringify(items), String(INV_DAYS)]);
      // клиент уже подключён: новая программа приходит ему сразу
      const linked = (await t.query("SELECT 1 FROM links WHERE coach_id=$1 AND client_id=$2 AND status='active'", [u.id, uid])).rows.length > 0;
      const evs = linked ? await giveItems(t, u.id, uid, items) : [];
      return { code, userId: uid, expiresAt: new Date(r.rows[0].expires_at).toISOString(), linked, bound, evs };
    });
    for (const [to, ev] of out.evs) deliver(to, ev);
    await audit(u.id, 'invite.create', out.userId);
    const { evs, ...res } = out; return res;
  });
  route('GET', /^\/v1\/coach\/invites$/, async ({ req }) => {
    const u = await auth(req); needCoach(u);
    const r = await db.query(`SELECT i.local_key, i.user_id, i.code, i.name, i.opens, i.created_at, i.expires_at, i.opened_at, i.revoked, (i.expires_at > now()) AS live,
        (x.bound_at IS NOT NULL) AS bound, x.deleted_at IS NOT NULL AS deleted,
        EXISTS (SELECT 1 FROM links l WHERE l.coach_id=i.coach_id AND l.client_id=i.user_id AND l.status='active') AS linked,
        (SELECT max(s.d)::text FROM sessions s WHERE s.user_id=i.user_id) AS last
      FROM invites i JOIN users x ON x.id=i.user_id WHERE i.coach_id=$1 ORDER BY i.id DESC LIMIT 500`, [u.id]);
    const iso = (v) => v ? new Date(v).toISOString() : null;
    return { invites: r.rows.filter((i) => !i.deleted).map((i) => ({ localKey: i.local_key, userId: i.user_id, code: i.code, name: i.name, opens: i.opens, createdAt: iso(i.created_at),
      expiresAt: iso(i.expires_at), openedAt: iso(i.opened_at), linked: i.linked, bound: i.bound, last: i.last,
      active: !i.revoked && i.live && i.opens < INV_OPENS && !i.bound })) };
  });
  // Клиент открывает ссылку. Новое устройство получает кабинет; человек с уже накопленными данными остаётся в своём аккаунте, программа приходит туда.
  route('POST', /^\/v1\/join$/, async ({ req, body }) => {
    if (!lim.hit('join:ip:' + ip(req), 30, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 600 });
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{10}$/.test(code)) throw new HttpError(404, 'code_not_found');
    if (body.consent !== CONSENT_V) throw bad('consent_required');
    let cur = null; const h = req.headers.authorization || '';
    if (h.startsWith('Bearer ')) cur = await userFromToken(h.slice(7));
    if (cur && cur.role === 'coach') throw new HttpError(409, 'coach_cannot_join');
    const out = await db.tx(async (t) => {
      const i = (await t.query('SELECT *, (expires_at > now()) AS live FROM invites WHERE code=$1 FOR UPDATE', [code])).rows[0];
      if (!i || i.revoked) throw new HttpError(404, 'code_not_found');
      const cab = (await t.query('SELECT id, bound_at, name FROM users WHERE id=$1 AND deleted_at IS NULL', [i.user_id])).rows[0];
      if (!cab) throw new HttpError(404, 'code_not_found');
      const own = cur && cur.id === cab.id;
      if (!own && !i.live) throw new HttpError(410, 'link_expired');
      let target = cab.id, mode = 'cabinet';
      if (cur && !own) {
        const real = (await t.query(`SELECT 1 FROM users u WHERE u.id=$1 AND (u.bound_at IS NOT NULL OR u.backup OR EXISTS (SELECT 1 FROM sessions s WHERE s.user_id=u.id)
          OR EXISTS (SELECT 1 FROM links l WHERE l.client_id=u.id AND l.status='active'))`, [cur.id])).rows.length > 0;
        if (real || body.hasData === true) { target = cur.id; mode = 'attach'; }
      }
      if (mode === 'cabinet' && !own) {
        if (cab.bound_at) throw new HttpError(403, 'login_required');            // кабинет уже под входом: по ссылке в него не попасть
        if (i.opens >= INV_OPENS) throw new HttpError(410, 'link_used');
      }
      const link = (await t.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [target])).rows[0];
      if (!link) await t.query("INSERT INTO links(coach_id,client_id,status,consent_v) VALUES($1,$2,'active',$3)", [i.coach_id, target, CONSENT_V]);
      const linked = !link || link.coach_id === i.coach_id;
      const first = !i.opened_at;
      await t.query('UPDATE invites SET opens=opens+$2, opened_at=COALESCE(opened_at, now()) WHERE id=$1', [i.id, own ? 0 : 1]);
      if (mode === 'attach' && !cab.bound_at) {                                     // пустой кабинет больше не нужен
        const empty = !(await t.query("SELECT 1 FROM sessions WHERE user_id=$1 UNION SELECT 1 FROM links WHERE client_id=$1 AND status='active'", [cab.id])).rows.length;
        if (empty) { await t.query('UPDATE invites SET user_id=$2 WHERE id=$1', [i.id, target]); await t.query('UPDATE users SET deleted_at=now() WHERE id=$1', [cab.id]); }
      }
      const evs = await giveItems(t, i.coach_id, target, i.items);
      if (first && linked) evs.push([i.coach_id, await emit(t, i.coach_id, 'client.linked', { clientId: target })]);
      const coach = (await t.query('SELECT display_name, invite_code FROM coaches WHERE user_id=$1', [i.coach_id])).rows[0] || {};
      return { mode, target, linked, first, evs, coachId: i.coach_id, name: i.name, items: i.items, coach: { name: coach.display_name || 'Тренер', code: coach.invite_code || '' } };
    });
    for (const [to, ev] of out.evs) deliver(to, ev);
    await audit(out.target, 'invite.open', out.coachId, { mode: out.mode });
    if (out.first && out.linked) notify(out.coachId, { k: 'join', title: out.name || 'Клиент', body: 'Открыл вашу ссылку, программа у него', tag: 'j-' + out.target, url: './?push=client&cid=' + out.target }).catch(() => {});
    const dev = typeof body.deviceId === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(body.deviceId) ? body.deviceId : null;
    if (dev) await db.query('INSERT INTO user_devices(device_id,user_id) VALUES($1,$2) ON CONFLICT (device_id) DO UPDATE SET user_id=EXCLUDED.user_id', [dev, out.target]);
    const cursor = Number((await db.query('SELECT COALESCE(max(id),0) AS n FROM events WHERE to_user=$1', [out.target])).rows[0].n);
    return { ok: true, mode: out.mode, token: mint(out.target, (await db.query('SELECT token_ver FROM users WHERE id=$1', [out.target])).rows[0].token_ver), userId: out.target, linked: out.linked, name: out.name, items: out.items, coach: out.coach, cursor };
  });
  // Посмотреть, кто и что прислал, до согласия (без открытия кабинета и без расхода попыток).
  route('GET', /^\/v1\/join\/([A-Za-z0-9]{10})$/, async ({ req, m }) => {
    if (!lim.hit('joinp:ip:' + ip(req), 60, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 600 });
    const i = (await db.query(`SELECT i.name, i.items, i.revoked, i.opens, (i.expires_at > now()) AS live, (x.bound_at IS NOT NULL) AS bound, c.display_name AS coach
      FROM invites i JOIN users x ON x.id=i.user_id AND x.deleted_at IS NULL LEFT JOIN coaches c ON c.user_id=i.coach_id WHERE i.code=$1`, [m[1].toUpperCase()])).rows[0];
    if (!i || i.revoked) throw new HttpError(404, 'code_not_found');
    return { name: i.name, coach: i.coach || 'Тренер', items: i.items, state: i.bound ? 'bound' : !i.live ? 'expired' : i.opens >= INV_OPENS ? 'used' : 'open' };
  });
  // Свои данные клиента: вернуть историю на новом телефоне после входа.
  route('GET', /^\/v1\/me\/data$/, async ({ req }) => {
    const u = await auth(req);
    const sessions = (await db.query('SELECT payload FROM sessions WHERE user_id=$1 ORDER BY d DESC, created_at DESC LIMIT 2000', [u.id])).rows.map((r) => r.payload);
    const weights = (await db.query('SELECT d::text AS d, v::float8 AS v FROM weights WHERE user_id=$1 ORDER BY d', [u.id])).rows;
    const docs = {};
    for (const d of (await db.query("SELECT key, rev, value FROM docs WHERE user_id=$1 AND key IN ('profile','plan','progs','set')", [u.id])).rows) docs[d.key] = { rev: d.rev, value: d.value };
    const cursor = Number((await db.query('SELECT COALESCE(max(id),0) AS n FROM events WHERE to_user=$1', [u.id])).rows[0].n);
    return { sessions, weights, docs, cursor };
  });

  // ---------- онлайн-тренировки ----------
  const coachName = async (id) => ((await db.query('SELECT display_name FROM coaches WHERE user_id=$1', [id])).rows[0] || {}).display_name || 'Тренер';
  route('GET', /^\/v1\/online$/, async ({ req }) => {
    const u = await auth(req);
    const r = await db.query(ONLINE + 'WHERE (o.client_id=$1 OR o.coach_id=$1) AND o.d >= current_date - 1 ORDER BY o.d, o.t LIMIT 100', [u.id]);
    return { list: r.rows.map((x) => onlineView(x, u.id)).filter((x) => x.start + x.mins * 60000 > clock().getTime()) };
  });
  route('POST', /^\/v1\/coach\/clients\/([0-9a-f-]{36})\/online$/, async ({ req, m, body }) => {
    const u = await auth(req); needCoach(u); const id = m[1];
    if (!(await activeLink(u.id, id))) throw new HttpError(404, 'not_your_client');
    if (!lim.hit('online:' + u.id, 60, 600e3)) throw new HttpError(429, 'rate_limited');
    const link = cleanLink(body.link); if (!link) throw bad('bad_link');
    if (!validDate(body.d) || !isTime(body.t)) throw bad('bad_time');
    const start = startMs(body.d, body.t), left = start - clock().getTime();
    if (!(left > 0 && left < 400 * 86400e3)) throw bad('past_time');
    const mins = Number.isInteger(body.mins) && body.mins >= 10 && body.mins <= 240 ? body.mins : 45;
    const note = String(body.note || '').trim().slice(0, 300);
    if ((await db.query('SELECT 1 FROM online_sessions WHERE coach_id=$1 AND client_id=$2 AND d=$3::date AND t=$4', [u.id, id, body.d, body.t])).rows.length) throw new HttpError(409, 'already_planned');
    // если до начала меньше 40 минут, само приглашение и есть напоминание
    await db.query('INSERT INTO online_sessions(coach_id,client_id,d,t,mins,link,note,key,reminded) VALUES($1,$2,$3::date,$4,$5,$6,$7,$8,$9)', [u.id, id, body.d, body.t, mins, link, note, crypto.randomBytes(24).toString('base64url'), left < 40 * 60000]);
    await audit(u.id, 'coach.online', id);
    await emitTx(id, 'coach.online', {});
    const pushed = await notify(id, { k: 'online', title: await coachName(u.id), body: 'Онлайн-тренировка: ' + when(body.d, body.t), tag: 'online-' + body.d + body.t, url: './?push=online' });
    return { ok: true, pushed };
  });
  route('DELETE', /^\/v1\/coach\/online\/(\d{1,9})$/, async ({ req, m }) => {
    const u = await auth(req); needCoach(u);
    const r = (await db.query('DELETE FROM online_sessions WHERE id=$1 AND coach_id=$2 RETURNING client_id, d::text AS d, t', [m[1], u.id])).rows[0];
    if (!r) throw new HttpError(404, 'not_found');
    let pushed = 0;
    if (await activeLink(u.id, r.client_id)) {
      await emitTx(r.client_id, 'coach.online', {});
      pushed = await notify(r.client_id, { k: 'online', title: await coachName(u.id), body: 'Онлайн-тренировка отменена: ' + when(r.d, r.t), tag: 'online-' + r.d + r.t, url: './?push=online' });
    }
    return { ok: true, pushed };
  });
  route('GET', /^\/v1\/online\/([A-Za-z0-9_-]{32})\.ics$/, async ({ req, m }) => {   // кнопка «В календарь» у одной онлайн-тренировки
    if (!lim.hit('ics2:' + ip(req), 120, 3600e3)) throw new HttpError(429, 'rate_limited');
    const r = (await db.query(ONLINE + 'WHERE o.key=$1', [m[1]])).rows[0];
    if (!r) throw new HttpError(404, 'not_found');
    return { __ics: ics([calEvent(r, r.client_id)], clock().getTime()) };
  });
  route('GET', /^\/v1\/ics$/, async ({ req, url }) => {
    if (!lim.hit('ics1:' + ip(req), 120, 3600e3)) throw new HttpError(429, 'rate_limited');
    const q = url.searchParams.get('e') || '';
    const e = q.length <= 6000 ? oneEvent(q) : null;
    if (!e) throw bad('bad_event');
    return { __ics: ics([e], Date.now()) };
  });
  route('GET', /^\/health$/, async () => { await db.query('SELECT 1'); return { ok: true }; });

  // ---------- HTTP ----------
  const own = installOwner({ db, route, auth, HttpError, lim, ip, audit, notify, secret, appUrl });
  const vid = installVideo({ db, route, auth, bad, HttpError, lim, ip, secret, video, log, own, audit });
  installStudio({ db, route, auth, bad, HttpError, vid, audit, secret, own });
  installCrm({ db, route, auth, bad, HttpError, lim, ip, vid, audit, notify, emitTx });
  installStats({ db, route, auth, bad, HttpError, lim, vid, notify });
  async function readBody(req) {
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > MAX_BODY) throw new HttpError(413, 'body_too_large'); chunks.push(c); }
    if (!n) return {};
    if (/^application\/x-www-form-urlencoded/.test(req.headers['content-type'] || '')) return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
    try { const b = JSON.parse(Buffer.concat(chunks).toString('utf8')); return b && typeof b === 'object' ? b : {}; }
    catch { throw bad('bad_json'); }
  }
  async function handler(req, res) {
    const org = req.headers.origin, allow = !origins ? (org || '*') : (org && origins.includes(org) ? org : null);   // origins: список разрешённых адресов сайта; без него (dev) разрешено всё
    const cors = { ...(allow ? { 'access-control-allow-origin': allow } : {}), 'access-control-allow-headers': 'authorization,content-type', 'access-control-allow-methods': 'GET,POST,PUT,DELETE,OPTIONS', 'access-control-max-age': '600', vary: 'origin' };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
    const send = (status, obj, extra = {}) => { const s = JSON.stringify(obj); res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors, ...extra }); res.end(s); };
    try {
      const url = new URL(req.url, 'http://x');
      // общий предохранитель: 1200 запросов в минуту с одного адреса (в зале десятки людей выходят в сеть с одного). Кусочки видео не считаем
      if (url.pathname !== '/health' && !url.pathname.startsWith('/v1/video/f/') && !lim.hit('all:' + ip(req), 1200, 60e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 60 });
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = url.pathname.match(r.re); if (!m) continue;
        const body = r.raw || req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req);
        const out = await r.fn({ req, res, url, m, body, cors });
        if (out && out.__sent) return;
        if (out && typeof out.__ics === 'string') { res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, no-cache', ...cors }); return res.end(out.__ics); }
        if (out && out.__page) {   // страница возврата от Яндекс ID / VK ID: без скриптов и чужих файлов
          const p = out.__page, hd = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff' };
          if (p.to) { res.writeHead(302, { ...hd, location: p.to }); return res.end(); }
          res.writeHead(200, { ...hd, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" }); return res.end(p.html);
        }
        if (out && out.__cookie) { const { __cookie, ...rest } = out; return send(200, rest, { 'set-cookie': __cookie }); }
        return send(200, out);
      }
      send(404, { error: 'not_found' });
    } catch (e) {
      if (e instanceof HttpError) {
        const extra = e.code === 'locked' || e.status === 429 ? { 'retry-after': String(e.extra?.retryAfterSec || 60) } : {};
        return send(e.status, { error: e.code, ...(e.extra || {}) }, extra);
      }
      log('error', e); if (res.headersSent) return res.destroy(); send(500, { error: 'server_error' });
    }
  }

  // ---------- WebSocket ----------
  function attachWs(server) {
    const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
    server.on('upgrade', (req, socket, head) => {
      const org = req.headers.origin; if (!/^\/v1\/ws(\?|$)/.test(req.url) || (origins && org && !origins.includes(org)) || !lim.hit('ws:' + ip(req), 300, 60e3)) { socket.destroy(); return; }
      wss.handleUpgrade(req, socket, head, (ws) => onConn(ws));
    });
    const beat = setInterval(() => { for (const set of sockets.values()) for (const ws of set) { if (ws.dead) { ws.terminate(); continue; } ws.dead = true; try { ws.ping(); } catch {} } }, 30e3);
    beat.unref?.();
    function onConn(ws) {
      ws.dead = false; ws.on('pong', () => { ws.dead = false; });
      let uid = null;
      const timer = setTimeout(() => { if (!uid) ws.close(4401, 'auth_timeout'); }, 5000);
      ws.on('message', async (raw) => {
        let m; try { m = JSON.parse(raw.toString()); } catch { return; }
        if (m.t === 'auth' && !uid) {
          const u = await userFromToken(m.token);
          if (!u) { ws.close(4401, 'unauthorized'); return; }
          uid = u.id; clearTimeout(timer);
          if (!sockets.has(uid)) sockets.set(uid, new Set());
          const mine = sockets.get(uid); if (mine.size >= 12) { const old = mine.values().next().value; mine.delete(old); old.terminate(); }
          sockets.get(uid).add(ws);
          ws.send(JSON.stringify({ t: 'ready', role: u.role }));
          // повтор пропущенного: сначала всё после курсора, затем живые события
          const missed = await eventsSince(uid, Number.isInteger(m.since) ? m.since : 0, 500);
          for (const e of missed) ws.send(JSON.stringify({ t: 'event', ...e }));
        } else if (m.t === 'ping') ws.send(JSON.stringify({ t: 'pong' }));
      });
      ws.on('close', () => { clearTimeout(timer); if (uid) { const s = sockets.get(uid); if (s) { s.delete(ws); if (!s.size) sockets.delete(uid); } } });
      ws.on('error', () => {});
    }
    return { close: () => { clearInterval(beat); wss.close(); for (const set of sockets.values()) for (const ws of set) ws.terminate(); } };
  }

  const sched = makeScheduler({ db, notify, log });
  return { handler, attachWs, routes, owner: own, emitTx, kick, notify, video: vid, tick: sched.tick, close: () => { vid.close(); clearInterval(sweeper); for (const t of restT.values()) clearTimeout(t); restT.clear(); }, _lim: lim, _rest: restT };
}
