// Forma · сервис отзывов о готовых программах и пожеланий (Cloudflare Worker + D1).
// POST /v1/reviews   отзыв и/или пожелание «Что можно улучшить?»
// POST /v1/progress  сколько тренировок программы пройдено (для «% дошли до конца»)
// GET  /v1/reviews?tpl=ID  сводка и опубликованные отзывы
// POST /tg/webhook   кнопки «Опубликовать / Скрыть» и ответ автора в Telegram
//
// Секреты (wrangler secret put): TG_TOKEN, TG_SECRET. Переменные: TG_CHAT, ORIGINS.

const LIKES = ["Чувствую мышцы", "Понятная техника", "Вижу результат", "Удобно по времени", "Интересные упражнения", "Хочу ещё"];
const PLACES = { home: "дома", gym: "зал", both: "дома и в зале", trx: "TRX", street: "улица" };
const LVLS = ["", "Новичок", "Любитель", "Продвинутый"];
const PAIN = /бол[иья]т|бол[ье]\b|боль|травм|колен|поясниц|спин[аеуы]|шею|шея|плеч[оиа]|сустав|грыж|давлени|головокруж|тошн|онемел|хруст/i;
const FIN = 0.75;          // «дошёл» = 6 из 8
const MIN_FIN_BASE = 10;   // «% дошли до конца» показываем от 10 начавших
const RL_MAX = 30;         // POST с одного IP в час

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const cors = corsHeaders(req, env);
    try {
      if (req.method === "OPTIONS") return new Response(null, { status: cors ? 204 : 403, headers: cors || {} });
      if (url.pathname === "/tg/webhook" && req.method === "POST") return await tgWebhook(req, env);
      if (url.pathname === "/health") return json({ ok: true }, 200, cors);
      if (url.pathname === "/v1/reviews" && req.method === "GET") return await getReviews(url, env, cors);
      if (req.method === "POST" && (url.pathname === "/v1/reviews" || url.pathname === "/v1/progress")) {
        if (!cors) return json({ error: "origin" }, 403);
        if (!(await rateOk(env, "ip:" + (req.headers.get("cf-connecting-ip") || "x")))) return json({ error: "rate" }, 429, cors);
        const body = await req.json().catch(() => null);
        if (!body || typeof body !== "object") return json({ error: "body" }, 400, cors);
        return url.pathname === "/v1/progress" ? await postProgress(body, env, cors) : await postReview(body, env, cors);
      }
      return json({ error: "not_found" }, 404, cors);
    } catch (e) {
      return json({ error: "server" }, 500, cors);
    }
  },
};

