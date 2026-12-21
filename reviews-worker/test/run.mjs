// Тесты сервиса отзывов: node test/run.mjs (Miniflare, D1 в памяти, Telegram подменён)
import { Miniflare } from "miniflare";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const sent = [];
const mf = new Miniflare({
  modules: true,
  scriptPath: new URL("../src/index.js", import.meta.url).pathname,
  d1Databases: ["DB"],
  bindings: { TG_TOKEN: "t", TG_SECRET: "s3cret", TG_CHAT: "-100", ORIGINS: "https://appforma.pro,https://vershininfit.github.io" },
  outboundService: async (req) => {
    const body = await req.json();
    sent.push({ url: req.url, body });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 500 + sent.length } }), { headers: { "content-type": "application/json" } });
  },
});
const db = await mf.getD1Database("DB");
for (const q of readFileSync(new URL("../schema.sql", import.meta.url), "utf8").split(";").map((s) => s.replace(/--.*$/gm, "").trim()).filter(Boolean)) await db.exec(q.replace(/\s+/g, " "));

const O = { origin: "https://appforma.pro", "content-type": "application/json" };
const post = (p, b, h = O) => mf.dispatchFetch("https://x" + p, { method: "POST", headers: h, body: JSON.stringify(b) });
const get = async (tpl) => (await mf.dispatchFetch("https://x/v1/reviews?tpl=" + tpl, { headers: { origin: "https://appforma.pro" } })).json();
let ok = 0; const t = async (n, f) => { await f(); ok++; console.log("PASS", n); };

await t("чужой сайт не может отправить", async () => {
  const r = await post("/v1/reviews", { dev: "devAAAA1", tpl: "p1", stars: 5 }, { origin: "https://evil.com", "content-type": "application/json" });
  assert.equal(r.status, 403);
});
await t("оценка без текста публикуется сразу и не идёт в Telegram", async () => {
  const r = await post("/v1/reviews", { dev: "devAAAA1", tpl: "p1", tplName: "Ягодицы, руки, спина", stars: 5, likes: ["Чувствую мышцы", "мусор"], eff: 6.4, done: 4, total: 8 });
  assert.equal(r.status, 200); assert.equal((await r.json()).status, "pub");
  assert.equal(sent.length, 0);
  const g = await get("p1"); assert.equal(g.n, 1); assert.equal(g.avg, 5); assert.equal(g.diff, 6.4); assert.equal(g.items.length, 0);
  assert.equal(r.headers.get("access-control-allow-origin"), "https://appforma.pro");
});
await t("отзыв с текстом ждёт проверки, приходит в Telegram с кнопками", async () => {
  const r = await post("/v1/reviews", { dev: "devBBBB2", tpl: "p1", tplName: "Ягодицы, руки, спина", stars: 4, text: "Тренировки короткие <b>", show: true, name: "Анна", lvl: 1, place: "home", done: 4, total: 8, eff: 7 });
  assert.equal((await r.json()).status, "pend");
  const m = sent.at(-1).body; assert.match(m.text, /Отзыв ждёт проверки/); assert.match(m.text, /&lt;b&gt;/); assert.equal(m.reply_markup.inline_keyboard[0][0].callback_data.startsWith("pub:"), true);
  const g = await get("p1"); assert.equal(g.n, 2); assert.equal(g.avg, 4.5); assert.equal(g.items.length, 0);
});
await t("кнопка «Опубликовать» в Telegram выводит отзыв в карточку", async () => {
  const cb = sent.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
  const bad = await mf.dispatchFetch("https://x/tg/webhook", { method: "POST", body: "{}", headers: { "x-telegram-bot-api-secret-token": "no" } });
  assert.equal(bad.status, 403);
  await mf.dispatchFetch("https://x/tg/webhook", { method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cret" }, body: JSON.stringify({ callback_query: { id: "q", data: cb, message: { chat: { id: -100 }, message_id: 501 } } }) });
  const g = await get("p1"); assert.equal(g.items.length, 1); assert.equal(g.items[0].name, "Анна"); assert.equal(g.items[0].text, "Тренировки короткие <b>");
});
await t("ответ на сообщение в Telegram становится ответом автора", async () => {
  await mf.dispatchFetch("https://x/tg/webhook", { method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cret" }, body: JSON.stringify({ message: { chat: { id: -100 }, message_id: 900, text: "Спасибо, Анна!", reply_to_message: { message_id: 501 } } }) });
  const g = await get("p1"); assert.equal(g.items[0].reply, "Спасибо, Анна!");
});
await t("чужой чат не может публиковать", async () => {
  await post("/v1/reviews", { dev: "devCCCC3", tpl: "p1", stars: 2, text: "Плохо" });
  const cb = sent.at(-1).body.reply_markup.inline_keyboard[0][0].callback_data;
  await mf.dispatchFetch("https://x/tg/webhook", { method: "POST", headers: { "x-telegram-bot-api-secret-token": "s3cret" }, body: JSON.stringify({ callback_query: { id: "q", data: cb, message: { chat: { id: 777 }, message_id: 1 } } }) });
  assert.equal((await get("p1")).items.length, 1);
});
await t("повторный отзыв с того же телефона обновляет, а не дублирует", async () => {
  await post("/v1/reviews", { dev: "devAAAA1", tpl: "p1", stars: 3 });
  const g = await get("p1"); assert.equal(g.n, 3); assert.equal(g.avg, 3); // 3 + 4 + 2
});
await t("пожелание уходит только в Telegram, с пометкой боли", async () => {
  const k = sent.length;
  await post("/v1/reviews", { dev: "devDDDD4", tpl: "p1", tplName: "Ягодицы, руки, спина", stars: 5, improve: "После выпадов болит колено", done: 4, total: 8 });
  const m = sent.at(-1).body.text; assert.equal(sent.length, k + 1); assert.match(m, /упоминание боли/); assert.match(m, /болит колено/);
  const g = await get("p1"); assert.equal(g.items.some((i) => /колено/.test(i.text)), false);
  await post("/v1/reviews", { dev: "devEEEE5", tpl: "p1", improve: "Добавьте вариант без резинки" });
  assert.match(sent.at(-1).body.text, /💡 <b>Пожелание/);
});
await t("пустой запрос отклоняется", async () => {
  assert.equal((await post("/v1/reviews", { dev: "devEEEE5", tpl: "p1" })).status, 400);
  assert.equal((await post("/v1/reviews", { dev: "x y", tpl: "p1", stars: 5 })).status, 400);
});
await t("% дошли до конца: с 10 начавших, «дошёл» = 6 из 8", async () => {
  for (let i = 0; i < 9; i++) await post("/v1/progress", { dev: "prog000" + i, tpl: "p2", done: i < 6 ? 8 : 2, total: 8 });
  assert.equal((await get("p2")).fin, null);
  await post("/v1/progress", { dev: "prog0010", tpl: "p2", done: 6, total: 8 });
  await post("/v1/progress", { dev: "prog0010", tpl: "p2", done: 3, total: 8 }); // откат не уменьшает
  assert.equal((await get("p2")).fin, 70);
});
await t("лимит запросов с одного адреса", async () => {
  let last = 200;
  for (let i = 0; i < 35; i++) last = (await post("/v1/progress", { dev: "rate0001", tpl: "p3", done: 1, total: 8 }, { ...O, "cf-connecting-ip": "1.2.3.4" })).status;
  assert.equal(last, 429);
});
console.log(`\n${ok} проверок пройдено`);
await mf.dispose();
