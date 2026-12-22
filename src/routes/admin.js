'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const db = require('../db');
const config = require('../config');
const auth = require('../auth');
const settings = require('../settings');
const m = require('../models');
const { renderBody } = require('../render');
const telegram = require('../telegram');
const mailer = require('../mailer');
const ai = require('../ai');
const { slugify, normalizeDateTime, nowLocal, blogUrl, articleUrl, topicUrl, subtopicUrl, formatDate } = require('../util');

const router = express.Router();
const { adminPath } = config;
const reserved = ['popular', 'recommended', 'search', 'subscribe', 'unsubscribe', 'admin', 'static', 'uploads', 'page', 'sitemap-xml'];

if (config.servicePath)
{
  reserved.push('m');
}

router.use(auth.loadSession);
router.use((req, res, next) => {
  res.locals.user = req.user;
  res.locals.csrf = req.csrf;
  res.locals.flash = req.cookies.ml_flash ? decodeURIComponent(req.cookies.ml_flash) : null;

  if (req.cookies.ml_flash)
  {
    res.clearCookie('ml_flash', { path: adminPath });
  }

  res.locals.nav = req.path.split('/')[1] || 'dashboard';
  res.locals.currentPath = `${req.baseUrl}${req.path}`;
  res.locals.appVersion = require('../../package.json').version;
  res.set('X-Robots-Tag', 'noindex, nofollow');
  res.set('Cache-Control', 'no-store');
  next();
});

function flash(res, msg)
{
  res.cookie('ml_flash', encodeURIComponent(msg), {
    path: adminPath, httpOnly: true, sameSite: 'lax', secure: config.secureCookies
  });
}

const int = (v, d = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; };
const bool = (v) => (v === '1' || v === 'on' || v === true ? 1 : 0);
const str = (v, max = 5000) => String(v ?? '').trim().slice(0, max);
const arr = (v) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

// ---------- Вход ----------
router.get('/login', (req, res) =>
{
  if (req.user)
  {
    return res.redirect(`${adminPath}/`);
  }

  res.render('admin/login', { error: null, next: req.query.next || `${adminPath}/` });
});

const loginAttempts = new Map();
router.post('/login', (req, res) =>
{
  const ip = req.ip;
  const a = loginAttempts.get(ip) || { n: 0, t: Date.now() };

  if (Date.now() - a.t > 15 * 60 * 1000)
  {
    a.n = 0;
    a.t = Date.now();
  }

  if (a.n >= 10)
  {
    return res.status(429).render('admin/login', { error: 'Слишком много попыток. Попробуйте через 15 минут.', next: `${adminPath}/` });
  }

  const token = auth.login(req.body.username, req.body.password);

  if (!token)
  {
    a.n++;
    loginAttempts.set(ip, a);

    return res.status(401).render('admin/login', { error: 'Неверный логин или пароль', next: req.body.next || `${adminPath}/` });
  }
  loginAttempts.delete(ip);
  res.cookie(auth.COOKIE, token, auth.cookieOpts());
  const next = String(req.body.next || '');
  const target = next.startsWith(`${adminPath}/`) ? new URL(next, config.siteUrl) : null;

  if (target?.pathname.startsWith(`${adminPath}/`))
  {
    return res.redirect(`${target.pathname}${target.search}`);
  }

  res.redirect(`${adminPath}/`);
});

router.use(auth.requireAuth);

