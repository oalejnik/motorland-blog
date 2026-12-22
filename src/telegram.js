'use strict';
/**
 * Отправка статей в Telegram-канал через бота.
 * Пост: обложка, Title, Description, ссылка открытым текстом («Читать статью: https://…»).
 */
const fs = require('fs');
const path = require('path');
const db = require('./db');
const settings = require('./settings');
const config = require('./config');
const { articleUrl, absUrl, nowLocal, escapeHtml, isPublicUrl } = require('./util');
// Telegram делает кликабельными только ссылки на публичные адреса: localhost и локальную сеть он показывает обычным текстом

const API = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/$/, '');
const MAX_ATTEMPTS = 3;

function isConfigured() {
  const s = settings.all();
  return !!(s.tg_bot_token && s.tg_chat_id);
}

async function call(method, payload) {
  const s = settings.all();
  const url = `${API}/bot${s.tg_bot_token}/${method}`;
  let res;
  try {
    res = payload instanceof FormData
      ? await fetch(url, { method: 'POST', body: payload })
      : await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  } catch (e) {
    throw new Error('Нет связи с Telegram: ' + ((e.cause && (e.cause.code || e.cause.message)) || e.message));
  }
  let data;
  try { data = await res.json(); } catch { throw new Error(`Telegram вернул ошибку HTTP ${res.status}`); }
  if (!data.ok) {
    const d = data.description || 'неизвестная ошибка';
    const hint = /chat not found/i.test(d) ? ' — проверьте ID канала (например @motorland_by) и что бот добавлен в канал'
      : /not enough rights|administrator/i.test(d) ? ' — сделайте бота администратором канала с правом публикации'
      : /Unauthorized/i.test(d) ? ' — неверный токен бота' : '';
    throw new Error(`Telegram: ${d}${hint}`);
  }
  return data.result;
}

function cut(s, n) { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; }

/** Текст поста в HTML-разметке Telegram */
function buildCaption(a) {
  const s = settings.all();
  const title = s.tg_title_source === 'title' ? (a.h1 || a.title) : (a.meta_title || a.h1 || a.title);
  const descr = a.meta_description || a.excerpt || '';
  const link = absUrl(articleUrl(a));
  const read = s.tg_read_text || 'Читать статью';
  // Ссылка видна целиком и явно размечена как ссылка; дополнительно под постом — кнопка (см. sendArticle)
  const tail = `\n\n${escapeHtml(read)}: <a href="${escapeHtml(link)}">${escapeHtml(link)}</a>`;
  const head = `<b>${escapeHtml(cut(title, 200))}</b>`;
  const room = 1024 - head.length - tail.length - 4; // лимит подписи к фото — 1024 символа
  return head + (descr ? `\n\n${escapeHtml(cut(descr, Math.max(room, 50)))}` : '') + tail;
}

/** Обложка: загружаем файл с сервера блога (работает и без публичного домена) или передаём ссылку */
function coverSource(a) {
  const img = a.image || a.og_image || '';
  if (!img || /\.svg($|\?)/i.test(img)) return null; // SVG Telegram не принимает
  if (img.startsWith(`${config.uploadsPath}/`))
  {
    const file = path.join(config.uploadsDir, decodeURIComponent(img.slice(config.uploadsPath.length + 1)));
    if (file.startsWith(config.uploadsDir) && fs.existsSync(file)) return { file };
    return null;
  }
  if (/^https?:\/\//i.test(img)) return { url: img };
  return null;
}

async function sendArticle(a) {
  const s = settings.all();
  const caption = buildCaption(a);
  const cover = coverSource(a);
  const link = absUrl(articleUrl(a));
  // Кнопка «Читать статью» под постом — открывается в любом клиенте Telegram. Для непубличного адреса Telegram её не примет.
  const markup = isPublicUrl(link) ? JSON.stringify({ inline_keyboard: [[{ text: (s.tg_read_text || 'Читать статью') + ' →', url: link }]] }) : '';
  const attempt = async (withButton) => {
    if (cover && cover.file) {
      const fd = new FormData();
      fd.append('chat_id', s.tg_chat_id);
      fd.append('caption', caption);
      fd.append('parse_mode', 'HTML');
      if (withButton) fd.append('reply_markup', markup);
      fd.append('photo', new Blob([fs.readFileSync(cover.file)]), path.basename(cover.file));
      return call('sendPhoto', fd);
    }
    const extra = withButton ? { reply_markup: markup } : {};
    if (cover && cover.url) return call('sendPhoto', { chat_id: s.tg_chat_id, photo: cover.url, caption, parse_mode: 'HTML', ...extra });
    return call('sendMessage', { chat_id: s.tg_chat_id, text: caption, parse_mode: 'HTML', link_preview_options: { is_disabled: false }, ...extra });
  };
  if (!markup) return attempt(false);
  try { return await attempt(true); } catch (e) {
    if (!/button|url|reply markup/i.test(e.message)) throw e;
    console.warn('[telegram] Кнопка не принята, отправляю без неё:', e.message);
    return attempt(false);
  }
}

const ARTICLE_SQL = `SELECT a.*, t.slug AS topic_slug, s.slug AS subtopic_slug FROM articles a
  JOIN topics t ON t.id = a.topic_id LEFT JOIN subtopics s ON s.id = a.subtopic_id`;

let busy = false;
let sendingId = null;
function isBusy(id) { return busy && (id == null || sendingId === id); }
/** Отправляет все опубликованные статьи с галочкой, которые ещё не ушли в канал */
async function processQueue({ onlyId = null } = {}) {
  if (!isConfigured() || busy) return [];
  busy = true;
  const results = [];
  try {
    const rows = db.prepare(`${ARTICLE_SQL} WHERE a.send_to_telegram = 1 AND a.tg_sent_at = '' AND a.status = 'published'
      AND a.published_at <= ? AND a.tg_attempts < ? ${onlyId ? 'AND a.id = ?' : ''} ORDER BY a.published_at`)
      .all(...[nowLocal(), MAX_ATTEMPTS, ...(onlyId ? [onlyId] : [])]);
    for (const a of rows) {
      sendingId = a.id;
      try {
        const msg = await sendArticle(a);
        db.prepare("UPDATE articles SET tg_sent_at = datetime('now','localtime'), tg_message_id = ?, tg_error = '' WHERE id = ?").run(String(msg.message_id || ''), a.id);
        results.push({ id: a.id, ok: true });
        console.log(`[telegram] Отправлена статья #${a.id} «${a.title}»`);
      } catch (e) {
        db.prepare('UPDATE articles SET tg_error = ?, tg_attempts = tg_attempts + 1 WHERE id = ?').run(e.message, a.id);
        results.push({ id: a.id, ok: false, error: e.message });
        console.error(`[telegram] Статья #${a.id}: ${e.message}`);
      }
    }
  } finally { busy = false; sendingId = null; }
  return results;
}

function startScheduler() {
  setInterval(() => { processQueue().catch(() => {}); }, 60 * 1000).unref();
}

async function sendTest() {
  const s = settings.all();
  return call('sendMessage', { chat_id: s.tg_chat_id, text: `Проверка связи: блог ${escapeHtml(s.site_name)} подключён к каналу ✅`, parse_mode: 'HTML' });
}

module.exports = { isConfigured, isBusy, isPublicUrl, processQueue, startScheduler, sendTest, buildCaption, MAX_ATTEMPTS };
