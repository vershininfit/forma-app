// Отзывы о готовых программах и пожелания «Что можно улучшить?» (перенесено из reviews-worker, логика та же).
// POST /v1/reviews   отзыв и/или пожелание; GET /v1/reviews?tpl=ID  сводка и опубликованные отзывы
// POST /v1/progress  сколько тренировок программы пройдено (для «% дошли до конца»)
// Штаб — закрытая группа в Telegram (TG_STAFF_CHAT): отзыв с текстом ждёт там кнопки «Опубликовать / Скрыть»,
// ответ на сообщение отзыва = «Ответ автора» под отзывом; пожелания приходят туда же, с ⚠️ при упоминании боли.

const LIKES = ['Чувствую мышцы', 'Понятная техника', 'Вижу результат', 'Удобно по времени', 'Интересные упражнения', 'Хочу ещё'];
const PLACES = { home: 'дома', gym: 'зал', both: 'дома и в зале', trx: 'TRX', street: 'улица' };
const LVLS = ['', 'Новичок', 'Любитель', 'Продвинутый'];
export const PAIN = /бол[иья]т|бол[ье]\b|боль|травм|колен|поясниц|спин[аеуы]|шею|шея|плеч[оиа]|сустав|грыж|давлени|головокруж|тошн|онемел|хруст/i;
const FIN = 0.75, MIN_FIN_BASE = 10;

const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
const int = (v, lo, hi) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
const okId = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max && /^[A-Za-z0-9_.:-]+$/.test(v);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ctxLine = (lvl, place, done, total) => [LVLS[lvl] || '', PLACES[place] || '', total ? `тренировка ${done} из ${total}` : ''].filter(Boolean).join(' · ');