// ---------- Загрузка изображений ----------
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const d = new Date();
    const dir = path.join(config.uploadsDir, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'));
    require('fs').mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif' }[file.mimetype] || '';
    const base = slugify(path.parse(file.originalname).name).slice(0, 50) || 'image';
    cb(null, `${base}-${crypto.randomBytes(4).toString('hex')}${ext}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'].includes(file.mimetype)),
});

router.post('/api/upload', (req, res) => {
  upload.single('image')(req, res, (err) => {
    if (req.get('x-csrf-token') !== req.csrf) { if (req.file) require('fs').unlink(req.file.path, () => {}); return res.status(403).json({ success: 0, error: 'Сессия устарела, обновите страницу' }); }
    if (err) return res.status(400).json({ success: 0, error: err.code === 'LIMIT_FILE_SIZE' ? 'Файл больше 10 МБ' : err.message });
    if (!req.file) return res.status(400).json({ success: 0, error: 'Поддерживаются JPG, PNG, WebP, GIF, AVIF' });
    const rel = path.relative(config.uploadsDir, req.file.path).split(path.sep).join('/');
    res.json({ success: 1, file: { url: `${config.uploadsPath}/${rel}` } });
  });
});

// ---------- Загрузка статьи из файла (multipart, поэтому CSRF проверяем после разбора формы) ----------
const importer = require('../importer');
const memUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });
router.post('/articles/import', (req, res) => {
  memUpload.single('file')(req, res, async (err) => {
    if (!req.body || req.body._csrf !== req.csrf) return res.status(403).send('Сессия устарела. Обновите страницу и повторите действие.');
    const back = (msg) =>
    {
      flash(res, msg);
      res.redirect(`${adminPath}/articles/import`);
    };
    if (err) return back(err.code === 'LIMIT_FILE_SIZE' ? 'Файл больше 25 МБ' : 'Ошибка загрузки: ' + err.message);
    let buffer = req.file && req.file.buffer;
    let name = req.file && req.file.originalname;
    if ((!buffer || !buffer.length) && String(req.body.text || '').trim()) { buffer = Buffer.from(String(req.body.text)); name = 'статья.md'; }
    if (!buffer || !buffer.length) return back('Выберите файл или вставьте текст статьи');
    try {
      name = Buffer.from(name, 'latin1').toString('utf8'); // multer отдаёт имя в latin1
      const item = await importer.importFile(buffer, name, {
        topicId: int(req.body.topic_id) || null, subtopicId: int(req.body.subtopic_id) || null,
        status: req.body.status === 'file' ? 'file' : 'draft', downloadImages: req.body.download_images === '1', catalogUrl: settings.get('catalog_url'),
      });
      const rendered = renderBody(item.body_json);
      item.body_text = [rendered.text, item.faqs.map((f) => f.question + ' ' + f.answer).join(' ')].join(' ');
      item.send_to_telegram = 0; item.send_to_email = 0; // отправка — только кнопками в редакторе
      if (item.is_popular) item.popular_order = (db.prepare('SELECT MAX(popular_order) AS n FROM articles WHERE is_popular = 1').get().n || 0) + 1;
      else item.popular_order = 0;
      const id = db.transaction(() => {
        const nid = db.prepare(`INSERT INTO articles(title, h1, topic_id, subtopic_id, slug, meta_title, meta_description, og_title, og_description, og_image, excerpt, image, image_alt,
          published_at, body_json, body_text, status, is_popular, popular_order, is_recommended, exclude_from_new, send_to_telegram, send_to_email)
          VALUES (@title, @h1, @topic_id, @subtopic_id, @slug, @meta_title, @meta_description, @og_title, @og_description, @og_image, @excerpt, @image, @image_alt,
          @published_at, @body_json, @body_text, @status, @is_popular, @popular_order, @is_recommended, @exclude_from_new, @send_to_telegram, @send_to_email)`).run(item).lastInsertRowid;
        item.faqs.forEach((f, i) => db.prepare('INSERT INTO faqs(article_id, question, answer, sort_order) VALUES (?, ?, ?, ?)').run(nid, f.question, f.answer, i));
        item.related.forEach((rid, i) => db.prepare('INSERT OR IGNORE INTO related_articles(article_id, related_id, sort_order) VALUES (?, ?, ?)').run(nid, rid, i));
        return nid;
      })();
      let msg = `Статья загружена${item.status === 'draft' ? ' черновиком' : ''}: блоков — ${item.stats.blocks}, вопросов FAQ — ${item.faqs.length}, изображений — ${item.stats.images}.`;
      if (item.warnings.length) msg += ' Обратите внимание: ' + item.warnings.slice(0, 5).join('; ') + '.';
      flash(res, msg);
      res.redirect(`${adminPath}/articles/${id}`);
    } catch (e) {
      console.error('[import]', e.message);
      back('Статья не загружена: ' + e.message);
    }
  });
});

router.use(auth.checkCsrf);

router.post('/logout', (req, res) => {
  auth.logout(req.sessionToken);
  res.clearCookie(auth.COOKIE, { path: adminPath });
  res.redirect(`${adminPath}/login`);
});

// Поиск ссылок для редактора (статьи, темы, подтемы, каталог, страницы)
router.get('/api/link-search', (req, res) => {
  const q = String(req.query.q || '').toLowerCase().replace(/ё/g, 'е');
  const like = '%' + q + '%';
  const out = [];
  for (const t of db.prepare(`SELECT * FROM topics WHERE lower_ru(name) LIKE ? ORDER BY sort_order LIMIT 10`).all(like)) out.push({ type: 'Тема', title: t.name, url: topicUrl(t) });
  for (const s of db.prepare(`SELECT s.*, t.slug AS topic_slug, t.name AS topic_name FROM subtopics s JOIN topics t ON t.id = s.topic_id WHERE lower_ru(s.name || ' ' || t.name) LIKE ? LIMIT 10`).all(like)) out.push({ type: 'Подтема', title: `${s.topic_name} → ${s.name}`, url: subtopicUrl(s.topic_slug, s.slug) });
  for (const a of db.prepare(`SELECT a.*, t.slug AS topic_slug, s.slug AS subtopic_slug FROM articles a JOIN topics t ON t.id = a.topic_id LEFT JOIN subtopics s ON s.id = a.subtopic_id WHERE lower_ru(a.title || ' ' || a.h1) LIKE ? ORDER BY a.published_at DESC LIMIT 15`).all(like)) out.push({ type: a.status === 'published' ? 'Статья' : 'Статья (не опубл.)', title: a.title, url: articleUrl(a) });
  for (const l of db.prepare(`SELECT * FROM site_links WHERE lower_ru(title || ' ' || url) LIKE ? ORDER BY kind, sort_order LIMIT 15`).all(like)) out.push({ type: l.kind === 'catalog' ? 'Каталог' : 'Страница сайта', title: l.title, url: l.url });
  out.push({ type: 'Раздел', title: 'Блог — главная', url: blogUrl() }, { type: 'Раздел', title: 'Популярное', url: blogUrl('popular/') }, { type: 'Раздел', title: 'Рекомендуем', url: blogUrl('recommended/') });
  res.json(out.filter((o) => !q || o.title.toLowerCase().replace(/ё/g, 'е').includes(q) || o.type !== 'Раздел'));
});

// ---------- Товары из фида (для блока «Подборка запчастей») ----------
const feed = require('../feed');
router.get('/api/products/suggest', (req, res) => {
  res.json(feed.suggest(String(req.query.field || ''), { vendor: str(req.query.vendor, 100), model: str(req.query.model, 200), q: str(req.query.q, 100) }));
});
router.post('/api/products/preview', (req, res) => {
  const r = feed.selectProducts(req.body || {});
  const s = settings.all();
  res.json({ total: r.total, currency: s.currency_label, items: r.items.map((p) => ({ id: p.id, vendor_code: p.vendor_code, name: p.name, price: p.price, picture: p.picture, available: p.available, vendor: p.vendor, model: p.model, url: p.url })), feedEmpty: !db.prepare('SELECT 1 FROM products LIMIT 1').get() });
});

router.get('/feed', (req, res) => res.render('admin/feed', { title: 'Товарный фид', st: feed.status() }));
router.post('/feed', (req, res) => {
  const hours = Math.min(Math.max(parseFloat(req.body.feed_interval_hours) || 0, 0), 168);
  settings.setMany({
    feed_url: str(req.body.feed_url, 1000), feed_interval_hours: hours,
    cart_script_url: str(req.body.cart_script_url, 1000),
    cart_id_field: req.body.cart_id_field === 'vendor_code' ? 'vendor_code' : 'id',
    currency_label: str(req.body.currency_label, 20), products_title: str(req.body.products_title, 200),
  });
  if (req.body._import) {
    feed.importFeed().catch(() => {});
    return res.redirect(`${adminPath}/feed`);
  }
  flash(res, 'Настройки фида сохранены');
  res.redirect(`${adminPath}/feed`);
});
router.post('/feed/import', (req, res) => {
  feed.importFeed().catch(() => {});
  res.redirect(`${adminPath}/feed`);
});
router.get('/api/feed/status', (req, res) => res.json(feed.status()));

// ---------- E-mail рассылка ----------
router.get('/mail', (req, res) => {
  const counts = db.prepare(`SELECT SUM(status='active') AS active, SUM(status='pending') AS pending, SUM(status='unsubscribed') AS unsub FROM subscribers`).get();
  res.render('admin/mail', { title: 'E-mail рассылка', st: mailer.status(), counts, digestCount: mailer.digestArticles().length,
    sum: mailer.summary(30), tracking: mailer.trackingEnabled() });
});
router.post('/mail', async (req, res) => {
  const b = req.body;
  const vals = {
    smtp_host: str(b.smtp_host, 200), smtp_port: String(int(b.smtp_port, 465)), smtp_secure: bool(b.smtp_secure), smtp_user: str(b.smtp_user, 200),
    mail_from_name: str(b.mail_from_name, 100), mail_from_email: str(b.mail_from_email, 200), mail_reply_to: str(b.mail_reply_to, 200),
    mail_rate_per_minute: String(Math.min(Math.max(parseFloat(b.mail_rate_per_minute) || 20, 1), 600)),
    double_optin: bool(b.double_optin), confirm_subject: str(b.confirm_subject, 200),
    digest_enabled: bool(b.digest_enabled), digest_weekday: String(Math.min(Math.max(int(b.digest_weekday, 4), 1), 7)), digest_hour: String(Math.min(Math.max(int(b.digest_hour, 10), 0), 23)),
    digest_max: String(Math.min(Math.max(int(b.digest_max, 6), 1), 20)), digest_subject: str(b.digest_subject, 200), digest_intro: str(b.digest_intro, 1000),
  };
  if (b.smtp_pass && !String(b.smtp_pass).startsWith('••')) vals.smtp_pass = String(b.smtp_pass).slice(0, 300);
  if (b.smtp_pass === '') vals.smtp_pass = '';
  settings.setMany(vals);
  if (b._test) {
    const to = str(b.test_to, 200);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) flash(res, 'Настройки сохранены. Укажите адрес для тестового письма.');
    else {
      try { await mailer.sendTest(to); flash(res, `Настройки сохранены. Тестовое письмо отправлено на ${to} — проверьте «Входящие» и «Спам».`); }
      catch (e) { flash(res, 'Настройки сохранены, но письмо не отправлено: ' + e.message); }
    }
  } else flash(res, 'Настройки рассылки сохранены');
  res.redirect(`${adminPath}/mail`);
});
router.post('/mail/digest', (req, res) => {

  if (!mailer.isConfigured())
  {
    flash(res, 'Сначала настройте SMTP');

    return res.redirect(`${adminPath}/mail`);
  }

  const r = mailer.sendDigestNow();
  flash(res, r.skipped ? 'Новых статей с прошлого дайджеста нет — письмо не создано' : `Дайджест (${r.articles} стат.) поставлен в рассылку: ${r.total} получателей`);
  res.redirect(`${adminPath}/mail`);
});
router.post('/mail/campaigns/:id/:action', (req, res) => {
  if (['pause', 'resume', 'cancel'].includes(req.params.action)) mailer.setCampaignStatus(int(req.params.id), req.params.action);
  res.redirect(`${adminPath}/mail#campaigns`);
});
router.get('/api/mail/status', (req, res) => res.json(mailer.status()));
router.get('/mail/campaigns/:id', (req, res, next) => {
  const c = mailer.getCampaign(int(req.params.id));
  if (!c) return next();
  const filter = ['opened', 'clicked', 'unopened'].includes(req.query.f) ? req.query.f : '';
  res.render('admin/mail-campaign', {
    title: 'Рассылка: ' + c.subject, c, stats: mailer.campaignStats(c.id), links: mailer.campaignLinks(c.id),
    recipients: mailer.campaignRecipients(c.id, filter), filter,
    article: c.article_id ? m.getArticle(c.article_id) : null,
  });
});
router.get('/mail/campaigns-html', (req, res) => res.render('admin/_campaigns', { list: mailer.campaigns() }));
router.get('/mail/preview', (req, res, next) => {
  const html = mailer.preview(String(req.query.type || 'digest'), int(req.query.id));
  if (!html) return next();
  res.set('Content-Security-Policy', "script-src 'none'").type('html').send(html);
});

