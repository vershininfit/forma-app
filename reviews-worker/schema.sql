-- Forma · отзывы о готовых программах и пожелания (Cloudflare D1)
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tpl TEXT NOT NULL,            -- id готовой программы
  tpl_name TEXT,
  dev TEXT NOT NULL,            -- анонимный id устройства
  stars INTEGER NOT NULL,       -- 1..5
  likes TEXT NOT NULL DEFAULT '[]', -- JSON: метки «Что понравилось»
  text TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '', -- пусто = без имени
  lvl INTEGER NOT NULL DEFAULT 0,
  place TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  eff REAL,                     -- среднее «Усилие» человека в программе, 1..10
  status TEXT NOT NULL DEFAULT 'pub', -- pub | pend | hid
  reply TEXT NOT NULL DEFAULT '',
  tg_msg INTEGER,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  UNIQUE (tpl, dev)
);
CREATE INDEX IF NOT EXISTS reviews_tpl ON reviews (tpl, status, updated);
CREATE INDEX IF NOT EXISTS reviews_tg ON reviews (tg_msg);

CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tpl TEXT, tpl_name TEXT, dev TEXT, text TEXT NOT NULL,
  stars INTEGER, done INTEGER, total INTEGER, lvl INTEGER, place TEXT,
  flag INTEGER NOT NULL DEFAULT 0, -- 1 = упоминание боли или травмы
  created INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS progress (
  tpl TEXT NOT NULL, dev TEXT NOT NULL,
  done INTEGER NOT NULL, total INTEGER NOT NULL, updated INTEGER NOT NULL,
  PRIMARY KEY (tpl, dev)
);

CREATE TABLE IF NOT EXISTS rl (k TEXT PRIMARY KEY, n INTEGER NOT NULL, win INTEGER NOT NULL);
