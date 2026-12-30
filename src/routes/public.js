'use strict';
const express = require('express');
const db = require('../db');
const config = require('../config');
const settings = require('../settings');
const m = require('../models');
const { renderBody } = require('../render');
const { blogUrl, absUrl, nowLocal, topicUrl, subtopicUrl, articleUrl, tagTone } = require('../util');

const router = express.Router();
const B = config.basePath;

const crumbsBase = () => {
  const s = settings.all();
  return [{ title: 'Главная', url: s.main_site_url }, { title: 'Блог', url: blogUrl() }];
};

function pageNum(req) { const p = parseInt(req.query.page, 10); return p > 1 ? p : 1; }

function pagination(total, perPage, page, makeUrl) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (pages <= 1) return null;
  const list = [];
  for (let i = 1; i <= pages; i++) {
    if (i === 1 || i === pages || Math.abs(i - page) <= 2) list.push({ n: i, url: makeUrl(i), current: i === page });
    else if (list[list.length - 1] && list[list.length - 1].n !== '…') list.push({ n: '…' });
  }
  return { pages, page, list, prev: page > 1 ? makeUrl(page - 1) : null, next: page < pages ? makeUrl(page + 1) : null };
}

function withQuery(base, params) {
  const usp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (k === 'page' && (v === 1 || v === '1')) continue;
    usp.set(k, v);
  }
  const str = usp.toString();
  return base + (str ? '?' + str : '');
}

// Корень сайта → главная блога
if (B &&
    !config.servicePath)
{
  router.get('/', (req, res) => res.redirect(301, blogUrl()));
}

// Цвет метки рубрики для карточек: toneOf(topic_id, topic_name)
router.use((req, res, next) => {
  let map = null;
  res.locals.toneOf = (id, name) => {
    if (!map) { map = {}; db.prepare('SELECT id, tag_tone FROM topics').all().forEach((t) => { map[t.id] = t.tag_tone; }); }
    return tagTone(name, map[id]);
  };
  next();
});

// Завершающий слэш для страниц блога
router.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const p = req.path;
  const inBlog = B ? (p === B || p.startsWith(B + '/')) : true;
  if (inBlog && !p.endsWith('/') && !/\.[a-z0-9]+$/i.test(p) && !p.startsWith('/admin') && !p.startsWith('/static') && !p.startsWith('/uploads')) {
    return res.redirect(301, p + '/' + req.url.slice(p.length));
  }
  next();
});

function common() {
  const s = settings.all();
  return {
    sidebarTopics: m.sidebarTopics(),
    sidePopular: s.show_popular === '1' ? m.publishedArticles({ popular: true, order: 'popular', limit: 6 }).items : [],
  };
}

function popularList(limit) {
  return m.publishedArticles({ popular: true, order: 'popular', limit }).items;
}

// ---------- Главная блога ----------
router.get(blogUrl(), (req, res) => {
  const s = settings.all();
  const perPage = parseInt(s.per_page, 10) || 12;
  const page = pageNum(req);
  const tab = req.query.tab === 'recommended' ? 'recommended' : 'all';
  const topics = m.listTopics({ visibleOnly: true });
  const topic = req.query.topic ? topics.find((t) => t.slug === req.query.topic) : null;

  const list = m.publishedArticles({ recommended: tab === 'recommended', topicId: topic && topic.id, limit: perPage, offset: (page - 1) * perPage });
  const newest = s.show_new === '1' ? m.publishedArticles({ excludeNew: true, limit: parseInt(s.new_count, 10) || 4 }).items : [];
  const popular = s.show_popular === '1' ? popularList(parseInt(s.popular_count, 10) || 4) : [];
  const filtered = tab !== 'all' || topic || page > 1;

  res.render('public/home', {
    ...common(),
    meta: {
      title: s.home_meta_title + (page > 1 ? ` — страница ${page}` : ''),
      description: s.home_meta_description,
      canonical: absUrl(withQuery(blogUrl(), { tab: tab === 'recommended' ? 'recommended' : '', topic: topic ? topic.slug : '', page })),
      robots: tab !== 'all' || topic ? 'noindex, follow' : null,
    },
    crumbs: null,
    topics, tab, topic, list: list.items, total: list.total, newest, popular, filtered,
    pager: pagination(list.total, perPage, page, (p) => withQuery(blogUrl(), { tab: tab === 'recommended' ? 'recommended' : '', topic: topic ? topic.slug : '', page: p }) + '#all-articles'),
  });
});

// ---------- Популярное / Рекомендуем ----------
function specialPage(kind) {
  return (req, res) => {
    const s = settings.all();
    const perPage = parseInt(s.per_page, 10) || 12;
    const page = pageNum(req);
    const list = m.publishedArticles({ popular: kind === 'popular', recommended: kind === 'recommended', order: kind === 'popular' ? 'popular' : 'date', limit: perPage, offset: (page - 1) * perPage });
    const pfx = kind + '_page_';
    const url = blogUrl(kind + '/');
    res.render('public/list', {
      ...common(),
      meta: { title: s[pfx + 'meta_title'], description: s[pfx + 'meta_description'], canonical: absUrl(withQuery(url, { page })) },
      crumbs: [...crumbsBase(), { title: s[pfx + 'h1'] }],
      h1: s[pfx + 'h1'], description: s[pfx + 'description'],
      list: list.items, total: list.total, subtopics: null, activeKind: kind,
      pager: pagination(list.total, perPage, page, (p) => withQuery(url, { page: p })),
    });
  };
}
router.get(blogUrl('popular/'), specialPage('popular'));
router.get(blogUrl('recommended/'), specialPage('recommended'));