// ---------- Telegram ----------
router.get('/telegram', (req, res) => {
  const recent = db.prepare(`SELECT id, title, tg_sent_at, tg_error, tg_attempts, status, published_at FROM articles WHERE send_to_telegram = 1 ORDER BY CASE WHEN tg_sent_at = '' THEN 0 ELSE 1 END, tg_sent_at DESC, published_at DESC LIMIT 15`).all();
  res.render('admin/telegram', { title: 'Telegram', recent, now: nowLocal(), maxAttempts: telegram.MAX_ATTEMPTS, publicSite: telegram.isPublicUrl(config.siteUrl) });
});
router.post('/telegram', async (req, res) => {
  const b = req.body;
  const vals = {
    tg_button_show: bool(b.tg_button_show), tg_channel_url: str(b.tg_channel_url, 300), tg_button_text: str(b.tg_button_text, 100), tg_button_note: str(b.tg_button_note, 200),
    tg_chat_id: str(b.tg_chat_id, 100), tg_title_source: b.tg_title_source === 'title' ? 'title' : 'meta', tg_read_text: str(b.tg_read_text, 60) || 'Читать статью',
  };
  if (b.tg_bot_token && !String(b.tg_bot_token).startsWith('••')) vals.tg_bot_token = str(b.tg_bot_token, 200);
  if (b.tg_bot_token === '') vals.tg_bot_token = '';
  settings.setMany(vals);
  if (b._test) {
    try { await telegram.sendTest(); flash(res, 'Настройки сохранены. Проверочное сообщение отправлено в канал.'); }
    catch (e) { flash(res, 'Настройки сохранены, но сообщение не отправлено. ' + e.message); }
  } else flash(res, 'Настройки Telegram сохранены');
  res.redirect(`${adminPath}/telegram`);
});

// ---------- Дашборд ----------
router.get('/', (req, res) => {
  const counts = db.prepare(`SELECT
    (SELECT COUNT(*) FROM articles) AS articles,
    (SELECT COUNT(*) FROM articles WHERE status='published') AS published,
    (SELECT COUNT(*) FROM articles WHERE status='draft') AS drafts,
    (SELECT COUNT(*) FROM topics) AS topics,
    (SELECT COUNT(*) FROM subtopics) AS subtopics,
    (SELECT COUNT(*) FROM subscribers) AS subscribers`).get();
  const recent = m.adminArticles({ limit: 8 }).items;
  res.render('admin/dashboard', { title: 'Обзор', counts, recent, now: nowLocal() });
});

// ---------- Главная блога ----------
router.get('/home', (req, res) => {
  res.render('admin/home', { title: 'Главная блога', topics: m.listTopics(), articles: m.allArticlesBrief() });
});

router.post('/home', (req, res) => {
  const b = req.body;
  const keys = ['home_h1', 'home_description', 'home_meta_title', 'home_meta_description', 'popular_title', 'new_title', 'subscribe_title', 'subscribe_text', 'sidebar_topics_title', 'all_title'];
  const vals = {};
  for (const k of keys) vals[k] = str(b[k]);
  for (const k of ['show_popular', 'show_new', 'show_subscribe', 'show_sidebar_topics']) vals[k] = bool(b[k]);
  vals.popular_count = Math.min(Math.max(int(b.popular_count, 4), 1), 20);
  vals.new_count = Math.min(Math.max(int(b.new_count, 4), 1), 20);
  vals.per_page = Math.min(Math.max(int(b.per_page, 12), 4), 60);
  if (!vals.home_h1) vals.home_h1 = settings.DEFAULTS.home_h1;

  const tx = db.transaction(() => {
    settings.setMany(vals);
    // Популярное: порядок по списку
    db.prepare('UPDATE articles SET is_popular = 0, popular_order = 0').run();
    arr(b.popular_ids).forEach((id, i) => db.prepare('UPDATE articles SET is_popular = 1, popular_order = ? WHERE id = ?').run(i + 1, int(id)));
    db.prepare('UPDATE articles SET is_recommended = 0').run();
    for (const id of arr(b.recommended_ids)) db.prepare('UPDATE articles SET is_recommended = 1 WHERE id = ?').run(int(id));
    db.prepare('UPDATE articles SET exclude_from_new = 0').run();
    for (const id of arr(b.exclude_new_ids)) db.prepare('UPDATE articles SET exclude_from_new = 1 WHERE id = ?').run(int(id));
    // Темы справа
    const sidebarIds = arr(b.sidebar_ids).map((x) => int(x));
    const orderIds = arr(b.sidebar_order_ids).map((x) => int(x));
    orderIds.forEach((id, i) => db.prepare('UPDATE topics SET show_in_sidebar = ?, sidebar_order = ? WHERE id = ?').run(sidebarIds.includes(id) ? 1 : 0, i + 1, id));
  });
  tx();
  flash(res, 'Настройки главной сохранены');
  res.redirect(`${adminPath}/home`);
});

