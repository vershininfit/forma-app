// Ключ владельца: «Студия», финансы, статистика, загрузка видео.
// Первый рубеж: кабинет тренера, открытый кодом владельца. Второй: ключ доступа (passkey) в телефоне, его отпирает Face ID.
//   - ключ остаётся в телефоне, сервер знает только открытую половину: украсть пароль с сервера или подсмотреть его нельзя;
//   - после Face ID устройство запоминается на 60 дней (cookie HttpOnly, скрипты страницы её не видят), срок продлевается сам;
//   - деньги, удаление и новые устройства просят Face ID ещё раз, если с прошлого прошло больше 10 минут;
//   - запасной путь: 8 одноразовых кодов; последний путь: команда на сервере (deploy/owner-reset.sh).
import crypto from 'node:crypto';
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { checkCode, readToken } from './auth.js';

const DAYS = 60, MAC_DAYS = 30, FRESH = 10 * 60e3, TRY = 5 * 60e3;
const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sha = (x) => crypto.createHash('sha256').update(String(x)).digest('hex');
export const deviceName = (ua) => { ua = String(ua || ''); return /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : 'Устройство'; };
export const readCookie = (req, name) => { for (const p of String(req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0 && p.slice(0, i).trim() === name) return p.slice(i + 1).trim(); } return ''; };

