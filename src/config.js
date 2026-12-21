'use strict';
const path = require('path');
const fs = require('fs');

// Простая поддержка файла .env без зависимостей
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
}

process.env.TZ = process.env.TZ || 'Europe/Minsk';

const root = path.join(__dirname, '..');
const basePath = ('/' + (process.env.BASE_PATH ?? 'blog').replace(/^\/+|\/+$/g, '')).replace(/^\/$/, '');

module.exports = {
  root,
  port: parseInt(process.env.PORT || '3000', 10),
  siteUrl: (process.env.SITE_URL || 'http://localhost:' + (process.env.PORT || '3000')).replace(/\/+$/, ''),
  basePath, // '/blog' по умолчанию; пустая строка — блог в корне домена
  dbPath: path.resolve(root, process.env.DB_PATH || 'data/blog.db'),
  uploadsDir: path.resolve(root, process.env.UPLOADS_DIR || 'uploads'),
  adminUser: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || 'motorland',
  secureCookies: process.env.SECURE_COOKIES === '1',
  isProd: process.env.NODE_ENV === 'production',
};
