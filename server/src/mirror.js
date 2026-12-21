// Синхронизация устройств: приложение на телефоне, сайт и мини-приложение в Telegram видят одни и те же данные.
// Включается, когда человек включил копию данных (users.backup) — это делает привязка Telegram или переключатель в профиле.
//
// POST /v1/me/sync  { since, docs:{key:{rev,value,t}}, hist:[{id,d,h,c}|{id,del:1}], wt:[{d,v}|{d,del:1}] }
//   -> { seq, docs:{key:{rev,value,t}}, hist:[{id,h}|{id,del:1}], wt:[{d,v}|{d,del:1}], conflicts:[key], more }
//   Ответ содержит всё, что изменилось после since (в том числе с других устройств). Своё же изменение приходит обратно
//   один раз — приложение сверяет отпечаток и ничего не перерисовывает.
// Правила слияния: тренировки и вес — по записи (id / дата), удаление — пометкой; документы — по rev, при споре
// побеждает более позднее изменение на устройстве (t).

const MIRROR_KEYS = new Set(['profile', 'plan', 'progs', 'set', 'nutr', 'meas', 'nsum']);
const PULL_KEYS = ['profile', 'plan', 'progs', 'set', 'nutr', 'meas'];   // nsum — только для тренера
const LIMIT = { nutr: 400 * 1024, progs: 300 * 1024, nsum: 40 * 1024 };
const DOC_MAX = 200 * 1024, ROW_MAX = 64 * 1024, PAGE = 400;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const okDate = (s) => typeof s === 'string' && ISO.test(s) && !isNaN(Date.parse(s));

