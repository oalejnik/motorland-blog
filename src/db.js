'use strict';
const path = require('path');
const fs = require('fs');
const config = require('./config');

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

/**
 * Основной драйвер — better-sqlite3. Если его не удалось установить (нет готовой сборки
 * под сервер), используется встроенный в Node.js 22+ модуль node:sqlite с тем же интерфейсом.
 */
function openDb(file) {
  try {
    const Database = require('better-sqlite3');
    const d = new Database(file);
    d.pragma('journal_mode = WAL');
    d.pragma('foreign_keys = ON');
    return d;
  } catch (e) {
    if (e.code !== 'MODULE_NOT_FOUND' && !/bindings|\.node/.test(String(e.message))) throw e;
    let sqlite;
    try { sqlite = require('node:sqlite'); } catch {
      throw new Error('Не удалось загрузить better-sqlite3, а встроенный node:sqlite недоступен. Установите Node.js 22.13+ или выполните npm rebuild better-sqlite3.');
    }
    console.log('[db] better-sqlite3 недоступен — используется встроенный node:sqlite');
    const raw = new sqlite.DatabaseSync(file);
    raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const norm = (args) => args.map((a) => (a && typeof a === 'object' && !Array.isArray(a)
      ? Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined).map(([k, v]) => [k, typeof v === 'boolean' ? Number(v) : v]))
      : (a === undefined ? null : a)));
    let depth = 0;
    return {
      exec: (sql) => raw.exec(sql),
      pragma: (p) => raw.exec('PRAGMA ' + p),
      function: (name, opts, fn) => raw.function(name, opts, fn),
      prepare(sql) {
        const st = raw.prepare(sql);
        if (typeof st.setAllowUnknownNamedParameters === 'function') st.setAllowUnknownNamedParameters(true);
        if (typeof st.setAllowBareNamedParameters === 'function') st.setAllowBareNamedParameters(true);
        // Передаём только те именованные параметры, которые есть в запросе (новые версии node:sqlite строже)
        const names = new Set([...sql.replace(/'(?:[^']|'')*'/g, '').matchAll(/[@:$]([A-Za-z_][A-Za-z0-9_]*)/g)].map((x) => x[1]));
        const prep = (a) => norm(a).map((x) => (x && typeof x === 'object' && !Array.isArray(x)
          ? Object.fromEntries(Object.entries(x).filter(([k]) => names.has(k)))
          : x));
        return {
          get: (...a) => { const r = st.get(...prep(a)); return r ? { ...r } : undefined; },
          all: (...a) => st.all(...prep(a)).map((r) => ({ ...r })),
          run: (...a) => { const r = st.run(...prep(a)); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; },
        };
      },
      transaction(fn) {
        return (...args) => {
          const sp = 'sp' + depth;
          raw.exec(depth ? `SAVEPOINT ${sp}` : 'BEGIN');
          depth++;
          try { const r = fn(...args); depth--; raw.exec(depth ? `RELEASE ${sp}` : 'COMMIT'); return r; }
          catch (err) { depth--; raw.exec(depth ? `ROLLBACK TO ${sp}` : 'ROLLBACK'); throw err; }
        };
      },
    };
  }
}

const db = openDb(config.dbPath);

// Регистронезависимый поиск по кириллице (встроенный lower() в SQLite работает только с латиницей)
db.function('lower_ru', { deterministic: true }, (s) => (s == null ? '' : String(s).toLowerCase().replace(/ё/g, 'е')));