// ---------- Поиск ----------
router.get(blogUrl('search/'), (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const page = pageNum(req);
  const perPage = 20;
  const r = q ? m.searchArticles(q, { limit: perPage, offset: (page - 1) * perPage }) : { items: [], total: 0 };
  res.render('public/search', {
    ...common(),
    meta: { title: q ? `Поиск: ${q} — блог Моторлэнд` : 'Поиск по блогу', robots: 'noindex, follow' },
    crumbs: [...crumbsBase(), { title: 'Поиск' }],
    q, list: r.items, total: r.total,
    pager: pagination(r.total, perPage, page, (p) => withQuery(blogUrl('search/'), { q, page: p })),
  });
});

// ---------- Подписка, подтверждение, отписка ----------
const mailer = require('../mailer');
const subscribeHits = new Map();
router.post(blogUrl('subscribe/'), async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const wantsJson = (req.get('accept') || '').includes('application/json');
  const reply = (ok, message) => {
    if (wantsJson) return res.status(ok ? 200 : 400).json({ ok, message });
    const back = (req.get('referer') || blogUrl()).split('#')[0].replace(/[?&]subscribed=[^&]*/, '');
    res.redirect(back + (back.includes('?') ? '&' : '?') + 'subscribed=' + (ok ? '1' : '0') + '&msg=' + encodeURIComponent(message) + '#subscribe');
  };
  if (req.body.website) return reply(true, 'Спасибо!'); // ловушка для ботов: поле скрыто от людей
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) return reply(false, 'Проверьте адрес электронной почты.');
  const ip = req.ip;
  const hit = subscribeHits.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - hit.t > 3600 * 1000) { hit.n = 0; hit.t = Date.now(); }
  if (++hit.n > 10) return reply(false, 'Слишком много попыток. Попробуйте через час.');
  subscribeHits.set(ip, hit);
  const r = await mailer.subscribe(email);
  reply(r.ok, r.message);
});

function messagePage(res, { title, text, form = null, status = 200 }) {
  res.status(status).render('public/message', { ...common(), meta: { title: `${title} — блог ${settings.get('site_name')}`, robots: 'noindex, nofollow' }, crumbs: null, title, text, form });
}

router.get(blogUrl('subscribe/confirm/'), (req, res) => {
  const sub = mailer.confirm(req.query.t);
  if (!sub) return messagePage(res, { title: 'Ссылка недействительна', text: 'Возможно, адрес уже удалён из рассылки. Подпишитесь заново — форма есть на любой странице блога.', status: 404 });
  messagePage(res, { title: 'Подписка подтверждена', text: `Спасибо! Теперь новые статьи блога будут приходить на ${sub.email}.` });
});

router.get(blogUrl('unsubscribe/'), (req, res) => {
  const sub = mailer.findByToken(req.query.t);
  if (!sub) return messagePage(res, { title: 'Ссылка недействительна', text: 'Адрес не найден в списке рассылки.', status: 404 });
  if (sub.status === 'unsubscribed') return messagePage(res, { title: 'Вы уже отписались', text: `Письма на ${sub.email} больше не приходят.` });
  messagePage(res, { title: 'Отписаться от рассылки?', text: `Мы перестанем присылать письма на ${sub.email}.`, form: { action: blogUrl('unsubscribe/') + '?t=' + encodeURIComponent(req.query.t), button: 'Отписаться' } });
});

// POST — кнопка на странице и «отписка в один клик» из почтовых сервисов (заголовок List-Unsubscribe-Post)
router.post(blogUrl('unsubscribe/'), (req, res) => {
  const sub = mailer.unsubscribe(req.query.t);
  if (req.body && req.body['List-Unsubscribe'] === 'One-Click') return res.status(sub ? 200 : 404).send(sub ? 'OK' : 'Not found');
  if (!sub) return messagePage(res, { title: 'Ссылка недействительна', text: 'Адрес не найден в списке рассылки.', status: 404 });
  messagePage(res, { title: 'Вы отписались', text: `Письма на ${sub.email} больше не будут приходить. Передумаете — подпишитесь снова на любой странице блога.` });
});

