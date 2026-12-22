'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const cookieParser = require('cookie-parser');
const config = require('./src/config');
require('./src/db');
const auth = require('./src/auth');
const settings = require('./src/settings');
const util = require('./src/util');

auth.ensureAdmin();
fs.mkdirSync(config.uploadsDir, { recursive: true });

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Заголовки безопасности
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');

  if (req.path.startsWith(config.adminPath))
  {
    res.set('X-Frame-Options', 'SAMEORIGIN');
  }

  next();
});
// Проверка работоспособности для скриптов установки и мониторинга
app.get('/healthz', (req, res) => {
  try { require('./src/db').prepare('SELECT 1').get(); res.type('text/plain').send('ok'); }
  catch (e) { res.status(500).type('text/plain').send('db error'); }
});

app.use(express.urlencoded({ extended: true, limit: '5mb' }));
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());

const staticOpts = { maxAge: config.isProd ? '7d' : 0 };
app.use(config.staticPath, express.static(path.join(__dirname, 'public'), staticOpts));
app.use(config.uploadsPath, express.static(config.uploadsDir, { maxAge: config.isProd ? '30d' : 0 }));
app.use(`${config.staticPath}/vendor/editorjs`, express.static(path.join(__dirname, 'node_modules/@editorjs'), staticOpts));

// Общие переменные для шаблонов
app.use((req, res, next) => {
  res.locals.u = util;
  res.locals.appVersion = require('./package.json').version;
  res.locals.toneOf = (id, name) => util.tagTone(name);
  res.locals.s = settings.all();
  res.locals.adminPath = config.adminPath;
  res.locals.staticPath = config.staticPath;
  res.locals.basePath = config.basePath;
  res.locals.siteUrl = config.siteUrl;
  res.locals.currentPath = req.path;
  next();
});

// Аналитика рассылок: пиксель открытия и переход по ссылке из письма
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
app.get(`${config.servicePath}/m/o/:file`, (req, res) => {
  const m = /^(\d+)-([a-f0-9]{16})\.gif$/.exec(req.params.file);
  if (m) { try { require('./src/mailer').recordOpen(m[1], m[2]); } catch (e) { console.error('[mail] open:', e.message); } }
  res.set({ 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, no-cache, must-revalidate, private', Pragma: 'no-cache' }).send(PIXEL);
});
app.get(`${config.servicePath}/m/c/:rid/:sig`, (req, res) => {
  let url = null;
  try { url = require('./src/mailer').recordClick(req.params.rid, req.params.sig, req.query.u); } catch (e) { console.error('[mail] click:', e.message); }

  if (!url)
  {
    return res.redirect(302, util.absUrl(util.blogUrl()));
  }

  res.set('Cache-Control', 'no-store').redirect(302, url);
});

app.use(config.adminPath, require('./src/routes/admin'));
app.use(require('./src/routes/public'));

app.use((req, res) => {
  res.status(404).render('public/404', { meta: { title: 'Страница не найдена', robots: 'noindex' }, sidebarTopics: require('./src/models').sidebarTopics() });
});

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  res.status(500).send('Внутренняя ошибка сервера');
});

if (require.main === module)
{
  app.listen(config.port, config.host, () =>
  {
    console.log(`Блог запущен: ${config.siteUrl}${config.basePath}/`);
    console.log(`Админ-панель: ${config.siteUrl}${config.adminPath}/`);
    require('./src/feed').startScheduler();
    require('./src/telegram').startScheduler();
    require('./src/mailer').startScheduler();
  });
}

module.exports = app;