export function installReviews({ db, route, bad, HttpError, lim, ip, tg, staff, log = () => {} }) {
  const toStaff = (payload) => (tg && tg.on && staff ? tg.call('sendMessage', { chat_id: staff, parse_mode: 'HTML', ...payload }) : Promise.resolve(null));

  route('POST', /^\/v1\/progress$/, async ({ req, body }) => {
    if (!lim.hit('rv:' + ip(req), 60, 3600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 3600 });
    if (!okId(body.dev, 64) || !okId(body.tpl, 64)) throw bad('id');
    const total = int(body.total, 1, 100), done = int(body.done, 0, total);
    await db.query('INSERT INTO rv_progress(tpl,dev,done,total) VALUES($1,$2,$3,$4) ON CONFLICT (tpl,dev) DO UPDATE SET done=GREATEST(rv_progress.done, EXCLUDED.done), total=EXCLUDED.total, updated=now()', [body.tpl, body.dev, done, total]);
    return { ok: true };
  });

  route('POST', /^\/v1\/reviews$/, async ({ req, body: b }) => {
    if (!lim.hit('rv:' + ip(req), 30, 3600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 3600 });
    if (!okId(b.dev, 64) || !okId(b.tpl, 64)) throw bad('id');
    const tplName = str(b.tplName, 80) || b.tpl;
    const total = int(b.total, 0, 100), done = int(b.done, 0, total || 100);
    const lvl = int(b.lvl, 0, 3), place = PLACES[b.place] ? b.place : '';
    const improve = str(b.improve, 300);
    if (b.stars == null && !improve) throw bad('empty');
    const out = { ok: true };
    if (b.stars != null) {
      const stars = int(b.stars, 1, 5);
      const likes = Array.isArray(b.likes) ? b.likes.filter((x) => LIKES.includes(x)).slice(0, LIKES.length) : [];
      const text = str(b.text, 1000), name = b.show ? str(b.name, 40) : '';
      const eff = Number.isFinite(+b.eff) && +b.eff > 0 ? Math.min(10, Math.max(1, Math.round(+b.eff * 10) / 10)) : null;
      const status = text ? 'pend' : 'pub';         // текст публикуется после проверки в штабе
      const r = (await db.query(
        `INSERT INTO reviews(tpl,tpl_name,dev,stars,likes,text,name,lvl,place,done,total,eff,status) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (tpl,dev) DO UPDATE SET tpl_name=EXCLUDED.tpl_name, stars=EXCLUDED.stars, likes=EXCLUDED.likes, text=EXCLUDED.text, name=EXCLUDED.name, lvl=EXCLUDED.lvl,
           place=EXCLUDED.place, done=EXCLUDED.done, total=EXCLUDED.total, eff=EXCLUDED.eff, status=EXCLUDED.status, updated=now() RETURNING id`,
        [b.tpl, tplName, b.dev, stars, JSON.stringify(likes), text, name, lvl, place, done, total, eff, status])).rows[0];
      out.status = status;
      if (text) {
        const msg = `⭐ <b>Отзыв ждёт проверки</b>\n${esc(tplName)} · ${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}\n` +
          (likes.length ? `Понравилось: ${esc(likes.join(', '))}\n` : '') + `\n«${esc(text)}»\n\n${esc(name || 'Без имени')} · ${esc(ctxLine(lvl, place, done, total))}\n` +
          '<i>Ответьте на это сообщение, чтобы ответ автора появился под отзывом.</i>';
        const m = await toStaff({ text: msg, reply_markup: { inline_keyboard: [[{ text: 'Опубликовать', callback_data: 'pub:' + r.id }, { text: 'Скрыть', callback_data: 'hid:' + r.id }]] } });
        if (m && m.message_id) await db.query('UPDATE reviews SET tg_msg=$2 WHERE id=$1', [r.id, m.message_id]);
      }
    }
    if (improve) {
      const flag = PAIN.test(improve), st = b.stars != null ? int(b.stars, 1, 5) : null;
      await db.query('INSERT INTO ideas(tpl,tpl_name,dev,text,stars,done,total,lvl,place,flag) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [b.tpl, tplName, b.dev, improve, st, done, total, lvl, place, flag]);
      await toStaff({ text: (flag ? '⚠️ <b>Пожелание: упоминание боли или травмы</b>\n' : '💡 <b>Пожелание</b>\n') + `${esc(tplName)}${st ? ' · ' + '★'.repeat(st) : ''}\n\n«${esc(improve)}»\n\n${esc(ctxLine(lvl, place, done, total))}` });
      out.idea = true;
    }
    return out;
  });

  route('GET', /^\/v1\/reviews$/, async ({ url }) => {
    const tpl = url.searchParams.get('tpl'); if (!okId(tpl, 64)) throw bad('id');
    const agg = (await db.query("SELECT count(*)::int AS n, avg(stars)::float8 AS avg, avg(eff)::float8 AS diff FROM reviews WHERE tpl=$1 AND status<>'hid'", [tpl])).rows[0];
    const pr = (await db.query('SELECT count(*)::int AS started, count(*) FILTER (WHERE done >= total*$2::float8)::int AS fin FROM rv_progress WHERE tpl=$1 AND done>=1', [tpl, FIN])).rows[0];
    const rows = (await db.query("SELECT name,stars,likes,text,lvl,place,done,total,reply,updated FROM reviews WHERE tpl=$1 AND status='pub' AND text<>'' ORDER BY updated DESC LIMIT 100", [tpl])).rows;
    return {
      n: agg.n, avg: agg.n ? Math.round(agg.avg * 10) / 10 : null, diff: agg.diff != null ? Math.round(agg.diff * 10) / 10 : null,
      fin: pr.started >= MIN_FIN_BASE ? Math.round((pr.fin / pr.started) * 100) : null,
      items: rows.map((r) => ({ name: r.name, stars: r.stars, likes: r.likes || [], text: r.text, lvl: r.lvl, place: r.place, done: r.done, total: r.total, reply: r.reply, at: Math.floor(new Date(r.updated).getTime() / 1000) })),
    };
  });

  // штаб: кнопки модерации и ответ автора
  async function onStaffCallback(q, call) {
    const m = /^(pub|hid):(\d+)$/.exec(q.data || '');
    if (!m || !q.message) { await call('answerCallbackQuery', { callback_query_id: q.id }); return; }
    await db.query('UPDATE reviews SET status=$2 WHERE id=$1', [+m[2], m[1]]);
    await call('answerCallbackQuery', { callback_query_id: q.id, text: m[1] === 'pub' ? 'Опубликовано' : 'Скрыто' });
    await call('editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id,
      reply_markup: { inline_keyboard: [[{ text: m[1] === 'pub' ? '✓ Опубликовано · скрыть' : 'Скрыто · опубликовать', callback_data: (m[1] === 'pub' ? 'hid:' : 'pub:') + m[2] }]] } });
  }
  async function onStaffReply(msg) {
    if (!msg.reply_to_message || typeof msg.text !== 'string') return;
    const r = (await db.query('SELECT id FROM reviews WHERE tg_msg=$1', [msg.reply_to_message.message_id])).rows[0]; if (!r) return;
    await db.query("UPDATE reviews SET reply=$2, status='pub', updated=now() WHERE id=$1", [r.id, str(msg.text, 600)]);
    await tg.call('sendMessage', { chat_id: msg.chat.id, reply_to_message_id: msg.message_id, text: 'Ответ сохранён, отзыв опубликован.' });
  }
  return { onStaffCallback, onStaffReply };
}