db.exec(`
CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  h1 TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL UNIQUE,
  meta_title TEXT NOT NULL DEFAULT '',
  meta_description TEXT NOT NULL DEFAULT '',
  short_description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_visible INTEGER NOT NULL DEFAULT 1,
  show_in_sidebar INTEGER NOT NULL DEFAULT 1,
  sidebar_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS subtopics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  h1 TEXT NOT NULL DEFAULT '',
  slug TEXT NOT NULL,
  meta_title TEXT NOT NULL DEFAULT '',
  meta_description TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_visible INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  UNIQUE(topic_id, slug)
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  h1 TEXT NOT NULL DEFAULT '',
  topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE RESTRICT,
  subtopic_id INTEGER REFERENCES subtopics(id) ON DELETE RESTRICT,
  slug TEXT NOT NULL UNIQUE,
  meta_title TEXT NOT NULL DEFAULT '',
  meta_description TEXT NOT NULL DEFAULT '',
  og_title TEXT NOT NULL DEFAULT '',
  og_description TEXT NOT NULL DEFAULT '',
  og_image TEXT NOT NULL DEFAULT '',
  excerpt TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  image_alt TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  body_json TEXT NOT NULL DEFAULT '{"blocks":[]}',
  body_text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','hidden')),
  is_popular INTEGER NOT NULL DEFAULT 0,
  popular_order INTEGER NOT NULL DEFAULT 0,
  is_recommended INTEGER NOT NULL DEFAULT 0,
  exclude_from_new INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_articles_pub ON articles(status, published_at);
CREATE INDEX IF NOT EXISTS idx_articles_topic ON articles(topic_id, subtopic_id);

CREATE TABLE IF NOT EXISTS faqs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS related_articles (
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  related_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (article_id, related_id)
);

CREATE TABLE IF NOT EXISTS site_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL DEFAULT 'catalog' CHECK (kind IN ('catalog','page')),
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  vendor_code TEXT NOT NULL DEFAULT '',
  available INTEGER NOT NULL DEFAULT 1,
  url TEXT NOT NULL DEFAULT '',
  price REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT '',
  picture TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  vendor TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  part_name TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  construct_number TEXT NOT NULL DEFAULT '',
  engine_marking TEXT NOT NULL DEFAULT '',
  year TEXT NOT NULL DEFAULT '',
  is_new INTEGER NOT NULL DEFAULT 0,
  discount INTEGER NOT NULL DEFAULT 0,
  vendor_l TEXT NOT NULL DEFAULT '',
  model_l TEXT NOT NULL DEFAULT '',
  part_l TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_products_vmp ON products(vendor_l, model_l, part_l);
CREATE INDEX IF NOT EXISTS idx_products_part ON products(part_l);
CREATE INDEX IF NOT EXISTS idx_products_code ON products(vendor_code);

CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
`);

// ---------- Миграции для баз, созданных прошлыми версиями ----------
function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
addColumn('articles', 'send_to_telegram', 'INTEGER NOT NULL DEFAULT 0');
addColumn('articles', 'tg_sent_at', "TEXT NOT NULL DEFAULT ''");
addColumn('articles', 'tg_message_id', "TEXT NOT NULL DEFAULT ''");
addColumn('articles', 'tg_error', "TEXT NOT NULL DEFAULT ''");
addColumn('articles', 'tg_attempts', 'INTEGER NOT NULL DEFAULT 0');