// ---------- Sitemap / robots ----------
router.get(`${config.servicePath}/sitemap.xml`, (req, res) => {
  const now = nowLocal();
  const urls = [{ loc: blogUrl() }, { loc: blogUrl('popular/') }, { loc: blogUrl('recommended/') }];
  for (const t of m.listTopics({ visibleOnly: true })) urls.push({ loc: topicUrl(t) });
  for (const s of m.listSubtopics({ visibleOnly: true })) if (s.published_count) urls.push({ loc: subtopicUrl(s.topic_slug, s.slug) });
  const arts = db.prepare(`SELECT a.slug, a.updated_at, a.published_at, t.slug AS topic_slug, s.slug AS subtopic_slug FROM articles a
    JOIN topics t ON t.id = a.topic_id LEFT JOIN subtopics s ON s.id = a.subtopic_id
    WHERE a.status = 'published' AND a.published_at <= ?`).all(now);
  for (const a of arts) urls.push({ loc: articleUrl(a), lastmod: (a.updated_at > a.published_at ? a.updated_at : a.published_at).slice(0, 10) });
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map((u) => `  <url><loc>${absUrl(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`).join('\n') + '\n</urlset>\n');
});

if (!config.servicePath)
{
  router.get('/robots.txt', (req, res) =>
  {
    res.type('text/plain').send(`User-agent: *\nDisallow: /admin/\nDisallow: ${blogUrl('search/')}\nAllow: /\n\nSitemap: ${config.siteUrl}/sitemap.xml\n`);
  });
}

// ---------- Статья ----------
function renderArticle(res, article, { preview = false } = {}) {
  const s = settings.all();
  const body = renderBody(article.body_json);
  const faqs = m.getFaqs(article.id);
  const crumbs = [...crumbsBase(), { title: article.topic_name, url: topicUrl({ slug: article.topic_slug }) }];
  if (article.subtopic_id) crumbs.push({ title: article.subtopic_name, url: subtopicUrl(article.topic_slug, article.subtopic_slug) });
  crumbs.push({ title: article.h1 || article.title });
  const title = article.meta_title || article.title;
  const description = article.meta_description || article.excerpt;
  const image = article.og_image || article.image;
  res.render('public/article', {
    ...common(),
    meta: {
      title, description, canonical: absUrl(article.url), robots: preview ? 'noindex, nofollow' : null,
      og: { type: 'article', title: article.og_title || title, description: article.og_description || description, image: image ? absUrl(image) : '' },
    },
    crumbs, article, body, faqs, preview,
    related: m.relatedArticles(article, 4),
    popular: popularList(parseInt(s.popular_count, 10) || 4).filter((p) => p.id !== article.id),
  });
}

function listingPage(res, req, { topic, subtopic }) {
  const s = settings.all();
  const perPage = parseInt(s.per_page, 10) || 12;
  const page = pageNum(req);
  const list = m.publishedArticles({ topicId: topic.id, subtopicId: subtopic && subtopic.id, limit: perPage, offset: (page - 1) * perPage });
  const subtopics = m.listSubtopics({ topicId: topic.id, visibleOnly: true });
  const crumbs = [...crumbsBase()];
  let url, h1, description, meta;
  if (subtopic) {
    url = subtopicUrl(topic.slug, subtopic.slug);
    crumbs.push({ title: topic.name, url: topicUrl(topic) }, { title: subtopic.name });
    h1 = subtopic.h1 || subtopic.name;
    description = subtopic.description;
    meta = { title: subtopic.meta_title || `${subtopic.name} — ${topic.name} | Блог Моторлэнд`, description: subtopic.meta_description || subtopic.description };
  } else {
    url = topicUrl(topic);
    crumbs.push({ title: topic.name });
    h1 = topic.h1 || topic.name;
    description = topic.short_description;
    meta = { title: topic.meta_title || `${topic.name} | Блог Моторлэнд`, description: topic.meta_description || topic.short_description };
  }
  meta.canonical = absUrl(withQuery(url, { page }));
  if (page > 1) meta.title += ` — страница ${page}`;
  res.render('public/list', {
    ...common(), meta, crumbs, h1, description, topic, subtopic, subtopics,
    list: list.items, total: list.total, activeKind: null,
    pager: pagination(list.total, perPage, page, (p) => withQuery(url, { page: p })),
  });
}

router.get(blogUrl(':topic/'), (req, res, next) => {
  const topic = m.getTopicBySlug(req.params.topic);
  if (!topic || !topic.is_visible) return next();
  listingPage(res, req, { topic });
});

router.get(blogUrl(':topic/:second/'), (req, res, next) => {
  const topic = m.getTopicBySlug(req.params.topic);
  if (!topic) return next();
  const sub = m.getSubtopicBySlug(topic.id, req.params.second);
  if (sub && sub.is_visible && topic.is_visible) return listingPage(res, req, { topic, subtopic: sub });
  const article = m.findPublishedArticle(topic.id, null, req.params.second);
  if (article) return renderArticle(res, article);
  next();
});

router.get(blogUrl(':topic/:sub/:slug/'), (req, res, next) => {
  const topic = m.getTopicBySlug(req.params.topic);
  if (!topic) return next();
  const sub = m.getSubtopicBySlug(topic.id, req.params.sub);
  if (!sub) return next();
  const article = m.findPublishedArticle(topic.id, sub.id, req.params.slug);
  if (!article) return next();
  renderArticle(res, article);
});

router.renderArticle = renderArticle;
module.exports = router;
