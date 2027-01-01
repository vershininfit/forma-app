// Кабинет человека: полная личная копия всего, что он накопил (тренировки со всеми полями, программы, замеры, питание, вес, настройки, медали, у тренера — карточки клиентов).
// Отдельно от /v1/sync: там выжимка, которую видит тренер. Эту копию видит только сам человек.
// Хранение: одна запись = одна строка (вид k, номер i). seq растёт внутри кабинета: по нему другой телефон забирает только новое.
const KINDS = new Set(['hist', 'xa', 'wt', 'meas', 'prog', 'px', 'nd', 'nx', 'set', 'lcl', 'ch', 'doc']);
const MAX_ITEM = 380 * 1024, MAX_BATCH = 400, PAGE_ROWS = 1000, PAGE_BYTES = 2 * 1024 * 1024, MAX_TOTAL = 64 * 1024 * 1024, MAX_ROWS = 60000;

export async function purgeOwn(q, userId) { await q.query('DELETE FROM own WHERE user_id=$1', [userId]); }

// объединение двух кабинетов: записи из from добавляются к to, при совпадении номера остаётся запись to
export async function mergeOwn(t, from, to) {
  const ids = [from, to].sort(); for (const id of ids) await t.query('SELECT 1 FROM users WHERE id=$1 FOR UPDATE', [id]);
  const n = Number((await t.query('SELECT count(*) AS n FROM own WHERE user_id=$1', [from])).rows[0].n); if (!n) return;
  const top = Number((await t.query('UPDATE users SET own_seq=own_seq+$2 WHERE id=$1 RETURNING own_seq', [to, n])).rows[0].own_seq) - n;
  await t.query(`INSERT INTO own(user_id,k,i,seq,v,del,at) SELECT $2,k,i,$3::bigint + row_number() OVER (ORDER BY seq),v,false,now() FROM own WHERE user_id=$1 AND NOT del
    ON CONFLICT (user_id,k,i) DO UPDATE SET seq=EXCLUDED.seq, v=EXCLUDED.v, del=false, at=now() WHERE own.del`, [from, to, top]);
  await purgeOwn(t, from);
}

