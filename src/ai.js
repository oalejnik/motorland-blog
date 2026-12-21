'use strict';
/**
 * Генерация статей через DeepSeek (API в формате OpenAI: https://api.deepseek.com).
 * Модель возвращает JSON, который превращается в блоки редактора и сохраняется черновиком.
 * Подойдёт и любой другой сервис с API в формате OpenAI — достаточно сменить адрес и модель в настройках.
 */
const db = require('./db');
const settings = require('./settings');
const { slugify, articleUrl, nowLocal } = require('./util');

const DEFAULT_BASE = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-chat';
const AI = 'DeepSeek';

function isConfigured() { return !!settings.get('ai_api_key'); }

async function chat(messages, { json = true, timeoutMs = 270000 } = {}) {
  const s = settings.all();
  const base = (s.ai_base_url || DEFAULT_BASE).replace(/\/+$/, '');
  const model = s.ai_model || DEFAULT_MODEL;
  const reasoner = /reasoner|r1/i.test(model);
  const body = { model, messages };
  // deepseek-chat отдаёт по умолчанию до 4K токенов — для длинной статьи этого мало, поднимаем до максимума модели
  if (/deepseek/i.test(model)) body.max_tokens = reasoner ? 32000 : 8192;
  // JSON-режим: в промпте обязательно есть слово «JSON» (требование DeepSeek). У модели рассуждений режим не включаем — ответ всё равно разбирается как JSON
  if (json && !reasoner) body.response_format = { type: 'json_object' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: 'POST', signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.ai_api_key}` },
      body: JSON.stringify(body),
    });
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`${AI} не ответил за ${Math.round(timeoutMs / 60000)} мин. Попробуйте ещё раз или уменьшите объём статьи.`);
    const c = e.cause || {};
    throw new Error(`Нет связи с ${base}: ${c.code || c.message || e.message}. Проверьте интернет на сервере и адрес API.`);
  } finally { clearTimeout(timer); }
  let data = null;
  try { data = await res.json(); } catch { /* не JSON */ }
  if (!res.ok) {
    const err = (data && data.error) || {};
    const msg = err.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new Error(`Неверный API-ключ ${AI} (${msg}). Проверьте ключ в «Настройки» → «${AI}».`);
    if (res.status === 402 || /insufficient balance|quota|billing/i.test(msg)) throw new Error(`На аккаунте ${AI} закончились средства — пополните баланс на platform.deepseek.com`);
    if (res.status === 429) throw new Error(`Слишком много запросов к ${AI}, повторите через минуту`);
    if (res.status === 503 || res.status === 500) throw new Error(`Сервер ${AI} перегружен (${msg}). Повторите через пару минут.`);
    if (res.status === 403 || err.code === 'unsupported_country_region_territory') throw new Error(`${AI} отклонил запрос (${msg}). Если сервис недоступен из вашей сети, укажите в настройках адрес совместимого API-посредника — поле «Адрес API».`);
    if (res.status === 404 || /model/i.test(msg)) throw new Error(`Модель «${body.model}» недоступна: ${msg}`);
    throw new Error(`${AI} вернул ошибку: ` + msg);
  }
  const choice = data && data.choices && data.choices[0];
  const content = choice && choice.message && choice.message.content;
  if (!content) throw new Error(`${AI} вернул пустой ответ. Попробуйте ещё раз.`);
  if (choice.finish_reason === 'length') throw new Error(`Ответ ${AI} оборвался по длине. Уменьшите объём статьи.`);
  return { content, usage: data.usage || {} };
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { /* попробуем вырезать JSON из текста */ }
  const m = String(text).replace(/<think>[\s\S]*?<\/think>/g, '').match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* */ } }
  throw new Error(`${AI} вернул ответ не в формате JSON. Попробуйте ещё раз.`);
}

// ---------- Преобразование ответа в блоки редактора ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Разрешаем в тексте только <b>, <i>, <a href> — всё остальное экранируется (финальная очистка всё равно делается при выводе) */
function inlineSafe(s) {
  let t = esc(s);
  t = t.replace(/&lt;(\/?)(b|strong|i|em)&gt;/gi, (m, sl, tag) => `<${sl}${/b|strong/i.test(tag) ? 'b' : 'i'}>`);
  t = t.replace(/&lt;a\s+href=(?:"|&quot;)([^"&]+?)(?:"|&quot;)\s*&gt;([\s\S]*?)&lt;\/a&gt;/gi, (m, href, txt) => /^(https?:\/\/|\/)/.test(href) ? `<a href="${href}">${txt}</a>` : txt);
  t = t.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>'); // на случай Markdown
  return t;
}

const CALLOUT_TYPES = { important: 'important', 'важно': 'important', attention: 'attention', warning: 'attention', 'обратите внимание': 'attention', tip: 'tip', 'совет': 'tip', 'совет моторлэнд': 'tip' };

function toBlocks(list, ctx) {
  const blocks = [];
  for (const b of Array.isArray(list) ? list : []) {
    const type = String(b.type || '').toLowerCase();
    if (type === 'paragraph' || type === 'p') {
      const text = inlineSafe(b.text);
      if (text.trim()) blocks.push({ type: 'paragraph', data: { text } });
    } else if (type === 'header' || type === 'heading' || /^h[1-6]$/.test(type)) {
      let level = parseInt(b.level || type.slice(1), 10) || 2;
      level = Math.min(Math.max(level, 2), 4);
      if (String(b.text || '').trim()) blocks.push({ type: 'header', data: { text: inlineSafe(b.text), level } });
    } else if (type === 'list' || type === 'ul' || type === 'ol') {
      const items = (b.items || []).filter((x) => String(x || '').trim()).map((x) => ({ content: inlineSafe(typeof x === 'string' ? x : x.content || x.text), meta: {}, items: [] }));
      if (items.length) blocks.push({ type: 'list', data: { style: b.style === 'ordered' || type === 'ol' ? 'ordered' : 'unordered', meta: {}, items } });
    } else if (type === 'table') {
      const rows = (Array.isArray(b.rows) ? b.rows : b.content || []).filter(Array.isArray).map((r) => r.map((c) => inlineSafe(c)));
      const head = Array.isArray(b.headers) ? b.headers.map((c) => inlineSafe(c)) : null;
      const content = head ? [head, ...rows] : rows;
      if (content.length) {
        const w = Math.max(...content.map((r) => r.length));
        blocks.push({ type: 'table', data: { withHeadings: !!head || b.withHeadings !== false, content: content.map((r) => [...r, ...Array(w - r.length).fill('')]) } });
      }
    } else if (type === 'callout') {
      const t = CALLOUT_TYPES[String(b.variant || b.kind || b.style || 'important').toLowerCase()] || 'important';
      if (String(b.text || '').trim()) blocks.push({ type: 'callout', data: { type: t, text: inlineSafe(b.text) } });
    } else if (type === 'cta' && ctx.cta) {
      blocks.push({ type: 'cta', data: { title: String(b.title || ctx.cta.title).slice(0, 120), text: String(b.text || '').slice(0, 300), buttonText: String(b.buttonText || ctx.cta.buttonText).slice(0, 40), buttonUrl: ctx.cta.url, image: '' } });
    }
  }
  return blocks;
}

// ---------- Генерация статьи ----------
const LENGTHS = { short: '4000–5000 знаков (3–4 раздела H2)', medium: '7000–9000 знаков (5–6 разделов H2)', long: '11000–14000 знаков (7–8 разделов H2 с подразделами H3)' };

function siteContext(topicId) {
  const s = settings.all();
  const arts = db.prepare(`SELECT a.title, a.slug, t.slug AS topic_slug, s.slug AS subtopic_slug FROM articles a JOIN topics t ON t.id = a.topic_id
    LEFT JOIN subtopics s ON s.id = a.subtopic_id WHERE a.status = 'published' AND a.published_at <= ?
    ORDER BY (a.topic_id = ?) DESC, a.published_at DESC LIMIT 25`).all(nowLocal(), topicId || 0);
  const links = db.prepare('SELECT title, url FROM site_links ORDER BY kind, sort_order LIMIT 30').all();
  return {
    articles: arts.map((a) => `- ${a.title}: ${articleUrl(a)}`).join('\n'),
    links: links.map((l) => `- ${l.title}: ${l.url}`).join('\n'),
    catalog: s.catalog_url,
  };
}

function buildPrompt(p, ctx) {
  const s = settings.all();
  const system = `Ты — опытный автор и SEO-редактор блога компании «${s.site_name}» (${s.main_site_url}), которая продаёт контрактные (б/у) и новые автозапчасти с доставкой по Беларуси.
Пиши на русском языке, экспертно и по делу, простыми словами для автовладельцев, без «воды» и канцелярита.
Правила:
- Не выдумывай факты о компании: цены, сроки доставки, гарантийные условия, адреса, телефоны, акции. Если нужно — пиши общо («уточните у менеджера»).
- Не выдумывай статистику, исследования и цитаты. Не упоминай конкурентов.
- Советы по безопасности формулируй осторожно и рекомендуй обращаться в сервис, когда это уместно.
- Используй ключевые слова естественно, без переспама.
- Структура: вступление 1–2 абзаца, затем разделы с заголовками H2 (при необходимости H3/H4), списки и таблицы там, где они помогают. H1 в тексте не используй.
- Внутренние ссылки: вставь 2–4 уместные ссылки HTML-тегом <a href="URL">текст</a> только на адреса из списков ниже. Не придумывай других адресов.
- В тексте можно использовать только теги <b>, <i>, <a href>. Без Markdown.
${s.ai_extra_prompt ? '\nДополнительные требования редакции:\n' + s.ai_extra_prompt + '\n' : ''}
Статьи блога, на которые можно ссылаться:
${ctx.articles || '- (пока нет)'}
Каталог и страницы сайта:
${ctx.links || '- Каталог: ' + ctx.catalog}

Ответ верни строго одним JSON-объектом такого вида:
{
  "title": "название статьи до 90 символов",
  "h1": "заголовок H1, можно чуть длиннее названия",
  "slug": "url-латиницей-через-дефис",
  "meta_title": "SEO Title до 65 символов",
  "meta_description": "SEO Description 140–160 символов, с призывом",
  "excerpt": "анонс 1–2 предложения до 250 символов",
  "blocks": [
    {"type": "paragraph", "text": "..."},
    {"type": "header", "level": 2, "text": "..."},
    {"type": "list", "style": "unordered" | "ordered", "items": ["...", "..."]},
    {"type": "table", "headers": ["...", "..."], "rows": [["...", "..."]]},
    {"type": "callout", "variant": "important" | "attention" | "tip", "text": "..."},
    {"type": "cta", "title": "...", "text": "...", "buttonText": "..."}
  ],
  "faq": [{"question": "...", "answer": "..."}]
}`;
  const user = [
    `Напиши статью для блога.`,
    `Тема статьи: ${p.subject}`,
    p.topicName ? `Раздел блога: ${p.topicName}${p.subtopicName ? ' → ' + p.subtopicName : ''}` : '',
    p.keywords ? `Ключевые слова: ${p.keywords}` : '',
    p.audience ? `Читатель: ${p.audience}` : '',
    `Объём основного текста: ${LENGTHS[p.length] || LENGTHS.medium}.`,
    p.callouts ? 'Добавь 2–3 акцентных блока: «Важно» (important), «Обратите внимание» (attention), «Совет Моторлэнд» (tip).' : 'Акцентные блоки (callout) не используй.',
    p.table ? 'Добавь хотя бы одну полезную таблицу (сравнение, признаки → причины, интервалы и т. п.).' : '',
    p.cta ? `Ближе к концу добавь один блок cta, который предлагает подобрать запчасть в каталоге (ссылку подставит система).` : 'Блок cta не используй.',
    p.faq ? `Добавь ${p.faqCount || 4} вопроса(ов) в faq с развёрнутыми ответами (2–4 предложения).` : 'Раздел faq оставь пустым массивом.',
    p.notes ? `Дополнительно: ${p.notes}` : '',
  ].filter(Boolean).join('\n');
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

function uniqueSlug(base) {
  let slug = slugify(base).slice(0, 80) || 'statya';
  let i = 2;
  const root = slug;
  while (db.prepare('SELECT 1 FROM articles WHERE slug = ?').get(slug)) slug = `${root}-${i++}`;
  return slug;
}

const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; };

async function generateArticle(p) {
  const topic = db.prepare('SELECT * FROM topics WHERE id = ?').get(p.topicId);
  if (!topic) throw new Error('Выберите основную тему');
  const sub = p.subtopicId ? db.prepare('SELECT * FROM subtopics WHERE id = ? AND topic_id = ?').get(p.subtopicId, topic.id) : null;
  if (!String(p.subject || '').trim()) throw new Error('Опишите, о чём должна быть статья');
  const s = settings.all();
  const ctx = siteContext(topic.id);
  const { content, usage } = await chat(buildPrompt({ ...p, topicName: topic.name, subtopicName: sub && sub.name }, ctx));
  const j = parseJson(content);
  const cta = p.cta ? { title: 'Нужна запчасть?', buttonText: 'Перейти в каталог', url: p.ctaUrl || s.catalog_url } : null;
  const blocks = toBlocks(j.blocks, { cta });
  if (blocks.length < 3) throw new Error(`${AI} вернул слишком короткую статью. Попробуйте ещё раз.`);
  const title = cut(j.title || p.subject, 300);
  return {
    title, h1: cut(j.h1 || title, 300), slug: uniqueSlug(j.slug || title), topic_id: topic.id, subtopic_id: sub ? sub.id : null,
    meta_title: cut(j.meta_title || title, 300), meta_description: cut(j.meta_description || j.excerpt, 500), excerpt: cut(j.excerpt, 2000),
    body_json: JSON.stringify({ time: Date.now(), blocks, version: '2.31.0' }),
    faqs: (Array.isArray(j.faq) ? j.faq : []).filter((f) => f && f.question && f.answer).slice(0, 12).map((f) => ({ question: cut(f.question, 1000), answer: String(f.answer).trim().slice(0, 5000) })),
    usage,
  };
}

/** SEO-поля по готовому тексту статьи */
async function suggestSeo({ title, text }) {
  const s = settings.all();
  const { content, usage } = await chat([
    { role: 'system', content: `Ты — SEO-редактор блога «${s.site_name}» об автозапчастях и ремонте авто. Пиши по-русски, без кликбейта и выдуманных фактов. Верни JSON: {"meta_title": "до 60 символов, с главным ключом в начале", "meta_description": "140–160 символов, отражает пользу статьи, с мягким призывом", "excerpt": "анонс 1–2 предложения до 220 символов"}` },
    { role: 'user', content: `Название: ${title}\n\nТекст статьи:\n${String(text || '').slice(0, 12000)}` },
  ], { timeoutMs: 90000 });
  const j = parseJson(content);
  return { meta_title: cut(j.meta_title, 120), meta_description: cut(j.meta_description, 300), excerpt: cut(j.excerpt, 400), usage };
}

async function testConnection() {
  const { content } = await chat([{ role: 'system', content: 'Ответь JSON: {"ok": true, "text": "короткое приветствие на русском"}' }, { role: 'user', content: 'Проверка связи' }], { timeoutMs: 60000 });
  return parseJson(content).text || 'OK';
}

module.exports = { AI, DEFAULT_BASE, DEFAULT_MODEL, isConfigured, generateArticle, suggestSeo, testConnection, toBlocks, inlineSafe };