export function installMirror({ db, route, auth, bad, HttpError, lim, emit, deliver, sessionDone, log = () => {} }) {
  async function nextSeq(q) { return Number((await q.query("SELECT nextval('sync_seq') AS s")).rows[0].s); }

  route('POST', /^\/v1\/me\/sync$/, async ({ req, body }) => {
    const u = await auth(req);
    if (!lim.hit('mirror:' + u.id, 240, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 60 });
    const on = (await db.query('SELECT backup FROM users WHERE id=$1', [u.id])).rows[0];
    if (!on || !on.backup) throw new HttpError(403, 'sync_not_enabled');
    const docs = body.docs && typeof body.docs === 'object' ? body.docs : {};
    const hist = Array.isArray(body.hist) ? body.hist : [];
    const wt = Array.isArray(body.wt) ? body.wt : [];
    if (hist.length > 60 || wt.length > 400 || Object.keys(docs).length > 8) throw new HttpError(413, 'batch_too_large');
    const since = Number.isSafeInteger(body.since) && body.since > 0 ? body.since : 0;
    const res = { conflicts: [], saved: { docs: {}, hist: 0, wt: 0 } };
    const fresh = [];

    const coachEv = await db.tx(async (t) => {
      let changed = false;
      for (const key of Object.keys(docs)) {
        if (!MIRROR_KEYS.has(key)) throw bad('bad_doc_key', { key });
        const d = docs[key]; if (!d || typeof d !== 'object' || d.value == null || typeof d.value !== 'object') throw bad('bad_doc', { key });
        const json = JSON.stringify(d.value); if (json.length > (LIMIT[key] || DOC_MAX)) throw new HttpError(413, 'doc_too_large', { key });
        const base = Number.isInteger(d.rev) ? d.rev : 0, tm = Number.isSafeInteger(d.t) ? d.t : Date.now();
        const cur = (await t.query('SELECT rev, t FROM docs WHERE user_id=$1 AND key=$2 FOR UPDATE', [u.id, key])).rows[0];
        const s = await nextSeq(t);
        if (!cur) {
          await t.query('INSERT INTO docs(user_id,key,rev,value,seq,t) VALUES($1,$2,1,$3::jsonb,$4,$5)', [u.id, key, json, s, tm]);
          res.saved.docs[key] = 1; changed = true;
        } else if (cur.rev === base || d.force === true || tm >= Number(cur.t || 0)) {
          // своя версия на основе последней, либо более позднее изменение: записываем
          const r = await t.query('UPDATE docs SET rev=rev+1, value=$3::jsonb, updated_at=now(), seq=$4, t=$5 WHERE user_id=$1 AND key=$2 RETURNING rev', [u.id, key, json, s, tm]);
          res.saved.docs[key] = r.rows[0].rev; changed = true;
          if (cur.rev !== base) res.conflicts.push(key);
        } else res.conflicts.push(key);                         // на сервере новее: приложение получит её в ответе
        if (key === 'profile' && typeof d.value.name === 'string') await t.query('UPDATE users SET name=$2 WHERE id=$1', [u.id, d.value.name.slice(0, 60)]);
      }
      for (const x of hist) {
        if (!x || typeof x.id !== 'string' || x.id.length > 64 || !x.id) throw bad('bad_session');
        if (x.del) {
          const s = await nextSeq(t);
          const r = await t.query('UPDATE sessions SET deleted=true, raw=NULL, seq=$3 WHERE user_id=$1 AND id=$2 AND NOT deleted RETURNING id', [u.id, x.id, s]);
          if (r.rows.length) { res.saved.hist++; changed = true; }
          continue;
        }
        if (!okDate(x.d) || !x.h || typeof x.h !== 'object') throw bad('bad_session');
        const raw = JSON.stringify(x.h), c = JSON.stringify(x.c && typeof x.c === 'object' ? { ...x.c, id: x.id, d: x.d } : { id: x.id, d: x.d });
        if (raw.length > ROW_MAX || c.length > ROW_MAX) throw new HttpError(413, 'session_too_large');
        const hh = typeof x.hh === 'string' ? x.hh.slice(0, 40) : '';
        const s = await nextSeq(t);
        const r = await t.query(
          `INSERT INTO sessions(user_id,id,d,payload,raw,h,seq) VALUES($1,$2,$3::date,$4::jsonb,$5::jsonb,$6,$7)
           ON CONFLICT (user_id,id) DO UPDATE SET d=EXCLUDED.d, payload=EXCLUDED.payload, raw=EXCLUDED.raw, h=EXCLUDED.h, seq=EXCLUDED.seq, deleted=false
           WHERE sessions.deleted OR sessions.h IS DISTINCT FROM EXCLUDED.h
           RETURNING (xmax = 0) AS ins`, [u.id, x.id, x.d, c, raw, hh, s]);
        if (r.rows.length) { res.saved.hist++; changed = true; if (r.rows[0].ins) fresh.push(JSON.parse(c)); }
      }
      for (const w of wt) {
        if (!w || !okDate(w.d)) throw bad('bad_weight');
        const s = await nextSeq(t);
        if (w.del) {
          const r = await t.query('UPDATE weights SET deleted=true, seq=$3 WHERE user_id=$1 AND d=$2::date AND NOT deleted RETURNING d', [u.id, w.d, s]);
          if (r.rows.length) { res.saved.wt++; changed = true; }
          continue;
        }
        const v = Number(w.v); if (!(v > 20 && v < 400)) throw bad('bad_weight');
        const r = await t.query(
          `INSERT INTO weights(user_id,d,v,seq) VALUES($1,$2::date,$3,$4)
           ON CONFLICT (user_id,d) DO UPDATE SET v=EXCLUDED.v, seq=EXCLUDED.seq, deleted=false WHERE weights.deleted OR weights.v<>EXCLUDED.v RETURNING d`,
          [u.id, w.d, Math.round(v * 10) / 10, s]);
        if (r.rows.length) { res.saved.wt++; changed = true; }
      }
      if (!changed) return null;
      const lk = (await t.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [u.id])).rows[0];
      return lk ? [lk.coach_id, await emit(t, lk.coach_id, 'client.updated', { clientId: u.id, sessions: res.saved.hist, weights: res.saved.wt, docs: Object.keys(res.saved.docs) })] : null;
    });
    if (coachEv) deliver(coachEv[0], coachEv[1]);
    if (fresh.length && sessionDone) await sessionDone(u, fresh);
    if (Object.values(res.saved.docs).length || res.saved.hist || res.saved.wt) await nudgeDevices(u.id);
    Object.assign(res, await pull(u.id, since));
    for (const key of res.conflicts) if (!res.docs[key]) {      // при споре серверная версия приходит всегда
      const r = (await db.query('SELECT rev, value, t FROM docs WHERE user_id=$1 AND key=$2', [u.id, key])).rows[0];
      if (r && key !== 'nsum') res.docs[key] = { rev: r.rev, value: r.value, t: Number(r.t || 0) };
    }
    return res;
  });

  // всё, что изменилось после since; страницами, чтобы первая загрузка не была огромной
  async function pull(userId, since) {
    const docs = (await db.query('SELECT key, rev, value, t, seq FROM docs WHERE user_id=$1 AND key = ANY($2) AND seq > $3 ORDER BY seq', [userId, PULL_KEYS, since])).rows;
    const hist = (await db.query('SELECT id, raw, deleted, seq FROM sessions WHERE user_id=$1 AND seq > $2 ORDER BY seq LIMIT $3', [userId, since, PAGE])).rows;
    const wt = (await db.query('SELECT d::text AS d, v::float8 AS v, deleted, seq FROM weights WHERE user_id=$1 AND seq > $2 ORDER BY seq LIMIT $3', [userId, since, PAGE])).rows;
    const more = hist.length === PAGE || wt.length === PAGE;
    // при неполной странице курсор не может уйти дальше последней выданной записи
    const caps = [hist.length === PAGE ? Number(hist[hist.length - 1].seq) : Infinity, wt.length === PAGE ? Number(wt[wt.length - 1].seq) : Infinity];
    const cap = Math.min(...caps);
    let top = since;
    for (const r of [...docs, ...hist, ...wt]) { const s = Number(r.seq); if (s <= cap && s > top) top = s; }
    const o = { seq: top, more, docs: {}, hist: [], wt: [] };
    for (const r of docs) if (Number(r.seq) <= cap) o.docs[r.key] = { rev: r.rev, value: r.value, t: Number(r.t || 0) };
    for (const r of hist) if (Number(r.seq) <= cap) o.hist.push(r.deleted || !r.raw ? { id: r.id, del: 1 } : { id: r.id, h: r.raw });
    for (const r of wt) if (Number(r.seq) <= cap) o.wt.push(r.deleted ? { d: r.d, del: 1 } : { d: r.d, v: r.v });
    return o;
  }
  route('GET', /^\/v1\/me\/data$/, async ({ req, url }) => {
    const u = await auth(req);
    const on = (await db.query('SELECT backup FROM users WHERE id=$1', [u.id])).rows[0];
    if (!on || !on.backup) throw new HttpError(403, 'sync_not_enabled');
    return pull(u.id, Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0));
  });

  // другие открытые устройства этого человека: «есть новое, заберите»
  async function nudgeDevices(userId) {
    try { const ev = await emit(db, userId, 'self.sync', {}); deliver(userId, ev); } catch (e) { log('mirror nudge', e && e.message); }
  }
  // запись веса не из приложения (ответ боту числом)
  async function putWeight(userId, d, v) {
    const s = await nextSeq(db);
    await db.query('INSERT INTO weights(user_id,d,v,seq) VALUES($1,$2::date,$3,$4) ON CONFLICT (user_id,d) DO UPDATE SET v=EXCLUDED.v, seq=EXCLUDED.seq, deleted=false', [userId, d, Math.round(v * 10) / 10, s]);
    await nudgeDevices(userId);
  }
  return { pull, putWeight, nudgeDevices };
}
