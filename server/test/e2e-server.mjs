// Локальный сервер для сквозной проверки пакета A: PostgreSQL в памяти + имитация Telegram.
// GET  /__tg/sent            что бот «отправил»
// POST /__tg/update          передать боту обновление (как webhook)
// POST /__tick {at}          прогнать рассылки на момент at (ISO)
// POST /__initdata {user}    подписанные данные мини-приложения для этого Telegram-пользователя
import http from 'node:http';
import crypto from 'node:crypto';
import { createApp } from '../src/app.js';
import { memDb } from '../src/db.js';

const TOKEN = '123456:E2E-token', SECRET = 'E2E'.padEnd(24, 'x'), PORT = +(process.env.PORT || 8787);
const db = await memDb(); const sent = []; let mid = 1000;
const api = async (m, pl) => { sent.push({ m, pl, t: Date.now() }); return m === 'sendMessage' ? { message_id: ++mid } : true; };
const app = createApp({ db, secret: 'e2e-secret-'.padEnd(40, 'x'), log: (...a) => console.error(...a),
  login: { tg: { botName: 'Appforma_bot', secret: SECRET, api, token: TOKEN, webapp: process.env.WEBAPP || 'http://127.0.0.1:8765/', staff: '-100777' } } });
function initData(user) {
  const q = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), query_id: 'AAE', user: JSON.stringify(user) });
  const dcs = [...q.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => k + '=' + v).join('\n');
  q.set('hash', crypto.createHmac('sha256', crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(dcs).digest('hex'));
  return q.toString();
}
const server = http.createServer(async (req, res) => {
  const j = (o) => { res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' }); res.end(JSON.stringify(o)); };
  if (req.url.startsWith('/__')) {
    let b = ''; for await (const c of req) b += c; const body = b ? JSON.parse(b) : {};
    if (req.url === '/__tg/sent') return j(sent);
    if (req.url === '/__tg/update') { const r = await fetch('http://127.0.0.1:' + PORT + '/v1/tg/hook/' + SECRET, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return j(await r.json()); }
    if (req.url === '/__tick') return j(await app.tick(new Date(body.at)));
    if (req.url === '/__initdata') return j({ initData: initData(body.user) });
    if (req.url === '/__sql') return j((await db.query(body.q, body.p || [])).rows);
    return j({});
  }
  return app.handler(req, res);
});
app.attachWs(server);
server.listen(PORT, () => console.log('e2e-сервер :' + PORT));
