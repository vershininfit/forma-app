-- Forma: схема PostgreSQL (v0.1). Права проверяются в API; все выборки тренера идут через links.status='active'.

CREATE TABLE IF NOT EXISTS users (
  id          uuid PRIMARY KEY,
  device_id   text UNIQUE,                 -- случайный id установки (до входа по почте/телефону)
  email       text UNIQUE,                 -- v2: вход по почте/телефону
  phone       text UNIQUE,
  role        text NOT NULL DEFAULT 'client' CHECK (role IN ('client','coach')),
  backup      boolean NOT NULL DEFAULT false,   -- клиент без тренера включил облачную копию данных
  name        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);

-- секретные коды доступа тренера. Хранится только хеш (scrypt). Код выдаёт владелец лично.
CREATE TABLE IF NOT EXISTS coach_codes (
  id          serial PRIMARY KEY,
  label       text NOT NULL,               -- «Валерий», «Тренер Иван»
  salt        text NOT NULL,
  hash        text NOT NULL,
  max_uses    int  NOT NULL DEFAULT 1,     -- сколько устройств может его активировать
  uses        int  NOT NULL DEFAULT 0,
  expires_at  timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- профиль тренера: публичный код приглашения, который тренер раздаёт клиентам
CREATE TABLE IF NOT EXISTS coaches (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_id      int REFERENCES coach_codes(id),
  invite_code  text NOT NULL UNIQUE,       -- 8 символов, без похожих (0/O, 1/I)
  display_name text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- привязка клиент–тренер. Один активный тренер у клиента (v1). Согласие фиксируется временем и версией текста.
CREATE TABLE IF NOT EXISTS links (
  id          bigserial PRIMARY KEY,
  coach_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      text NOT NULL CHECK (status IN ('active','revoked_by_client','removed_by_coach')),
  consent_v   text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS links_one_active_per_client ON links(client_id) WHERE status='active';
CREATE INDEX IF NOT EXISTS links_coach_active ON links(coach_id) WHERE status='active';

-- документы клиента: ключи профиля, плана, настроек (последняя запись побеждает, rev растёт на 1)
CREATE TABLE IF NOT EXISTS docs (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        text NOT NULL,                -- profile, plan, progs, set, nutr
  rev        int  NOT NULL DEFAULT 1,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);

-- выполненные тренировки: только добавление, id создаёт приложение (повторная отправка безопасна)
CREATE TABLE IF NOT EXISTS sessions (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id         text NOT NULL,
  d          date NOT NULL,
  payload    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS sessions_user_d ON sessions(user_id, d DESC);

CREATE TABLE IF NOT EXISTS weights (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  d          date NOT NULL,
  v          numeric(5,1) NOT NULL,
  PRIMARY KEY (user_id, d)
);

-- заметки и программы тренера клиенту
CREATE TABLE IF NOT EXISTS coach_items (
  id         bigserial PRIMARY KEY,
  coach_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('note','program')),
  payload    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz
);
CREATE INDEX IF NOT EXISTS coach_items_client ON coach_items(client_id, id);

-- журнал событий для получателя: доставка в реальном времени + повтор после обрыва связи
CREATE TABLE IF NOT EXISTS events (
  id         bigserial PRIMARY KEY,
  to_user    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_to ON events(to_user, id);

-- кто и когда смотрел данные клиента, попытки ввода кода
CREATE TABLE IF NOT EXISTS audit_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  actor      uuid,
  action     text NOT NULL,
  target     uuid,
  meta       jsonb NOT NULL DEFAULT '{}'
);

-- «сегодня» по Москве: даты тренировок приходят из приложения в локальном времени
CREATE OR REPLACE FUNCTION msk_today() RETURNS date AS $$ SELECT (now() AT TIME ZONE 'Europe/Moscow')::date $$ LANGUAGE sql STABLE;

-- персональные промокоды программ: тренер придумывает код для клиента, клиент вводит его, программа попадает в «Мои»
CREATE TABLE IF NOT EXISTS program_codes (
  id           bigserial PRIMARY KEY,
  coach_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code         text NOT NULL UNIQUE,            -- в верхнем регистре, уникален среди всех тренеров
  label        text NOT NULL DEFAULT '',        -- для кого («Анна, ноги»), видит только тренер
  title        text NOT NULL DEFAULT '',
  program      jsonb NOT NULL,                  -- копия программы на момент выдачи
  ver          int NOT NULL DEFAULT 1,          -- растёт при обновлении программы тренером
  bind_phone   text,                            -- если задан, код сработает только у клиента с этим телефоном
  auto_link    boolean NOT NULL DEFAULT false,  -- при вводе кода ещё и подключить клиента к тренеру (с согласием)
  status       text NOT NULL DEFAULT 'active' CHECK (status IN ('active','redeemed','revoked')),
  redeemed_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  redeemed_at  timestamptz,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS program_codes_coach ON program_codes(coach_id, id DESC);

-- одноразовые коды входа по телефону (хранится только хеш)
CREATE TABLE IF NOT EXISTS otps (
  id         bigserial PRIMARY KEY,
  phone      text NOT NULL,
  code_hash  text NOT NULL,
  attempts   int  NOT NULL DEFAULT 0,
  used       boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otps_phone ON otps(phone, id DESC);

ALTER TABLE users ADD COLUMN IF NOT EXISTS backup boolean NOT NULL DEFAULT false;

-- подписки на push (Web Push): одна строка на устройство
CREATE TABLE IF NOT EXISTS push_subs (
  endpoint   text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs(user_id);
-- часовой пояс устройства (IANA), нужен для рассылок по местному времени
ALTER TABLE push_subs ADD COLUMN IF NOT EXISTS tz text;
-- что уже отправлено по расписанию: одна строка на пользователя, вид рассылки и дату, повтор невозможен
CREATE TABLE IF NOT EXISTS push_sent (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    text NOT NULL,
  key     text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, key)
);

-- ===== Вход без платных SMS: Telegram-бот, VK ID, Яндекс ID; анкета хранится по номеру телефона =====
ALTER TABLE users ADD COLUMN IF NOT EXISTS pprofile    jsonb;          -- анкета: имя, пол, дата рождения, рост, вес, цель, уровень, оборудование, ограничения, тренер
ALTER TABLE users ADD COLUMN IF NOT EXISTS pprofile_at timestamptz;

-- ожидающие входы через Telegram: nonce знает только приложение, начавшее вход
CREATE TABLE IF NOT EXISTS tg_logins (
  nonce      text PRIMARY KEY,
  phone      text NOT NULL,                 -- номер, который человек ввёл в приложении
  chat_id    text,
  from_id    text,
  tg_phone   text,                          -- номер, подтверждённый кнопкой «Поделиться номером»
  status     text NOT NULL DEFAULT 'wait' CHECK (status IN ('wait','ok','mismatch','used')),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- номер в приложении можно не вводить
ALTER TABLE tg_logins ALTER COLUMN phone DROP NOT NULL;
CREATE INDEX IF NOT EXISTS tg_logins_chat ON tg_logins(chat_id, from_id);

-- состояние OAuth (VK ID, Яндекс ID): одноразовое, хранит PKCE-проверочную строку
CREATE TABLE IF NOT EXISTS oauth_states (
  state      text PRIMARY KEY,
  provider   text NOT NULL,
  verifier   text,
  expires_at timestamptz NOT NULL
);
-- что приложение сообщает для напоминаний: дни плана (0 = понедельник), время тренировки, включены ли напоминания, дата последней тренировки
CREATE TABLE IF NOT EXISTS push_state (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  days       jsonb NOT NULL DEFAULT '[]',
  at         text,
  rem        boolean NOT NULL DEFAULT true,
  last       date,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE push_state ADD COLUMN IF NOT EXISTS mins int;   -- длительность тренировки по плану, для текста «Уделите 45 минут своей форме»

-- ===== Переключатели пушей, взвешивание, тихие часы (28 декабря 2026) =====
CREATE TABLE IF NOT EXISTS push_prefs (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  prefs   jsonb NOT NULL DEFAULT '{}'
);
ALTER TABLE push_state ADD COLUMN IF NOT EXISTS wlast  date;    -- последнее взвешивание
ALTER TABLE push_state ADD COLUMN IF NOT EXISTS wmode  text;    -- daily | weekly | off
ALTER TABLE push_state ADD COLUMN IF NOT EXISTS recent jsonb;   -- даты тренировок за две недели (для итогов без синхронизации)
-- события клиентов, отложенные тихими часами до утра
CREATE TABLE IF NOT EXISTS push_queue (
  id         bigserial PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  payload    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- подписка на календарь: секретная ссылка и список тренировок, который присылает приложение
CREATE TABLE IF NOT EXISTS cal_feeds (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token      text NOT NULL UNIQUE,
  events     jsonb NOT NULL DEFAULT '[]',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Ссылка тренера на личный кабинет клиента (кабинет = обычный пользователь, созданный заранее).
CREATE TABLE IF NOT EXISTS invites (
  id          bigserial PRIMARY KEY,
  coach_id    uuid NOT NULL REFERENCES users(id),
  local_key   text NOT NULL,                  -- id карточки клиента на телефоне тренера
  user_id     uuid NOT NULL REFERENCES users(id),
  code        text NOT NULL UNIQUE,
  name        text NOT NULL DEFAULT '',
  items       jsonb NOT NULL,                 -- программы и тренировки [{key,kind,name,data}]
  opens       int  NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  opened_at   timestamptz,
  revoked     boolean NOT NULL DEFAULT false,
  UNIQUE (coach_id, local_key)
);

ALTER TABLE coach_items ADD COLUMN IF NOT EXISTS seen_at timestamptz;   -- программа появилась у клиента на экране
-- Ещё одно устройство того же кабинета (открыл ссылку на другом телефоне или в значке на экране «Домой»).
CREATE TABLE IF NOT EXISTS user_devices (
  device_id  text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- онлайн-тренировки: тренер назначает клиенту день, время (МСК) и ссылку на встречу
CREATE TABLE IF NOT EXISTS online_sessions (
  id         serial PRIMARY KEY,
  coach_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  d          date NOT NULL,
  t          text NOT NULL,
  mins       int NOT NULL,
  link       text NOT NULL,
  note       text NOT NULL DEFAULT '',
  key        text UNIQUE NOT NULL,
  reminded   boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- видео: техника упражнений (ex) и уроки курсов (lesson). Файлы лежат на диске в VIDEO_DIR/<id>/
CREATE TABLE IF NOT EXISTS videos (
  id         uuid PRIMARY KEY,
  coach_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('ex','lesson','trailer')),
  status     text NOT NULL DEFAULT 'up' CHECK (status IN ('up','wait','work','ready','error')),
  ex_id      text NOT NULL DEFAULT '',        -- id упражнения из каталога
  prod       text NOT NULL DEFAULT '',        -- программа из студии: уроки и трейлер
  free       boolean NOT NULL DEFAULT false,  -- бесплатный урок для знакомства
  eqs        jsonb NOT NULL DEFAULT '[]',     -- оборудование урока; пусто = как у всего курса
  eqx        jsonb NOT NULL DEFAULT '[]',     -- своё, словами
  title      text NOT NULL DEFAULT '',
  descr      text NOT NULL DEFAULT '',
  sort       int  NOT NULL DEFAULT 0,
  pub        boolean NOT NULL DEFAULT false,  -- ролик техники виден клиентам
  fname      text NOT NULL DEFAULT '',
  bytes      bigint NOT NULL DEFAULT 0,
  dur        real NOT NULL DEFAULT 0,
  q          jsonb NOT NULL DEFAULT '[]',
  err        text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS videos_kind ON videos(kind, status);
CREATE INDEX IF NOT EXISTS videos_prod ON videos(prod);

-- студия: курсы и программы владельца. st: me черновик, gift выбранным людям, sale в продаже. id tpl-* заменяет встроенную программу.
CREATE TABLE IF NOT EXISTS products (
  id         text PRIMARY KEY,
  owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       text NOT NULL CHECK (type IN ('course','gym')),
  data       jsonb NOT NULL,
  st         text NOT NULL DEFAULT 'me' CHECK (st IN ('me','gift','sale')),
  rev        int NOT NULL DEFAULT 1,
  sort       int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- 1 янв 2027: soon = карточку видят все, купить и открыть нельзя
ALTER TABLE products DROP CONSTRAINT IF EXISTS products_st_check;
ALTER TABLE products ADD CONSTRAINT products_st_check CHECK (st IN ('me','gift','soon','sale'));
-- у кого какая программа открыта; product_id '*' оставлен для Forma Плюс, until пусто = навсегда
CREATE TABLE IF NOT EXISTS grants (
  product_id text NOT NULL,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  until      timestamptz,
  src        text NOT NULL DEFAULT 'hand',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (product_id, user_id)
);
CREATE INDEX IF NOT EXISTS grants_user ON grants(user_id);
-- Forma Плюс: настройки владельца и кто уже пробовал бесплатно (телефон хранится только хешем, переживает удаление аккаунта)
CREATE TABLE IF NOT EXISTS plus_cfg (id int PRIMARY KEY DEFAULT 1 CHECK (id=1), trial boolean NOT NULL DEFAULT false, price int NOT NULL DEFAULT 1490, buy text NOT NULL DEFAULT '');
INSERT INTO plus_cfg(id) VALUES(1) ON CONFLICT DO NOTHING;
-- 1 янв 2027: год подписки и три программы одной покупкой
ALTER TABLE plus_cfg ADD COLUMN IF NOT EXISTS year int NOT NULL DEFAULT 9900;
ALTER TABLE plus_cfg ADD COLUMN IF NOT EXISTS buy_year text NOT NULL DEFAULT '';
ALTER TABLE plus_cfg ADD COLUMN IF NOT EXISTS trio int NOT NULL DEFAULT 6900;
ALTER TABLE plus_cfg ADD COLUMN IF NOT EXISTS buy_trio text NOT NULL DEFAULT '';
-- история подписки: каждая выдача и закрытие Плюса. grants хранит только последнее состояние, по нему не посчитать продления и уходы
CREATE TABLE IF NOT EXISTS plus_log (id bigserial PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, src text NOT NULL, amount int NOT NULL DEFAULT 0, days int, until timestamptz, at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS plus_log_u ON plus_log(user_id, at);
CREATE TABLE IF NOT EXISTS plus_trials (phone_hash text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());

-- владелец: видео и студия доступны только тому, кто вошёл по коду владельца (самый первый код). Другие тренеры их не видят.
ALTER TABLE coach_codes ADD COLUMN IF NOT EXISTS owner boolean NOT NULL DEFAULT false;
UPDATE coach_codes SET owner=true WHERE id=(SELECT min(id) FROM coach_codes) AND NOT EXISTS (SELECT 1 FROM coach_codes WHERE owner);

-- CRM: события витрины (одно в день на человека), продажи, заметки владельца, ссылки-подарки
CREATE TABLE IF NOT EXISTS shop_ev (
  product_id text NOT NULL,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  k          text NOT NULL,                  -- open, trailer, try, buy (нажал «Купить»), done (урок или тренировка до конца)
  ref        text NOT NULL DEFAULT '',
  d          date NOT NULL,
  PRIMARY KEY (product_id, user_id, k, ref, d)
);
CREATE INDEX IF NOT EXISTS shop_ev_d ON shop_ev(d, k);
CREATE TABLE IF NOT EXISTS sales (
  id         bigserial PRIMARY KEY,
  product_id text NOT NULL,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount     int  NOT NULL DEFAULT 0,        -- рубли; 0 = подарок или пробный период
  src        text NOT NULL,                  -- hand, gift, trial, pay
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS crm_notes (user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, note text NOT NULL DEFAULT '', next_at date, next_text text NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS gifts (
  code       text PRIMARY KEY,
  product_id text NOT NULL,
  owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      text NOT NULL DEFAULT '',
  days       int,                            -- пусто = навсегда
  amount     int NOT NULL DEFAULT 0,
  used_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  used_at    timestamptz,
  revoked    boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

-- отзывы о программах (раньше планировались отдельным сервисом reviews-worker) и пожелания
CREATE TABLE IF NOT EXISTS reviews (
  id bigserial PRIMARY KEY, tpl text NOT NULL, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, tpl_name text NOT NULL DEFAULT '',
  stars int NOT NULL CHECK (stars BETWEEN 1 AND 5), likes jsonb NOT NULL DEFAULT '[]', text text NOT NULL DEFAULT '', name text NOT NULL DEFAULT '', lvl int NOT NULL DEFAULT 0, place text NOT NULL DEFAULT '',
  done int NOT NULL DEFAULT 0, total int NOT NULL DEFAULT 0, eff real, status text NOT NULL DEFAULT 'pub' CHECK (status IN ('pub','pend','hid')), reply text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tpl, user_id)
);
CREATE TABLE IF NOT EXISTS ideas (id bigserial PRIMARY KEY, tpl text NOT NULL, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, text text NOT NULL, flag boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS rv_progress (tpl text NOT NULL, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, done int NOT NULL, total int NOT NULL, PRIMARY KEY (tpl, user_id));

-- ===== Кабинет и ключи к нему (1 января 2027): Яндекс ID и VK ID узнают человека по постоянному номеру аккаунта, телефон необязателен =====
ALTER TABLE users ADD COLUMN IF NOT EXISTS bound_at  timestamptz;                 -- кабинет закреплён за человеком (есть вход), по ссылке тренера в него уже не попасть
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_ver int NOT NULL DEFAULT 0;      -- «Выйти везде»: старые токены перестают действовать
UPDATE users SET bound_at=now() WHERE phone IS NOT NULL AND bound_at IS NULL AND deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS identities (
  provider   text NOT NULL,                 -- yandex, vk
  subject    text NOT NULL,                 -- постоянный номер аккаунта у провайдера
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS identities_user ON identities(user_id);

-- начатые входы. Секрет (ticket) знает только приложение, начавшее вход; в базе лежит его хеш
CREATE TABLE IF NOT EXISTS oauth_logins (
  ticket_hash text PRIMARY KEY,
  state       text NOT NULL UNIQUE,
  provider    text NOT NULL,
  verifier    text,
  browser     text NOT NULL,                -- хеш cookie браузера, в котором вход начат
  device      text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'wait' CHECK (status IN ('wait','busy','confirm','ok','done','denied','error')),
  confirm_key text,
  identity    jsonb,                        -- {subject, phone, name} от провайдера; стирается после входа
  user_id     uuid,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- согласия: что, какая версия текста и когда
CREATE TABLE IF NOT EXISTS consents (
  id      bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    text NOT NULL,
  version text NOT NULL,
  via     text NOT NULL DEFAULT '',
  at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind, version)
);

-- ===== Ключ владельца (1 января 2027): passkey в телефоне, открытые устройства, одноразовые запасные коды. В базе нет ничего, чем можно войти =====
CREATE TABLE IF NOT EXISTS owner_keys (
  id         text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key text NOT NULL,
  counter    bigint NOT NULL DEFAULT 0,
  transports jsonb NOT NULL DEFAULT '[]',
  name       text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS owner_sessions (
  id         uuid PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,                 -- key (Face ID), mac (код с телефона), code (запасной код)
  name       text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_at    timestamptz NOT NULL DEFAULT now(),
  fresh_at   timestamptz,                   -- последнее подтверждение по Face ID
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS owner_codes (hash text PRIMARY KEY, used_at timestamptz);

-- ===== Личная копия кабинета (1 января 2027): полные данные человека, видит только он сам. Выжимка для тренера остаётся в sessions, weights, docs =====
ALTER TABLE users ADD COLUMN IF NOT EXISTS own_seq bigint NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS own (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  k        text NOT NULL,                   -- вид записи: hist, wt, meas, prog, nd (день питания), set, lcl (клиент тренера)…
  i        text NOT NULL,                   -- номер записи внутри вида
  seq      bigint NOT NULL,                 -- порядок изменений внутри кабинета
  v        text,                            -- содержимое как есть (JSON)
  del      boolean NOT NULL DEFAULT false,  -- удалено человеком: другой телефон тоже уберёт
  at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, k, i)
);
CREATE INDEX IF NOT EXISTS own_seq_i ON own(user_id, seq);
