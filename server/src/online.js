// Онлайн-тренировки: общие правила для маршрутов, календаря и напоминаний. Время всегда московское.
export const startMs = (d, t) => Date.parse(d + 'T' + t + ':00+03:00');
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const DAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export function when(d, t) {
  const x = new Date(d + 'T00:00:00Z');
  return DAYS[x.getUTCDay()] + ', ' + x.getUTCDate() + ' ' + MONTHS[x.getUTCMonth()] + ' в ' + t + ' МСК';
}
export function cleanLink(x) {
  if (typeof x !== 'string' || x.length > 500 || /[\s"'<>\\]/.test(x)) return null;
  try { const u = new URL(x); return u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password ? u.href : null; } catch { return null; }
}
// строки выборки: тренировка + имена обеих сторон, только при действующей связи тренер-клиент
export const SELECT = "SELECT o.id, o.coach_id, o.client_id, o.d::text AS d, o.t, o.mins, o.link, o.note, o.key, c.display_name AS coach_name, u.name AS client_name FROM online_sessions o "
  + "JOIN links l ON l.coach_id=o.coach_id AND l.client_id=o.client_id AND l.status='active' LEFT JOIN coaches c ON c.user_id=o.coach_id LEFT JOIN users u ON u.id=o.client_id ";
export function view(r, userId) {
  const coach = r.coach_id === userId;
  return { id: r.id, d: r.d, t: r.t, mins: r.mins, link: r.link, note: r.note, key: r.key, start: startMs(r.d, r.t), coach,
    clientId: coach ? r.client_id : undefined, who: (coach ? r.client_name : r.coach_name) || (coach ? 'Клиент' : 'Тренер') };
}
export function calEvent(r, userId) {
  const v = view(r, userId);
  return { uid: 'online-' + r.id, d: r.d, t: r.t, mins: r.mins, z: true, url: r.link, rem: true,
    title: 'Онлайн-тренировка: ' + v.who, desc: 'Ссылка на встречу: ' + r.link + (r.note ? '\n' + r.note : '') };
}