export function installOwner({ db, route, auth, HttpError, lim, ip, audit, notify, secret, appUrl = '' }) {
  const origin = (() => { try { return appUrl ? new URL(appUrl).origin : ''; } catch { return ''; } })();
  // адрес сайта берём из настроек сервера; адрес из запроса годится только для разработки на своём компьютере
  const site = (req) => { if (origin) return origin; const o = String(req.headers.origin || ''); return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : 'http://localhost'; };
  const rp = (req) => new URL(site(req)).hostname;

  const isOwner = async (id) => (await db.query('SELECT 1 FROM coaches c JOIN coach_codes k ON k.id=c.code_id WHERE c.user_id=$1 AND k.owner AND k.revoked_at IS NULL', [id])).rows.length > 0;
  const bosses = async () => (await db.query('SELECT c.user_id AS id FROM coaches c JOIN coach_codes k ON k.id=c.code_id WHERE k.owner AND k.revoked_at IS NULL')).rows.map((r) => r.id);
  const tell = async (title, body) => { try { for (const id of await bosses()) notify(id, { k: 'sec', title, body, tag: 'sec', url: './' }).catch(() => {}); } catch {} };
  const keys = async () => (await db.query('SELECT id, public_key, counter, transports FROM owner_keys ORDER BY created_at')).rows;

  const cookie = (tok, days) => 'fo=' + tok + '; Path=/v1; Max-Age=' + days * 86400 + '; HttpOnly; Secure; SameSite=Strict';
  async function session(req, uid, { kind = 'key', days = DAYS, fresh = true } = {}) {
    const tok = crypto.randomBytes(32).toString('base64url'), id = crypto.randomUUID(), name = deviceName(req.headers['user-agent']);
    const old = readCookie(req, 'fo'); if (old) await db.query('DELETE FROM owner_sessions WHERE token_hash=$1', [sha(old)]);
    await db.query('DELETE FROM owner_sessions WHERE expires_at<now()');
    await db.query("INSERT INTO owner_sessions(id,token_hash,user_id,kind,name,expires_at,fresh_at) VALUES($1,$2,$3,$4,$5, now() + make_interval(secs => $6::float8), CASE WHEN $7 THEN now() END)", [id, sha(tok), uid, kind, name, days * 86400, fresh]);
    return { id, __cookie: cookie(tok, days) };
  }
  const touched = new Map();
  async function current(req, uid) {
    const tok = readCookie(req, 'fo'); if (!/^[\w-]{43}$/.test(tok)) return null;
    const s = (await db.query('SELECT id, user_id, kind, fresh_at FROM owner_sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>now()', [sha(tok), uid])).rows[0]; if (!s) return null;
    if (Date.now() - (touched.get(s.id) || 0) > 3600e3) { touched.set(s.id, Date.now()); await db.query("UPDATE owner_sessions SET last_at=now(), expires_at=CASE WHEN kind='key' THEN now() + make_interval(days => $2::int) ELSE expires_at END WHERE id=$1", [s.id, DAYS]); }
    return { id: s.id, kind: s.kind, fresh: !!s.fresh_at && Date.now() - new Date(s.fresh_at).getTime() < FRESH };
  }
  // полный доступ владельца: роль, код владельца и открытое этим телефоном устройство
  const isOpen = async (req, u) => u.role === 'coach' && await isOwner(u.id) && !!(await current(req, u.id));
  async function ask(req, u, { fresh = false } = {}) {
    if (u.role !== 'coach' || !(await isOwner(u.id))) throw new HttpError(403, 'owner_only');
    const s = await current(req, u.id); if (!s) throw new HttpError(403, (await keys()).length ? 'owner_locked' : 'owner_setup');
    if (fresh && !s.fresh) throw new HttpError(403, 'confirm'); return s;
  }
  // вход в настройки защиты: нужен кабинет с кодом владельца
  async function who(req) {
    const h = req.headers.authorization || '', p = readToken(secret + ':video-up', h.startsWith('Bearer ') ? h.slice(7) : '');      // Mac, подключённый кодом: Face ID там тоже работает
    const u = p ? (await db.query('SELECT id, role FROM users WHERE id=$1 AND deleted_at IS NULL', [p.sub])).rows[0] || {} : await auth(req);
    if (u.role !== 'coach' || !(await isOwner(u.id))) throw new HttpError(403, 'owner_only'); return u; }

  // ---------- одноразовые задания для Face ID ----------
  const tries = new Map();
  function give(uid, kind, challenge) { const now = Date.now(); for (const [k, t] of tries) if (t.exp < now) tries.delete(k); if (tries.size > 500) tries.clear(); tries.set(challenge, { uid, kind, exp: now + TRY }); }
  function take(uid, kind, response) {
    let ch = ''; try { ch = JSON.parse(Buffer.from(String(response.response.clientDataJSON), 'base64url').toString()).challenge; } catch {}
    const t = tries.get(ch); tries.delete(ch); if (!t || t.uid !== uid || t.kind !== kind || t.exp < Date.now()) throw new HttpError(403, 'try_again'); return ch;
  }
  const guard = (req, u) => { if (!lim.hit('own:u:' + u.id, 30, 600e3) || !lim.hit('own:ip:' + ip(req), 60, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 600 }); };
  async function newCodes(q) {
    const out = []; await q.query('DELETE FROM owner_codes');
    for (let i = 0; i < 8; i++) { let c = ''; for (let j = 0; j < 12; j++) c += ABC[crypto.randomInt(ABC.length)]; out.push(c.slice(0, 4) + '-' + c.slice(4, 8) + '-' + c.slice(8)); await q.query('INSERT INTO owner_codes(hash) VALUES($1)', [sha(c)]); }
    return out;
  }

  route('GET', /^\/v1\/owner$/, async ({ req }) => {
    const u = await auth(req); if (u.role !== 'coach' || !(await isOwner(u.id))) return { owner: false };
    const n = (await keys()).length, s = await current(req, u.id); return { owner: true, setup: n > 0, open: !!s, fresh: !!s && s.fresh };
  });

  // ---------- новый ключ. Первый: ещё раз код владельца. Следующие: только с уже открытого устройства ----------
  route('POST', /^\/v1\/owner\/key\/start$/, async ({ req, body }) => {
    const u = await who(req); guard(req, u); const ks = await keys();
    if (ks.length) await ask(req, u, { fresh: true });
    else {
      if (!lim.hit('own:code:' + u.id, 5, 900e3)) throw new HttpError(429, 'locked', { retryAfterSec: 900 });
      const k = (await db.query('SELECT k.salt, k.hash FROM coaches c JOIN coach_codes k ON k.id=c.code_id WHERE c.user_id=$1', [u.id])).rows[0];
      if (typeof body.code !== 'string' || body.code.length > 64 || !checkCode(body.code, k.salt, k.hash)) { await audit(u.id, 'owner.code.fail', null, { ip: ip(req) }); throw new HttpError(403, 'bad_code'); }
      lim.reset('own:code:' + u.id);
    }
    const o = await generateRegistrationOptions({ rpName: 'Forma', rpID: rp(req), userName: 'Forma: студия', userDisplayName: 'Студия Forma', userID: new TextEncoder().encode('forma-owner'), attestationType: 'none', timeout: 120000,
      excludeCredentials: ks.map((k) => ({ id: k.id, transports: k.transports })), authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' } });
    give(u.id, 'new', o.challenge); return o;
  });
  route('POST', /^\/v1\/owner\/key$/, async ({ req, body }) => {
    const u = await who(req), r = body.response; if (!r || typeof r !== 'object' || !r.response) throw new HttpError(400, 'bad_key');
    const ch = take(u.id, 'new', r); let v;
    try { v = await verifyRegistrationResponse({ response: r, expectedChallenge: ch, expectedOrigin: site(req), expectedRPID: rp(req), requireUserVerification: true }); } catch { throw new HttpError(403, 'bad_key'); }
    if (!v.verified) throw new HttpError(403, 'bad_key');
    const c = v.registrationInfo.credential, name = deviceName(req.headers['user-agent']);
    const had = (await keys()).length > 0; if (had) await ask(req, u, { fresh: true });
    const codes = await db.tx(async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtext('owner-key'))");
      const n = Number((await t.query('SELECT count(*) AS n FROM owner_keys')).rows[0].n); if (n && !had) throw new HttpError(403, 'try_again');
      if (n >= 10) throw new HttpError(409, 'too_many');
      await t.query('INSERT INTO owner_keys(id,user_id,public_key,counter,transports,name) VALUES($1,$2,$3,$4,$5::jsonb,$6)', [c.id, u.id, Buffer.from(c.publicKey).toString('base64url'), c.counter, JSON.stringify((c.transports || []).slice(0, 6)), name]);
      return n ? null : newCodes(t);
    });
    await audit(u.id, 'owner.key.add', null, { name }); if (!codes) tell('Добавлен ключ к студии', name + '. Если это не вы, откройте «Безопасность» в студии.');
    const { id, __cookie } = await session(req, u.id); return { ok: true, id, codes, __cookie };
  });

  // ---------- вход и подтверждение по Face ID ----------
  route('POST', /^\/v1\/owner\/open\/start$/, async ({ req }) => {
    const u = await who(req); guard(req, u); const ks = await keys(); if (!ks.length) throw new HttpError(403, 'owner_setup');
    const o = await generateAuthenticationOptions({ rpID: rp(req), userVerification: 'required', timeout: 120000, allowCredentials: ks.map((k) => ({ id: k.id, transports: k.transports })) });
    give(u.id, 'open', o.challenge); return o;
  });
  route('POST', /^\/v1\/owner\/open$/, async ({ req, body }) => {
    const u = await who(req), r = body.response; if (!r || typeof r !== 'object' || !r.response) throw new HttpError(400, 'bad_key');
    const ch = take(u.id, 'open', r), k = (await keys()).find((x) => x.id === r.id); if (!k) throw new HttpError(403, 'bad_key');
    let v; try { v = await verifyAuthenticationResponse({ response: r, expectedChallenge: ch, expectedOrigin: site(req), expectedRPID: rp(req), requireUserVerification: true, credential: { id: k.id, publicKey: new Uint8Array(Buffer.from(k.public_key, 'base64url')), counter: Number(k.counter), transports: k.transports } }); }
    catch { v = null; } if (!v || !v.verified) { await audit(u.id, 'owner.open.fail', null, { ip: ip(req) }); throw new HttpError(403, 'bad_key'); }
    await db.query('UPDATE owner_keys SET counter=$2, last_at=now() WHERE id=$1', [k.id, v.authenticationInfo.newCounter]);
    const s = await current(req, u.id);
    if (s && s.kind !== 'code') { await db.query('UPDATE owner_sessions SET fresh_at=now() WHERE id=$1', [s.id]); return { ok: true }; }
    const n = await session(req, u.id); await audit(u.id, 'owner.open', null, { name: deviceName(req.headers['user-agent']), ip: ip(req) });
    tell('Открыта студия Forma', deviceName(req.headers['user-agent']) + '. Если это не вы, откройте «Безопасность» в студии.'); return { ok: true, __cookie: n.__cookie };
  });
  // запасной код: открывает студию на 30 минут, чтобы создать новый ключ
  route('POST', /^\/v1\/owner\/rescue$/, async ({ req, body }) => {
    const u = await who(req); if (!lim.hit('own:res:' + u.id, 5, 900e3) || !lim.hit('own:resall', 20, 3600e3)) throw new HttpError(429, 'locked', { retryAfterSec: 900 });
    const c = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
    const r = await db.query('UPDATE owner_codes SET used_at=now() WHERE hash=$1 AND used_at IS NULL RETURNING hash', [sha(c)]);
    if (!r.rows.length) { await audit(u.id, 'owner.rescue.fail', null, { ip: ip(req) }); throw new HttpError(403, 'bad_code'); }
    lim.reset('own:res:' + u.id); const s = await session(req, u.id, { kind: 'code', days: 1 / 48 }); await audit(u.id, 'owner.rescue', null, { ip: ip(req) });
    tell('Студию открыли запасным кодом', 'Если это не вы, откройте «Безопасность» в студии.'); return { ok: true, __cookie: s.__cookie };
  });

  // ---------- устройства, ключи, запасные коды ----------
  route('GET', /^\/v1\/owner\/devices$/, async ({ req }) => {
    const u = await who(req), me = await ask(req, u);
    const d = (await db.query('SELECT id, name, kind, created_at, last_at FROM owner_sessions WHERE expires_at>now() ORDER BY last_at DESC LIMIT 30')).rows, k = (await db.query('SELECT id, name, created_at, last_at FROM owner_keys ORDER BY created_at')).rows;
    return { devices: d.map((x) => ({ id: x.id, name: x.name, kind: x.kind, at: new Date(x.last_at).getTime(), me: x.id === me.id })), keys: k.map((x) => ({ id: x.id, name: x.name, at: new Date(x.created_at).getTime() })), codes: Number((await db.query('SELECT count(*) AS n FROM owner_codes WHERE used_at IS NULL')).rows[0].n) };
  });
  route('DELETE', /^\/v1\/owner\/devices\/([0-9a-f-]{36}|others)$/, async ({ req, m }) => {
    const u = await who(req), me = await ask(req, u);      // закрыть доступ можно сразу: это всегда безопаснее, чем ждать
    const r = m[1] === 'others' ? await db.query('DELETE FROM owner_sessions WHERE id<>$1 RETURNING id', [me.id]) : await db.query('DELETE FROM owner_sessions WHERE id=$1 RETURNING id', [m[1]]);
    await audit(u.id, 'owner.device.close', null, { n: r.rows.length }); return { ok: true, n: r.rows.length };
  });
  route('DELETE', /^\/v1\/owner\/key\/([\w-]{8,700})$/, async ({ req, m }) => {
    const u = await who(req); await ask(req, u, { fresh: true });
    await db.tx(async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtext('owner-key'))");
      if (Number((await t.query('SELECT count(*) AS n FROM owner_keys')).rows[0].n) < 2) throw new HttpError(409, 'last_key');
      if (!(await t.query('DELETE FROM owner_keys WHERE id=$1 RETURNING id', [m[1]])).rows.length) throw new HttpError(404, 'not_found');
    });
    await audit(u.id, 'owner.key.del', null, {}); return { ok: true };
  });
  route('POST', /^\/v1\/owner\/codes$/, async ({ req }) => { const u = await who(req); await ask(req, u, { fresh: true }); const codes = await db.tx(newCodes); await audit(u.id, 'owner.codes', null, {}); return { codes }; });

  return { isOwner, isOpen, ask, session, current, tell, macDays: MAC_DAYS };
}
