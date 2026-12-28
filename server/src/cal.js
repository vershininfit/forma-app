// Подписка на календарь: приложение присылает список тренировок, телефон читает их по секретной ссылке (.ics)
const s = (x, n) => (typeof x === 'string' ? x.slice(0, n) : '');

export function cleanEvents(list) {
  return (Array.isArray(list) ? list : []).slice(0, 300).map((e) => {
    if (!e || !/^\d{4}-\d{2}-\d{2}$/.test(e.d) || isNaN(Date.parse(e.d))) return null;
    const uid = s(e.uid, 80).replace(/[^\w-]/g, '');
    if (!uid) return null;
    return {
      uid, d: e.d,
      t: /^([01]\d|2[0-3]):[0-5]\d$/.test(e.t) ? e.t : '18:00',
      mins: Number.isInteger(e.mins) ? Math.min(480, Math.max(5, e.mins)) : 45,
      title: s(e.title, 120) || 'Тренировка',
      desc: s(e.desc, 1200),
      rem: e.rem === true,
      rr: /^FREQ=(WEEKLY|MONTHLY)(;INTERVAL=[2-4])?(;UNTIL=\d{8}T235959)?$/.test(e.rr) ? e.rr : '',
    };
  }).filter(Boolean);
}

const esc = (t) => String(t).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n|\r|\n/g, '\\n');
// строка не длиннее 75 байт (RFC 5545), буквы не разрезаются
function fold(line) {
  const out = []; let cur = '', n = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (n + b > 74) { out.push(cur); cur = ' '; n = 1; }
    cur += ch; n += b;
  }
  out.push(cur); return out.join('\r\n');
}
// время «плавающее»: 19:00 на телефоне остаётся 19:00 в любом часовом поясе, как в кнопке «В календарь телефона»
function stamp(d, t, add = 0) {
  return new Date(Date.parse(d + 'T' + t + ':00Z') + add * 60000).toISOString().replace(/[-:]/g, '').slice(0, 15);
}

export function ics(events, updatedAt) {
  const now = new Date(updatedAt).toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Forma//Feed//RU', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Forma', 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const e of events) {
    // онлайн-тренировки (z): точное московское время, чтобы в другом поясе не сместилось
    const at = (add) => (e.z ? stamp(e.d, e.t, add - 180) + 'Z' : stamp(e.d, e.t, add));
    L.push('BEGIN:VEVENT', 'UID:' + e.uid + '@appforma.pro', 'DTSTAMP:' + now, 'DTSTART:' + at(0), 'DTEND:' + at(e.mins),
      'SUMMARY:' + esc(e.title), 'DESCRIPTION:' + esc(e.desc));
    if (e.rr) L.push('RRULE:' + e.rr);
    if (e.url) L.push('URL:' + e.url);
    if (e.rem) L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(e.title), 'TRIGGER:-PT30M', 'END:VALARM');
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

// одна тренировка по кнопке «В календарь»: всё приходит в самой ссылке, на сервере ничего не хранится
export function oneEvent(code) {
  let e; try { e = JSON.parse(Buffer.from(String(code), 'base64url').toString('utf8')); } catch { return null; }
  // ссылки в тексте не пропускаем: чтобы чужой не подсунул адрес в календарь от имени Forma
  const noUrl = (x) => (typeof x === 'string' ? x.replace(/[a-z][a-z0-9+.-]*:\/\/\S+|www\.\S+/gi, '') : x);
  return cleanEvents([e && { ...e, title: noUrl(e.title), desc: noUrl(e.desc) }])[0] || null;
}