// ---------- Страницы «Популярное» и «Рекомендуем» ----------
router.get('/pages', (req, res) => res.render('admin/pages', { title: 'Страницы «Популярное» и «Рекомендуем»' }));
router.post('/pages', (req, res) => {
  const vals = {};
  for (const p of ['popular_page_', 'recommended_page_']) for (const k of ['h1', 'description', 'meta_title', 'meta_description']) vals[p + k] = str(req.body[p + k]);
  settings.setMany(vals);
  flash(res, 'Страницы сохранены');
  res.redirect(`${adminPath}/pages`);
});

// ---------- Темы ----------
const emptyTopic = { id: null, name: '', h1: '', slug: '', meta_title: '', meta_description: '', short_description: '', sort_order: 0, is_visible: 1, show_in_sidebar: 1, tag_tone: '' };

router.get('/topics', (req, res) => res.render('admin/topics', { title: 'Темы блога', topics: m.listTopics(), subtopics: m.listSubtopics() }));
router.get('/topics/new', (req, res) => {
  const next = (db.prepare('SELECT MAX(sort_order) AS n FROM topics').get().n || 0) + 10;
  res.render('admin/topic-form', { title: 'Новая тема', item: { ...emptyTopic, sort_order: next }, errors: {} });
});
router.get('/topics/:id', (req, res, next) => {
  const item = m.getTopic(req.params.id);
  if (!item) return next();
  res.render('admin/topic-form', { title: 'Тема: ' + item.name, item, errors: {}, subtopics: m.listSubtopics({ topicId: item.id }) });
});

function saveTopic(req, res) {
  const id = req.params.id ? int(req.params.id) : null;
  const b = req.body;
  const item = {
    id, name: str(b.name, 200), h1: str(b.h1, 300), slug: slugify(b.slug || b.name),
    meta_title: str(b.meta_title, 300), meta_description: str(b.meta_description, 500), short_description: str(b.short_description, 3000),
    sort_order: int(b.sort_order), is_visible: bool(b.is_visible), show_in_sidebar: bool(b.show_in_sidebar),
    tag_tone: ['red', 'blue'].includes(b.tag_tone) ? b.tag_tone : '',
  };
  const errors = {};
  if (!item.name) errors.name = 'Укажите название темы';

  if (!item.slug)
  {
    errors.slug = 'Укажите URL';
  }
  else if (reserved.includes(item.slug))
  {
    errors.slug = 'Этот адрес зарезервирован системой';
  }
  else if (db.prepare('SELECT id FROM topics WHERE slug = ? AND id IS NOT ?').get(item.slug, id))
  {
    errors.slug = 'Тема с таким URL уже есть';
  }

  if (Object.keys(errors).length) return res.status(422).render('admin/topic-form', { title: id ? 'Тема' : 'Новая тема', item, errors, subtopics: id ? m.listSubtopics({ topicId: id }) : [] });
  if (!item.h1) item.h1 = item.name;
  if (id) {
    db.prepare(`UPDATE topics SET name=@name, h1=@h1, slug=@slug, meta_title=@meta_title, meta_description=@meta_description, short_description=@short_description,
      sort_order=@sort_order, is_visible=@is_visible, show_in_sidebar=@show_in_sidebar, tag_tone=@tag_tone, updated_at=datetime('now','localtime') WHERE id=@id`).run(item);
  } else {
    item.sidebar_order = item.sort_order;
    const r = db.prepare(`INSERT INTO topics(name, h1, slug, meta_title, meta_description, short_description, sort_order, is_visible, show_in_sidebar, sidebar_order, tag_tone)
      VALUES (@name, @h1, @slug, @meta_title, @meta_description, @short_description, @sort_order, @is_visible, @show_in_sidebar, @sidebar_order, @tag_tone)`).run(item);
    item.id = r.lastInsertRowid;
  }
  flash(res, 'Тема сохранена');
  res.redirect(b._after === 'list' ? `${adminPath}/topics` : `${adminPath}/topics/${item.id}`);
}
router.post('/topics/new', saveTopic);
router.post('/topics/:id', saveTopic);
router.post('/topics/:id/delete', (req, res) => {
  const id = int(req.params.id);
  const c = db.prepare('SELECT (SELECT COUNT(*) FROM articles WHERE topic_id = ?) AS a, (SELECT COUNT(*) FROM subtopics WHERE topic_id = ?) AS s').get(id, id);

  if (c.a ||
      c.s)
  {
    flash(res, `Нельзя удалить тему: в ней ${c.a} стат. и ${c.s} подтем. Перенесите или удалите их, либо просто скройте тему.`);

    return res.redirect(`${adminPath}/topics/${id}`);
  }

  db.prepare('DELETE FROM topics WHERE id = ?').run(id);
  flash(res, 'Тема удалена');
  res.redirect(`${adminPath}/topics`);
});
router.post('/topics-order', (req, res) => {
  arr(req.body.ids).forEach((id, i) => db.prepare('UPDATE topics SET sort_order = ? WHERE id = ?').run((i + 1) * 10, int(id)));
  res.json({ ok: true });
});

// ---------- Подтемы ----------
const emptySub = { id: null, topic_id: '', name: '', h1: '', slug: '', meta_title: '', meta_description: '', description: '', sort_order: 0, is_visible: 1 };

router.get('/subtopics', (req, res) => {
  const topicId = int(req.query.topic) || null;
  const q = str(req.query.q, 100).trim();
  res.render('admin/subtopics', { title: 'Подтемы', topics: m.listTopics(), subtopics: m.listSubtopics({ topicId, q }), topicId, q });
});
router.get('/subtopics/new', (req, res) => {
  res.render('admin/subtopic-form', { title: 'Новая подтема', item: { ...emptySub, topic_id: int(req.query.topic) || '' }, topics: m.listTopics(), errors: {} });
});
router.get('/subtopics/:id', (req, res, next) => {
  const item = m.getSubtopic(req.params.id);
  if (!item) return next();
  res.render('admin/subtopic-form', { title: 'Подтема: ' + item.name, item, topics: m.listTopics(), errors: {} });
});

