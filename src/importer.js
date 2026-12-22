'use strict';
/**
 * Загрузка статьи из файла (.md, .txt, .docx, .html, .json) и выгрузка статьи в тот же формат.
 *
 * Формат — Markdown с «шапкой» полей статьи между строками --- и специальными блоками:
 *   :::important / :::attention / :::tip  … :::   акцентные блоки
 *   :::image   url / alt / caption / align  :::   изображение
 *   :::cta     title / text / button / url / image :::
 *   :::products title / skus | vendor, model, part / limit / sort … :::
 *   :::faq     Вопрос: … / Ответ: …  :::
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { marked } = require('marked');
const sanitizeHtml = require('sanitize-html');
const db = require('./db');
const config = require('./config');
const { slugify, normalizeDateTime, nowLocal } = require('./util');

// ---------- Встроенное форматирование ----------
function inlineHtml(md) {
  let html = marked.parseInline(String(md || ''), { breaks: false });
  html = html.replace(/<(\/?)strong>/g, '<$1b>').replace(/<(\/?)em>/g, '<$1i>').replace(/<\/?code>/g, '');
  return sanitizeHtml(html, {
    allowedTags: ['b', 'i', 'a', 'br'],
    allowedAttributes: { a: ['href'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  }).trim();
}
const plainText = (s) => sanitizeHtml(String(s || ''), { allowedTags: [], allowedAttributes: {} }).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();

// ---------- Шапка с полями статьи ----------
function parseFrontMatter(text) {
  const t = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = t.match(/^\s*---\s*\n([\s\S]*?)\n---\s*(\n|$)/);
  if (!m) return { meta: {}, body: t };
  const meta = parseKeyValues(m[1]);
  if (!meta.slug && (meta.url || meta['адрес'])) meta.slug = meta.url || meta['адрес'];
  return { meta, body: t.slice(m[0].length) };
}

const KEY_ALIASES = {
  'название': 'title', 'заголовок': 'h1', 'тема': 'topic', 'подтема': 'subtopic', 'анонс': 'excerpt',
  'seo_title': 'meta_title', 'title_seo': 'meta_title', 'description': 'meta_description', 'seo_description': 'meta_description',
  'обложка': 'image', 'cover': 'image', 'cover_alt': 'image_alt', 'дата': 'date', 'published_at': 'date', 'статус': 'status',
  'популярное': 'popular', 'рекомендуем': 'recommended', 'похожие': 'related',
  'кнопка': 'button', 'button_text': 'button', 'buttontext': 'button', 'ссылка': 'url', 'button_url': 'url', 'текст': 'text',
  'подпись': 'caption', 'расположение': 'align', 'артикулы': 'skus', 'марка': 'vendor', 'модель': 'model', 'запчасть': 'part',
  'количество': 'limit', 'сортировка': 'sort', 'подзаголовок': 'subtitle',
};

/** Строки «ключ: значение». Строки без ключа продолжают предыдущее значение. Комментарии # игнорируются. */
function parseKeyValues(src) {
  const out = {};
  let last = null;
  for (const raw of String(src).split('\n')) {
    const line = raw.replace(/\\([\[\]_*#>+=`~-])/g, '$1'); // убираем экранирование, которое добавляет конвертер из Word
    if (!line.trim()) { last = null; continue; }
    if (/^\s*#/.test(line) && !last) continue;
    const m = line.match(/^\s*([A-Za-zА-Яа-яЁё_][A-Za-zА-Яа-яЁё_0-9]*)\s*:\s?(.*)$/);
    if (m) {
      let key = m[1].toLowerCase();
      key = KEY_ALIASES[key] || key;
      out[key] = m[2].trim().replace(/^["']|["']$/g, '');
      last = key;
    } else if (last) out[last] += '\n' + line.trim();
  }
  return out;
}

const yes = (v) => /^(да|yes|true|1|вкл|on|\+)$/i.test(String(v || '').trim());

// ---------- Разбивка на обычный текст и специальные блоки ----------
const DIRECTIVE_ALIASES = {
  important: 'important', 'важно': 'important', attention: 'attention', warning: 'attention', 'внимание': 'attention', 'обратите_внимание': 'attention',
  tip: 'tip', 'совет': 'tip', image: 'image', img: 'image', 'изображение': 'image', 'картинка': 'image', cta: 'cta', 'каталог': 'cta',
  products: 'products', 'товары': 'products', 'запчасти': 'products', faq: 'faq', 'вопросы': 'faq',
};

function splitDirectives(body) {
  const parts = [];
  const lines = body.split('\n');
  let md = [];
  let cur = null;
  const flush = () => { if (md.length) { parts.push({ kind: 'md', text: md.join('\n') }); md = []; } };
  for (const line of lines) {
    const clean = line.replace(/\\:/g, ':').trim();
    const open = clean.match(/^:::\s*([A-Za-zА-Яа-яЁё_ ]+?)\s*$/);
    if (!cur && open && DIRECTIVE_ALIASES[open[1].toLowerCase().replace(/\s+/g, '_')]) {
      flush();
      cur = { kind: 'directive', name: DIRECTIVE_ALIASES[open[1].toLowerCase().replace(/\s+/g, '_')], lines: [] };
    } else if (cur && /^:::\s*$/.test(clean)) {
      parts.push({ ...cur, text: cur.lines.join('\n') });
      cur = null;
    } else if (cur) cur.lines.push(line);
    else md.push(line);
  }
  if (cur) parts.push({ ...cur, text: cur.lines.join('\n') }); // незакрытый блок — закрываем сами
  flush();
  return parts;
}

// ---------- Markdown → блоки редактора ----------
function listItems(items) {
  return items.map((it) => {
    const textTok = it.tokens.find((t) => t.type === 'text' || t.type === 'paragraph');
    const nested = it.tokens.find((t) => t.type === 'list');
    return { content: inlineHtml(textTok ? textTok.text : it.text.split('\n')[0]), meta: {}, items: nested ? listItems(nested.items) : [] };
  });
}

const CALLOUT_PREFIX = /^\s*(?:<b>)?\s*(Важно|Обратите внимание|Внимание|Совет Моторлэнд|Совет)\s*[:.!—-]?\s*(?:<\/b>)?\s*[:.—-]?\s*/i;
function calloutType(word) {
  const w = String(word || '').toLowerCase();
  if (w.startsWith('важно')) return 'important';
  if (w.startsWith('совет')) return 'tip';
  return 'attention';
}

function mdToBlocks(md, ctx) {
  const blocks = [];
  const tokens = marked.lexer(md);
  for (const t of tokens) {
    switch (t.type) {
      case 'heading': {
        const text = inlineHtml(t.text);
        if (t.depth === 1 && !ctx.sawH1) { ctx.sawH1 = true; ctx.h1FromBody = plainText(text); break; }
        // Раздел «Часто задаваемые вопросы» превращаем в блок FAQ
        if (t.depth === 2 && /част[а-яё]*\s+(задаваемые\s+)?вопрос|^faq$|^вопросы\s+и\s+ответы/i.test(plainText(text))) { ctx.faqMode = true; break; }
        if (ctx.faqMode && t.depth === 2) ctx.faqMode = false;
        if (ctx.faqMode && t.depth >= 3) { ctx.faqs.push({ question: plainText(text), answer: '' }); break; }
        blocks.push({ type: 'header', data: { text, level: Math.min(Math.max(t.depth, 2), 4) } });
        break;
      }
      case 'paragraph': {
        const imgs = t.tokens.filter((x) => x.type === 'image');
        const others = t.tokens.filter((x) => x.type !== 'image' && !(x.type === 'text' && !x.text.trim()) && x.type !== 'br');
        if (imgs.length && !others.length) {
          for (const im of imgs) blocks.push(imageBlock({ url: im.href, alt: im.text, caption: im.title || '' }, ctx));
          break;
        }
        if (ctx.faqMode && ctx.faqs.length) {
          const f = ctx.faqs[ctx.faqs.length - 1];
          f.answer += (f.answer ? '\n\n' : '') + plainText(inlineHtml(t.text));
          break;
        }
        const text = inlineHtml(t.text);
        if (text) blocks.push({ type: 'paragraph', data: { text } });
        break;
      }
      case 'list':
        if (ctx.faqMode && ctx.faqs.length) { const f = ctx.faqs[ctx.faqs.length - 1]; f.answer += (f.answer ? '\n' : '') + t.items.map((i) => '• ' + plainText(inlineHtml(i.text))).join('\n'); break; }
        blocks.push({ type: 'list', data: { style: t.ordered ? 'ordered' : 'unordered', meta: t.ordered && t.start > 1 ? { start: t.start } : {}, items: listItems(t.items) } });
        break;
      case 'table': {
        const head = t.header.map((c) => inlineHtml(c.text));
        const rows = t.rows.map((r) => r.map((c) => inlineHtml(c.text)));
        const hasHead = head.some((h) => plainText(h));
        blocks.push({ type: 'table', data: { withHeadings: hasHead, content: hasHead ? [head, ...rows] : rows } });
        break;
      }
      case 'blockquote': {
        const inner = t.tokens.map((x) => x.text || '').join('\n\n');
        let text = inlineHtml(inner.replace(/\n+/g, ' '));
        const m = text.match(CALLOUT_PREFIX);
        const type = m ? calloutType(m[1]) : 'attention';
        if (m) text = text.slice(m[0].length);
        if (text) blocks.push({ type: 'callout', data: { type, text } });
        break;
      }
      case 'hr': blocks.push({ type: 'delimiter', data: {} }); break;
      case 'code': if (t.text.trim()) blocks.push({ type: 'paragraph', data: { text: inlineHtml(t.text.replace(/\n/g, ' ')) } }); break;
      case 'html': {
        const text = inlineHtml(plainText(t.text) ? t.text : '');
        if (plainText(text)) blocks.push({ type: 'paragraph', data: { text } });
        break;
      }
      default: break;
    }
  }
  return blocks;
}

function imageBlock(d, ctx) {
  const align = { 'полная': 'full', 'по ширине': 'full', 'во всю ширину': 'full', 'центр': 'center', 'по центру': 'center', 'слева': 'left', 'справа': 'right' }[String(d.align || '').toLowerCase()] || (['full', 'center', 'left', 'right'].includes(d.align) ? d.align : 'full');
  const b = { type: 'image', data: { url: String(d.url || '').trim(), alt: plainText(d.alt), caption: inlineHtml(d.caption || ''), align } };
  ctx.images.push(b.data);
  return b;
}

function directiveToBlocks(dir, ctx) {
  const kv = () => parseKeyValues(dir.text);
  switch (dir.name) {
    case 'important': case 'attention': case 'tip': {
      const text = inlineHtml(dir.text.trim().replace(/\n+/g, ' ').replace(/\\([\[\]_*#>+=`~-])/g, '$1'));
      return text ? [{ type: 'callout', data: { type: dir.name, text } }] : [];
    }
    case 'image': {
      const d = kv();
      if (!d.url) { ctx.warnings.push('Блок :::image без url пропущен'); return []; }
      return [imageBlock(d, ctx)];
    }
    case 'cta': {
      const d = kv();
      if (!d.title && !d.text) { ctx.warnings.push('Блок :::cta без заголовка и текста пропущен'); return []; }
      const b = { type: 'cta', data: { title: plainText(d.title), text: inlineHtml(d.text || ''), buttonText: plainText(d.button || 'Перейти в каталог'), buttonUrl: String(d.url || ctx.catalogUrl || '').trim(), image: String(d.image || '').trim() } };
      return [b];
    }
    case 'products': {
      const d = kv();
      const mode = d.skus ? 'skus' : 'filter';
      if (mode === 'filter' && !d.vendor && !d.model && !d.part) { ctx.warnings.push('Блок :::products без артикулов и без марки/модели/запчасти пропущен'); return []; }
      const sort = { 'дешевые': 'cheap', 'дешёвые': 'cheap', 'дорогие': 'expensive', 'скидка': 'discount', 'новые': 'new' }[String(d.sort || '').toLowerCase()] || (['cheap', 'expensive', 'discount', 'new'].includes(d.sort) ? d.sort : 'cheap');
      return [{ type: 'products', data: {
        title: plainText(d.title), subtitle: plainText(d.subtitle), mode, skus: String(d.skus || '').replace(/\n/g, ', '),
        vendor: plainText(d.vendor), model: plainText(d.model), part: plainText(d.part), partExact: yes(d.exact),
        sort, limit: Math.min(Math.max(parseInt(d.limit, 10) || 4, 1), 24), onlyAvailable: d.available === undefined ? true : yes(d.available),
        allText: plainText(d.button || 'Смотреть все предложения в каталоге'), allUrl: String(d.url || '').trim(),
      } }];
    }
    case 'faq': {
      let cur = null;
      for (const raw of dir.text.split('\n')) {
        const line = raw.replace(/\\([\[\]_*#>+=`~-])/g, '$1').replace(/^\s*[*_]{1,2}/, '').replace(/[*_]{1,2}(\s*:)/, '$1');
        const q = line.match(/^\s*(?:Q|В|Вопрос)\s*[:.)]\s*(.+)$/i);
        const a = line.match(/^\s*(?:A|О|Ответ)\s*[:.)]\s*(.*)$/i);
        if (q) { cur = { question: plainText(q[1].replace(/[*_]+/g, '')), answer: '' }; ctx.faqs.push(cur); }
        else if (a && cur) cur.answer += (cur.answer ? '\n' : '') + a[1].trim();
        else if (cur && line.trim()) cur.answer += (cur.answer ? '\n' : '') + line.trim();
      }
      return [];
    }
    default: return [];
  }
}

// ---------- Разбор текста целиком ----------
function parseArticleText(text, { catalogUrl } = {}) {
  const { meta, body } = parseFrontMatter(text);
  const ctx = { warnings: [], images: [], faqs: [], faqMode: false, sawH1: false, h1FromBody: '', catalogUrl };
  const blocks = [];
  for (const part of splitDirectives(body)) {
    if (part.kind === 'md') blocks.push(...mdToBlocks(part.text, ctx));
    else { ctx.faqMode = false; blocks.push(...directiveToBlocks(part, ctx)); }
  }
  const faqs = ctx.faqs.map((f) => ({ question: f.question.trim(), answer: f.answer.trim() })).filter((f) => f.question && f.answer);
  if (ctx.faqs.length > faqs.length) ctx.warnings.push(`Пропущено вопросов FAQ без ответа: ${ctx.faqs.length - faqs.length}`);
  return { meta, blocks, faqs, warnings: ctx.warnings, h1FromBody: ctx.h1FromBody };
}

// ---------- Изображения: скачиваем на сервер блога ----------
const EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif' };
function saveBuffer(buf, mime, nameHint) {
  const d = new Date();
  const rel = path.join(String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'));
  const dir = path.join(config.uploadsDir, rel);
  fs.mkdirSync(dir, { recursive: true });
  const file = `${slugify(nameHint || 'image').slice(0, 40) || 'image'}-${crypto.randomBytes(4).toString('hex')}${EXT[mime] || '.jpg'}`;
  fs.writeFileSync(path.join(dir, file), buf);
  return `${config.uploadsPath}/${rel.split(path.sep).join('/')}/${file}`;
}

async function localizeImage(url, nameHint, warnings, download) {
  if (!url) return url;
  const data = url.match(/^data:(image\/[a-z+]+);base64,(.+)$/i);
  if (data) {
    if (!EXT[data[1].toLowerCase()]) { warnings.push('Изображение неподдерживаемого формата пропущено'); return ''; }
    return saveBuffer(Buffer.from(data[2], 'base64'), data[1].toLowerCase(), nameHint);
  }
  if (!download || !/^https?:\/\//i.test(url)) return url;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const mime = (res.headers.get('content-type') || '').split(';')[0].toLowerCase();
    if (!EXT[mime]) throw new Error('не изображение (' + (mime || 'неизвестный тип') + ')');
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 10 * 1024 * 1024) throw new Error('больше 10 МБ');
    return saveBuffer(buf, mime, nameHint);
  } catch (e) {
    warnings.push(`Картинку ${url} не удалось скачать (${e.message}) — оставлена внешняя ссылка`);
    return url;
  }
}

// ---------- Файлы разных форматов → текст шаблона ----------
async function docxToMarkdown(buffer) {
  const mammoth = require('mammoth');
  const TurndownService = require('turndown');
  const { gfm } = require('turndown-plugin-gfm');
  const { value: html, messages } = await mammoth.convertToHtml({ buffer }, {
    styleMap: ['p[style-name=\'Title\'] => h1:fresh', 'p[style-name=\'Заголовок\'] => h1:fresh', 'p[style-name=\'Quote\'] => blockquote:fresh', 'p[style-name=\'Цитата\'] => blockquote:fresh'],
  });
  return { md: htmlToMarkdown(html), notes: messages.filter((m) => m.type === 'error').map((m) => m.message) };
}

function htmlToMarkdown(html) {
  const TurndownService = require('turndown');
  const { gfm } = require('turndown-plugin-gfm');
  const td = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', emDelimiter: '*', strongDelimiter: '**' });
  td.use(gfm);
  // Таблицы без строки заголовков turndown оставляет HTML — превращаем первую строку в заголовок
  td.addRule('tableNoHead', {
    filter: (node) => node.nodeName === 'TABLE' && node.getElementsByTagName('th').length === 0,
    replacement: (content, node) => {
      const els = (list) => Array.prototype.slice.call(list).filter((n) => n.nodeType === 1);
      const rows = els(node.getElementsByTagName('tr')).map((tr) => els(tr.childNodes)
        .map((c) => td.turndown(c.innerHTML || '').replace(/\n+/g, ' ').replace(/\|/g, '\\|')));
      if (!rows.length) return '';
      const w = Math.max(...rows.map((r) => r.length));
      const line = (r) => '| ' + [...r, ...Array(w - r.length).fill('')].join(' | ') + ' |';
      return '\n\n' + [line(rows[0]), '|' + ' --- |'.repeat(w), ...rows.slice(1).map(line)].join('\n') + '\n\n';
    },
  });
  // В Word вставки :::блок … ::: пишутся отдельными абзацами — оставляем их как есть, без экранирования
  return td.turndown(html).replace(/^\\?(:::.*)$/gm, '$1');
}

/** Внутренний JSON блога (выгрузка/перенос между блогами) */
function fromJson(text) {
  const j = JSON.parse(text);
  const a = j.article || j;
  const blocks = (a.body && a.body.blocks) || (a.body_json && JSON.parse(a.body_json).blocks) || a.blocks || [];
  return { meta: a, blocks, faqs: a.faqs || a.faq || [], warnings: [], h1FromBody: '' };
}

// ---------- Создание статьи ----------
function findTopic(name) {
  if (!name) return null;
  const n = String(name).trim().toLowerCase().replace(/ё/g, 'е');
  return db.prepare('SELECT * FROM topics').all().find((t) => t.name.toLowerCase().replace(/ё/g, 'е') === n || t.slug === n) || null;
}
function findSubtopic(topicId, name) {
  if (!name || !topicId) return null;
  const n = String(name).trim().toLowerCase().replace(/ё/g, 'е');
  return db.prepare('SELECT * FROM subtopics WHERE topic_id = ?').all(topicId).find((s) => s.name.toLowerCase().replace(/ё/g, 'е') === n || s.slug === n) || null;
}
function uniqueSlug(base) {
  let slug = slugify(base).slice(0, 90) || 'statya';
  const root = slug; let i = 2;
  while (db.prepare('SELECT 1 FROM articles WHERE slug = ?').get(slug)) slug = `${root}-${i++}`;
  return slug;
}
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

/**
 * @param {Buffer} buffer содержимое файла
 * @param {string} filename имя файла (по расширению выбирается формат)
 * @param {{topicId?:number, subtopicId?:number, status?:'draft'|'file', downloadImages?:boolean, catalogUrl?:string}} opts
 */
async function importFile(buffer, filename, opts = {}) {
  const ext = path.extname(filename || '').toLowerCase();
  let parsed;
  const notes = [];
  if (ext === '.docx') {
    const { md, notes: n } = await docxToMarkdown(buffer);
    notes.push(...n);
    parsed = parseArticleText(md, opts);
  } else if (ext === '.json') {
    parsed = fromJson(buffer.toString('utf8'));
  } else if (ext === '.html' || ext === '.htm') {
    parsed = parseArticleText(htmlToMarkdown(buffer.toString('utf8')), opts);
  } else if (['.md', '.markdown', '.txt', ''].includes(ext)) {
    parsed = parseArticleText(buffer.toString('utf8'), opts);
  } else {
    throw new Error('Поддерживаются файлы .md, .txt, .docx, .html и .json');
  }
  const { meta, blocks, faqs } = parsed;
  const warnings = [...parsed.warnings, ...notes.slice(0, 3)];

  // Тема и подтема: выбранные на форме важнее, чем указанные в файле
  let topic = opts.topicId ? db.prepare('SELECT * FROM topics WHERE id = ?').get(opts.topicId) : null;
  if (!topic) {
    topic = findTopic(meta.topic);
    if (!topic) {
      const names = db.prepare('SELECT name FROM topics ORDER BY sort_order').all().map((t) => t.name).join(', ');
      throw new Error(meta.topic ? `Тема «${meta.topic}» не найдена. Выберите тему на форме или укажите одну из существующих: ${names}` : 'В файле не указана тема (topic) — выберите её на форме загрузки');
    }
  }
  let sub = null;
  if (opts.subtopicId) sub = db.prepare('SELECT * FROM subtopics WHERE id = ? AND topic_id = ?').get(opts.subtopicId, topic.id);
  else if (meta.subtopic) {
    sub = findSubtopic(topic.id, meta.subtopic);
    if (!sub) warnings.push(`Подтема «${meta.subtopic}» не найдена в теме «${topic.name}» — статья сохранена без подтемы`);
  }

  if (!blocks.length) throw new Error('В файле не найден текст статьи');
  const title = cut(meta.title || meta.h1 || parsed.h1FromBody || path.parse(filename || 'Статья').name, 300);

  // Картинки: из Word сохраняем всегда, внешние — скачиваем, если включено
  const dl = opts.downloadImages !== false;
  for (const b of blocks) {
    if (b.type === 'image') { b.data.url = await localizeImage(b.data.url, b.data.alt || title, warnings, dl); }
    if (b.type === 'cta' && b.data.image) b.data.image = await localizeImage(b.data.image, b.data.title, warnings, dl);
  }
  const cleanBlocks = blocks.filter((b) => b.type !== 'image' || b.data.url);
  const cover = await localizeImage(String(meta.image || '').trim(), title, warnings, dl);
  const ogImage = await localizeImage(String(meta.og_image || '').trim(), title + '-og', warnings, dl);

  const date = normalizeDateTime(meta.date || meta.published_at) || nowLocal();
  const STATUS = { draft: 'draft', published: 'published', hidden: 'hidden', 'черновик': 'draft', 'опубликовано': 'published', 'скрыто': 'hidden' };
  const status = opts.status === 'file' ? (STATUS[String(meta.status || '').trim().toLowerCase()] || 'draft') : 'draft';
  let slug = meta.slug ? slugify(meta.slug) : '';
  if (slug && db.prepare('SELECT 1 FROM articles WHERE slug = ?').get(slug)) { warnings.push(`URL «${slug}» уже занят — подобран другой`); slug = ''; }
  if (!slug) slug = uniqueSlug(title);
  if (!sub && findSubtopic(topic.id, slug)) slug = uniqueSlug(slug + '-statya');

  const related = String(meta.related || '').split(/[\s,;]+/).filter(Boolean)
    .map((s) => db.prepare('SELECT id FROM articles WHERE slug = ?').get(slugify(s.replace(/\/+$/, '').split('/').pop())))
    .filter(Boolean).map((r) => r.id);

  return {
    title, h1: cut(meta.h1 || parsed.h1FromBody || title, 300), slug, topic_id: topic.id, subtopic_id: sub ? sub.id : null,
    meta_title: cut(meta.meta_title, 300), meta_description: cut(meta.meta_description, 500),
    og_title: cut(meta.og_title, 300), og_description: cut(meta.og_description, 500), og_image: ogImage,
    excerpt: cut(meta.excerpt, 2000), image: cover, image_alt: cut(meta.image_alt, 300), published_at: date, status,
    is_popular: yes(meta.popular) ? 1 : 0, is_recommended: yes(meta.recommended) ? 1 : 0, exclude_from_new: yes(meta.exclude_from_new) ? 1 : 0,
    send_to_telegram: yes(meta.telegram) ? 1 : 0, send_to_email: yes(meta.email) ? 1 : 0,
    body_json: JSON.stringify({ time: Date.now(), blocks: cleanBlocks, version: '2.31.0' }),
    faqs: faqs.filter((f) => f.question && f.answer).slice(0, 50), related, warnings,
    stats: { blocks: cleanBlocks.length, faqs: faqs.length, images: cleanBlocks.filter((b) => b.type === 'image').length },
  };
}

// ---------- Выгрузка статьи в формат шаблона ----------
function htmlToMd(html) {
  return String(html || '')
    .replace(/<b>([\s\S]*?)<\/b>/g, '**$1**').replace(/<strong>([\s\S]*?)<\/strong>/g, '**$1**')
    .replace(/<i>([\s\S]*?)<\/i>/g, '*$1*').replace(/<em>([\s\S]*?)<\/em>/g, '*$1*')
    .replace(/<a [^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g, '[$2]($1)').replace(/<br\s*\/?>/g, ' ')
    .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}
function listToMd(items, ordered, depth = 0) {
  return (items || []).map((it, i) => {
    const content = typeof it === 'string' ? it : it.content;
    const nested = typeof it === 'object' && it.items && it.items.length ? '\n' + listToMd(it.items, ordered, depth + 1) : '';
    return `${'   '.repeat(depth)}${ordered ? (i + 1) + '.' : '-'} ${htmlToMd(content)}${nested}`;
  }).join('\n');
}

function exportMarkdown(a, faqs, relatedSlugs = []) {
  const m = [];
  const add = (k, v) => { if (v !== undefined && v !== null && String(v) !== '') m.push(`${k}: ${String(v).replace(/\n/g, ' ')}`); };
  add('title', a.title); add('h1', a.h1); add('slug', a.slug); add('topic', a.topic_name); add('subtopic', a.subtopic_name);
  add('excerpt', a.excerpt); add('meta_title', a.meta_title); add('meta_description', a.meta_description);
  add('og_title', a.og_title); add('og_description', a.og_description); add('og_image', a.og_image && absolute(a.og_image));
  add('image', a.image && absolute(a.image)); add('image_alt', a.image_alt); add('date', a.published_at); add('status', a.status);
  if (a.is_popular) add('popular', 'да'); if (a.is_recommended) add('recommended', 'да'); if (a.exclude_from_new) add('exclude_from_new', 'да');
  if (a.send_to_telegram) add('telegram', 'да'); if (a.send_to_email) add('email', 'да');
  if (relatedSlugs.length) add('related', relatedSlugs.join(', '));
  const out = ['---', ...m, '---', ''];
  let blocks = [];
  try { blocks = JSON.parse(a.body_json).blocks || []; } catch { /* */ }
  for (const b of blocks) {
    const d = b.data || {};
    switch (b.type) {
      case 'paragraph': out.push(htmlToMd(d.text), ''); break;
      case 'header': out.push(`${'#'.repeat(Math.min(Math.max(d.level || 2, 2), 4))} ${htmlToMd(d.text)}`, ''); break;
      case 'list': out.push(listToMd(d.items, d.style === 'ordered'), ''); break;
      case 'table': {
        const rows = (d.content || []).map((r) => r.map((c) => htmlToMd(c).replace(/\|/g, '\\|')));
        if (!rows.length) break;
        const w = Math.max(...rows.map((r) => r.length));
        const line = (r) => '| ' + [...r, ...Array(w - r.length).fill('')].join(' | ') + ' |';
        const head = d.withHeadings ? rows[0] : Array(w).fill('');
        out.push(line(head), '|' + ' --- |'.repeat(w), ...(d.withHeadings ? rows.slice(1) : rows).map(line), '');
        break;
      }
      case 'image': out.push(':::image', `url: ${absolute(d.url)}`, `alt: ${d.alt || ''}`, ...(d.caption ? [`caption: ${htmlToMd(d.caption)}`] : []), `align: ${d.align || 'full'}`, ':::', ''); break;
      case 'callout': out.push(`:::${d.type || 'important'}`, htmlToMd(d.text), ':::', ''); break;
      case 'cta': out.push(':::cta', `title: ${d.title || ''}`, ...(d.text ? [`text: ${htmlToMd(d.text)}`] : []), `button: ${d.buttonText || ''}`, `url: ${d.buttonUrl || ''}`, ...(d.image ? [`image: ${absolute(d.image)}`] : []), ':::', ''); break;
      case 'products': {
        const p = [':::products'];
        if (d.title) p.push(`title: ${d.title}`);
        if (d.subtitle) p.push(`subtitle: ${d.subtitle}`);
        if (d.mode === 'skus') p.push(`skus: ${d.skus}`);
        else { if (d.vendor) p.push(`vendor: ${d.vendor}`); if (d.model) p.push(`model: ${d.model}`); if (d.part) p.push(`part: ${d.part}`); if (d.partExact) p.push('exact: да'); p.push(`sort: ${d.sort || 'cheap'}`); }
        p.push(`limit: ${d.limit || 4}`);
        if (d.onlyAvailable === false) p.push('available: нет');
        if (d.allUrl) p.push(`button: ${d.allText || ''}`, `url: ${d.allUrl}`);
        p.push(':::', '');
        out.push(...p);
        break;
      }
      case 'delimiter': out.push('---', ''); break;
      default: break;
    }
  }
  if (faqs && faqs.length) {
    out.push(':::faq');
    faqs.forEach((f, i) => { out.push(`Вопрос: ${f.question}`, `Ответ: ${f.answer.replace(/\n+/g, ' ')}`); if (i < faqs.length - 1) out.push(''); });
    out.push(':::', '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}
function absolute(u) { return u && u.startsWith('/') ? config.siteUrl + u : u; }

module.exports = { importFile, parseArticleText, exportMarkdown, htmlToMarkdown };
