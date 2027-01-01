// Студия Forma: курсы и программы, которые владелец создаёт сам, карточка для продажи и доступ покупателей.
// Содержимое закрытой программы уходит на телефон только тому, у кого есть доступ: до покупки видны лишь названия тренировок.
// Файлы: programmy/<программа>/uroki|treyler|foto, tehnika/<упражнение> (см. video.js).
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const PID = /^[\w-]{1,40}$/;
const EQ = ['trx', 'body', 'dumbbell', 'barbell', 'machine', 'cable', 'kettlebell', 'band', 'mob'];
const PIC = /^[a-f0-9]{24}\.jpg$/;

export const TRIAL_DAYS = 7;
export const eqList = (x) => (Array.isArray(x) ? x : []).filter((e, i, a) => EQ.includes(e) && a.indexOf(e) === i);
export const eqOwn = (x) => (Array.isArray(x) ? x : []).slice(0, 5).map((v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean);

export function installStudio({ db, route, auth, bad, HttpError, vid, audit, secret, own }) {
  const str = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);
  const one = (x, n) => str(x, n).replace(/\s+/g, ' ');
  const int = (x, a, b, d) => { const v = Math.round(Number(x)); return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
  const list = (x, k, n) => (Array.isArray(x) ? x : []).slice(0, k).map((v) => one(v, n)).filter(Boolean);
  const pic = (x) => (typeof x === 'string' && PIC.test(x) ? x : '');
  const boss = (req, opt) => vid.coach(req, opt);      // владелец в приложении или его Mac, подключённый кодом
  const sure = { fresh: true };                        // деньги и удаление: ещё раз Face ID, если с прошлого прошло больше 10 минут

  // всё, что пришло с телефона, приводим к известным полям и размерам
  function clean(type, d) {
    if (!d || typeof d !== 'object') throw bad('bad_product');
    const buy = str(d.buy, 300); if (buy && !/^https:\/\/[^\s"'<>]+$/.test(buy)) throw bad('bad_link');
    const o = {
      name: one(d.name, 80), pitch: str(d.pitch, 220), long: str(d.long, 3000), gets: list(d.gets, 8, 120), fit: list(d.fit, 6, 120), nofit: list(d.nofit, 6, 120), need: list(d.need, 8, 80),
      price: int(d.price, 0, 999999, 0), buy, mins: int(d.mins, 5, 240, 30), lvl: int(d.lvl, 1, 3, 1), where: ['home', 'gym', 'both'].includes(d.where) ? d.where : 'both',
      eqs: eqList(d.eqs), eqx: eqOwn(d.eqx), perWeek: int(d.perWeek, 1, 7, 3), mus: list(d.mus, 11, 40), goal: ['relief', 'stroy', 'start', 'recover', 'force'].includes(d.goal) ? d.goal : 'start',
      cover: pic(d.cover), gal: (Array.isArray(d.gal) ? d.gal : []).map(pic).filter(Boolean).slice(0, 8),
      faq: (Array.isArray(d.faq) ? d.faq : []).slice(0, 12).map((f) => ({ q: one(f && f.q, 140), a: str(f && f.a, 600) })).filter((f) => f.q && f.a),
      weeks: (Array.isArray(d.weeks) ? d.weeks : []).slice(0, 26).map((w) => one(w, 80)), free: d.free === true,
    };
    if (!o.name) throw bad('no_name');
    if (type === 'gym') {
      o.workouts = (Array.isArray(d.workouts) ? d.workouts : []).slice(0, 120).map((w) => ({
        id: one(w && w.id, 40) || crypto.randomBytes(6).toString('hex'), name: one(w && w.name, 80) || 'Тренировка', wk: int(w && w.wk, 1, 26, 1), desc: '', done: false, tnote: str(w && w.tnote, 400), eqs: eqList(w && w.eqs), eqx: eqOwn(w && w.eqx),
        ex: (Array.isArray(w && w.ex) ? w.ex : []).slice(0, 40).filter((e) => e && PID.test(String(e.id))).map((e) => ({
          id: String(e.id), mode: e.mode === 'time' ? 'time' : 'kg', note: str(e.note, 300), link: e.link === true,
          sets: (Array.isArray(e.sets) ? e.sets : []).slice(0, 12).map((s) => ({ v: int(s && s.v, 1, 200, 12), w: s && s.w !== '' && Number(s.w) > 0 ? Math.min(999, Number(s.w)) : '', t: int(s && s.t, 5, 3600, 30), rest: int(s && s.rest, 0, 900, 60) })) })).filter((e) => e.sets.length) }));
      if (JSON.stringify(o).length > 400 * 1024) throw bad('too_big');
    }
    return o;
  }
  const img = (id, n) => (n ? '/v1/studio/pic/' + id + '/' + n : '');
  // вид для экрана: full=true для владельца и купившего
  async function view(p, full) {
    const d = p.data, rows = (await db.query("SELECT * FROM videos WHERE prod=$1 AND ($2 OR status='ready') ORDER BY sort, created_at", [p.id, full === 'edit'])).rows;
    const tr = rows.filter((r) => r.kind === 'trailer' && r.status === 'ready').pop(), les = rows.filter((r) => r.kind === 'lesson');
    const o = { ...d, id: p.id, type: p.type, st: p.st, own: !!full, until: full && p.until ? new Date(p.until).getTime() : 0, trailer: tr ? { ...vid.exView(tr), sec: Math.round(tr.dur) } : null, coverUrl: img(p.id, d.cover), galUrls: d.gal.map((g) => img(p.id, g)),
      lessons: les.map((r) => ({ id: r.id, name: r.title, desc: r.descr, sec: Math.round(r.dur), free: r.free && (!!full || p.st !== 'soon'), eqs: r.eqs, eqx: r.eqx, poster: r.status === 'ready' ? vid.poster(r) : '', ...(full === 'edit' ? { status: r.status, err: r.err, pct: vid.pct(r.id), sort: r.sort } : {}) })) };
    if (full === 'edit') { o.rev = p.rev; o.tr = rows.filter((r) => r.kind === 'trailer').map((r) => ({ id: r.id, status: r.status, err: r.err, pct: vid.pct(r.id) })).pop() || null; }
    else { delete o.cover; delete o.gal; }
    if (!full && p.type === 'gym') o.workouts = d.workouts.map((w, i) => (i === 0 && d.free && p.st !== 'soon' ? { ...w, free: true } : { id: w.id, name: w.name, wk: w.wk, eqs: w.eqs, eqx: w.eqx, n: w.ex.length, ex: [] }));
    return o;
  }
  const get = async (id) => (await db.query('SELECT * FROM products WHERE id=$1', [id])).rows[0];
  const need = async (id) => { const p = await get(id); if (!p) throw new HttpError(404, 'not_found'); return p; };

  // ---------- витрина: приложение любого человека ----------
  route('GET', /^\/v1\/shop$/, async ({ req }) => {
    const u = await auth(req), me = await own.isOpen(req, u), out = [], hide = [];
    const have = new Map((await db.query('SELECT product_id, until FROM grants WHERE user_id=$1 AND (until IS NULL OR until>now())', [u.id])).rows.map((r) => [r.product_id, r.until]));
    for (const p of (await db.query('SELECT * FROM products ORDER BY sort, created_at DESC')).rows) {
      const own = me || have.has(p.id) || have.has('*') && p.st === 'sale';
      const ends = [have.has(p.id) ? have.get(p.id) : 0, p.st === 'sale' && have.has('*') ? have.get('*') : 0].filter((x) => x !== 0);
      p.until = me || ends.includes(null) ? null : ends.sort((a, b) => new Date(b) - new Date(a))[0];      // навсегда важнее срока, иначе самый поздний срок
      if (p.st === 'sale' || p.st === 'soon' || own) out.push(await view(p, own)); else if (p.id.startsWith('tpl-')) hide.push(p.id);   // снятая с продажи встроенная программа пропадает из «Готовых»
    }
    return { list: out, hide, plus: await plus(u, me) };
  });

  // ---------- Forma Плюс: 7 дней полного доступа бесплатно, один раз на номер телефона, без карты и автосписания ----------
  const phoneHash = (ph) => crypto.createHmac('sha256', secret + ':plus').update(ph).digest('hex');
  // кто это: телефон и аккаунты Яндекс/VK. Пробный период даётся, только если ни один из них ещё не использован
  const marks = async (id) => { const ph = (await db.query('SELECT phone FROM users WHERE id=$1', [id])).rows[0]?.phone, r = (await db.query('SELECT provider, subject FROM identities WHERE user_id=$1', [id])).rows; return [...(ph ? [ph] : []), ...r.map((x) => x.provider + ':' + x.subject)].map(phoneHash); };
  const cfg = async () => (await db.query('SELECT trial, price, buy, year, buy_year AS "buyYear", trio, buy_trio AS "buyTrio" FROM plus_cfg WHERE id=1')).rows[0];
  const onSale = async () => Number((await db.query("SELECT count(*) AS n FROM products WHERE st='sale'")).rows[0].n);
  async function plus(u, me) {
    const c = await cfg(), g = (await db.query("SELECT until, src FROM grants WHERE user_id=$1 AND product_id='*'", [u.id])).rows[0], ph = await marks(u.id);
    const active = me || !!g && (!g.until || new Date(g.until) > new Date());
    const used = ph.length > 0 && (await db.query('SELECT 1 FROM plus_trials WHERE phone_hash = ANY($1::text[])', [ph])).rows.length > 0;
    return { days: TRIAL_DAYS, trial: c.trial && !used && !active && await onSale() > 0, used, active, src: g ? g.src : '', until: g && g.until ? new Date(g.until).getTime() : 0, price: c.price, buy: c.buy, year: c.year, buyYear: c.buyYear, trio: c.trio, buyTrio: c.buyTrio, login: ph.length > 0 };
  }
  route('GET', /^\/v1\/plus$/, async ({ req }) => { const u = await auth(req); return plus(u, await own.isOpen(req, u)); });
  route('POST', /^\/v1\/plus\/trial$/, async ({ req }) => {
    const u = await auth(req), c = await cfg(); if (!c.trial || !(await onSale())) throw new HttpError(409, 'trial_off');
    const ph = await marks(u.id); if (!ph.length) throw new HttpError(403, 'need_login');       // без входа пробный период можно было бы брать бесконечно
    const until = await db.tx(async (t) => {
      const g = (await t.query("SELECT until FROM grants WHERE user_id=$1 AND product_id='*'", [u.id])).rows[0];
      if (g && (!g.until || new Date(g.until) > new Date())) throw new HttpError(409, 'already_active');
      if ((await t.query('INSERT INTO plus_trials(phone_hash) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING RETURNING phone_hash', [ph])).rows.length < ph.length) throw new HttpError(409, 'trial_used');
      await t.query("INSERT INTO sales(product_id,user_id,amount,src) VALUES('*',$1,0,'trial')", [u.id]);
      await t.query("INSERT INTO plus_log(user_id,src,days,until) VALUES($1,'trial',$2::int,now() + make_interval(days => $2::int))", [u.id, TRIAL_DAYS]);
      return (await t.query("INSERT INTO grants(product_id,user_id,until,src) VALUES('*',$1, now() + make_interval(days => $2::int),'trial') ON CONFLICT (product_id,user_id) DO UPDATE SET until=EXCLUDED.until, src='trial' RETURNING until", [u.id, TRIAL_DAYS])).rows[0].until;
    });
    await audit(u.id, 'plus.trial', null, {}); return { until: new Date(until).getTime() };
  });
  route('PUT', /^\/v1\/studio\/plus$/, async ({ req, body }) => {
    const u = await boss(req), was = await cfg(), link = (x) => { const v = str(x, 300); if (v && !/^https:\/\/[^\s"'<>]+$/.test(v)) throw bad('bad_link'); return v; };
    const c = { price: int(body.price, 0, 99999, 1490), buy: link(body.buy), year: int(body.year, 0, 999999, was.year), buyYear: body.buyYear === undefined ? was.buyYear : link(body.buyYear), trio: int(body.trio, 0, 999999, was.trio), buyTrio: body.buyTrio === undefined ? was.buyTrio : link(body.buyTrio) };
    if (Object.keys(c).some((k) => c[k] !== was[k])) await boss(req, sure);      // подмена ссылки на оплату уводит деньги
    if (body.trial === true && !(await onSale())) throw new HttpError(409, 'nothing_on_sale');
    await db.query('UPDATE plus_cfg SET trial=$1, price=$2, buy=$3, year=$4, buy_year=$5, trio=$6, buy_trio=$7 WHERE id=1', [body.trial === true, c.price, c.buy, c.year, c.buyYear, c.trio, c.buyTrio]); await audit(u.id, 'plus.cfg', null, { trial: body.trial === true }); return { ok: true };
  });
  const plusStat = async () => ({ ...(await cfg()), days: TRIAL_DAYS, ...(await db.query("SELECT count(*) FILTER (WHERE src='trial' AND until>now())::int AS now, count(*) FILTER (WHERE src<>'trial' AND (until IS NULL OR until>now()))::int AS paid, (SELECT count(*)::int FROM plus_trials) AS tried FROM grants WHERE product_id='*'")).rows[0] });

  // ---------- студия: только владелец ----------
  route('GET', /^\/v1\/studio$/, async ({ req }) => { await boss(req); const out = []; for (const p of (await db.query('SELECT * FROM products ORDER BY sort, created_at DESC')).rows) out.push(await view(p, 'edit')); return { list: out, tech: await vid.tech(), plus: await plusStat() }; });
  route('GET', /^\/v1\/studio\/products\/([\w-]{1,40})$/, async ({ req, m }) => { await boss(req); return view(await need(m[1]), 'edit'); });
  route('POST', /^\/v1\/studio\/products$/, async ({ req, body }) => {
    const u = await boss(req), type = body.type === 'course' ? 'course' : 'gym', id = /^tpl-[a-z0-9-]{2,30}$/.test(body.id || '') ? body.id : 'p' + crypto.randomBytes(7).toString('hex'), d = clean(type, body.data);
    const r = await db.query('INSERT INTO products(id,owner_id,type,data,st) VALUES($1,$2,$3,$4::jsonb,$5) ON CONFLICT (id) DO NOTHING RETURNING *', [id, u.id, type, JSON.stringify(d), body.st === 'soon' ? 'soon' : id.startsWith('tpl-') ? 'sale' : 'me']);
    if (!r.rows.length) throw new HttpError(409, 'exists'); return view(r.rows[0], 'edit');
  });
  route('PUT', /^\/v1\/studio\/products\/([\w-]{1,40})$/, async ({ req, m, body }) => {
    const u = await boss(req); const p = await need(m[1]), d = clean(p.type, body.data);
    if (d.buy !== (p.data.buy || '') || d.price !== p.data.price) { await boss(req, sure); await audit(u.id, 'studio.price', null, { id: p.id, price: d.price, buy: d.buy }); }
    const r = await db.query('UPDATE products SET data=$2::jsonb, rev=rev+1, updated_at=now() WHERE id=$1 AND rev=$3 RETURNING rev', [p.id, JSON.stringify(d), int(body.rev, 0, 1e9, -1)]);
    if (!r.rows.length) throw new HttpError(409, 'changed_elsewhere');       // открыто на телефоне и на Mac: молча не затираем
    return { rev: r.rows[0].rev };
  });
  route('POST', /^\/v1\/studio\/products\/([\w-]{1,40})\/state$/, async ({ req, m, body }) => {
    const u = await boss(req), p = await need(m[1]); if (!['me', 'gift', 'soon', 'sale'].includes(body.st)) throw bad('bad_state');
    if (body.st === 'gift' || body.st === 'sale') { const n = p.type === 'gym' ? p.data.workouts.filter((w) => w.ex.length).length : Number((await db.query("SELECT count(*) AS n FROM videos WHERE prod=$1 AND kind='lesson' AND status='ready'", [p.id])).rows[0].n); if (!n) throw new HttpError(409, 'empty'); }
    await db.query('UPDATE products SET st=$2, updated_at=now() WHERE id=$1', [p.id, body.st]); await audit(u.id, 'studio.state', null, { id: p.id, st: body.st }); return { ok: true };
  });
  route('POST', /^\/v1\/studio\/products\/([\w-]{1,40})\/order$/, async ({ req, m, body }) => {
    await boss(req); const ids = (Array.isArray(body.ids) ? body.ids : []).filter((x) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 300);
    await db.tx(async (t) => { for (let i = 0; i < ids.length; i++) await t.query("UPDATE videos SET sort=$3 WHERE id=$1 AND prod=$2 AND kind='lesson'", [ids[i], m[1], i + 1]); }); return { ok: true };
  });
  route('DELETE', /^\/v1\/studio\/products\/([\w-]{1,40})$/, async ({ req, m }) => {
    const u = await boss(req, sure), p = await need(m[1]);
    const n = Number((await db.query('SELECT count(*) AS n FROM grants WHERE product_id=$1 AND (until IS NULL OR until>now())', [p.id])).rows[0].n);
    if (n) throw new HttpError(409, 'has_buyers', { n });      // у кого-то открыт доступ: сначала закрыть его осознанно
    await vid.dropProduct(p.id); await db.query('DELETE FROM products WHERE id=$1', [p.id]); await audit(u.id, 'studio.delete', null, { id: p.id }); return { ok: true };
  });

  // ---------- доступ вручную: клиенты владельца. 'plus' вместо программы = Forma Плюс целиком ----------
  const gid = (id) => (id === 'plus' ? '*' : id);
  route('GET', /^\/v1\/studio\/products\/([\w-]{1,40})\/people$/, async ({ req, m }) => {
    const u = await boss(req);
    const r = await db.query("SELECT x.id, x.name, g.created_at AS at, g.until FROM users x LEFT JOIN grants g ON g.user_id=x.id AND g.product_id=$2 WHERE x.deleted_at IS NULL AND (g.product_id IS NOT NULL OR x.id IN (SELECT client_id FROM links WHERE coach_id=$1 AND status='active')) ORDER BY x.name LIMIT 500", [u.id, gid(m[1])]);
    return { list: r.rows.map((x) => ({ id: x.id, name: x.name || 'Без имени', on: !!x.at && (!x.until || new Date(x.until) > new Date()), until: x.until ? new Date(x.until).toISOString() : null })) };
  });
  route('POST', /^\/v1\/studio\/products\/([\w-]{1,40})\/grant$/, async ({ req, m, body }) => {
    const u = await boss(req), p = m[1] === 'plus' ? { id: '*' } : await need(m[1]), id = String(body.userId || ''); if (!/^[0-9a-f-]{36}$/.test(id)) throw bad('bad_user');
    if (body.on === false) { const x = await db.query('DELETE FROM grants WHERE product_id=$1 AND user_id=$2 RETURNING until', [p.id, id]); if (p.id === '*' && x.rows.length && (!x.rows[0].until || new Date(x.rows[0].until) > new Date())) await db.query("INSERT INTO plus_log(user_id,src,until) VALUES($1,'off',now())", [id]); }
    else {
      if (!(await db.query("SELECT 1 FROM links WHERE coach_id=$1 AND client_id=$2 AND status='active'", [u.id, id])).rows.length) throw new HttpError(404, 'not_client');
      const days = body.days ? int(body.days, 1, 3650, 30) : null;
      await db.query("INSERT INTO grants(product_id,user_id,until,src) VALUES($1,$2, CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(days => $3::int) END,'hand') ON CONFLICT (product_id,user_id) DO UPDATE SET until=EXCLUDED.until, src='hand'", [p.id, id, days]);
      if (p.id === '*') await db.query("INSERT INTO plus_log(user_id,src,amount,days,until) VALUES($1,'hand',$2,$3::int,CASE WHEN $3::int IS NULL THEN NULL ELSE now() + make_interval(days => $3::int) END)", [id, int(body.amount, 0, 999999, 0), days]);
    }
    if (body.on !== false && int(body.amount, 0, 999999, 0) > 0) await db.query("INSERT INTO sales(product_id,user_id,amount,src) VALUES($1,$2,$3,'hand')", [p.id, id, int(body.amount, 0, 999999, 0)]);
    await audit(u.id, 'studio.grant', id, { id: p.id, on: body.on !== false }); return { ok: true };
  });

  // ---------- фото: обложка, галерея ----------
  route('POST', /^\/v1\/studio\/products\/([\w-]{1,40})\/pic$/, async ({ req, m }) => {
    await boss(req); vid.need(); const p = await need(m[1]), parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 3 * 1024 * 1024) throw new HttpError(413, 'too_big'); parts.push(c); }
    const b = Buffer.concat(parts); if (b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) throw bad('not_jpeg');
    const dir = vid.path('programmy', p.id, 'foto'), name = crypto.randomBytes(12).toString('hex') + '.jpg';
    await fsp.mkdir(dir, { recursive: true }); if ((await fsp.readdir(dir)).length > 200) throw new HttpError(409, 'too_many'); await fsp.writeFile(path.join(dir, name), b); return { name, url: img(p.id, name) };
  }, { raw: true });
  route('GET', /^\/v1\/studio\/pic\/([\w-]{1,40})\/([a-f0-9]{24}\.jpg)$/, async ({ res, m, cors }) => {
    vid.need(); let b; try { b = await fsp.readFile(vid.path('programmy', m[1], 'foto', m[2])); } catch { throw new HttpError(404, 'not_found'); }
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': b.length, 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', ...cors }); res.end(b); return { __sent: true };
  });
}