function saveSub(req, res) {
  const id = req.params.id ? int(req.params.id) : null;
  const b = req.body;
  const item = {
    id, topic_id: int(b.topic_id) || null, name: str(b.name, 200), h1: str(b.h1, 300), slug: slugify(b.slug || b.name),
    meta_title: str(b.meta_title, 300), meta_description: str(b.meta_description, 500), description: str(b.description, 3000),
    sort_order: int(b.sort_order), is_visible: bool(b.is_visible),
  };
  const errors = {};
  if (!item.topic_id || !m.getTopic(item.topic_id)) errors.topic_id = 'Выберите основную тему';
  if (!item.name) errors.name = 'Укажите название подтемы';
  if (!item.slug) errors.slug = 'Укажите URL';
  else if (item.topic_id && db.prepare('SELECT id FROM subtopics WHERE topic_id = ? AND slug = ? AND id IS NOT ?').get(item.topic_id, item.slug, id)) errors.slug = 'В этой теме уже есть подтема с таким URL';
  else if (item.topic_id && db.prepare('SELECT id FROM articles WHERE topic_id = ? AND subtopic_id IS NULL AND slug = ?').get(item.topic_id, item.slug)) errors.slug = 'Этот URL занят статьёй без подтемы в той же теме';
  if (id && !errors.topic_id) {
    const old = m.getSubtopic(id);
    if (old && old.topic_id !== item.topic_id && db.prepare('SELECT COUNT(*) AS n FROM articles WHERE subtopic_id = ?').get(id).n) {
      // Перенос подтемы в другую тему переносит и её статьи
      item._moveArticles = true;
    }
  }
  if (Object.keys(errors).length) return res.status(422).render('admin/subtopic-form', { title: id ? 'Подтема' : 'Новая подтема', item, topics: m.listTopics(), errors });
  if (!item.h1) item.h1 = item.name;
  const moveArticles = item._moveArticles; delete item._moveArticles;
  if (id) {
    db.prepare(`UPDATE subtopics SET topic_id=@topic_id, name=@name, h1=@h1, slug=@slug, meta_title=@meta_title, meta_description=@meta_description,
      description=@description, sort_order=@sort_order, is_visible=@is_visible, updated_at=datetime('now','localtime') WHERE id=@id`).run(item);
    if (moveArticles) db.prepare('UPDATE articles SET topic_id = ? WHERE subtopic_id = ?').run(item.topic_id, id);
  } else {
    if (!b.sort_order) item.sort_order = (db.prepare('SELECT MAX(sort_order) AS n FROM subtopics WHERE topic_id = ?').get(item.topic_id).n || 0) + 10;
    item.id = db.prepare(`INSERT INTO subtopics(topic_id, name, h1, slug, meta_title, meta_description, description, sort_order, is_visible)
      VALUES (@topic_id, @name, @h1, @slug, @meta_title, @meta_description, @description, @sort_order, @is_visible)`).run(item).lastInsertRowid;
  }
  flash(res, 'Подтема сохранена');
  res.redirect(`${adminPath}/subtopics/${item.id}`);
}
router.post('/subtopics/new', saveSub);
router.post('/subtopics/:id', saveSub);
router.post('/subtopics/:id/delete', (req, res) => {
  const id = int(req.params.id);
  const n = db.prepare('SELECT COUNT(*) AS n FROM articles WHERE subtopic_id = ?').get(id).n;

  if (n)
  {
    flash(res, `Нельзя удалить подтему: к ней привязано статей — ${n}. Перенесите их или скройте подтему.`);

    return res.redirect(`${adminPath}/subtopics/${id}`);
  }

  db.prepare('DELETE FROM subtopics WHERE id = ?').run(id);
  flash(res, 'Подтема удалена');
  res.redirect(`${adminPath}/subtopics`);
});

// ---------- Статьи ----------
router.get('/articles', (req, res) => {
  const page = Math.max(1, int(req.query.page, 1));
  const per = 30;
  const filters = { q: str(req.query.q, 100), status: ['draft', 'published', 'hidden'].includes(req.query.status) ? req.query.status : '', topicId: int(req.query.topic) || '', subtopicId: int(req.query.subtopic) || '' };
  const r = m.adminArticles({ ...filters, limit: per, offset: (page - 1) * per });
  res.render('admin/articles', { title: 'Статьи', ...r, filters, page, pages: Math.ceil(r.total / per), topics: m.listTopics(), subtopics: m.listSubtopics(), now: nowLocal() });
});

function articleFormData(item, extra = {}) {
  return {
    item,
    topics: m.listTopics(),
    subtopics: m.listSubtopics(),
    allArticles: m.allArticlesBrief().filter((a) => a.id !== item.id),
    tgConfigured: telegram.isConfigured(),
    mailConfigured: mailer.isConfigured(),
    aiConfigured: ai.isConfigured(),
    emailCampaign: item.id ? mailer.lastArticleCampaign(item.id) : null,
    subscribersCount: mailer.activeCount(),
    publicSite: telegram.isPublicUrl(config.siteUrl),
    isPublished: item.id ? m.isPublished(item) : false,
    tgMax: telegram.MAX_ATTEMPTS,
    errors: {},
    ...extra,
  };
}

router.get('/articles/import', (req, res) => {
  const tpl = require('../article-template');
  res.render('admin/article-import', { title: 'Загрузка статьи из файла', topics: m.listTopics(), subtopics: m.listSubtopics(), prompt: tpl.chatGptPrompt(), example: tpl.exampleArticle() });
});
router.get('/articles/template.md', (req, res) => {
  res.set('Content-Disposition', `attachment; filename="article-template.md"; filename*=UTF-8''${encodeURIComponent('шаблон-статьи.md')}`);
  res.type('text/markdown; charset=utf-8').send(require('../article-template').exampleArticle());
});
router.get(['/articles/ai-prompt.txt', '/articles/chatgpt-prompt.txt'], (req, res) => {
  res.set('Content-Disposition', `attachment; filename="ai-prompt.txt"; filename*=UTF-8''${encodeURIComponent('инструкция-для-нейросети.txt')}`);
  res.type('text/plain; charset=utf-8').send(require('../article-template').chatGptPrompt());
});
router.get('/articles/:id/export.md', (req, res, next) => {
  const a = m.getArticle(req.params.id);
  if (!a) return next();
  const rel = db.prepare('SELECT a.slug FROM related_articles r JOIN articles a ON a.id = r.related_id WHERE r.article_id = ? ORDER BY r.sort_order').all(a.id).map((r) => r.slug);
  res.set('Content-Disposition', `attachment; filename="${a.slug}.md"`);
  res.type('text/markdown; charset=utf-8').send(importer.exportMarkdown(a, m.getFaqs(a.id), rel));
});

