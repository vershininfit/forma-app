// Локальный сервис отзывов для проверки приложения: node test/mock.mjs <tplId для тестовых отзывов>
import { Miniflare } from "miniflare";
import { readFileSync } from "node:fs";
const tpl = process.argv[2] || "";
const mf = new Miniflare({ modules: true, port: 8787, scriptPath: "src/index.js", d1Databases: ["DB"],
  bindings: { TG_TOKEN: "t", TG_SECRET: "s", TG_CHAT: "-100", ORIGINS: "http://127.0.0.1:8765" },
  outboundService: async (req) => { const b = await req.json(); console.log("TG " + JSON.stringify(b)); return new Response(JSON.stringify({ ok: true, result: { message_id: Math.floor(Math.random() * 1e6) } }), { headers: { "content-type": "application/json" } }); } });
await mf.ready;
const db = await mf.getD1Database("DB");
for (const q of readFileSync("schema.sql", "utf8").split(";").map((s) => s.replace(/--.*$/gm, "").trim()).filter(Boolean)) await db.exec(q.replace(/\s+/g, " "));
if (tpl) {
  const t = Math.floor(Date.now() / 1000);
  const R = [["Анна", 5, 1, "home", 8, 8, "Впервые дошла до конца программы. Тренировки короткие, к третьей неделе приседаю с гантелей 8 кг.", "Спасибо, Анна! Дальше советую «Всё тело в тонус»."], ["Мария", 4, 2, "gym", 6, 8, "Ягодицы чувствую с первого подхода. Двух тренировок в неделю мне мало, добавляла свою.", ""], ["", 5, 1, "gym", 8, 8, "Понятно, что делать в зале, больше не стою у тренажёров с телефоном.", ""], ["Елена", 5, 2, "home", 4, 8, "Удобно, что всё расписано по времени.", ""], ["Ольга", 4, 1, "home", 3, 8, "", ""], ["Ира", 5, 3, "gym", 8, 8, "", ""]];
  for (const [i, r] of R.entries()) await db.prepare("INSERT INTO reviews (tpl,tpl_name,dev,stars,likes,text,name,lvl,place,done,total,eff,status,reply,created,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pub',?,?,?)").bind(tpl, "x", "seed" + i + "aaaaaaaa", r[1], "[]", r[6], r[0], r[2], r[3], r[4], r[5], 6 + (i % 3), r[7], t - i * 100, t - i * 100).run();
  for (let i = 0; i < 12; i++) await db.prepare("INSERT OR REPLACE INTO progress VALUES (?,?,?,?,?)").bind(tpl, "pg" + i + "xxxxxxxx", i < 8 ? 8 : 2, 8, t).run();
}
console.log("ready");
