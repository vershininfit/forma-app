// Видео Forma: загрузка тренером, обработка ffmpeg, отдача по временным ссылкам.
//   ex     — техника упражнения: один вертикальный ролик по кругу (v.mp4), маленькая копия для таблицы (t.mp4), кадр (p.jpg)
//   lesson — урок курса: зашифрованные кусочки HLS в 1080/720/480, ключ выдаётся только по действующей ссылке
//   trailer — трейлер программы: обычный mp4 со звуком, виден всем
// Папки: tehnika/<упражнение>/<id>, programmy/<программа>/uroki/<id>, programmy/<программа>/treyler/<id>. Исходник после обработки удаляется.
// Урок открывается владельцу, тому, у кого есть доступ к программе (grants), и всем, если урок бесплатный, а курс в продаже.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { signToken, readToken } from './auth.js';
import { eqList, eqOwn } from './studio.js';
import { readCookie } from './owner.js';

const GB = 1024 ** 3, MAX_FILE = 12 * GB, MAX_CHUNK = 16 * 1024 * 1024, KEEP_FREE = 3 * GB;
const FILE = /^(v\.mp4|t\.mp4|p\.jpg|master\.m3u8|key|(1080|720|480)\/(index\.m3u8|s\d{4}\.ts))$/;
const TYPE = { mp4: 'video/mp4', jpg: 'image/jpeg', m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t' };
const RATE = { 1080: '5000k', 720: '2800k', 480: '1200k' };
const DAY_LESSONS = 25;

export function installVideo({ db, route, auth, bad, HttpError, lim, ip, secret, video, log, own, audit = async () => {} }) {
  const dir = video && video.dir, on = !!dir, ff = (video && video.ffmpeg) || 'ffmpeg', fp = (video && video.ffprobe) || 'ffprobe';
  const upSecret = secret + ':video-up', fileSecret = secret + ':video-file';   // отдельные подписи: ссылкой на ролик или кодом загрузки нельзя войти в аккаунт
  const nowS = () => Math.floor(Date.now() / 1000);
  const text = (x, n) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim().slice(0, n);
  const need = () => { if (!on) throw new HttpError(503, 'video_off'); };

  // владелец: код с пометкой owner (owner) и открытое по Face ID устройство (own.isOpen, см. owner.js). Обычный тренер к видео не допускается.
  const owner = own.isOwner;
  // владелец из приложения или Mac, подключённый кодом (умеет только работать с видео)
  async function coach(req, opt) {
    need(); const h = req.headers.authorization || '', p = readToken(upSecret, h.startsWith('Bearer ') ? h.slice(7) : '');
    if (p) { const u = (await db.query("SELECT id, role FROM users WHERE id=$1 AND role='coach' AND deleted_at IS NULL", [p.sub])).rows[0]; if (u && await owner(u.id)) { await own.ask(req, u, opt); return u; } throw new HttpError(401, 'unauthorized'); }
    const u = await auth(req); await own.ask(req, u, opt); return u;
  }
  const upFile = (id) => path.join(dir, 'up', id), home = (rel) => path.join(dir, rel);
  const relOf = (v) => (v.kind === 'ex' ? 'tehnika/' + v.ex_id : 'programmy/' + v.prod + (v.kind === 'trailer' ? '/treyler' : '/uroki')) + '/' + v.id;
  const sizeOf = async (f) => { try { return (await fsp.stat(f)).size; } catch { return 0; } };
  const free = async () => { try { const s = await fsp.statfs(dir); return s.bavail * s.bsize; } catch { return Infinity; } };

  // ---------- ссылки ----------
  // o: что именно открывает ссылка. 'p' только картинку, 'm' ролик целиком, 'l' урок (ключ отдаётся лишь тому браузеру, который его открыл)
  const link = (v, exp, o, c) => '/v1/video/f/' + signToken(fileSecret, { sub: relOf(v), exp, o, ...(c ? { c } : {}) }) + '/';
  const SCOPE = { p: /^p\.jpg$/, m: /^(v\.mp4|t\.mp4|p\.jpg)$/, l: /^(master\.m3u8|key|(1080|720|480)\/(index\.m3u8|s\d{4}\.ts))$/ };
  const mark = (x) => crypto.createHmac('sha256', fileSecret).update(x).digest('base64url').slice(0, 24);
  const dayExp = () => (Math.floor(nowS() / 43200) + 2) * 43200;     // одинаковая в течение 12 часов: телефон не качает ролик заново
  const exView = (r) => { const b = link(r, dayExp(), 'm'); return { src: b + 'v.mp4', thumb: b + 't.mp4', poster: b + 'p.jpg' }; };

  const poster = (r) => link(r, dayExp(), 'p') + 'p.jpg';

  route('GET', /^\/v1\/video$/, async ({ req }) => {
    const u = await auth(req); if (!on) return { ex: {}, courses: [], own: false };
    const mine = u.role === 'coach' && await owner(u.id), boss = mine && await own.isOpen(req, u), ex = {}, cs = new Map();
    const rows = (await db.query("SELECT * FROM videos WHERE status='ready' AND kind='ex' AND ($1 OR pub) ORDER BY created_at", [boss])).rows;
    const les = (await db.query("SELECT v.*, p.data->>'name' AS course FROM videos v JOIN products p ON p.id=v.prod WHERE v.status='ready' AND v.kind='lesson' AND p.type='course' AND ($1 OR EXISTS (SELECT 1 FROM grants g WHERE g.user_id=$2 AND g.product_id IN (p.id, CASE WHEN p.st='sale' THEN '*' ELSE p.id END) AND (g.until IS NULL OR g.until>now()))) ORDER BY p.sort, p.created_at DESC, v.sort, v.created_at", [boss, u.id])).rows;
    for (const r of rows) ex[r.ex_id] = exView(r);
    for (const r of les) {
      if (!cs.has(r.prod)) cs.set(r.prod, { id: r.prod, name: r.course, lessons: [] });
      cs.get(r.prod).lessons.push({ id: r.id, name: r.title, desc: r.descr, sec: Math.round(r.dur), eqs: r.eqs, eqx: r.eqx, poster: poster(r) });
    }
    return { ex, courses: [...cs.values()], own: mine };
  });
  // урок открывается свежей ссылкой: действует 4 часа
  route('GET', /^\/v1\/video\/open\/([0-9a-f-]{36})$/, async ({ req, m }) => {
    const u = await auth(req); need();
    const r = (await db.query("SELECT * FROM videos WHERE id=$1 AND kind='lesson' AND status='ready'", [m[1]])).rows[0];
    if (!r) throw new HttpError(404, 'not_found');
    const boss = await own.isOpen(req, u), can = boss || (await db.query("SELECT 1 FROM products p WHERE p.id=$1 AND ((p.st='sale' AND $3) OR EXISTS (SELECT 1 FROM grants g WHERE g.user_id=$2 AND g.product_id IN (p.id, CASE WHEN p.st='sale' THEN '*' ELSE p.id END) AND (g.until IS NULL OR g.until>now())))", [r.prod, u.id, r.free])).rows.length;
    if (!can) throw new HttpError(403, 'no_pass');
    if (!boss) bulk(u.id, r.id);
    let fv = readCookie(req, 'fv'); if (!/^[\w-]{32}$/.test(fv)) fv = crypto.randomBytes(24).toString('base64url');
    return { base: link(r, nowS() + 4 * 3600, 'l', mark(fv)), q: r.q, __cookie: 'fv=' + fv + '; Path=/v1/video; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict' };
  });

  // выкачивание курса подряд: человек столько уроков за сутки не открывает
  const seen = new Map();
  function bulk(uid, id) {
    const now = Date.now(), m = seen.get(uid) || new Map(); for (const [k, t] of m) if (now - t > 864e5) m.delete(k);
    if (!m.has(id) && m.size >= DAY_LESSONS || !lim.hit('vopen:' + uid, 60, 3600e3)) { if (lim.hit('vbulk:' + uid, 1, 864e5)) { audit(uid, 'video.bulk', null, { n: m.size }); own.tell('Похоже на скачивание курса', 'Один человек открыл слишком много уроков за день. Мы притормозили его.'); } throw new HttpError(429, 'too_many_lessons', { retryAfterSec: 3600 }); }
    m.set(id, now); seen.set(uid, m); if (seen.size > 5000) for (const [k, v] of seen) if (![...v.values()].some((t) => now - t < 864e5)) seen.delete(k);
  }

  // ---------- отдача файлов (iPhone просит видео частями: Range обязателен) ----------
  route('GET', /^\/v1\/video\/f\/([\w-]+\.[\w-]+)\/(.+)$/, async ({ req, res, m, cors }) => {
    need(); const p = readToken(fileSecret, m[1]); if (!p) throw new HttpError(403, 'link_expired');
    if (!FILE.test(m[2]) || !SCOPE[p.o] || !SCOPE[p.o].test(m[2])) throw new HttpError(404, 'not_found');
    if (m[2] === 'key') { const c = readCookie(req, 'fv'); if (!c || !p.c || mark(c) !== p.c) throw new HttpError(403, 'not_your_link'); }   // пересланная ссылка даёт только зашифрованные куски
    const f = path.join(home(p.sub), m[2]); let st; try { st = await fsp.stat(f); } catch { throw new HttpError(404, 'not_found'); }
    const ext = m[2].split('.').pop(), h = { 'content-type': TYPE[ext] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': m[2] === 'key' ? 'no-store' : 'private, max-age=43200', ...cors };
    let a = 0, b = st.size - 1, code = 200; const g = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (g && (g[1] || g[2])) {
      if (g[1]) { a = +g[1]; if (g[2]) b = Math.min(b, +g[2]); } else a = Math.max(0, st.size - +g[2]);
      if (a > b) { res.writeHead(416, { ...h, 'content-range': 'bytes */' + st.size }); res.end(); return { __sent: true }; }
      code = 206; h['content-range'] = `bytes ${a}-${b}/${st.size}`;
    }
    h['content-length'] = String(b - a + 1); res.writeHead(code, h);
    await pipeline(fs.createReadStream(f, { start: a, end: b }), res).catch(() => {});
    return { __sent: true };
  });

  // ---------- загрузка частями: после обрыва продолжается с того же места ----------
  route('POST', /^\/v1\/video\/up$/, async ({ req, body }) => {
    const u = await coach(req), name = text(body.name, 200), size = Number(body.size);
    if (!name || !Number.isInteger(size) || size < 1 || size > MAX_FILE) throw bad('bad_file');
    const old = (await db.query("SELECT id FROM videos WHERE coach_id=$1 AND status='up' AND fname=$2 AND bytes=$3 ORDER BY created_at DESC LIMIT 1", [u.id, name, size])).rows[0];
    if (old) return { id: old.id, off: await sizeOf(upFile(old.id)), chunk: 4 * 1024 * 1024 };
    if (await free() < size * 2 + KEEP_FREE) throw new HttpError(507, 'disk_full');
    const id = crypto.randomUUID(); await fsp.mkdir(path.join(dir, 'up'), { recursive: true });
    await db.query("INSERT INTO videos(id,coach_id,kind,status,fname,bytes,title) VALUES($1,$2,'ex','up',$3,$4,$5)", [id, u.id, name, size, name.replace(/\.[^.]+$/, '')]);
    return { id, off: 0, chunk: 4 * 1024 * 1024 };
  });
  const busy = new Set();
  route('PUT', /^\/v1\/video\/up\/([0-9a-f-]{36})$/, async ({ req, url, m }) => {
    const u = await coach(req), id = m[1], off = Number(url.searchParams.get('off'));
    const v = (await db.query("SELECT bytes FROM videos WHERE id=$1 AND coach_id=$2 AND status='up'", [id, u.id])).rows[0]; if (!v) throw new HttpError(404, 'not_found');
    if (busy.has(id)) throw new HttpError(409, 'busy');
    busy.add(id);
    try {
      const have = await sizeOf(upFile(id)); if (off !== have) throw new HttpError(409, 'bad_offset', { off: have });
      let n = 0; const room = Number(v.bytes) - have;
      const guard = new Transform({ transform(c, _e, cb) { n += c.length; if (n > MAX_CHUNK || n > room) cb(new HttpError(413, 'chunk_too_large')); else cb(null, c); } });
      try { await pipeline(req, guard, fs.createWriteStream(upFile(id), { flags: 'a' })); }
      catch (e) { if (e instanceof HttpError) { await fsp.truncate(upFile(id), have).catch(() => {}); throw e; } throw new HttpError(400, 'upload_broken'); }
      return { off: have + n };
    } finally { busy.delete(id); }
  }, { raw: true });
  route('POST', /^\/v1\/video\/up\/([0-9a-f-]{36})\/done$/, async ({ req, m, body }) => {
    const u = await coach(req), id = m[1];
    const v = (await db.query("SELECT bytes FROM videos WHERE id=$1 AND coach_id=$2 AND status='up'", [id, u.id])).rows[0]; if (!v) throw new HttpError(404, 'not_found');
    const have = await sizeOf(upFile(id)); if (have !== Number(v.bytes)) throw new HttpError(409, 'not_complete', { off: have });
    const f = fields(body, true);
    if (f.kind !== 'ex' && f.prod && !(await db.query('SELECT 1 FROM products WHERE id=$1', [f.prod])).rows.length) throw new HttpError(404, 'no_product');
    if (f.kind === 'lesson' && !f.prod) f.prod = await courseByName(u.id, f.course);
    if (!f.sort && f.kind === 'lesson') f.sort = 1 + Number((await db.query("SELECT coalesce(max(sort),0) AS n FROM videos WHERE prod=$1 AND kind='lesson'", [f.prod])).rows[0].n);
    const pub = f.kind === 'ex' && body.pub === true;
    if (pub) await db.query("UPDATE videos SET pub=false WHERE kind='ex' AND ex_id=$1 AND id<>$2 AND status<>'ready'", [f.ex_id, id]);
    await db.query("UPDATE videos SET kind=$2, ex_id=$3, prod=$4, title=$5, descr=$6, sort=$7, pub=$8, status='wait' WHERE id=$1", [id, f.kind, f.ex_id, f.prod, f.title, f.descr, f.sort, pub]);
    kick(); return { ok: true, id };
  });
  function fields(b, strict) {
    const kind = ['lesson', 'trailer'].includes(b.kind) ? b.kind : 'ex', ex_id = kind === 'ex' ? text(b.exId, 40) : '', prod = kind !== 'ex' ? text(b.prod, 40) : '', course = kind === 'lesson' ? text(b.course, 80) : '', title = text(b.title, 80);
    if (strict && ((kind === 'ex' && !/^[\w-]{1,40}$/.test(ex_id)) || (prod && !/^[\w-]{1,40}$/.test(prod)) || (kind === 'lesson' && !course && !prod) || (kind === 'trailer' && !prod))) throw bad('bad_fields');
    return { kind, ex_id, prod, course, title, descr: text(b.desc, 120), sort: Number.isInteger(b.sort) ? Math.max(0, Math.min(9999, b.sort)) : 0 };
  }
  // страница быстрой загрузки знает только название курса: находим его в студии или создаём черновик
  async function courseByName(uid, name) {
    const p = (await db.query("SELECT id FROM products WHERE type='course' AND lower(data->>'name')=lower($1) ORDER BY created_at LIMIT 1", [name])).rows[0]; if (p) return p.id;
    const id = 'p' + crypto.randomBytes(7).toString('hex'), d = { name, pitch: '', long: '', gets: [], fit: [], nofit: [], need: [], price: 0, buy: '', mins: 30, lvl: 1, where: 'both', eqs: [], eqx: [], perWeek: 3, mus: [], goal: 'start', cover: '', gal: [], faq: [], weeks: [], free: false };
    await db.query("INSERT INTO products(id,owner_id,type,data) VALUES($1,$2,'course',$3::jsonb)", [id, uid, JSON.stringify(d)]); return id;
  }

  // ---------- список и правки тренера ----------
  route('GET', /^\/v1\/coach\/video$/, async ({ req }) => {
    await coach(req);
    const rows = (await db.query("SELECT v.*, coalesce(p.data->>'name','') AS course FROM videos v LEFT JOIN products p ON p.id=v.prod ORDER BY v.kind, v.prod, v.sort, v.created_at DESC")).rows;
    return { free: Math.max(0, (await free()) - KEEP_FREE), list: rows.map((r) => ({ id: r.id, kind: r.kind, exId: r.ex_id, course: r.course, prod: r.prod, free: r.free, title: r.title, desc: r.descr, sort: r.sort, status: r.status, pub: r.pub, sec: Math.round(r.dur), err: r.err, file: r.fname, pct: r.status === 'work' && cur && cur.id === r.id ? cur.pct : 0, poster: r.status === 'ready' ? poster(r) : '' })) };
  });
  route('PUT', /^\/v1\/coach\/video\/([0-9a-f-]{36})$/, async ({ req, m, body }) => {
    await coach(req); const v = (await db.query('SELECT * FROM videos WHERE id=$1', [m[1]])).rows[0]; if (!v) throw new HttpError(404, 'not_found');
    const f = fields({ kind: v.kind, exId: v.ex_id, prod: v.prod, title: body.title ?? v.title, desc: body.desc ?? v.descr, sort: body.sort ?? v.sort }, true);
    const free = v.kind === 'lesson' && typeof body.free === 'boolean' ? body.free : v.free;
    const eqs = Array.isArray(body.eqs) ? eqList(body.eqs) : v.eqs, eqx = Array.isArray(body.eqx) ? eqOwn(body.eqx) : v.eqx;
    const pub = v.kind === 'ex' && typeof body.pub === 'boolean' ? body.pub : v.pub;
    await db.tx(async (t) => {
      if (v.kind === 'ex' && pub) await t.query("UPDATE videos SET pub=false WHERE kind='ex' AND ex_id=$1 AND id<>$2", [f.ex_id, v.id]);   // клиенты видят один ролик на упражнение
      await t.query('UPDATE videos SET title=$2, descr=$3, sort=$4, pub=$5, free=$6, eqs=$7::jsonb, eqx=$8::jsonb WHERE id=$1', [v.id, f.title, f.descr, f.sort, pub, free, JSON.stringify(eqs), JSON.stringify(eqx)]);
    });
    return { ok: true };
  });
  route('DELETE', /^\/v1\/coach\/video\/([0-9a-f-]{36})$/, async ({ req, m }) => {
    await coach(req); const r = await db.query('DELETE FROM videos WHERE id=$1 RETURNING *', [m[1]]); if (!r.rows.length) throw new HttpError(404, 'not_found');
    await drop(r.rows[0]);
    return { ok: true };
  });

  async function drop(v) {
    if (cur && cur.id === v.id && cur.proc) cur.proc.kill('SIGKILL');
    await fsp.rm(upFile(v.id), { force: true }).catch(() => {}); if (v.kind === 'ex' ? v.ex_id : v.prod) await fsp.rm(home(relOf(v)), { recursive: true, force: true }).catch(() => {});
  }

  // ---------- Mac подключается кодом с телефона: 8 знаков, 10 минут, один раз ----------
  const pairs = new Map(), ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  route('POST', /^\/v1\/coach\/video\/pair$/, async ({ req }) => {
    need(); const u = await auth(req); await own.ask(req, u, { fresh: true });
    if (!lim.hit('vpair:' + u.id, 20, 3600e3)) throw new HttpError(429, 'rate_limited');
    for (const [k, p] of pairs) if (p.exp < Date.now() || p.sub === u.id) pairs.delete(k);
    let code = ''; for (let i = 0; i < 8; i++) code += ABC[crypto.randomInt(ABC.length)];
    pairs.set(code, { sub: u.id, exp: Date.now() + 600e3 }); return { code, ttlSec: 600 };
  });
  route('POST', /^\/v1\/video\/pair$/, async ({ req, body }) => {
    need(); if (!lim.hit('vpairin:' + ip(req), 10, 600e3)) throw new HttpError(429, 'rate_limited', { retryAfterSec: 600 });
    const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), p = pairs.get(code);
    if (!p || p.exp < Date.now()) throw new HttpError(403, 'bad_code');
    pairs.delete(code); const s = await own.session(req, p.sub, { kind: 'mac', days: own.macDays, fresh: false }); audit(p.sub, 'owner.mac', null, { ip: ip(req) });
    return { token: signToken(upSecret, { sub: p.sub, exp: nowS() + own.macDays * 86400 }), __cookie: s.__cookie };
  });

  // ---------- обработка: по одному ролику, с низким приоритетом, чтобы приложение не тормозило ----------
  let cur = null, running = false, stopped = false;
  function run(cmd, args, dur) {
    return new Promise((ok, no) => {
      const p = spawn('nice', ['-n', '15', cmd, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', err = ''; if (cur) cur.proc = p;
      p.stdout.on('data', (d) => { out += d; if (dur && cur) { const g = /out_time_us=(\d+)/g; let x, l; while ((x = g.exec(out))) l = +x[1]; if (l) { cur.pct = Math.min(99, Math.round((cur.base + cur.part * Math.min(1, l / 1e6 / dur)) * 100)); out = out.slice(-200); } } });
      p.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
      p.on('error', no); p.on('close', (c) => c === 0 ? ok(out) : no(new Error(err.trim().split('\n').pop() || 'code ' + c)));
    });
  }
  async function probe(f) {
    const j = JSON.parse(await run(fp, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', f])), v = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    if (!v) throw new Error('в файле нет видео');
    const r = Math.abs(Number(((v.side_data_list || []).find((x) => x.rotation != null) || {}).rotation || 0)) % 180 === 90;
    return { dur: Number(j.format.duration) || 0, w: r ? v.height : v.width, h: r ? v.width : v.height, audio: (j.streams || []).some((s) => s.codec_type === 'audio'), hdr: ['arib-std-b67', 'smpte2084'].includes(v.color_transfer) };
  }
  const SDR = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,';   // iPhone снимает в HDR: без перевода цвета блёклые
  async function encode(i, vf, args, dur) {
    const go = (pre) => run(ff, ['-y', '-v', 'error', '-nostats', '-progress', 'pipe:1', '-i', i.file, '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-vf', pre + vf + ',format=yuv420p', ...args], dur);
    if (!i.hdr) return go(''); try { return await go(SDR); } catch (e) { log('hdr', e.message); return go(''); }
  }
  const X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-threads', '2'], AAC = ['-c:a', 'aac', '-b:a', '128k', '-ac', '2'];
  async function work(v) {
    const file = upFile(v.id), out = home(relOf(v)), i = { file, ...(await probe(file)) };
    await fsp.rm(out, { recursive: true, force: true }); await fsp.mkdir(out, { recursive: true });
    const at = String(Math.min(i.dur / 3, 60)), q = [];
    if (v.kind !== 'lesson') {
      const box = (s) => `scale='if(gt(iw,ih),-2,min(iw,${s}))':'if(gt(iw,ih),min(ih,${s}),-2)'`;      // короткая сторона не больше s
      cur.base = 0; cur.part = .85;
      await encode(i, box(1080), [...X264, '-crf', '22', '-maxrate', '6000k', '-bufsize', '12000k', '-r', '30', ...AAC, '-movflags', '+faststart', path.join(out, 'v.mp4')], i.dur);
      cur.base = .85; cur.part = .1;
      await run(ff, ['-y', '-v', 'error', '-i', path.join(out, 'v.mp4'), '-t', '8', '-an', '-vf', box(240), ...X264, '-crf', '28', '-r', '24', '-movflags', '+faststart', path.join(out, 't.mp4')]);
      await run(ff, ['-y', '-v', 'error', '-ss', at, '-i', path.join(out, 'v.mp4'), '-frames:v', '1', '-vf', box(540), '-q:v', '4', path.join(out, 'p.jpg')]);
    } else {
      const short = Math.min(i.w, i.h), hs = [1080, 720, 480].filter((h) => h <= short + 8); if (!hs.length) hs.push(480);
      const key = path.join(out, 'key'), info = path.join(dir, 'up', v.id + '.key'); await fsp.writeFile(key, crypto.randomBytes(16)); await fsp.writeFile(info, '../key\n' + key + '\n');
      let master = '#EXTM3U\n#EXT-X-VERSION:3\n';
      try {
        for (let n = 0; n < hs.length; n++) {
          const h = hs[n], d = path.join(out, String(h)); await fsp.mkdir(d); cur.base = n / hs.length; cur.part = 1 / hs.length;
          await encode(i, `scale=-2:'min(ih,${h})'`, [...X264, '-crf', '22', '-maxrate', RATE[h], '-bufsize', String(parseInt(RATE[h], 10) * 2) + 'k', '-r', '30', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', ...AAC,
            '-f', 'hls', '-hls_time', '6', '-hls_playlist_type', 'vod', '-hls_key_info_file', info, '-hls_segment_filename', path.join(d, 's%04d.ts'), path.join(d, 'index.m3u8')], i.dur);
          const w = Math.round(i.w * Math.min(1, h / i.h) / 2) * 2;
          master += `#EXT-X-STREAM-INF:BANDWIDTH=${parseInt(RATE[h], 10) * 1100},RESOLUTION=${w}x${Math.min(h, i.h)}\n${h}/index.m3u8\n`; q.push(String(h));
        }
      } finally { await fsp.rm(info, { force: true }); }
      await fsp.writeFile(path.join(out, 'master.m3u8'), master);
      await encode(i, "scale='min(iw,960)':-2", ['-ss', at, '-frames:v', '1', '-an', '-q:v', '4', path.join(out, 'p.jpg')]);
    }
    await db.query("UPDATE videos SET status='ready', dur=$2, q=$3::jsonb, err='' WHERE id=$1", [v.id, i.dur, JSON.stringify(q)]);
    if (v.kind === 'ex' && v.pub) await db.query("UPDATE videos SET pub=false WHERE kind='ex' AND ex_id=$1 AND id<>$2", [v.ex_id, v.id]);       // новый ролик заменил прежний только когда готов
    if (v.kind === 'trailer') for (const o of (await db.query("DELETE FROM videos WHERE kind='trailer' AND prod=$1 AND id<>$2 AND created_at<$3 RETURNING *", [v.prod, v.id, v.created_at])).rows) await drop(o);
    await fsp.rm(file, { force: true });
  }
  async function kick() {
    if (running || !on || stopped) return; running = true;
    try {
      for (;;) {
        const v = (await db.query("UPDATE videos SET status='work' WHERE id=(SELECT id FROM videos WHERE status='wait' ORDER BY kind, created_at LIMIT 1) RETURNING *")).rows[0]; if (!v || stopped) break;
        cur = { id: v.id, pct: 0, base: 0, part: 1 };
        try { await work(v); } catch (e) { if (!stopped) { log('video', v.id, e.message); await db.query("UPDATE videos SET status='error', err=$2 WHERE id=$1", [v.id, text(e.message, 200)]); } }
      }
    } catch (e) { if (!stopped) log('video queue', e && e.message); } finally { cur = null; running = false; }
  }
  // незаконченное после перезапуска начинается заново; брошенные загрузки старше 3 дней удаляются
  const ready = on ? (async () => {
    await fsp.mkdir(path.join(dir, 'up'), { recursive: true });
    for (const r of (await db.query("DELETE FROM videos WHERE status='up' AND created_at < now() - interval '3 days' RETURNING id")).rows) await fsp.rm(upFile(r.id), { force: true });
    await db.query("UPDATE videos SET status='wait' WHERE status='work'"); kick();
  })().catch((e) => log('video start', e && e.message)) : null;
  return { ready, owner, coach, need, exView, poster, path: (...a) => path.join(dir, ...a), pct: (id) => (cur && cur.id === id ? cur.pct : 0),
    tech: async () => { const o = {}; for (const r of (await db.query("SELECT * FROM videos WHERE kind='ex' AND status<>'up' ORDER BY created_at")).rows) if (r.status === 'ready' || !o[r.ex_id]) o[r.ex_id] = { id: r.id, status: r.status, err: r.err, pub: r.pub, ...(r.status === 'ready' ? exView(r) : {}) }; return o; },
    dropProduct: async (id) => { for (const v of (await db.query('DELETE FROM videos WHERE prod=$1 RETURNING *', [id])).rows) await drop(v); if (on && id) await fsp.rm(home('programmy/' + id), { recursive: true, force: true }).catch(() => {}); },
    close: () => { stopped = true; if (cur && cur.proc) cur.proc.kill('SIGKILL'); } };
}