addColumn('articles', 'send_to_email', 'INTEGER NOT NULL DEFAULT 0');
addColumn('articles', 'email_sent_at', "TEXT NOT NULL DEFAULT ''");
addColumn('subscribers', 'status', "TEXT NOT NULL DEFAULT 'active'");
addColumn('subscribers', 'token', "TEXT NOT NULL DEFAULT ''");
addColumn('subscribers', 'confirmed_at', "TEXT NOT NULL DEFAULT ''");
addColumn('subscribers', 'unsubscribed_at', "TEXT NOT NULL DEFAULT ''");
addColumn('subscribers', 'confirm_sent_at', "TEXT NOT NULL DEFAULT ''");
{
  const crypto = require('crypto');
  const rows = db.prepare("SELECT id FROM subscribers WHERE token = ''").all();
  for (const r of rows) db.prepare('UPDATE subscribers SET token = ? WHERE id = ?').run(crypto.randomBytes(18).toString('hex'), r.id);
}
db.exec(`
CREATE TABLE IF NOT EXISTS campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  article_id INTEGER,
  subject TEXT NOT NULL,
  html TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'sending',
  total INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  finished_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS campaign_recipients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  subscriber_id INTEGER,
  email TEXT NOT NULL,
  token TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT NOT NULL DEFAULT '',
  sent_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_cr_pending ON campaign_recipients(campaign_id, status);
CREATE TABLE IF NOT EXISTS campaign_clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  recipient_id INTEGER NOT NULL,
  url TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_clicks_campaign ON campaign_clicks(campaign_id);
`);
// Цвет метки рубрики по дизайн-системе (2.3): '' — авто, blue, red
addColumn('topics', 'tag_tone', "TEXT NOT NULL DEFAULT ''");
// Аналитика рассылок (2.2): открытия и переходы по каждому получателю
addColumn('campaign_recipients', 'opened_at', "TEXT NOT NULL DEFAULT ''");
addColumn('campaign_recipients', 'open_count', 'INTEGER NOT NULL DEFAULT 0');
addColumn('campaign_recipients', 'clicked_at', "TEXT NOT NULL DEFAULT ''");
addColumn('campaign_recipients', 'click_count', 'INTEGER NOT NULL DEFAULT 0');
addColumn('campaigns', 'tracked', 'INTEGER NOT NULL DEFAULT 0');

// Новый текст кнопки Telegram, если остался старый текст по умолчанию
db.prepare("UPDATE settings SET value = 'Telegram канал' WHERE key = 'tg_button_text' AND value = 'Подписаться в Telegram'").run();

// Новый вид боковой панели (версия 2.0): прежние тексты по умолчанию заменяем, свои — не трогаем
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'sidebar_v2'").get()) {
  db.prepare("UPDATE settings SET value = 'Получайте новые статьи на почту' WHERE key = 'subscribe_text' AND value = 'Раз в неделю присылаем новые статьи, советы по ремонту и акции Моторлэнд.'").run();
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'show_sidebar_topics'").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('sidebar_v2', '1')").run();
}

// Версия 2.0.1: блок тем снова показывается в боковой панели
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'sidebar_v3'").get()) {
  db.prepare("UPDATE settings SET value = '1' WHERE key = 'show_sidebar_topics'").run();
  db.prepare("UPDATE settings SET value = 'Темы' WHERE key = 'sidebar_topics_title' AND value = 'Темы блога'").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('sidebar_v3', '1')").run();
}

// Версия 2.1: вернули классическую боковую панель — возвращаем и её тексты по умолчанию
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'sidebar_v4'").get()) {
  db.prepare("UPDATE settings SET value = 'Раз в неделю присылаем новые статьи, советы по ремонту и акции Моторлэнд.' WHERE key = 'subscribe_text' AND value = 'Получайте новые статьи на почту'").run();
  db.prepare("UPDATE settings SET value = 'Темы блога' WHERE key = 'sidebar_topics_title' AND value = 'Темы'").run();
  db.prepare("INSERT OR IGNORE INTO settings(key, value) VALUES ('sidebar_v4', '1')").run();
}


// 2.4: генерация статей переведена с ChatGPT на DeepSeek. Если стояли настройки OpenAI по умолчанию — меняем на DeepSeek
// (ключ OpenAI к DeepSeek не подходит, поэтому его сбрасываем; свой адрес API-посредника и модель не трогаем).
{
  const g = (k) => { const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k); return r ? r.value : null; };
  if (!g('ai_deepseek_v1')) {
    const base = g('ai_base_url');
    const model = g('ai_model');
    const tx = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    if (base === null || /api\.openai\.com/.test(base)) {
      tx.run('ai_base_url', 'https://api.deepseek.com');
      if (base !== null) tx.run('ai_api_key', '');
    }
    if (model === null || /^(gpt-|o\d)/i.test(model)) tx.run('ai_model', 'deepseek-chat');
    tx.run('ai_deepseek_v1', '1');
  }
}

module.exports = db;
