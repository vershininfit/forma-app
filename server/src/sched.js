import { startMs, SELECT as ONLINE } from './online.js';
// Рассылки по расписанию, всё по часовому поясу человека и не больше одной в день:
//  «Итоги недели» — воскресенье 07:00;
//  «Сегодня по плану» — в день тренировки по плану, за час до её времени, если сегодня ещё не тренировался;
//  «Ваша форма ждёт» — один раз за паузу, если тренировки не было 4 дня и больше (в тот же час, что и напоминание).
// Тон по правилам Forma: прогресс хвалим, спад и пропуски не обсуждаем, предлагаем самый короткий шаг.

const DEFAULT_TZ = 'Europe/Moscow';   // старые подписки без пояса: приложение и так считает «сегодня» по Москве

export function validTz(tz) {
  if (typeof tz !== 'string' || tz.length > 64) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

// Местные дата, час и день недели (0 = воскресенье) в поясе tz
export function localParts(tz, now = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  const wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[p.weekday];
  return { date: p.year + '-' + p.month + '-' + p.day, hour: +p.hour, wd };
}

export function shiftDate(iso, days) { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }

const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return m >= 11 && m <= 14 ? c : k === 1 ? a : k >= 2 && k <= 4 ? b : c; };

// Тексты те же, что в приложении у итогов недели (кадр «Прогресс», блок push). Рекорды серверу неизвестны, их в тексте нет.
// n: тренировок на этой неделе, prev: на прошлой; null: сервер не знает (данные не синхронизируются)
export function weekText(n, prev) {
  const url = './?push=week', tag = 'week', ready = 'Ваши итоги недели готовы';
  if (n == null) return { title: ready, body: 'Посмотрите за 20 секунд.', tag, url };
  if (n === 0) return { title: 'Ваша новая неделя', body: 'Вернуться можно с 10 минут. Ваша форма ждёт.', tag, url };
  if (n < prev) return { title: ready, body: 'Вы продолжаете, и это главное. Внутри ваш короткий шаг на неделю.', tag, url };
  return { title: ready, body: 'Вы провели ' + n + ' ' + plural(n, 'тренировку', 'тренировки', 'тренировок') + '. Посмотрите за 20 секунд.', tag, url };
}

// Напоминания. time: время тренировки по плану «ЧЧ:ММ»; at: время тренировки для текста
// «форма» — и название, и цель: только там, где это вдохновляет, без упрёков
export function todayBody(time, mins) {
  const m = Number.isInteger(mins) && mins >= 5 && mins <= 240 ? mins : 0;
  if (m) return (time ? 'В ' + time + ' уделите ' : 'Уделите ') + m + ' ' + plural(m, 'минуту', 'минуты', 'минут') + ' своей форме 💚';
  return (time ? 'Тренировка в ' + time + '. ' : '') + 'Ваша форма ждёт 💚';
}
export function todayText(time, mins) {
  return { k: 'today', title: 'Сегодня по плану', body: todayBody(time, mins), tag: 'today', url: './?push=today', badge: 1 };
}
export function backText() {
  return { k: 'today', title: 'Ваша форма ждёт', body: 'Вернуться можно с 10 минут.', tag: 'today', url: './?push=today', badge: 1 };
}
// Час напоминания: за час до тренировки, но не раньше 7:00 и не позже 21:00
export function remindHour(time) {
  const h = /^([01]\d|2[0-3]):[0-5]\d$/.test(time || '') ? +time.slice(0, 2) : 19;
  return Math.min(21, Math.max(7, h - 1));
}
export const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);