// ---------- Статья с помощью DeepSeek ----------
router.get('/articles/ai', (req, res) => {
  res.render('admin/article-ai', { title: 'Статья с помощью DeepSeek', topics: m.listTopics(), subtopics: m.listSubtopics(), configured: ai.isConfigured(), preset: { topic: int(req.query.topic) || '' } });
});
router.post('/api/ai/generate', async (req, res) => {
  const b = req.body || {};
  try {
    if (!ai.isConfigured()) throw new Error('Укажите API-ключ DeepSeek в разделе «Настройки»');
    const g = await ai.generateArticle({
      topicId: int(b.topic_id), subtopicId: int(b.subtopic_id) || null, subject: str(b.subject, 1000), keywords: str(b.keywords, 500),
      audience: str(b.audience, 300), length: ['short', 'medium', 'long'].includes(b.length) ? b.length : 'medium',
      faq: !!b.faq, faqCount: Math.min(Math.max(int(b.faq_count, 4), 2), 10), callouts: !!b.callouts, table: !!b.table, cta: !!b.cta, ctaUrl: str(b.cta_url, 500), notes: str(b.notes, 2000),
    });
    const rendered = renderBody(g.body_json);
    const item = { ...g, body_text: [rendered.text, g.faqs.map((f) => f.question + ' ' + f.answer).join(' ')].join(' '), published_at: nowLocal(),
      send_to_telegram: 0, send_to_email: 0 };
    const id = db.transaction(() => {
      const nid = db.prepare(`INSERT INTO articles(title, h1, topic_id, subtopic_id, slug, meta_title, meta_description, excerpt, published_at, body_json, body_text, status, send_to_telegram, send_to_email)
        VALUES (@title, @h1, @topic_id, @subtopic_id, @slug, @meta_title, @meta_description, @excerpt, @published_at, @body_json, @body_text, 'draft', @send_to_telegram, @send_to_email)`).run(item).lastInsertRowid;
      g.faqs.forEach((f, i) => db.prepare('INSERT INTO faqs(article_id, question, answer, sort_order) VALUES (?, ?, ?, ?)').run(nid, f.question, f.answer, i));
      return nid;
    })();
    const tokens = g.usage.total_tokens ? ` Использовано токенов: ${g.usage.total_tokens.toLocaleString('ru-RU')}.` : '';
    flash(res, `DeepSeek подготовил черновик статьи. Проверьте факты, добавьте обложку и опубликуйте.${tokens}`);
    res.json({ ok: true, id });
  } catch (e) {
    console.error('[ai]', e.message);
    res.status(400).json({ ok: false, error: e.message });
  }
});
router.post('/api/ai/seo', async (req, res) => {
  try {
    if (!ai.isConfigured()) throw new Error('Укажите API-ключ DeepSeek в разделе «Настройки»');
    const r = await ai.suggestSeo({ title: str(req.body.title, 300), text: str(req.body.text, 20000) });
    res.json({ ok: true, ...r });
  } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
});

router.get('/articles/new', (req, res) => {
  const item = {
    id: null, title: '', h1: '', topic_id: int(req.query.topic) || '', subtopic_id: '', slug: '', meta_title: '', meta_description: '',
    og_title: '', og_description: '', og_image: '', excerpt: '', image: '', image_alt: '', published_at: nowLocal(),
    body_json: '{"blocks":[]}', status: 'draft', is_popular: 0, popular_order: 0, is_recommended: 0, exclude_from_new: 0,
    send_to_telegram: 0, tg_sent_at: '', tg_error: '', tg_attempts: 0,
    send_to_email: 0, email_sent_at: '',
    faqs: [], related_ids: [],
  };
  res.render('admin/article-form', { title: 'Новая статья', ...articleFormData(item) });
});

router.get('/articles/:id', (req, res, next) => {
  const item = m.getArticle(req.params.id);
  if (!item) return next();
  item.faqs = m.getFaqs(item.id);
  item.related_ids = m.getRelatedIds(item.id);
  res.render('admin/article-form', { title: item.title, ...articleFormData(item), isPublished: m.isPublished(item) });
});

async function saveArticle(req, res) {
  const id = req.params.id ? int(req.params.id) : null;
  const b = req.body;
  let bodyJson = '{"blocks":[]}';
  try { const parsed = JSON.parse(b.body_json || '{}'); if (parsed && Array.isArray(parsed.blocks)) bodyJson = JSON.stringify(parsed); } catch { /* пусто */ }
  const item = {
    id, title: str(b.title, 300), h1: str(b.h1, 300), topic_id: int(b.topic_id) || null, subtopic_id: int(b.subtopic_id) || null,
    slug: slugify(b.slug || b.title), meta_title: str(b.meta_title, 300), meta_description: str(b.meta_description, 500),
    og_title: str(b.og_title, 300), og_description: str(b.og_description, 500), og_image: str(b.og_image, 500),
    excerpt: str(b.excerpt, 2000), image: str(b.image, 500), image_alt: str(b.image_alt, 300),
    published_at: normalizeDateTime(b.published_at) || nowLocal(), body_json: bodyJson,
    status: ['draft', 'published', 'hidden'].includes(b.status) ? b.status : 'draft',
    is_popular: bool(b.is_popular), popular_order: int(b.popular_order), is_recommended: bool(b.is_recommended), exclude_from_new: bool(b.exclude_from_new),
    // Отправка в Telegram и подписчикам — только отдельными кнопками, форма эти флаги не меняет
    send_to_telegram: 0,
    send_to_email: 0,
  };
  const faqs = arr(b.faq_q).map((q, i) => ({ question: str(q, 1000), answer: str(arr(b.faq_a)[i], 5000) })).filter((f) => f.question && f.answer);
  const relatedIds = [...new Set(arr(b.related_ids).map((x) => int(x)).filter((x) => x && x !== id))].slice(0, 8);

  const errors = {};
  if (!item.title) errors.title = 'Укажите название статьи';
  if (!item.topic_id || !m.getTopic(item.topic_id)) errors.topic_id = 'Основная тема обязательна';
  if (item.subtopic_id) {
    const sub = m.getSubtopic(item.subtopic_id);
    if (!sub || sub.topic_id !== item.topic_id) errors.subtopic_id = 'Подтема не относится к выбранной теме';
  }
  if (!item.slug) errors.slug = 'Укажите URL';
  else if (db.prepare('SELECT id FROM articles WHERE slug = ? AND id IS NOT ?').get(item.slug, id)) errors.slug = 'Статья с таким URL уже существует';
  else if (!item.subtopic_id && item.topic_id && m.getSubtopicBySlug(item.topic_id, item.slug)) errors.slug = 'Этот URL совпадает с подтемой выбранной темы';

  if (Object.keys(errors).length) {
    const shown = { ...item, faqs, related_ids: relatedIds };
    return res.status(422).render('admin/article-form', { title: item.title || 'Новая статья', ...articleFormData(shown, { errors }) });
  }
  if (!item.h1) item.h1 = item.title;
  const rendered = renderBody(item.body_json);
  item.body_text = [rendered.text, faqs.map((f) => f.question + ' ' + f.answer).join(' ')].join(' ');
  if (item.is_popular && !item.popular_order) item.popular_order = (db.prepare('SELECT MAX(popular_order) AS n FROM articles WHERE is_popular = 1 AND id IS NOT ?').get(id).n || 0) + 1;

  const tx = db.transaction(() => {
    if (id) {
      db.prepare(`UPDATE articles SET title=@title, h1=@h1, topic_id=@topic_id, subtopic_id=@subtopic_id, slug=@slug, meta_title=@meta_title,
        meta_description=@meta_description, og_title=@og_title, og_description=@og_description, og_image=@og_image, excerpt=@excerpt,
        image=@image, image_alt=@image_alt, published_at=@published_at, body_json=@body_json, body_text=@body_text, status=@status,
        is_popular=@is_popular, popular_order=@popular_order, is_recommended=@is_recommended, exclude_from_new=@exclude_from_new,
        updated_at=datetime('now','localtime') WHERE id=@id`).run(item);
    } else {
      item.id = db.prepare(`INSERT INTO articles(title, h1, topic_id, subtopic_id, slug, meta_title, meta_description, og_title, og_description, og_image,
        excerpt, image, image_alt, published_at, body_json, body_text, status, is_popular, popular_order, is_recommended, exclude_from_new, send_to_telegram, send_to_email)
        VALUES (@title, @h1, @topic_id, @subtopic_id, @slug, @meta_title, @meta_description, @og_title, @og_description, @og_image,
        @excerpt, @image, @image_alt, @published_at, @body_json, @body_text, @status, @is_popular, @popular_order, @is_recommended, @exclude_from_new, @send_to_telegram, @send_to_email)`).run(item).lastInsertRowid;
    }
    db.prepare('DELETE FROM faqs WHERE article_id = ?').run(item.id);
    faqs.forEach((f, i) => db.prepare('INSERT INTO faqs(article_id, question, answer, sort_order) VALUES (?, ?, ?, ?)').run(item.id, f.question, f.answer, i));
    db.prepare('DELETE FROM related_articles WHERE article_id = ?').run(item.id);
    relatedIds.forEach((rid, i) => db.prepare('INSERT OR IGNORE INTO related_articles(article_id, related_id, sort_order) VALUES (?, ?, ?)').run(item.id, rid, i));
  });
  tx();
  let msg = 'Статья сохранена';
  // Если отправку запланировали кнопкой «…при публикации», а статья только что опубликована — отправляем сразу
  const saved = m.getArticle(item.id);
  if (saved.send_to_telegram && !saved.tg_sent_at && telegram.isConfigured() && m.isPublished(saved)) {
    const r = (await telegram.processQueue({ onlyId: item.id }))[0];
    if (r) msg += r.ok ? ' и отправлена в Telegram' : '. В Telegram не отправлена: ' + r.error;
  }
  if (saved.send_to_email && !saved.email_sent_at && mailer.isConfigured() && m.isPublished(saved)) {
    const r = mailer.processArticleEmails({ onlyId: item.id })[0];
    if (r) msg += `. Письмо подписчикам поставлено в рассылку (${r.total} получателей)`;
  }
  flash(res, msg);

  if (b._after === 'preview')
  {
    return res.redirect(`${adminPath}/articles/${item.id}/preview`);
  }

  res.redirect(`${adminPath}/articles/${item.id}`);
}
router.post('/articles/new', saveArticle);
router.post('/articles/:id', saveArticle);