export function installCabinet({ db, route, auth, bad, HttpError, lim, emit, deliver }) {
  // личная копия есть только у закреплённого кабинета (человек вошёл и согласился с политикой)
  async function open(q, u, lock) {
    const r = (await q.query('SELECT bound_at, backup, role, own_seq FROM users WHERE id=$1 AND deleted_at IS NULL' + (lock ? ' FOR UPDATE' : ''), [u.id])).rows[0];
    if (!r || !r.bound_at || !(r.backup || r.role === 'coach')) throw new HttpError(403, 'sync_not_enabled');
    return Number(r.own_seq);
  }
  const key = (x) => { if (!Array.isArray(x) || !KINDS.has(x[0]) || typeof x[1] !== 'string' || !x[1] || x[1].length > 300 || x[1].includes('\u0000')) throw bad('bad_item'); return x; };

  route('GET', /^\/v1\/me\/own$/, async ({ req, url }) => {
    const u = await auth(req); const top = await open(db, u);
    const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
    const items = []; let bytes = 0, more = false, cur = since;
    const rows = (await db.query('SELECT k, i, seq, del, octet_length(v) AS n FROM own WHERE user_id=$1 AND seq>$2 ORDER BY seq LIMIT $3', [u.id, since, PAGE_ROWS + 1])).rows;
    const take = [];
    for (const r of rows) { if (take.length >= PAGE_ROWS || (take.length && bytes + Number(r.n || 0) > PAGE_BYTES)) { more = true; break; } bytes += Number(r.n || 0); take.push(r); cur = Number(r.seq); }
    if (take.length) for (const r of (await db.query('SELECT k, i, seq, del, v FROM own WHERE user_id=$1 AND seq>$2 AND seq<=$3 ORDER BY seq', [u.id, since, cur])).rows) items.push(r.del || r.v == null ? [r.k, r.i, 0] : [r.k, r.i, 1, JSON.parse(r.v)]);
    return { items, cursor: cur, more, top };
  });

  // since: до какого места приложение уже видело изменения. Запись, которую за это время поменял другой телефон, не перезаписывается (stale): приложение сначала заберёт её и сведёт
  route('POST', /^\/v1\/me\/own$/, async ({ req, body }) => {
    const u = await auth(req);
    const put = Array.isArray(body.put) ? body.put.map(key) : [], del = Array.isArray(body.del) ? body.del.map(key) : [];
    if (put.length + del.length > MAX_BATCH) throw new HttpError(413, 'batch_too_large');
    if (!lim.hit('own:' + u.id, 600, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 600 });
    const since = Number.isInteger(body.since) && body.since >= 0 ? body.since : 0;
    const out = await db.tx(async (t) => {
      const top = await open(t, u, true); let seq = top; const stale = [], big = [];
      const sz = (await t.query('SELECT count(*) AS c, COALESCE(sum(octet_length(v)),0) AS n FROM own WHERE user_id=$1', [u.id])).rows[0];
      let total = Number(sz.n); if (Number(sz.c) + put.length > MAX_ROWS) throw new HttpError(413, 'cabinet_full');
      const known = new Map();
      if (put.length + del.length) for (const r of (await t.query('SELECT k, i, seq, del FROM own WHERE user_id=$1 AND i = ANY($2::text[])', [u.id, [...put, ...del].map((x) => x[1])])).rows) known.set(r.k + '\n' + r.i, r);
      for (const [k, i, v] of put) {
        if (v === undefined || v === null) throw bad('bad_item');
        const js = JSON.stringify(v), n = Buffer.byteLength(js); if (n > MAX_ITEM) { big.push([k, i]); continue; }
        const was = known.get(k + '\n' + i); if (was && Number(was.seq) > since) { stale.push([k, i]); continue; }
        if ((total += n) > MAX_TOTAL) throw new HttpError(413, 'cabinet_full');
        await t.query('INSERT INTO own(user_id,k,i,seq,v,del,at) VALUES($1,$2,$3,$4,$5,false,now()) ON CONFLICT (user_id,k,i) DO UPDATE SET seq=EXCLUDED.seq, v=EXCLUDED.v, del=false, at=now()', [u.id, k, i, ++seq, js]);
      }
      let gone = 0;
      for (const [k, i] of del) {
        const was = known.get(k + '\n' + i); if (!was || was.del) continue; if (Number(was.seq) > since) { stale.push([k, i]); continue; }
        await t.query('UPDATE own SET seq=$4, del=true, at=now() WHERE user_id=$1 AND k=$2 AND i=$3', [u.id, k, i, ++seq]);   // само содержимое ещё 14 дней лежит на случай ошибочного удаления
        // удалённое исчезает и у тренера
        if (k === 'hist') gone += (await t.query('DELETE FROM sessions WHERE user_id=$1 AND id=$2 RETURNING id', [u.id, i])).rows.length;
        if (k === 'wt' && /^\d{4}-\d{2}-\d{2}$/.test(i)) gone += (await t.query('DELETE FROM weights WHERE user_id=$1 AND d=$2::date RETURNING d', [u.id, i])).rows.length;
      }
      await t.query("UPDATE own SET v=NULL WHERE user_id=$1 AND del AND v IS NOT NULL AND at < now() - interval '14 days'", [u.id]);
      if (seq !== top) await t.query('UPDATE users SET own_seq=$2 WHERE id=$1', [u.id, seq]);
      let ev = null; if (gone) { const lk = (await t.query("SELECT coach_id FROM links WHERE client_id=$1 AND status='active'", [u.id])).rows[0]; if (lk) ev = [lk.coach_id, await emit(t, lk.coach_id, 'client.updated', { clientId: u.id, sessions: 0, weights: 0, docs: [] })]; }
      return { stale, big, cursor: top === since ? seq : null, ev };   // null: между делом писал другой телефон, нужно забрать
    });
    if (out.ev) deliver(...out.ev);
    const { ev, ...res } = out; return res;
  });
}