// Переключатели пушей. Взвешивание по умолчанию включено только тренеру: клиентам новое напоминание без спроса не шлём.
export const PREF_KEYS = ['today', 'back', 'week', 'weight', 'session', 'pain', 'lost', 'pr', 'quiet'];
export const PREF_TIMES = ['todayAt', 'weightAt'];
export const isTime = (x) => typeof x === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(x);
export async function loadPrefs(db, userId) {
  const r = (await db.query('SELECT u.role, p.prefs FROM users u LEFT JOIN push_prefs p ON p.user_id=u.id WHERE u.id=$1', [userId])).rows[0] || {};
  const own = r.prefs || {}, out = {};
  for (const k of PREF_KEYS) out[k] = typeof own[k] === 'boolean' ? own[k] : (k === 'weight' ? r.role === 'coach' : true);
  out.todayAt = isTime(own.todayAt) ? own.todayAt : '';
  out.weightAt = isTime(own.weightAt) ? own.weightAt : '08:30';
  return out;
}
export const quietNow = (tz, now = new Date()) => { const h = localParts(tz, now).hour; return h >= 22 || h < 8; };
export async function userTz(db, userId) {
  const r = (await db.query('SELECT tz FROM push_subs WHERE user_id=$1 AND tz IS NOT NULL ORDER BY created_at DESC LIMIT 1', [userId])).rows[0];
  return r && validTz(r.tz) ? r.tz : DEFAULT_TZ;
}
// «сейчас» попадает в час, начинающийся с at (проверка идёт раз в 5 минут)
export function inWindow(tz, at, now) {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now).split(':');
  const d = (+p[0] * 60 + +p[1]) - (+at.slice(0, 2) * 60 + +at.slice(3, 5));
  return d >= 0 && d < 60;
}
export const weightText = () => ({ k: 'weight', title: 'Доброе утро', body: 'Внесите вес, это 10 секунд.', tag: 'weight', url: './?push=weight' });

