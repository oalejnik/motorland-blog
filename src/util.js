'use strict';
const config = require('./config');

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ў: 'u',
};

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .split('')
    .map((c) => (TRANSLIT[c] !== undefined ? TRANSLIT[c] : c))
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

function formatDate(s) {
  if (!s) return '';
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return s;
  return `${parseInt(m[3], 10)} ${MONTHS[parseInt(m[2], 10) - 1]} ${m[1]}`;
}

function pad(n) { return String(n).padStart(2, '0'); }

/** Текущее локальное время в формате 'YYYY-MM-DD HH:MM' (как хранится published_at) */
function nowLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Нормализует значение из <input type="datetime-local"> */
function normalizeDateTime(v) {
  const m = String(v || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}`;
  const d = String(v || '').match(/^(\d{4}-\d{2}-\d{2})$/);
  if (d) return `${d[1]} 00:00`;
  return null;
}

function toInputDateTime(v) { return v ? String(v).replace(' ', 'T').slice(0, 16) : ''; }

function blogUrl(p = '') {
  return `${config.basePath}/${p}`.replace(/\/{2,}/g, '/');
}

function topicUrl(t) { return blogUrl(`${t.topic_slug || t.slug}/`); }
function subtopicUrl(topicSlug, subSlug) { return blogUrl(`${topicSlug}/${subSlug}/`); }
function articleUrl(a) {
  return blogUrl(`${a.topic_slug}/${a.subtopic_slug ? a.subtopic_slug + '/' : ''}${a.slug}/`);
}

function absUrl(u) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  return config.siteUrl + (u.startsWith('/') ? u : '/' + u);
}

function truncate(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

/** Публичный ли адрес (с доменом, не localhost и не локальная сеть) — на такие ссылки можно перейти из Telegram и писем */
function isPublicUrl(u) {
  let h;
  try { h = new URL(u).hostname; } catch { return false; }
  if (!h || !h.includes('.') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost')) return false;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
  return true;
}

/**
 * Цвет метки рубрики на карточках: по умолчанию все голубые.
 * Красную можно включить для отдельной темы в её настройках.
 */
function tagTone(name, tone) {
  return tone === 'red' ? 'red' : 'blue';
}

// Линейные иконки дизайн-системы: 24×24, обводка 1.75, currentColor
const ICON_PATHS = {
  search: ['M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14z', 'M20 20l-4.2-4.2'],
  arrowRight: ['M5 12h14', 'M13 6l6 6-6 6'],
  calendar: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
  chevronDown: ['M6 9l6 6 6-6'],
  chevronRight: ['M9 6l6 6-6 6'],
  alert: ['M12 3l10 18H2z', 'M12 10v4', 'M12 17.5h.01'],
  info: ['M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z', 'M12 11v6', 'M12 7.5h.01'],
  cap: ['M2 9l10-5 10 5-10 5z', 'M6 11v5c0 1.5 3 3 6 3s6-1.5 6-3v-5'],
  doc: ['M5 3h10l4 4v14H5z', 'M9 11h6', 'M9 15h6'],
  check: ['M5 12l5 5 9-10'],
  mail: ['M3 6h18v12H3z', 'M3 7l9 6 9-6'],
  part: ['M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8z', 'M12 2v3', 'M12 19v3', 'M2 12h3', 'M19 12h3', 'M4.9 4.9L7 7', 'M17 17l2.1 2.1', 'M4.9 19.1L7 17', 'M17 7l2.1-2.1'],
  cart: ['M3 4h2l2.4 11h11.2L21 8H6.2', 'M9 20a1 1 0 1 0 0-2a1 1 0 0 0 0 2z', 'M18 20a1 1 0 1 0 0-2a1 1 0 0 0 0 2z'],
  star: ['M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z'],
};
function icon(name, size = 16, cls = '') {
  const d = ICON_PATHS[name] || [];
  return `<svg class="ml-icon${cls ? ' ' + cls : ''}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d.map((x) => `<path d="${x}"/>`).join('')}</svg>`;
}

module.exports = { icon, isPublicUrl, tagTone, slugify, escapeHtml, formatDate, nowLocal, normalizeDateTime, toInputDateTime, blogUrl, topicUrl, subtopicUrl, articleUrl, absUrl, truncate };