// ---------- Отправка статьи кнопками (защита от случайных повторов) ----------
// again=1 — осознанная повторная отправка; без него уже отправленную статью повторно не шлём.
router.post('/articles/:id/telegram', async (req, res) => {
  const id = int(req.params.id);
  const a = m.getArticle(id);

  if (!a)
  {
    return res.redirect(`${adminPath}/articles`);
  }

  const again = req.body.again === '1';
  if (!telegram.isConfigured()) flash(res, 'Сначала укажите бота и канал в разделе «Telegram»');
  else if (a.tg_sent_at && !again) flash(res, `Статья уже отправлена в Telegram ${formatDate(a.tg_sent_at)} в ${a.tg_sent_at.slice(11, 16)}. Повторно — кнопкой «Отправить повторно».`);
  else if (telegram.isBusy(id)) flash(res, 'Статья уже отправляется в Telegram — подождите несколько секунд');
  else {
    db.prepare("UPDATE articles SET send_to_telegram = 1, tg_sent_at = '', tg_error = '', tg_attempts = 0 WHERE id = ?").run(id);
    if (!m.isPublished(a)) flash(res, 'Пост уйдёт в Telegram автоматически в момент публикации статьи');
    else {
      const r = (await telegram.processQueue({ onlyId: id }))[0];
      flash(res, r && r.ok ? 'Статья отправлена в Telegram' : 'Не отправлено: ' + ((r && r.error) || 'неизвестная ошибка'));
    }
  }
  res.redirect(`${adminPath}/articles/${id}#tg-panel`);
});
router.post('/articles/:id/telegram/cancel', (req, res) => {
  const id = int(req.params.id);
  db.prepare("UPDATE articles SET send_to_telegram = 0, tg_error = '', tg_attempts = 0 WHERE id = ? AND tg_sent_at = ''").run(id);
  flash(res, 'Отправка в Telegram отменена');
  res.redirect(`${adminPath}/articles/${id}#tg-panel`);
});
router.post('/articles/:id/email', (req, res) => {
  const id = int(req.params.id);
  const a = m.getArticle(id);

  if (!a)
  {
    return res.redirect(`${adminPath}/articles`);
  }

  const again = req.body.again === '1';
  const active = db.prepare("SELECT id FROM campaigns WHERE article_id = ? AND kind = 'article' AND status IN ('sending','paused')").get(id);
  if (!mailer.isConfigured()) flash(res, 'Сначала настройте почту в разделе «E-mail рассылка»');
  else if (active) flash(res, 'Письмо об этой статье уже рассылается — дождитесь окончания');
  else if (a.email_sent_at && !again) flash(res, `Письмо об этой статье уже разослано ${formatDate(a.email_sent_at)}. Повторно — кнопкой «Разослать повторно».`);
  else {
    db.prepare("UPDATE articles SET send_to_email = 1, email_sent_at = '' WHERE id = ?").run(id);
    if (!m.isPublished(a)) flash(res, 'Письмо уйдёт подписчикам автоматически в момент публикации статьи');
    else { const r = mailer.processArticleEmails({ onlyId: id })[0]; flash(res, `Письмо поставлено в рассылку: ${r ? r.total : 0} получателей`); }
  }
  res.redirect(`${adminPath}/articles/${id}#email-panel`);
});
router.post('/articles/:id/email/cancel', (req, res) => {
  const id = int(req.params.id);
  db.prepare("UPDATE articles SET send_to_email = 0 WHERE id = ? AND email_sent_at = ''").run(id);
  flash(res, 'Рассылка письма отменена');
  res.redirect(`${adminPath}/articles/${id}#email-panel`);
});
router.post('/articles/:id/delete', (req, res) => {
  db.prepare('DELETE FROM articles WHERE id = ?').run(int(req.params.id));
  flash(res, 'Статья удалена');
  res.redirect(`${adminPath}/articles`);
});

router.post('/articles/:id/duplicate', (req, res, next) => {
  const a = db.prepare('SELECT * FROM articles WHERE id = ?').get(int(req.params.id));
  if (!a) return next();
  let slug = a.slug + '-kopiya', i = 2;
  while (db.prepare('SELECT 1 FROM articles WHERE slug = ?').get(slug)) slug = `${a.slug}-kopiya-${i++}`;
  const copy = { ...a, title: a.title + ' (копия)', h1: a.h1 + ' (копия)', slug, status: 'draft', is_popular: 0, popular_order: 0, published_at: nowLocal(), tg_sent_at: '', tg_message_id: '', tg_error: '', tg_attempts: 0, email_sent_at: '' };
  delete copy.id; delete copy.created_at; delete copy.updated_at;
  const cols = Object.keys(copy);
  const newId = db.prepare(`INSERT INTO articles(${cols.join(',')}) VALUES (${cols.map((c) => '@' + c).join(',')})`).run(copy).lastInsertRowid;
  db.prepare('INSERT INTO faqs(article_id, question, answer, sort_order) SELECT ?, question, answer, sort_order FROM faqs WHERE article_id = ?').run(newId, a.id);
  flash(res, 'Создана копия статьи (черновик)');
  res.redirect(`${adminPath}/articles/${newId}`);
});