// ---------- общее ----------
function corsHeaders(req, env) {
  const o = req.headers.get("origin");
  const list = String(env.ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!o) return null;
  if (!list.includes(o) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) return null;
  return { "access-control-allow-origin": o, "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "86400", vary: "origin" };
}
function json(o, status = 200, cors) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8", ...(cors || {}) } });
}
const now = () => Math.floor(Date.now() / 1000);
const str = (v, max) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim().slice(0, max);
const int = (v, lo, hi) => { const n = Math.round(+v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
const okId = (v, max) => typeof v === "string" && v.length >= 1 && v.length <= max && /^[A-Za-z0-9_.:-]+$/.test(v);
async function rateOk(env, k) {
  const t = now(), win = t - (t % 3600);
  const r = await env.DB.prepare("SELECT n, win FROM rl WHERE k=?").bind(k).first();
  if (!r || r.win !== win) { await env.DB.prepare("INSERT OR REPLACE INTO rl (k,n,win) VALUES (?,1,?)").bind(k, win).run(); return true; }
  if (r.n >= RL_MAX) return false;
  await env.DB.prepare("UPDATE rl SET n=n+1 WHERE k=?").bind(k).run();
  return true;
}
function ctxLine(lvl, place, done, total) {
  return [LVLS[lvl] || "", PLACES[place] || "", total ? `тренировка ${done} из ${total}` : ""].filter(Boolean).join(" · ");
}
const htmlEsc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function tg(env, method, payload) {
  if (!env.TG_TOKEN || !env.TG_CHAT) return null;
  const r = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  return r.json().catch(() => null);
}

// ---------- приём ----------
async function postProgress(b, env, cors) {
  if (!okId(b.dev, 64) || !okId(b.tpl, 64)) return json({ error: "id" }, 400, cors);
  const total = int(b.total, 1, 100), done = int(b.done, 0, total);
  await env.DB.prepare(
    "INSERT INTO progress (tpl,dev,done,total,updated) VALUES (?,?,?,?,?) ON CONFLICT(tpl,dev) DO UPDATE SET done=MAX(done,excluded.done), total=excluded.total, updated=excluded.updated"
  ).bind(b.tpl, b.dev, done, total, now()).run();
  return json({ ok: true }, 200, cors);
}

async function postReview(b, env, cors) {
  if (!okId(b.dev, 64) || !okId(b.tpl, 64)) return json({ error: "id" }, 400, cors);
  const tplName = str(b.tplName, 80) || b.tpl;
  const total = int(b.total, 0, 100), done = int(b.done, 0, total || 100);
  const lvl = int(b.lvl, 0, 3), place = PLACES[b.place] ? b.place : "";
  const improve = str(b.improve, 300);
  const out = { ok: true };

  if (b.stars != null) {
    const stars = int(b.stars, 1, 5);
    const likes = Array.isArray(b.likes) ? b.likes.filter((x) => LIKES.includes(x)).slice(0, LIKES.length) : [];
    const text = str(b.text, 1000);
    const name = b.show ? str(b.name, 40) : "";
    const eff = Number.isFinite(+b.eff) && +b.eff > 0 ? Math.min(10, Math.max(1, Math.round(+b.eff * 10) / 10)) : null;
    const status = text ? "pend" : "pub"; // текст публикуется после модерации в Telegram
    const t = now();
    await env.DB.prepare(
      `INSERT INTO reviews (tpl,tpl_name,dev,stars,likes,text,name,lvl,place,done,total,eff,status,created,updated)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(tpl,dev) DO UPDATE SET tpl_name=excluded.tpl_name, stars=excluded.stars, likes=excluded.likes, text=excluded.text, name=excluded.name,
       lvl=excluded.lvl, place=excluded.place, done=excluded.done, total=excluded.total, eff=excluded.eff, status=excluded.status, updated=excluded.updated`
    ).bind(b.tpl, tplName, b.dev, stars, JSON.stringify(likes), text, name, lvl, place, done, total, eff, status, t, t).run();
    const row = await env.DB.prepare("SELECT id FROM reviews WHERE tpl=? AND dev=?").bind(b.tpl, b.dev).first();
    out.status = status;
    if (text && row) {
      const msg =
        `⭐ <b>Отзыв ждёт проверки</b>\n${htmlEsc(tplName)} · ${"★".repeat(stars)}${"☆".repeat(5 - stars)}\n` +
        (likes.length ? `Понравилось: ${htmlEsc(likes.join(", "))}\n` : "") +
        `\n«${htmlEsc(text)}»\n\n` +
        `${htmlEsc(name || "Без имени")} · ${htmlEsc(ctxLine(lvl, place, done, total))}\n` +
        `<i>Ответьте на это сообщение, чтобы ответ автора появился под отзывом.</i>`;
      const r = await tg(env, "sendMessage", {
        chat_id: env.TG_CHAT, text: msg, parse_mode: "HTML",
        reply_markup: { inline_keyboard: [[{ text: "Опубликовать", callback_data: `pub:${row.id}` }, { text: "Скрыть", callback_data: `hid:${row.id}` }]] },
      });
      if (r && r.ok) await env.DB.prepare("UPDATE reviews SET tg_msg=? WHERE id=?").bind(r.result.message_id, row.id).run();
    }
  }

  if (improve) {
    const flag = PAIN.test(improve) ? 1 : 0;
    await env.DB.prepare("INSERT INTO ideas (tpl,tpl_name,dev,text,stars,done,total,lvl,place,flag,created) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .bind(b.tpl, tplName, b.dev, improve, b.stars != null ? int(b.stars, 1, 5) : null, done, total, lvl, place, flag, now()).run();
    await tg(env, "sendMessage", {
      chat_id: env.TG_CHAT, parse_mode: "HTML",
      text: (flag ? "⚠️ <b>Пожелание: упоминание боли или травмы</b>\n" : "💡 <b>Пожелание</b>\n") +
        `${htmlEsc(tplName)}${b.stars != null ? " · " + "★".repeat(int(b.stars, 1, 5)) : ""}\n\n«${htmlEsc(improve)}»\n\n${htmlEsc(ctxLine(lvl, place, done, total))}`,
    });
    out.idea = true;
  }
  if (b.stars == null && !improve) return json({ error: "empty" }, 400, cors);
  return json(out, 200, cors);
}

// ---------- выдача ----------
async function getReviews(url, env, cors) {
  const tpl = url.searchParams.get("tpl");
  if (!okId(tpl, 64)) return json({ error: "id" }, 400, cors);
  const agg = await env.DB.prepare("SELECT COUNT(*) n, AVG(stars) avg, AVG(eff) diff FROM reviews WHERE tpl=? AND status!='hid'").bind(tpl).first();
  const pr = await env.DB.prepare("SELECT COUNT(*) started, SUM(CASE WHEN done >= total*? THEN 1 ELSE 0 END) fin FROM progress WHERE tpl=? AND done>=1").bind(FIN, tpl).first();
  const rows = await env.DB.prepare(
    "SELECT name,stars,likes,text,lvl,place,done,total,reply,updated FROM reviews WHERE tpl=? AND status='pub' AND text!='' ORDER BY updated DESC LIMIT 100"
  ).bind(tpl).all();
  const started = pr ? pr.started || 0 : 0;
  return json({
    n: agg.n || 0,
    avg: agg.n ? Math.round(agg.avg * 10) / 10 : null,
    diff: agg.diff != null ? Math.round(agg.diff * 10) / 10 : null,
    fin: started >= MIN_FIN_BASE ? Math.round(((pr.fin || 0) / started) * 100) : null,
    items: (rows.results || []).map((r) => ({ name: r.name, stars: r.stars, likes: JSON.parse(r.likes || "[]"), text: r.text, lvl: r.lvl, place: r.place, done: r.done, total: r.total, reply: r.reply, at: r.updated })),
  }, 200, { ...(cors || {}), "cache-control": "public, max-age=60" });
}

// ---------- Telegram ----------
async function tgWebhook(req, env) {
  if (!env.TG_SECRET || req.headers.get("x-telegram-bot-api-secret-token") !== env.TG_SECRET) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  const chatOk = (id) => String(id) === String(env.TG_CHAT);
  if (u.callback_query) {
    const q = u.callback_query, m = /^(pub|hid):(\d+)$/.exec(q.data || "");
    if (m && q.message && chatOk(q.message.chat.id)) {
      await env.DB.prepare("UPDATE reviews SET status=? WHERE id=?").bind(m[1], +m[2]).run();
      await tg(env, "answerCallbackQuery", { callback_query_id: q.id, text: m[1] === "pub" ? "Опубликовано" : "Скрыто" });
      await tg(env, "editMessageReplyMarkup", {
        chat_id: q.message.chat.id, message_id: q.message.message_id,
        reply_markup: { inline_keyboard: [[{ text: m[1] === "pub" ? "✓ Опубликовано · скрыть" : "Скрыто · опубликовать", callback_data: `${m[1] === "pub" ? "hid" : "pub"}:${m[2]}` }]] },
      });
    }
  } else if (u.message && chatOk(u.message.chat.id) && u.message.reply_to_message && u.message.text) {
    const r = await env.DB.prepare("SELECT id FROM reviews WHERE tg_msg=?").bind(u.message.reply_to_message.message_id).first();
    if (r) {
      const reply = str(u.message.text, 600);
      await env.DB.prepare("UPDATE reviews SET reply=?, status='pub' WHERE id=?").bind(reply, r.id).run();
      await tg(env, "sendMessage", { chat_id: env.TG_CHAT, reply_to_message_id: u.message.message_id, text: "Ответ сохранён, отзыв опубликован." });
    }
  }
  return new Response("ok");
}
