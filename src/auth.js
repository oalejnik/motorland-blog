'use strict';
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('./db');
const config = require('./config');

const COOKIE = 'ml_admin';
const TTL = 1000 * 60 * 60 * 24 * 14; // 14 дней

function ensureAdmin() {
  const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (!n) {
    db.prepare('INSERT INTO users(username, password_hash) VALUES (?, ?)').run(config.adminUser, bcrypt.hashSync(config.adminPassword, 10));
    console.log(`[auth] Создан администратор «${config.adminUser}». Смените пароль в разделе «Настройки».`);
  }
}

function login(username, password) {
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim());
  if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash)) return null;
  const token = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions(token, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)').run(token, user.id, csrf, Date.now() + TTL);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  return token;
}

function cookieOpts()
{
  return { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, maxAge: TTL, path: config.adminPath };
}

function loadSession(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE];
  if (token) {
    const s = db.prepare(`SELECT s.*, u.username FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?`).get(token, Date.now());
    if (s) { req.user = { id: s.user_id, username: s.username }; req.csrf = s.csrf; req.sessionToken = token; }
  }
  next();
}

function requireAuth(req, res, next)
{
  if (req.user)
  {
    return next();
  }

  if (req.xhr ||
      req.path.startsWith('/api/'))
  {
    return res.status(401).json({ error: 'Требуется вход' });
  }

  res.redirect(`${config.adminPath}/login?next=${encodeURIComponent(req.originalUrl)}`);
}

function checkCsrf(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const t = (req.body && req.body._csrf) || req.get('x-csrf-token');
  if (!req.csrf || t !== req.csrf) return res.status(403).send('Сессия устарела. Обновите страницу и повторите действие.');
  next();
}

function logout(token) { db.prepare('DELETE FROM sessions WHERE token = ?').run(token); }

function changePassword(userId, current, next) {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user || !bcrypt.compareSync(String(current || ''), user.password_hash)) return 'Текущий пароль указан неверно';
  if (String(next || '').length < 8) return 'Новый пароль должен быть не короче 8 символов';
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(next, 10), userId);
  return null;
}

module.exports = { COOKIE, ensureAdmin, login, logout, cookieOpts, loadSession, requireAuth, checkCsrf, changePassword };