// Предпросмотр (доступен только авторизованным, в т.ч. для черновиков)
router.get('/articles/:id/preview', (req, res, next) => {
  const a = m.getArticle(req.params.id);
  if (!a) return next();
  res.locals.s = settings.all();
  require('./public').renderArticle(res, a, { preview: true });
});

// ---------- Каталог и страницы сайта (для внутренних ссылок) ----------
router.get('/links', (req, res) => res.render('admin/links', { title: 'Каталог и страницы сайта', links: db.prepare('SELECT * FROM site_links ORDER BY kind, sort_order, title').all() }));
router.post('/links', (req, res) => {
  const ids = arr(req.body.id), kinds = arr(req.body.kind), titles = arr(req.body.title), urls = arr(req.body.url);
  const tx = db.transaction(() => {
    const keep = [];
    titles.forEach((t, i) => {
      const title = str(t, 200), url = str(urls[i], 500), kind = kinds[i] === 'page' ? 'page' : 'catalog';
      if (!title || !url) return;
      const lid = int(ids[i]);
      if (lid) { db.prepare('UPDATE site_links SET title=?, url=?, kind=?, sort_order=? WHERE id=?').run(title, url, kind, i, lid); keep.push(lid); }
      else keep.push(db.prepare('INSERT INTO site_links(title, url, kind, sort_order) VALUES (?, ?, ?, ?)').run(title, url, kind, i).lastInsertRowid);
    });
    db.prepare(`DELETE FROM site_links ${keep.length ? `WHERE id NOT IN (${keep.map(Number).join(',')})` : ''}`).run();
  });
  tx();
  flash(res, 'Список ссылок сохранён');
  res.redirect(`${adminPath}/links`);
});

// ---------- Подписчики ----------
router.get('/subscribers', (req, res) => {
  const st = ['active', 'pending', 'unsubscribed'].includes(req.query.status) ? req.query.status : '';
  const q = str(req.query.q, 100).toLowerCase();
  const where = []; const params = [];
  if (st) { where.push('status = ?'); params.push(st); }
  if (q) { where.push('email LIKE ?'); params.push('%' + q + '%'); }
  const list = db.prepare(`SELECT * FROM subscribers ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT 1000`).all(...params);
  const counts = db.prepare(`SELECT COUNT(*) AS total, SUM(status='active') AS active, SUM(status='pending') AS pending, SUM(status='unsubscribed') AS unsub FROM subscribers`).get();
  res.render('admin/subscribers', { title: 'Подписчики', list, counts, st, q });
});
router.post('/subscribers/:id/activate', (req, res) => {
  db.prepare("UPDATE subscribers SET status = 'active', confirmed_at = datetime('now','localtime') WHERE id = ?").run(int(req.params.id));
  flash(res, 'Подписчик подтверждён вручную');
  res.redirect(`${adminPath}/subscribers`);
});
router.get('/subscribers.csv', (req, res) => {
  const rows = db.prepare('SELECT email, status, created_at, confirmed_at, unsubscribed_at FROM subscribers ORDER BY id').all();
  const names = { active: 'активен', pending: 'не подтвердил', unsubscribed: 'отписался' };
  res.set('Content-Disposition', 'attachment; filename="subscribers.csv"');
  res.type('text/csv').send('\uFEFFemail;статус;подписался;подтвердил;отписался\n' + rows.map((r) => [r.email, names[r.status] || r.status, r.created_at, r.confirmed_at, r.unsubscribed_at].join(';')).join('\n'));
});
router.post('/subscribers/:id/delete', (req, res) => {
  db.prepare('DELETE FROM subscribers WHERE id = ?').run(int(req.params.id));
  flash(res, 'Подписчик удалён');
  res.redirect(`${adminPath}/subscribers`);
});

// ---------- Настройки ----------
router.get('/settings', (req, res) => res.render('admin/settings', { title: 'Настройки', error: null, users: db.prepare('SELECT id, username, created_at FROM users').all() }));
router.post('/settings', (req, res) => {
  const vals = {};
  for (const k of ['site_name', 'main_site_url', 'catalog_url', 'catalog_button_text']) vals[k] = str(req.body[k], 500);
  vals.topbar_links = str(req.body.topbar_links, 3000);
  settings.setMany(vals);
  flash(res, 'Настройки сохранены');
  res.redirect(`${adminPath}/settings`);
});
router.post('/settings/ai', async (req, res) => {
  const b = req.body;
  const vals = { ai_model: str(b.ai_model, 100) || ai.DEFAULT_MODEL, ai_base_url: str(b.ai_base_url, 300) || ai.DEFAULT_BASE, ai_extra_prompt: str(b.ai_extra_prompt, 3000) };
  if (b.ai_api_key && !String(b.ai_api_key).startsWith('••')) vals.ai_api_key = str(b.ai_api_key, 300);
  if (b.ai_api_key === '') vals.ai_api_key = '';
  settings.setMany(vals);
  if (b._test) {
    try { const t = await ai.testConnection(); flash(res, `DeepSeek подключён. Ответ модели: «${t}»`); }
    catch (e) { flash(res, 'Настройки сохранены, но проверка не прошла: ' + e.message); }
  } else flash(res, 'Настройки DeepSeek сохранены');
  res.redirect(`${adminPath}/settings#ai`);
});
router.post('/settings/password', (req, res) => {
  if (req.body.new_password !== req.body.new_password2) {
    return res.status(422).render('admin/settings', { title: 'Настройки', error: 'Новые пароли не совпадают', users: db.prepare('SELECT id, username, created_at FROM users').all() });
  }
  const err = auth.changePassword(req.user.id, req.body.current_password, req.body.new_password);
  if (err) return res.status(422).render('admin/settings', { title: 'Настройки', error: err, users: db.prepare('SELECT id, username, created_at FROM users').all() });
  flash(res, 'Пароль изменён');
  res.redirect(`${adminPath}/settings`);
});
router.post('/settings/users', (req, res) => {
  const username = str(req.body.username, 60);
  const password = String(req.body.password || '');
  if (!/^[a-zA-Z0-9_.-]{3,60}$/.test(username) || password.length < 8) {
    return res.status(422).render('admin/settings', { title: 'Настройки', error: 'Логин — латиница/цифры от 3 символов, пароль — от 8 символов', users: db.prepare('SELECT id, username, created_at FROM users').all() });
  }
  try {
    db.prepare('INSERT INTO users(username, password_hash) VALUES (?, ?)').run(username, require('bcryptjs').hashSync(password, 10));
    flash(res, `Пользователь «${username}» добавлен`);
  } catch { flash(res, 'Такой логин уже существует'); }
  res.redirect(`${adminPath}/settings`);
});
router.post('/settings/users/:id/delete', (req, res) => {
  const id = int(req.params.id);

  if (id === req.user.id)
  {
    flash(res, 'Нельзя удалить самого себя');

    return res.redirect(`${adminPath}/settings`);
  }

  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  flash(res, 'Пользователь удалён');
  res.redirect(`${adminPath}/settings`);
});

router.use((req, res) => res.status(404).render('admin/404', { title: 'Не найдено' }));

module.exports = router;
