// Статистика одной программы и отзывы. Отзыв оставляет только тот, у кого была эта программа; текст публикуется после решения владельца.
// Оценку скрытого отзыва из среднего не убираем: средний балл должен быть честным.
const DAY = 864e5;
const LIKES = ['Чувствую мышцы', 'Понятная техника', 'Вижу результат', 'Удобно по времени', 'Интересные упражнения', 'Хочу ещё'];
const PLACES = ['home', 'gym', 'both', 'trx', 'street'];
const PAIN = /бол[иья]т|бол[ье]\b|боль|травм|колен|поясниц|спин[аеуы]|шею|шея|плеч[оиа]|сустав|грыж|давлени|головокруж|тошн|онемел|хруст/i;
export const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

export function installStats({ db, route, auth, bad, HttpError, lim, vid, notify }) {
  const boss = (req) => vid.coach(req);
  const str = (x, n) => String(x == null ? '' : x).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, n);
  const int = (v, a, b) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.min(b, Math.max(a, n)) : a; };
  const day = (x) => new Date(new Date(x).getTime() + 3 * 3600e3).toISOString().slice(0, 10);
  const TPL = /^[\w.:-]{1,64}$/;

  // ---------- отзывы ----------
  route('POST', /^\/v1\/reviews$/, async ({ req, body: b }) => {
    const u = await auth(req); if (!lim.hit('rv:' + u.id, 20, 3600e3)) throw new HttpError(429, 'rate_limited');
    if (!TPL.test(b.tpl || '')) throw bad('bad_id'); const p = (await db.query('SELECT 1 FROM products WHERE id=$1', [b.tpl])).rows.length;
    if (p && !(await db.query("SELECT 1 FROM grants WHERE user_id=$1 AND product_id IN ($2,'*') UNION SELECT 1 FROM sales WHERE user_id=$1 AND product_id=$2", [u.id, b.tpl])).rows.length) throw new HttpError(403, 'not_owner');
    const total = int(b.total, 0, 300), done = int(b.done, 0, total || 300), lvl = int(b.lvl, 0, 3), place = PLACES.includes(b.place) ? b.place : '', improve = str(b.improve, 300), name = str(b.tplName, 80);
    if (b.stars == null && !improve) throw bad('empty');
    if (b.stars != null) {
      const text = str(b.text, 1000), likes = (Array.isArray(b.likes) ? b.likes : []).filter((x) => LIKES.includes(x)).slice(0, 6), eff = +b.eff > 0 ? Math.min(10, Math.max(1, Math.round(+b.eff * 10) / 10)) : null;
      await db.query(`INSERT INTO reviews(tpl,user_id,tpl_name,stars,likes,text,name,lvl,place,done,total,eff,status) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13)
        ON CONFLICT (tpl,user_id) DO UPDATE SET tpl_name=EXCLUDED.tpl_name, stars=EXCLUDED.stars, likes=EXCLUDED.likes, text=EXCLUDED.text, name=EXCLUDED.name, lvl=EXCLUDED.lvl, place=EXCLUDED.place, done=EXCLUDED.done, total=EXCLUDED.total, eff=EXCLUDED.eff,
          status=CASE WHEN reviews.text=EXCLUDED.text THEN reviews.status ELSE EXCLUDED.status END, updated_at=now()`, [b.tpl, u.id, name, int(b.stars, 1, 5), JSON.stringify(likes), text, b.show ? str(b.name, 40) : '', lvl, place, done, total, eff, text ? 'pend' : 'pub']);
      if (text) await tell('Новый отзыв: ' + int(b.stars, 1, 5) + ' из 5', (name ? '«' + name + '». ' : '') + text);
    }
    if (improve) { await db.query('INSERT INTO ideas(tpl,user_id,text,flag) VALUES($1,$2,$3,$4)', [b.tpl, u.id, improve, PAIN.test(improve)]); await tell(PAIN.test(improve) ? 'Пожелание: упомянута боль или травма' : 'Пожелание к программе', improve); }
    return { ok: true };
  });
  async function tell(title, body) {
    const o = (await db.query('SELECT c.user_id FROM coaches c JOIN coach_codes k ON k.id=c.code_id WHERE k.owner AND k.revoked_at IS NULL')).rows;
    for (const x of o) notify(x.user_id, { k: 'review', title, body: body.replace(/\s+/g, ' ').slice(0, 110), tag: 'review', url: './' }).catch(() => {});
  }
  route('POST', /^\/v1\/progress$/, async ({ req, body: b }) => {
    const u = await auth(req); if (!TPL.test(b.tpl || '')) throw bad('bad_id'); const total = int(b.total, 1, 300), done = int(b.done, 0, total);
    await db.query('INSERT INTO rv_progress(tpl,user_id,done,total) VALUES($1,$2,$3,$4) ON CONFLICT (tpl,user_id) DO UPDATE SET done=greatest(rv_progress.done, EXCLUDED.done), total=EXCLUDED.total', [b.tpl, u.id, done, total]); return { ok: true };
  });
  const sums = async (tpl) => (await db.query('SELECT count(*)::int AS n, round(avg(stars),1)::float8 AS avg, round(avg(eff)::numeric,1)::float8 AS diff FROM reviews WHERE tpl=$1', [tpl])).rows[0];
  route('GET', /^\/v1\/reviews$/, async ({ url }) => {
    const tpl = url.searchParams.get('tpl') || ''; if (!TPL.test(tpl)) throw bad('bad_id');
    const a = await sums(tpl), pr = (await db.query('SELECT count(*)::int AS n, count(*) FILTER (WHERE done>=total*0.75)::int AS fin FROM rv_progress WHERE tpl=$1 AND done>=1', [tpl])).rows[0];
    const r = (await db.query("SELECT name,stars,likes,text,lvl,place,done,total,reply,updated_at FROM reviews WHERE tpl=$1 AND status='pub' AND text<>'' ORDER BY updated_at DESC LIMIT 100", [tpl])).rows;
    return { n: a.n, avg: a.avg, diff: a.diff, fin: pr.n >= 10 ? Math.round(pr.fin / pr.n * 100) : null, items: r.map(({ updated_at, ...x }) => ({ ...x, at: Math.floor(new Date(updated_at) / 1000) })) };
  });
  route('PUT', /^\/v1\/studio\/reviews\/(\d{1,12})$/, async ({ req, m, body }) => {
    await boss(req); const st = ['pub', 'hid'].includes(body.status) ? body.status : null, rp = typeof body.reply === 'string' ? str(body.reply, 600) : null;
    const r = await db.query('UPDATE reviews SET status=COALESCE($2,status), reply=COALESCE($3,reply) WHERE id=$1 RETURNING id', [m[1], st, rp]); if (!r.rows.length) throw new HttpError(404, 'not_found'); return { ok: true };
  });

  // ---------- статистика программы ----------
  route('GET', /^\/v1\/studio\/products\/([\w-]{1,40})\/stats$/, async ({ req, m, url }) => {
    await boss(req); const id = m[1], p = (await db.query('SELECT * FROM products WHERE id=$1', [id])).rows[0]; if (!p) throw new HttpError(404, 'not_found');
    const q = +url.searchParams.get('days'), n = [30, 90, 365].includes(q) ? q : 0, now = Date.now(), today = day(now);
    const ev = (await db.query('SELECT user_id, k, ref, d::text AS d FROM shop_ev WHERE product_id=$1', [id])).rows, sales = (await db.query("SELECT user_id, amount, src, created_at FROM sales WHERE product_id=$1 ORDER BY created_at", [id])).rows.map((s) => ({ ...s, d: day(s.created_at) }));
    const first = [day(p.created_at), ...ev.map((e) => e.d), ...sales.map((s) => s.d)].sort()[0], from = n ? day(now - (n - 1) * DAY) : first, p1 = n ? day(now - n * DAY) : '', p0 = n ? day(now - (2 * n - 1) * DAY) : '';
    const uniq = (f, a, b) => new Set(ev.filter((e) => f(e) && e.d >= a && e.d <= b).map((e) => e.user_id)).size, paid = sales.filter((s) => s.amount > 0), inP = (s, a, b) => s.d >= a && s.d <= b;
    // деньги
    const cur = paid.filter((s) => inP(s, from, today)), old = n ? paid.filter((s) => inP(s, p0, p1)) : [], sum = (a) => a.reduce((x, s) => x + s.amount, 0);
    // столбики: дни, недели или месяцы, чтобы читалось на телефоне
    const span = Math.round((Date.parse(today) - Date.parse(from)) / DAY) + 1, unit = span <= 31 ? 'day' : span <= 100 ? 'week' : 'month', bk = [];
    if (unit === 'month') { let [y, mo] = from.slice(0, 7).split('-').map(Number); while (`${y}-${String(mo).padStart(2, '0')}` <= today.slice(0, 7)) { const a = `${y}-${String(mo).padStart(2, '0')}`; bk.push({ a: a + '-01', b: a + '-31' }); if (++mo > 12) { mo = 1; y++; } } }
    else for (let e = Date.parse(today), w = (unit === 'week' ? 7 : 1); e >= Date.parse(from); e -= w * DAY) { const a = new Date(e - (w - 1) * DAY).toISOString().slice(0, 10); bk.unshift({ a: a < from ? from : a, b: new Date(e).toISOString().slice(0, 10) }); }
    const lo = (b) => (b.a < from ? from : b.a);
    const series = { sum: bk.map((b) => sum(paid.filter((s) => inP(s, lo(b), b.b)))), sale: bk.map((b) => paid.filter((s) => inP(s, lo(b), b.b)).length), open: bk.map((b) => uniq((e) => e.k === 'open', lo(b), b.b)), done: bk.map((b) => ev.filter((e) => e.k === 'done' && e.d >= lo(b) && e.d <= b.b).length) };
    const doneN = (a, b) => ev.filter((e) => e.k === 'done' && e.d >= a && e.d <= b).length;
    // путь покупателя
    const F = (a, b) => ({ open: uniq((e) => e.k === 'open', a, b), trailer: uniq((e) => e.k === 'trailer', a, b), end: uniq((e) => e.k === 'trailer' && e.ref === 'end', a, b), try: uniq((e) => e.k === 'try', a, b), buy: uniq((e) => e.k === 'buy', a, b) }), f = F(from, today);
    f.sale = new Set(cur.map((s) => s.user_id)).size;
    const toBuy = median(cur.map((s) => { const o = ev.filter((e) => e.user_id === s.user_id && e.k === 'open' && e.d <= s.d).map((e) => e.d).sort()[0]; return o ? (Date.parse(s.d) - Date.parse(o)) / DAY : null; }).filter((x) => x != null));
    // занятия: все, у кого есть или была программа. Пробовавшие бесплатный урок сюда не входят
    const steps = p.type === 'course' ? (await db.query("SELECT id, title AS name FROM videos WHERE prod=$1 AND kind='lesson' AND status='ready' ORDER BY sort, created_at", [id])).rows : p.data.workouts.map((w) => ({ id: w.id, name: w.name })), ok = new Set(steps.map((s) => s.id));
    const gr = (await db.query("SELECT user_id, until, product_id, created_at FROM grants WHERE product_id IN ($1,'*')", [id])).rows, act = ev.filter((e) => (e.k === 'done' || e.k === 'start') && ok.has(e.ref));
    const who = new Map(); for (const g of gr) if (g.product_id === id || act.some((e) => e.user_id === g.user_id)) { const a = day(g.created_at), o = who.get(g.user_id); if (!o || a < o) who.set(g.user_id, a); } for (const s of sales) { const o = who.get(s.user_id); if (!o || s.d < o) who.set(s.user_id, s.d); }
    const live = new Set(gr.filter((g) => who.has(g.user_id) && (!g.until || new Date(g.until) > new Date())).map((g) => g.user_id)), L = [...who].map(([u, since]) => { const a = act.filter((e) => e.user_id === u), d = new Set(a.filter((e) => e.k === 'done').map((e) => e.ref)).size, ds = a.map((e) => e.d).sort(); return { u, since, d, begun: ds.length > 0, first: ds.find((x) => x >= since), last: ds[ds.length - 1], days: new Set(ds).size, span: ds.length ? (Date.parse(ds[ds.length - 1]) - Date.parse(ds[0])) / DAY + 1 : 0 }; });
    const gap = (d) => (Date.parse(today) - Date.parse(d)) / DAY, st = L.filter((x) => x.begun), T = steps.length || 1, r1 = (x) => Math.round(x * 10) / 10;
    const learn = { have: L.length, live: live.size, started: st.length, active: st.filter((x) => gap(x.last) < 7).length, pause: st.filter((x) => live.has(x.u) && gap(x.last) >= 7 && x.d < T).length, half: st.filter((x) => x.d >= T / 2).length, fin: st.filter((x) => x.d >= T).length,
      avg: st.length ? Math.round(st.reduce((a, x) => a + Math.min(1, x.d / T), 0) / st.length * 100) : 0, wait: median(st.filter((x) => x.first).map((x) => (Date.parse(x.first) - Date.parse(x.since)) / DAY)), pace: st.filter((x) => x.span >= 7).length ? r1(median(st.filter((x) => x.span >= 7).map((x) => x.days / x.span * 7))) : null,
      ends: gr.filter((g) => g.product_id === id && g.until && new Date(g.until) > new Date() && new Date(g.until) - now < 7 * DAY).length };
    const path = steps.map((s) => ({ name: s.name, start: new Set(act.filter((e) => e.ref === s.id && who.has(e.user_id)).map((e) => e.user_id)).size, done: new Set(act.filter((e) => e.ref === s.id && e.k === 'done' && who.has(e.user_id)).map((e) => e.user_id)).size }));
    // отзывы
    const rv = (await db.query('SELECT id,name,stars,likes,text,done,total,status,reply,updated_at FROM reviews WHERE tpl=$1 ORDER BY (status=\'pend\') DESC, updated_at DESC LIMIT 200', [id])).rows, a = await sums(id), ideas = (await db.query('SELECT text, flag, created_at FROM ideas WHERE tpl=$1 ORDER BY created_at DESC LIMIT 30', [id])).rows;
    const reviews = { ...a, stars: [5, 4, 3, 2, 1].map((k) => rv.filter((x) => x.stars === k).length), likes: LIKES.map((t) => ({ t, n: rv.filter((x) => x.likes.includes(t)).length })).filter((x) => x.n).sort((x, y) => y.n - x.n), wait: rv.filter((x) => x.status === 'pend').length, items: rv.filter((x) => x.text).map((x) => ({ id: Number(x.id), name: x.name, stars: x.stars, text: x.text, done: x.done, total: x.total, status: x.status, reply: x.reply, d: day(x.updated_at) })), ideas: ideas.map((x) => ({ text: x.text, flag: x.flag, d: day(x.created_at) })) };
    // подсказки: только когда людей достаточно, чтобы вывод не был случайностью
    const tips = [], pc = (x, y) => Math.round(x / y * 100);
    if (reviews.wait) tips.push('Отзывы ждут вашего решения: ' + reviews.wait + '.');
    if (f.open >= 20) { if (f.trailer && pc(f.trailer, f.open) < 30) tips.push('Трейлер включают только ' + pc(f.trailer, f.open) + '%. Попробуйте другой кадр на трейлере.'); else if (f.trailer >= 20 && pc(f.end, f.trailer) < 40) tips.push('До конца трейлер досматривают ' + pc(f.end, f.trailer) + '%. Сделайте короче, главное в первые секунды.'); }
    if (f.buy >= 5 && pc(Math.min(f.sale, f.buy), f.buy) < 50) tips.push('«Купить» нажали ' + f.buy + ', купили ' + f.sale + '. Проверьте ссылку на оплату и напишите тем, кого знаете.');
    if (learn.have >= 5 && pc(learn.started, learn.have) < 70) tips.push('Ещё не начали ' + (learn.have - learn.started) + ' из ' + learn.have + '. Напомните им о первом занятии.');
    let dr = null; for (let i = 1; i < path.length; i++) if (path[i - 1].done >= 5) { const x = 1 - path[i].done / path[i - 1].done; if (x >= .3 && (!dr || x > dr.x)) dr = { x, i }; } if (dr) tips.push('Чаще всего останавливаются после «' + path[dr.i - 1].name + '»: дальше не идут ' + Math.round(dr.x * 100) + '%.');
    if (learn.ends) tips.push('За 7 дней закончится доступ у людей: ' + learn.ends + '. Хороший момент предложить продление.');
    return { days: n, from, type: p.type, name: p.data.name, unit, bars: bk.map((b) => ({ a: lo(b), b: b.b > today ? today : b.b })), series, money: { sum: sum(cur), sale: cur.length, avg: cur.length ? Math.round(sum(cur) / cur.length) : 0, gifts: sales.filter((s) => s.amount === 0 && s.src !== 'trial' && inP(s, from, today)).length }, prev: n ? { sum: sum(old), sale: old.length, open: F(p0, p1).open, done: doneN(p0, p1) } : null, open: f.open, done: doneN(from, today), funnel: f, toBuy, learn, path, reviews, tips: tips.slice(0, 4), few: f.open < 20 && learn.have < 5 };
  });
}
