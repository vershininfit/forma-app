// Рассылки по расписанию. Сейчас одна: «Итоги недели», воскресенье 07:00 по часовому поясу человека.
// Тон по правилам Forma: прогресс хвалим, спад не обсуждаем, предлагаем самый короткий шаг.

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
  if (n === 0) return { title: 'Ваша новая неделя', body: 'Вернуться можно с 10 минут. Ваш план ждёт.', tag, url };
  if (n < prev) return { title: ready, body: 'Вы продолжаете, и это главное. Внутри ваш короткий шаг на неделю.', tag, url };
  return { title: ready, body: 'Вы провели ' + n + ' ' + plural(n, 'тренировку', 'тренировки', 'тренировок') + '. Посмотрите за 20 секунд.', tag, url };
}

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
        const any = (await db.query('SELECT 1 FROM sessions WHERE user_id=$1 LIMIT 1', [r.user_id])).rows.length > 0;
        const monday = shiftDate(lp.date, -6);
        const n = any ? await countSessions(r.user_id, monday, lp.date) : null;
        const prev = any ? await countSessions(r.user_id, shiftDate(monday, -7), shiftDate(monday, -1)) : null;
        sent += await notify(r.user_id, weekText(n, prev));
      } catch (e) { log('weekly push', e && e.message); }
    }
    return sent;
  }

  // Вызывается раз в несколько минут. Повторный вызов в тот же час ничего не дублирует.
  async function tick(now = new Date()) { return { week: await weekly(now) }; }
  return { tick };
}
