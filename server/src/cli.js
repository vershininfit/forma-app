// Управление кодами доступа тренера. Код выдаёт владелец лично, в базе хранится только хеш.
//   node src/cli.js add "Валерий" 1        (спросит код в терминале)
//   node src/cli.js list
//   node src/cli.js revoke 3
import readline from 'node:readline/promises';
import { pgPool } from './db.js';
import { hashCode } from './auth.js';

const db = await pgPool(process.env.DATABASE_URL);
const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'add') {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const code = (await rl.question('Код доступа (виден при вводе): ')).trim(); rl.close();
  if (code.length < 8) { console.error('Минимум 8 символов'); process.exit(1); }
  const { salt, hash } = hashCode(code);
  const r = await db.query('INSERT INTO coach_codes(label,salt,hash,max_uses,owner) VALUES($1,$2,$3,$4,NOT EXISTS (SELECT 1 FROM coach_codes WHERE owner)) RETURNING id', [a || 'тренер', salt, hash, +b || 1]);
  console.log('Создан код #' + r.rows[0].id);
} else if (cmd === 'change') {
  // новый код вместо прежнего: роль, клиенты и ключ студии остаются, прежний код больше не подходит
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const code = (await rl.question('Новый код (виден при вводе): ')).trim(); rl.close();
  if (code.length < 12) { console.error('Минимум 12 символов'); process.exit(1); }
  const { salt, hash } = hashCode(code), r = await db.query('UPDATE coach_codes SET salt=$2, hash=$3 WHERE id=$1 AND revoked_at IS NULL RETURNING id', [+a, salt, hash]);
  console.log(r.rows.length ? 'Код #' + +a + ' заменён' : 'Нет такого кода');
} else if (cmd === 'list') {
  console.table((await db.query('SELECT id,label,owner,max_uses,uses,expires_at,revoked_at FROM coach_codes ORDER BY id')).rows);
} else if (cmd === 'revoke') {
  // отзыв: код перестаёт работать, все тренеры, активированные им, теряют роль, привязки закрываются
  const id = +a;
  await db.query('UPDATE coach_codes SET revoked_at=now() WHERE id=$1', [id]);
  const us = (await db.query('SELECT user_id FROM coaches WHERE code_id=$1', [id])).rows.map((r) => r.user_id);
  for (const u of us) {
    await db.query("UPDATE links SET status='removed_by_coach', ended_at=now() WHERE coach_id=$1 AND status='active'", [u]);
    await db.query("UPDATE users SET role='client' WHERE id=$1", [u]);
    await db.query('DELETE FROM coaches WHERE user_id=$1', [u]);
  }
  console.log('Отозван код #' + id + ', тренеров потеряли роль: ' + us.length);
} else if (cmd === 'owner') {
  // передать права владельца (видео, студия) другому коду
  if (!(await db.query('SELECT 1 FROM coach_codes WHERE id=$1 AND revoked_at IS NULL', [+a])).rows.length) { console.error('Нет такого кода'); process.exit(1); }
  await db.query('UPDATE coach_codes SET owner=(id=$1)', [+a]); console.log('Владелец: код #' + +a);
} else if (cmd === 'owner-reset') {
  // потеряны и телефон, и запасные коды: стираем ключи и открытые устройства. Код владельца остаётся, следующий вход в студию создаст новый ключ
  const n = (await db.query('DELETE FROM owner_keys RETURNING id')).rows.length; await db.query('DELETE FROM owner_sessions'); await db.query('DELETE FROM owner_codes');
  await db.query("INSERT INTO audit_log(action) VALUES('owner.reset')"); console.log('Ключей стёрто: ' + n + '. Откройте студию на телефоне и закрепите доступ заново.');
} else if (cmd === 'log') {
  console.table((await db.query("SELECT to_char(at AT TIME ZONE 'Europe/Moscow','DD.MM HH24:MI') AS когда, action AS что, meta AS подробности FROM audit_log WHERE action LIKE 'owner%' OR action LIKE '%fail' OR action='video.bulk' OR action='studio.price' ORDER BY id DESC LIMIT 40")).rows.map((r) => ({ ...r, подробности: JSON.stringify(r.подробности) })));
} else console.log('owner-reset | log | add <метка> [макс.устройств] | list | revoke <id> | owner <id>');
await db.close();
