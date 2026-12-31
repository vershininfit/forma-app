// CRM Forma: что происходит с программами и покупателями. Для владельца, только чтение и заметки.
// Кого видно поимённо: своих клиентов и тех, у кого есть или был доступ к программам. Остальные входят только в числа.
import crypto from 'node:crypto';

const KINDS = ['open', 'trailer', 'try', 'buy', 'start', 'done'];
const DAY = 864e5;
const CODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function installCrm({ db, route, auth, bad, HttpError, lim, ip, vid, audit, notify, emitTx }) {
  const boss = (req) => vid.coach(req);
  const gid = (id) => (id === 'plus' ? '*' : id);
  const day = (x) => new Date(new Date(x).getTime() + 3 * 3600e3).toISOString().slice(0, 10);      // дни считаем по Москве

  // ---------- события витрины: не больше одного одинакового в день, поэтому числа нельзя накрутить обновлением ----------
  route('POST', /^\/v1\/shop\/ev$/, async ({ req, body }) => {
    const u = await auth(req); if (!lim.hit('shopev:' + u.id, 120, 600e3)) throw new HttpError(429, 'rate_limited');
    const id = String(body.id || ''), k = String(body.k || ''), ref = String(body.ref || '').slice(0, 40);
    if (!/^[\w-]{1,40}$/.test(id) || !KINDS.includes(k) || !/^[\w:-]*$/.test(ref)) throw bad('bad_event');
    if (u.role === 'coach' && await vid.owner(u.id)) return { ok: true };                         // свои просмотры владельца не считаем
    await db.query('INSERT INTO shop_ev(product_id,user_id,k,ref,d) SELECT p.id,$2,$3,$4,$5::date FROM products p WHERE p.id=$1 ON CONFLICT DO NOTHING', [id, u.id, k, ref, day(Date.now())]);
    return { ok: true };
  });

  // ---------- сводка ----------
  route('GET', /^\/v1\/studio\/crm$/, async ({ req, url }) => {
    const u = await boss(req), n = [7, 30, 90].includes(+url.searchParams.get('days')) ? +url.searchParams.get('days') : 30, now = Date.now();
    const today = day(now), from = day(now - (n - 1) * DAY), prev = day(now - (2 * n - 1) * DAY);
    const names = Array.from({ length: n }, (_, i) => day(now - (n - 1 - i) * DAY));
    const M = {}; for (const k of ['open', 'try', 'buy', 'sale', 'sum', 'trial', 'active']) M[k] = { v: 0, p: 0, d: names.map(() => 0) };
    // точки графика: 7 дней по дням, 30 по три дня, 90 по неделям. Человек внутри точки считается один раз
    const bk = []; for (let e = n - 1, w = n === 7 ? 1 : n === 30 ? 3 : 7; e >= 0; e -= w) bk.unshift({ a: names[Math.max(0, e - w + 1)], b: names[e] });
    const put = (k, d, v) => { const i = names.indexOf(d); if (i >= 0) M[k].d[i] += v; };
    // люди за период считаются один раз, по дням один раз в день
    const uq = async (cond, a, b) => Number((await db.query(`SELECT count(DISTINCT user_id) AS n FROM shop_ev WHERE ${cond} AND d BETWEEN $1::date AND $2::date`, [a, b])).rows[0].n);
    for (const [k, cond] of [['open', "k='open'"], ['try', "k='try'"], ['buy', "k='buy'"], ['active', "k='done'"]]) {
      M[k].v = await uq(cond, from, today); M[k].p = await uq(cond, prev, day(now - n * DAY));
      for (const r of (await db.query(`SELECT d::text AS d, count(DISTINCT user_id)::int AS n FROM shop_ev WHERE ${cond} AND d>=$1::date GROUP BY d`, [from])).rows) put(k, r.d, r.n);
      const one = (await db.query(`SELECT DISTINCT user_id, d::text AS d FROM shop_ev WHERE ${cond} AND d>=$1::date`, [from])).rows; M[k].b = bk.map((b) => new Set(one.filter((r) => r.d >= b.a && r.d <= b.b).map((r) => r.user_id)).size);
    }
    const sales = (await db.query("SELECT product_id, amount, src, created_at FROM sales WHERE created_at >= $1::date - interval '1 day'", [prev])).rows.map((r) => ({ ...r, d: day(r.created_at) }));
    for (const s of sales) for (const [k, v] of s.src === 'trial' ? [['trial', 1]] : s.amount > 0 ? [['sale', 1], ['sum', s.amount]] : []) { if (s.d >= from) { M[k].v += v; put(k, s.d, v); } else if (s.d >= prev) M[k].p += v; }

    for (const k of ['sale', 'sum', 'trial']) M[k].b = bk.map((b) => names.reduce((a, d, i) => a + (d >= b.a && d <= b.b ? M[k].d[i] : 0), 0));
    // программы: путь от карточки до покупки
    const prods = (await db.query('SELECT id, type, st, data FROM products ORDER BY sort, created_at DESC')).rows;
    const pe = (await db.query('SELECT product_id, k, count(DISTINCT user_id)::int AS n FROM shop_ev WHERE d>=$1::date GROUP BY product_id, k', [from])).rows;
    const les = (await db.query("SELECT id, prod, title FROM videos WHERE kind='lesson' AND status='ready' ORDER BY sort, created_at")).rows;
    const reach = (await db.query("SELECT product_id, ref, count(DISTINCT user_id)::int AS n FROM shop_ev WHERE k='done' GROUP BY product_id, ref")).rows;
    const steps = (p) => (p.type === 'course' ? les.filter((l) => l.prod === p.id).map((l) => ({ id: l.id, name: l.title })) : p.data.workouts.map((w) => ({ id: w.id, name: w.name })));
    const products = prods.map((p) => {
      const g = (k) => (pe.find((x) => x.product_id === p.id && x.k === k) || { n: 0 }).n, ss = sales.filter((s) => s.product_id === p.id && s.d >= from && s.src !== 'trial' && s.amount > 0);
      return { id: p.id, name: p.data.name, type: p.type, st: p.st, open: g('open'), trailer: g('trailer'), try: g('try'), buy: g('buy'), sale: ss.length, sum: ss.reduce((a, s) => a + s.amount, 0),
        reach: steps(p).map((s) => ({ name: s.name, n: (reach.find((r) => r.product_id === p.id && r.ref === s.id) || { n: 0 }).n })) };
    });

    // люди
    const rows = (await db.query(`SELECT x.id, x.name, EXISTS (SELECT 1 FROM links l WHERE l.coach_id=$1 AND l.client_id=x.id AND l.status='active') AS linked, c.note, c.next_at::text AS next_at, c.next_text
      FROM users x LEFT JOIN crm_notes c ON c.user_id=x.id WHERE x.deleted_at IS NULL AND x.id<>$1 AND (x.id IN (SELECT user_id FROM grants) OR x.id IN (SELECT user_id FROM sales) OR x.id IN (SELECT client_id FROM links WHERE coach_id=$1 AND status='active')) LIMIT 2000`, [u.id])).rows;
    const gr = (await db.query('SELECT product_id, user_id, until, src, created_at FROM grants')).rows, sp = (await db.query("SELECT user_id, sum(amount)::int AS n FROM sales GROUP BY user_id")).rows;
    const dn = (await db.query("SELECT user_id, product_id, count(DISTINCT ref)::int AS n, max(d)::text AS last FROM shop_ev WHERE k='done' GROUP BY user_id, product_id")).rows;
    const tr = (await db.query("SELECT user_id, max(d)::text AS last FROM shop_ev WHERE k IN ('open','try','buy') GROUP BY user_id")).rows;
    const byId = new Map(prods.map((p) => [p.id, p])), gap = (d) => Math.round((Date.parse(today) - Date.parse(d)) / DAY);
    const people = rows.map((x) => {
      const mine = gr.filter((g) => g.user_id === x.id), items = mine.map((g) => {
        const all = g.product_id === '*', p = byId.get(g.product_id), dd = dn.filter((d) => d.user_id === x.id && (all || d.product_id === g.product_id));
        return { id: all ? 'plus' : g.product_id, name: all ? 'Forma Плюс' : p ? p.data.name : 'Программа', until: g.until ? new Date(g.until).getTime() : 0, src: g.src, since: day(g.created_at), done: dd.reduce((a, d) => a + d.n, 0), all: all || !p ? 0 : steps(p).length };
      });
      const live = items.filter((i) => !i.until || i.until > now), last = dn.filter((d) => d.user_id === x.id).map((d) => d.last).sort().pop() || '', ends = live.filter((i) => i.until).map((i) => i.until).sort()[0] || 0;
      const since = live.map((i) => i.since).sort().pop(), trial = live.length > 0 && live.every((i) => i.src === 'trial');
      let st = 'lead'; if (items.length && !live.length) st = 'off'; else if (live.length) st = trial ? 'try' : !live.some((i) => i.done) ? 'new' : gap(last) >= 7 ? 'pause' : 'go';
      // одна понятная причина написать человеку; своё напоминание важнее автоматических
      let why = ''; if (x.next_at && x.next_at <= today) why = x.next_text || 'Вы просили напомнить'; else if (ends && ends - now < 3 * DAY) why = trial ? 'Пробные дни заканчиваются' : 'Доступ скоро закончится';
      else if (st === 'new' && gap(since) >= 2) why = 'Доступ есть, занятий ещё не было'; else if (st === 'pause' && gap(last) <= 30) why = 'Без тренировок ' + gap(last) + ' дн.'; else if (st === 'off' && items.some((i) => now - i.until < 7 * DAY)) why = 'Доступ закончился, можно продлить';
      return { id: x.id, name: x.name || 'Без имени', linked: x.linked, st, why, items, last: last || (tr.find((t) => t.user_id === x.id) || {}).last || '', spent: (sp.find((s) => s.user_id === x.id) || { n: 0 }).n, note: x.note || '', nextAt: x.next_at || '', nextText: x.next_text || '' };
    });
    const ord = { try: 0, new: 1, pause: 2, go: 3, off: 4, lead: 5 }; people.sort((a, b) => !!b.why - !!a.why || ord[a.st] - ord[b.st] || (a.last < b.last ? 1 : -1));
    const anon = Number((await db.query('SELECT count(DISTINCT user_id) AS n FROM shop_ev WHERE d>=$1::date AND NOT (user_id = ANY($2::uuid[]))', [from, rows.map((r) => r.id)])).rows[0].n);
    return { days: names, bars: bk, m: M, products, people, anon };
  });

  route('PUT', /^\/v1\/studio\/people\/([0-9a-f-]{36})$/, async ({ req, m, body }) => {
    await boss(req); const note = String(body.note || '').trim().slice(0, 2000), at = /^\d{4}-\d{2}-\d{2}$/.test(body.nextAt || '') && !isNaN(Date.parse(body.nextAt)) ? body.nextAt : null, tx = String(body.nextText || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const r = await db.query('INSERT INTO crm_notes(user_id,note,next_at,next_text) SELECT id,$2,$3::date,$4 FROM users WHERE id=$1 AND deleted_at IS NULL ON CONFLICT (user_id) DO UPDATE SET note=EXCLUDED.note, next_at=EXCLUDED.next_at, next_text=EXCLUDED.next_text RETURNING user_id', [m[1], note, at, tx]);
    if (!r.rows.length) throw new HttpError(404, 'not_found'); return { ok: true };
  });
  // сообщение приходит в Forma и пушем; только подключённому клиенту
  route('POST', /^\/v1\/studio\/people\/([0-9a-f-]{36})\/msg$/, async ({ req, m, body }) => {
    const u = await boss(req), text = String(body.text || '').trim(); if (!text || text.length > 1000) throw bad('bad_text');
    if (!(await db.query("SELECT 1 FROM links WHERE coach_id=$1 AND client_id=$2 AND status='active'", [u.id, m[1]])).rows.length) throw new HttpError(403, 'not_your_client');
    const r = await db.query("INSERT INTO coach_items(coach_id,client_id,kind,payload) VALUES($1,$2,'note',$3::jsonb) RETURNING id", [u.id, m[1], JSON.stringify({ text })]);
    await emitTx(m[1], 'coach.note', { itemId: Number(r.rows[0].id), text }); await audit(u.id, 'coach.note', m[1]);
    const cn = ((await db.query('SELECT display_name FROM coaches WHERE user_id=$1', [u.id])).rows[0] || {}).display_name || 'Тренер';
    notify(m[1], { k: 'note', title: cn, body: text.replace(/\s+/g, ' ').slice(0, 110), tag: 'c-' + u.id, url: './?push=note' }).catch(() => {}); return { ok: true };
  });

  // ---------- ссылка-подарок: одна ссылка на одного человека, работает один раз ----------
  const state = (g) => (g.used_by ? 'used' : g.revoked ? 'off' : new Date(g.expires_at) < new Date() ? 'late' : 'open');
  route('POST', /^\/v1\/studio\/products\/([\w-]{1,40})\/gift$/, async ({ req, m, body }) => {
    const u = await boss(req), id = gid(m[1]); if (id !== '*' && !(await db.query('SELECT 1 FROM products WHERE id=$1', [id])).rows.length) throw new HttpError(404, 'not_found');
    const days = body.days ? Math.max(1, Math.min(3650, Math.round(+body.days) || 30)) : null, amount = Math.max(0, Math.min(999999, Math.round(+body.amount) || 0));
    let code = 'G'; for (let i = 0; i < 11; i++) code += CODE[crypto.randomInt(CODE.length)];
    await db.query("INSERT INTO gifts(code,product_id,owner_id,label,days,amount,expires_at) VALUES($1,$2,$3,$4,$5,$6, now() + interval '30 days')", [code, id, u.id, String(body.label || '').replace(/\s+/g, ' ').trim().slice(0, 60), days, amount]);
    await audit(u.id, 'gift.create', null, { id }); return { code };
  });
  route('GET', /^\/v1\/studio\/products\/([\w-]{1,40})\/gift$/, async ({ req, m }) => {
    await boss(req); const r = await db.query('SELECT g.*, x.name AS who FROM gifts g LEFT JOIN users x ON x.id=g.used_by WHERE g.product_id=$1 ORDER BY g.created_at DESC LIMIT 50', [gid(m[1])]);
    return { list: r.rows.map((g) => ({ code: g.code, label: g.label, days: g.days, amount: g.amount, state: state(g), who: g.who || '' })) };
  });
  route('DELETE', /^\/v1\/studio\/gift\/([A-Z0-9]{12})$/, async ({ req, m }) => { await boss(req); await db.query('UPDATE gifts SET revoked=true WHERE code=$1 AND used_by IS NULL', [m[1]]); return { ok: true }; });
  route('GET', /^\/v1\/gift\/([A-Za-z0-9]{12})$/, async ({ req, m }) => {
    if (!lim.hit('gift:ip:' + ip(req), 60, 600e3)) throw new HttpError(429, 'rate_limited');
    const g = (await db.query('SELECT * FROM gifts WHERE code=$1', [m[1].toUpperCase()])).rows[0]; if (!g || g.revoked) throw new HttpError(404, 'not_found');
    const p = g.product_id === '*' ? null : (await db.query('SELECT * FROM products WHERE id=$1', [g.product_id])).rows[0]; if (g.product_id !== '*' && !p) throw new HttpError(404, 'not_found');
    const n = !p ? 0 : p.type === 'gym' ? p.data.workouts.length : Number((await db.query("SELECT count(*) AS n FROM videos WHERE prod=$1 AND kind='lesson' AND status='ready'", [p.id])).rows[0].n);
    return { state: state(g), days: g.days, name: p ? p.data.name : 'Forma Плюс', pitch: p ? p.data.pitch : 'Все программы и видеокурсы целиком', type: p ? p.type : 'plus', n, cover: p && p.data.cover ? '/v1/studio/pic/' + p.id + '/' + p.data.cover : '' };
  });
  route('POST', /^\/v1\/gift\/([A-Za-z0-9]{12})\/claim$/, async ({ req, m }) => {
    const u = await auth(req); if (!lim.hit('giftc:ip:' + ip(req), 20, 600e3)) throw new HttpError(429, 'rate_limited');
    if (u.role === 'coach' && await vid.owner(u.id)) throw new HttpError(409, 'own_gift');            // случайно не погасить собственный подарок
    const out = await db.tx(async (t) => {
      const g = (await t.query('SELECT * FROM gifts WHERE code=$1 FOR UPDATE', [m[1].toUpperCase()])).rows[0]; if (!g || g.revoked) throw new HttpError(404, 'not_found');
      if (g.used_by) { if (g.used_by === u.id) return g; throw new HttpError(410, 'gift_used'); }
      if (new Date(g.expires_at) < new Date()) throw new HttpError(410, 'gift_late');
      await t.query('UPDATE gifts SET used_by=$2, used_at=now() WHERE code=$1', [g.code, u.id]);
      // уже открытый доступ не укорачиваем: срок прибавляется, «навсегда» остаётся навсегда
      await t.query(`INSERT INTO grants(product_id,user_id,until,src) VALUES($1,$2, CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(days => $3::int) END,'gift')
        ON CONFLICT (product_id,user_id) DO UPDATE SET src='gift', until=CASE WHEN $3::int IS NULL OR grants.until IS NULL THEN NULL ELSE greatest(grants.until, now()) + make_interval(days => $3::int) END`, [g.product_id, u.id, g.days]);
      await t.query("INSERT INTO sales(product_id,user_id,amount,src) VALUES($1,$2,$3,'gift')", [g.product_id, u.id, g.amount]);
      if (g.product_id === '*') await t.query("INSERT INTO plus_log(user_id,src,amount,days,until) SELECT user_id,'gift',$2::int,$3::int,until FROM grants WHERE user_id=$1 AND product_id='*'", [u.id, g.amount, g.days]);
      if (g.label) await t.query("UPDATE users SET name=$2 WHERE id=$1 AND COALESCE(name,'')=''", [u.id, g.label]); return g;
    });
    await audit(u.id, 'gift.claim', out.owner_id, {}); return { ok: true, id: out.product_id === '*' ? 'plus' : out.product_id };
  });
}