export function makeScheduler({ db, notify, log = () => {} }) {
  // Тренировки с выполнением больше 0% между датами from..to включительно
  async function countSessions(userId, from, to) {
    const r = await db.query("SELECT count(*)::int AS n FROM sessions WHERE user_id=$1 AND d BETWEEN $2::date AND $3::date AND COALESCE((payload->>'pct')::numeric, 0) > 0", [userId, from, to]);
    return r.rows[0].n;
  }

  async function weekly(now) {
    const rows = (await db.query("SELECT DISTINCT ON (user_id) user_id, COALESCE(tz, $1) AS tz FROM push_subs ORDER BY user_id, (tz IS NULL), created_at DESC", [DEFAULT_TZ])).rows;
    let sent = 0;
    for (const r of rows) {
      try {
        const tz = validTz(r.tz) ? r.tz : DEFAULT_TZ, lp = localParts(tz, now);
        if (lp.wd !== 0 || lp.hour !== 7) continue;                    // только воскресенье, с 07:00 до 07:59 местного времени
        const mark = await db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1, 'week', $2) ON CONFLICT DO NOTHING RETURNING key", [r.user_id, lp.date]);
        if (!mark.rows.length) continue;                               // за эту неделю уже отправляли
        if (!(await loadPrefs(db, r.user_id)).week) continue;
        await db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1, 'day', $2) ON CONFLICT DO NOTHING", [r.user_id, lp.date]);
        const any = (await db.query('SELECT 1 FROM sessions WHERE user_id=$1 LIMIT 1', [r.user_id])).rows.length > 0;
        const monday = shiftDate(lp.date, -6);
        let n = any ? await countSessions(r.user_id, monday, lp.date) : null;
        let prev = any ? await countSessions(r.user_id, shiftDate(monday, -7), shiftDate(monday, -1)) : null;
        if (!any) {   // история не синхронизируется (тренер, клиент без связи): считаем по датам, которые прислало приложение
          const rec = ((await db.query('SELECT recent FROM push_state WHERE user_id=$1', [r.user_id])).rows[0] || {}).recent;
          if (Array.isArray(rec)) { n = rec.filter((d) => d >= monday && d <= lp.date).length; prev = rec.filter((d) => d >= shiftDate(monday, -7) && d < monday).length; }
        }
        sent += await notify(r.user_id, weekText(n, prev));
      } catch (e) { log('weekly push', e && e.message); }
    }
    return sent;
  }

  // «Сегодня по плану» и «Ваша форма ждёт». Состояние присылает приложение (/v1/push/state): дни плана (0 = понедельник),
  // время тренировки, включены ли напоминания и дата последней тренировки.
  async function reminders(now) {
    const rows = (await db.query("SELECT s.user_id, s.days, s.at, s.mins, s.last::text AS last, COALESCE((SELECT tz FROM push_subs p WHERE p.user_id=s.user_id AND p.tz IS NOT NULL ORDER BY created_at DESC LIMIT 1), $1) AS tz FROM push_state s WHERE s.rem AND EXISTS (SELECT 1 FROM push_subs p WHERE p.user_id=s.user_id)", [DEFAULT_TZ])).rows;
    let sent = 0;
    for (const r of rows) {
      try {
        const tz = validTz(r.tz) ? r.tz : DEFAULT_TZ, lp = localParts(tz, now);
        const prefs = await loadPrefs(db, r.user_id);
        if (prefs.todayAt ? !inWindow(tz, prefs.todayAt, now) : lp.hour !== remindHour(r.at)) continue;
        const days = Array.isArray(r.days) ? r.days : [], dow = (lp.wd + 6) % 7;      // 0 = понедельник, как в приложении
        if (r.last && r.last >= lp.date) continue;                                    // сегодня уже тренировался
        const synced = (await db.query('SELECT 1 FROM sessions WHERE user_id=$1 AND d=$2::date AND COALESCE((payload->>\'pct\')::numeric,0)>0 LIMIT 1', [r.user_id, lp.date])).rows.length > 0;
        if (synced) continue;
        const pause = r.last && dayDiff(r.last, lp.date) >= 4;
        let kind = null;
        if (pause) kind = 'back'; else if (days.includes(dow)) kind = 'today';
        if (!kind) continue;
        if (kind === 'back' && (await db.query("SELECT 1 FROM push_sent WHERE user_id=$1 AND kind='back' AND key=$2", [r.user_id, r.last])).rows.length) {
          if (!days.includes(dow)) continue;                                          // о паузе уже напоминали; в день плана — обычное напоминание
          kind = 'today';
        }
        if (!prefs[kind]) continue;
        // не больше одной рассылки в день (итоги недели в воскресенье тоже считаются)
        const day = await db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1, 'day', $2) ON CONFLICT DO NOTHING RETURNING key", [r.user_id, lp.date]);
        if (!day.rows.length) continue;
        if (kind === 'back') await db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1, 'back', $2) ON CONFLICT DO NOTHING", [r.user_id, r.last]);
        sent += await notify(r.user_id, kind === 'back' ? backText() : todayText(r.at, r.mins));
      } catch (e) { log('reminder push', e && e.message); }
    }
    return sent;
  }

  // Взвешивание утром, если вес сегодня не внесён (раз в неделю, если так выбрано в приложении)
  async function weights(now) {
    const rows = (await db.query("SELECT s.user_id, s.wmode, GREATEST(s.wlast, (SELECT max(d) FROM weights w WHERE w.user_id=s.user_id))::text AS wlast FROM push_state s WHERE COALESCE(s.wmode,'off') <> 'off' AND EXISTS (SELECT 1 FROM push_subs p WHERE p.user_id=s.user_id)", [])).rows;
    let sent = 0;
    for (const r of rows) {
      try {
        if (!r.wlast) continue;                                        // вес ни разу не вносили: не напоминаем
        const prefs = await loadPrefs(db, r.user_id); if (!prefs.weight) continue;
        const tz = await userTz(db, r.user_id), lp = localParts(tz, now);
        if (!inWindow(tz, prefs.weightAt, now) || dayDiff(r.wlast, lp.date) < (r.wmode === 'weekly' ? 7 : 1)) continue;
        const mark = await db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1, 'weight', $2) ON CONFLICT DO NOTHING RETURNING key", [r.user_id, lp.date]);
        if (mark.rows.length) sent += await notify(r.user_id, weightText());
      } catch (e) { log('weight push', e && e.message); }
    }
    return sent;
  }

  // Тренеру: клиент не тренировался 6 дней и больше. Один раз за паузу, в 11:00 по поясу тренера.
  async function lost(now) {
    const rows = (await db.query("SELECT l.coach_id, l.client_id, u.name, (SELECT max(d) FROM sessions s WHERE s.user_id=l.client_id AND COALESCE((s.payload->>'pct')::numeric,0)>0)::text AS last FROM links l JOIN users u ON u.id=l.client_id WHERE l.status='active' AND EXISTS (SELECT 1 FROM push_subs p WHERE p.user_id=l.coach_id)", [])).rows;
    let sent = 0;
    for (const r of rows) {
      try {
        if (!r.last) continue;
        const tz = await userTz(db, r.coach_id), lp = localParts(tz, now);
        const gap = dayDiff(r.last, lp.date);
        if (lp.hour !== 11 || gap < 6 || gap > 30 || !(await loadPrefs(db, r.coach_id)).lost) continue;
        const mark = await db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1, 'lost', $2) ON CONFLICT DO NOTHING RETURNING key", [r.coach_id, r.client_id + ':' + r.last]);
        if (!mark.rows.length) continue;
        const s = (await db.query('SELECT id FROM sessions WHERE user_id=$1 AND d=$2::date LIMIT 1', [r.client_id, r.last])).rows[0];
        sent += await notify(r.coach_id, { k: 'session', title: (r.name || 'Клиент') + ': нет тренировок ' + gap + ' ' + plural(gap, 'день', 'дня', 'дней'), body: 'Напишите пару слов поддержки.', tag: 'l-' + r.client_id, url: './?push=session&cid=' + r.client_id + '&d=' + r.last + '&sid=' + encodeURIComponent(s ? s.id : '') });
      } catch (e) { log('lost push', e && e.message); }
    }
    return sent;
  }

  // Отложенное тихими часами: отправляем после 8:00 по поясу получателя
  async function queued(now) {
    await db.query('DELETE FROM push_queue WHERE created_at < $1::timestamptz', [new Date(now.getTime() - 36 * 3600e3).toISOString()]);
    const rows = (await db.query('SELECT id, user_id, payload FROM push_queue ORDER BY id LIMIT 500', [])).rows;
    let sent = 0;
    for (const r of rows) {
      try {
        if (quietNow(await userTz(db, r.user_id), now)) continue;
        const del = await db.query('DELETE FROM push_queue WHERE id=$1 RETURNING id', [r.id]);
        if (del.rows.length) sent += await notify(r.user_id, r.payload);
      } catch (e) { log('queued push', e && e.message); }
    }
    return sent;
  }

  // Онлайн-тренировка через 35 минут или раньше: напоминаем обоим один раз. Тихие часы не действуют: встречу назначил тренер.
  async function online(now) {
    const rows = (await db.query(ONLINE + "WHERE NOT o.reminded AND o.d BETWEEN $1::date - 1 AND $1::date + 1", [now.toISOString().slice(0, 10)])).rows;
    let sent = 0;
    for (const r of rows) {
      try {
        const left = startMs(r.d, r.t) - now.getTime();
        if (left > 35 * 60000 || left < 0) continue;
        if (!(await db.query('UPDATE online_sessions SET reminded=true WHERE id=$1 AND NOT reminded RETURNING id', [r.id])).rows.length) continue;
        for (const [to, who] of [[r.client_id, r.coach_name || 'Тренер'], [r.coach_id, r.client_name || 'Клиент']]) {
          sent += await notify(to, { k: 'online', title: 'Онлайн-тренировка в ' + r.t + ' МСК', body: who + '. Ссылка на встречу в приложении.', tag: 'online-' + r.d + r.t, url: './?push=online' });
        }
      } catch (e) { log('online push', e && e.message); }
    }
    return sent;
  }

  // Доступ Forma Плюс заканчивается через 2 дня или раньше: одно спокойное напоминание, без автосписания
  async function plusEnds(now) {
    const rows = (await db.query("SELECT user_id, until, src FROM grants WHERE product_id='*' AND until>$1::timestamptz AND until<$1::timestamptz + interval '2 days'", [now.toISOString()])).rows;
    let sent = 0;
    for (const r of rows) {
      try {
        const tz = await userTz(db, r.user_id); if (quietNow(tz, now)) continue;
        const mark = await db.query("INSERT INTO push_sent(user_id, kind, key) VALUES($1, 'plus', $2) ON CONFLICT DO NOTHING RETURNING key", [r.user_id, new Date(r.until).toISOString().slice(0, 10)]); if (!mark.rows.length) continue;
        const d = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: 'numeric', month: 'long' }).format(new Date(r.until));
        sent += await notify(r.user_id, { k: 'plus', title: 'Forma Плюс открыта до ' + d, body: r.src === 'trial' ? 'Само ничего не спишется. Понравилось? Продлите в Профиле.' : 'Продлить можно в Профиле.', tag: 'plus', url: './' });
      } catch (e) { log('plus push', e && e.message); }
    }
    return sent;
  }

  // Вызывается раз в несколько минут. Повторный вызов в тот же час ничего не дублирует.
  async function tick(now = new Date()) {
    const queue = await queued(now), week = await weekly(now), today = await reminders(now);
    return { queue, week, today, weight: await weights(now), lost: await lost(now), online: await online(now), plus: await plusEnds(now) };
  }
  return { tick };
}
