'use strict';
/**
 * E-mail рассылка через SMTP вашего почтового сервера:
 * подтверждение подписки, письма по статьям, еженедельный дайджест.
 * Письма отправляются из очереди с ограничением скорости.
 */
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const db = require('./db');
const settings = require('./settings');
const { articleUrl, absUrl, nowLocal, escapeHtml, blogUrl, formatDate, isPublicUrl } = require('./util');
const config = require('./config');

// ---------- Подключение к SMTP ----------
let transport = null;
let transportKey = '';

function isConfigured() {
  const s = settings.all();
  return !!(s.smtp_host && s.mail_from_email);
}

function getTransport() {
  const s = settings.all();
  const key = [s.smtp_host, s.smtp_port, s.smtp_secure, s.smtp_user, s.smtp_pass].join('|');
  if (!transport || key !== transportKey) {
    if (transport) transport.close();
    transport = nodemailer.createTransport({
      host: s.smtp_host,
      port: parseInt(s.smtp_port, 10) || 465,
      secure: s.smtp_secure === '1',
      auth: s.smtp_user ? { user: s.smtp_user, pass: s.smtp_pass } : undefined,
      pool: true, maxConnections: 1,
      connectionTimeout: 20000, greetingTimeout: 20000, socketTimeout: 60000,
      tls: { rejectUnauthorized: process.env.SMTP_ALLOW_SELF_SIGNED !== '1' },
    });
    transportKey = key;
  }
  return transport;
}

function explainSmtpError(e) {
  const m = e.message || String(e);
  if (e.code === 'EAUTH' || /535|auth/i.test(m)) return 'Сервер отклонил логин или пароль ящика (' + m + ')';
  if (e.code === 'ECONNREFUSED') return 'Сервер отказал в соединении — проверьте адрес и порт';
  if (e.code === 'ETIMEDOUT' || e.code === 'ESOCKET' && /timeout/i.test(m)) return 'Сервер не ответил — проверьте адрес, порт и что порт не закрыт файрволом';
  if (e.code === 'ENOTFOUND' || e.code === 'EDNS') return 'Сервер не найден — проверьте адрес SMTP';
  if (/wrong version number|SSL routines/i.test(m)) return 'Не совпадает тип шифрования: для порта 465 включите SSL, для 587 и 25 — выключите';
  if (/self.signed|certificate/i.test(m)) return 'Сертификат почтового сервера не прошёл проверку (' + m + '). Если сервер внутренний, запустите блог с SMTP_ALLOW_SELF_SIGNED=1';
  return m;
}

async function send({ to, subject, html, text, headers }) {
  const s = settings.all();
  try {
    return await getTransport().sendMail({
      from: { name: s.mail_from_name || s.site_name, address: s.mail_from_email },
      replyTo: s.mail_reply_to || undefined,
      to, subject, html, text, headers,
    });
  } catch (e) {
    throw new Error(explainSmtpError(e));
  }
}

// ---------- Ссылки ----------
const confirmUrl = (token) => absUrl(blogUrl('subscribe/confirm/') + '?t=' + token);
const unsubscribeUrl = (token) => absUrl(blogUrl('unsubscribe/') + '?t=' + token);
const withUtm = (url, campaign) => url + (url.includes('?') ? '&' : '?') + `utm_source=email&utm_medium=newsletter&utm_campaign=${campaign}`;

// ---------- Шаблоны писем (табличная вёрстка с встроенными стилями — так письма одинаково выглядят в Gmail, Яндексе, Outlook) ----------
const C = { blue: '#0632ad', red: '#d8091e', ink: '#1a1a1a', muted: '#6b7280', bg: '#f2f4f8', line: '#e3e7ee' };
const FONT = "Roboto, 'Segoe UI', Arial, sans-serif";

function layout({ title, preheader, body, footerNote }) {
  const s = settings.all();
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:0;background:${C.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader || '')}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.bg};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:8px;overflow:hidden;font-family:${FONT};color:${C.ink};">
<tr><td style="background:${C.blue};height:6px;font-size:0;line-height:0;">&nbsp;</td></tr>
<tr><td style="padding:22px 28px 14px;border-bottom:1px solid ${C.line};">
  <a href="${escapeHtml(withUtm(absUrl(blogUrl()), 'logo'))}" style="text-decoration:none;"><img src="${absUrl(`${config.staticPath}/img/logo.png`)}" width="190" alt="${escapeHtml(s.site_name)}" style="display:block;border:0;width:190px;height:auto;"></a>
</td></tr>
${body}
<tr><td style="padding:20px 28px 26px;background:#fafbfd;border-top:1px solid ${C.line};font-size:12px;line-height:1.6;color:${C.muted};">
  ${footerNote ? footerNote + '<br>' : ''}
  <a href="${escapeHtml(absUrl(blogUrl()))}" style="color:${C.blue};">Блог ${escapeHtml(s.site_name)}</a> · <a href="${escapeHtml(s.main_site_url)}" style="color:${C.blue};">${escapeHtml(s.main_site_url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a>
  {{unsubscribe_block}}
</td></tr>
</table></td></tr></table></body></html>`;
}

const button = (href, label, color = C.red) => `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:4px;background:${color};">
  <a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 26px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:4px;">${escapeHtml(label)}</a></td></tr></table>`;

function articleCard(a, campaign, { big = false } = {}) {
  const url = withUtm(absUrl(articleUrl(a)), campaign);
  const img = a.image && !/\.svg$/i.test(a.image) ? absUrl(a.image) : '';
  const descr = a.excerpt || a.meta_description || '';
  if (big) {
    return `${img ? `<tr><td><a href="${escapeHtml(url)}"><img src="${escapeHtml(img)}" width="600" alt="${escapeHtml(a.image_alt || a.title)}" style="display:block;width:100%;height:auto;border:0;"></a></td></tr>` : ''}
<tr><td style="padding:24px 28px 8px;">
  <div style="font-size:13px;color:${C.blue};font-weight:600;margin-bottom:8px;">${escapeHtml(a.topic_name || '')}</div>
  <h1 style="margin:0 0 12px;font-size:24px;line-height:1.3;color:${C.ink};"><a href="${escapeHtml(url)}" style="color:${C.ink};text-decoration:none;">${escapeHtml(a.h1 || a.title)}</a></h1>
  <p style="margin:0 0 20px;font-size:16px;line-height:1.6;color:#3b3f47;">${escapeHtml(descr)}</p>
  ${button(url, 'Читать статью')}
</td></tr>`;
  }
  return `<tr><td style="padding:16px 28px;border-bottom:1px solid ${C.line};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
  ${img ? `<td width="170" valign="top" style="padding-right:16px;"><a href="${escapeHtml(url)}"><img src="${escapeHtml(img)}" width="170" alt="" style="display:block;width:170px;height:auto;border:0;border-radius:6px;"></a></td>` : ''}
  <td valign="top">
    <div style="font-size:12px;color:${C.blue};font-weight:600;margin-bottom:4px;">${escapeHtml(a.topic_name || '')} · ${escapeHtml(formatDate(a.published_at))}</div>
    <a href="${escapeHtml(url)}" style="font-size:17px;line-height:1.35;font-weight:700;color:${C.ink};text-decoration:none;">${escapeHtml(a.h1 || a.title)}</a>
    <p style="margin:6px 0 8px;font-size:14px;line-height:1.5;color:#3b3f47;">${escapeHtml(descr.length > 170 ? descr.slice(0, 169) + '…' : descr)}</p>
    <a href="${escapeHtml(url)}" style="font-size:14px;color:${C.red};font-weight:600;text-decoration:none;">Читать →</a>
  </td></tr></table></td></tr>`;
}

function plainArticle(a, campaign) {
  return `${a.h1 || a.title}\n${a.meta_description || a.excerpt || ''}\nЧитать: ${withUtm(absUrl(articleUrl(a)), campaign)}`;
}

const unsubHtml = (token) => `<br><br>Вы получили это письмо, потому что подписались на обновления блога. <a href="${escapeHtml(unsubscribeUrl(token))}" style="color:${C.muted};">Отписаться</a>`;

function personalize(html, token) {
  return html.replace('{{unsubscribe_block}}', token ? unsubHtml(token) : '');
}

function confirmEmail(sub) {
  const s = settings.all();
  const url = confirmUrl(sub.token);
  const html = layout({
    title: s.confirm_subject, preheader: 'Остался один шаг — подтвердите адрес',
    body: `<tr><td style="padding:28px;">
  <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;">Подтвердите подписку</h1>
  <p style="margin:0 0 20px;font-size:16px;line-height:1.6;color:#3b3f47;">Вы подписались на обновления блога ${escapeHtml(s.site_name)} с адреса <b>${escapeHtml(sub.email)}</b>. Нажмите кнопку, чтобы получать новые статьи, советы по ремонту и акции.</p>
  ${button(url, 'Подтвердить подписку', C.blue)}
  <p style="margin:20px 0 0;font-size:13px;line-height:1.6;color:${C.muted};">Если вы не подписывались — просто проигнорируйте это письмо, рассылки не будет.</p>
</td></tr>`,
  });
  return { subject: s.confirm_subject, html: personalize(html, null), text: `Подтвердите подписку на блог ${s.site_name}: ${url}\n\nЕсли вы не подписывались — проигнорируйте письмо.` };
}

const ARTICLE_SQL = `SELECT a.*, t.name AS topic_name, t.slug AS topic_slug, s.slug AS subtopic_slug FROM articles a
  JOIN topics t ON t.id = a.topic_id LEFT JOIN subtopics s ON s.id = a.subtopic_id`;

function articleEmail(a) {
  const s = settings.all();
  const subject = a.h1 || a.title;
  const html = layout({ title: subject, preheader: a.meta_description || a.excerpt, body: articleCard(a, 'article-' + a.id, { big: true }) });
  return { subject, html, text: plainArticle(a, 'article-' + a.id) + `\n\n—\nБлог ${s.site_name}\nОтписаться: {{unsubscribe_url}}` };
}

/** Статьи для дайджеста: опубликованные после прошлого дайджеста (не раньше чем за 7 дней) и не разосланные отдельным письмом */
function digestArticles() {
  const s = settings.all();
  const weekAgo = new Date(Date.now() - 7 * 864e5);
  const pad = (n) => String(n).padStart(2, '0');
  let since = `${weekAgo.getFullYear()}-${pad(weekAgo.getMonth() + 1)}-${pad(weekAgo.getDate())} ${pad(weekAgo.getHours())}:${pad(weekAgo.getMinutes())}`;
  if (s.digest_last_sent && s.digest_last_sent > since) since = s.digest_last_sent;
  return db.prepare(`${ARTICLE_SQL} WHERE a.status = 'published' AND a.published_at > ? AND a.published_at <= ? AND a.email_sent_at = ''
    ORDER BY a.published_at DESC LIMIT ?`).all(since, nowLocal(), Math.min(Math.max(parseInt(s.digest_max, 10) || 6, 1), 20));
}

function digestEmail(articles) {
  const s = settings.all();
  const subject = s.digest_subject || 'Новое в блоге';
  const body = `<tr><td style="padding:24px 28px 8px;">
  <h1 style="margin:0 0 10px;font-size:22px;line-height:1.3;">${escapeHtml(subject)}</h1>
  ${s.digest_intro ? `<p style="margin:0;font-size:15px;line-height:1.6;color:#3b3f47;">${escapeHtml(s.digest_intro)}</p>` : ''}
</td></tr>
${articles.map((a) => articleCard(a, 'digest')).join('\n')}
<tr><td style="padding:22px 28px;" align="center">${button(withUtm(absUrl(blogUrl()), 'digest'), 'Все статьи блога', C.blue)}</td></tr>`;
  const html = layout({ title: subject, preheader: articles.map((a) => a.title).slice(0, 3).join(' · '), body });
  return { subject, html, text: `${subject}\n\n${articles.map((a) => plainArticle(a, 'digest')).join('\n\n')}\n\n—\nОтписаться: {{unsubscribe_url}}` };
}

// ---------- Кампании и очередь ----------
function activeCount() { return db.prepare("SELECT COUNT(*) AS n FROM subscribers WHERE status = 'active'").get().n; }

// ---------- Аналитика: пиксель открытий и переходы через редирект ----------
// Ссылки подписаны HMAC — подделать переход или использовать адрес как открытый редирект нельзя.
function trackSecret() {
  let k = settings.get('track_secret');
  if (!k) { k = crypto.randomBytes(24).toString('hex'); settings.setMany({ track_secret: k }); }
  return k;
}
const sign = (v) => crypto.createHmac('sha256', trackSecret()).update(String(v)).digest('hex').slice(0, 16);
const unescapeAttr = (v) => v.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const trackingEnabled = () => isPublicUrl(config.siteUrl);

/** Подменяет ссылки письма на ссылки через блог и добавляет невидимый пиксель открытия */
function addTracking(html, rid) {
  const base = `${config.siteUrl}${config.servicePath}`;
  const out = html.replace(/href="(https?:\/\/[^"]+)"/g, (m, raw) => {
    const url = unescapeAttr(raw);
    if (url.includes('/unsubscribe/') || url.startsWith(`${base}/m/`)) return m;
    return `href="${escapeHtml(`${base}/m/c/${rid}/${sign(rid + '|' + url)}?u=${encodeURIComponent(url)}`)}"`;
  });
  const pixel = `<img src="${base}/m/o/${rid}-${sign('o' + rid)}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;">`;
  return out.includes('</body>') ? out.replace('</body>', pixel + '</body>') : out + pixel;
}

function recordOpen(rid, sig) {
  rid = parseInt(rid, 10);
  if (!rid || sig !== sign('o' + rid)) return false;
  db.prepare("UPDATE campaign_recipients SET open_count = open_count + 1, opened_at = CASE WHEN opened_at = '' THEN datetime('now','localtime') ELSE opened_at END WHERE id = ?").run(rid);
  return true;
}

/** Возвращает адрес для редиректа или null, если подпись неверна */
function recordClick(rid, sig, url) {
  rid = parseInt(rid, 10);
  url = String(url || '');
  if (!rid || !/^https?:\/\//i.test(url) || sig !== sign(rid + '|' + url)) return null;
  const r = db.prepare('SELECT campaign_id FROM campaign_recipients WHERE id = ?').get(rid);
  if (!r) return url;
  // Переход означает и открытие: картинки в письме могли быть отключены
  db.prepare(`UPDATE campaign_recipients SET click_count = click_count + 1,
    clicked_at = CASE WHEN clicked_at = '' THEN datetime('now','localtime') ELSE clicked_at END,
    opened_at = CASE WHEN opened_at = '' THEN datetime('now','localtime') ELSE opened_at END,
    open_count = CASE WHEN open_count = 0 THEN 1 ELSE open_count END WHERE id = ?`).run(rid);
  db.prepare('INSERT INTO campaign_clicks(campaign_id, recipient_id, url) VALUES (?, ?, ?)').run(r.campaign_id, rid, url.slice(0, 2000));
  return url;
}

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
/** Сводка по рассылке: доставлено, открыли, перешли, проценты */
function campaignStats(id) {
  const r = db.prepare(`SELECT
      SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
      SUM(CASE WHEN opened_at <> '' THEN 1 ELSE 0 END) AS opened,
      SUM(CASE WHEN clicked_at <> '' THEN 1 ELSE 0 END) AS clicked,
      SUM(open_count) AS opens, SUM(click_count) AS clicks
    FROM campaign_recipients WHERE campaign_id = ?`).get(id) || {};
  const sent = r.sent || 0, opened = r.opened || 0, clicked = r.clicked || 0;
  return { sent, opened, clicked, opens: r.opens || 0, clicks: r.clicks || 0, openRate: pct(opened, sent), clickRate: pct(clicked, sent), ctor: pct(clicked, opened) };
}

/** Переходы по ссылкам; одинаковые адреса с разными UTM-метками объединяются */
function campaignLinks(id) {
  const map = new Map();
  for (const r of db.prepare('SELECT url, recipient_id FROM campaign_clicks WHERE campaign_id = ?').all(id)) {
    const label = prettyUrl(r.url);
    if (!map.has(label)) map.set(label, { label, url: r.url, clicks: 0, people: new Set() });
    const x = map.get(label); x.clicks++; x.people.add(r.recipient_id);
  }
  return [...map.values()].map((x) => ({ ...x, people: x.people.size })).sort((a, b) => b.clicks - a.clicks).slice(0, 50);
}

function campaignRecipients(id, filter = '') {
  const w = filter === 'opened' ? "AND opened_at <> ''" : filter === 'clicked' ? "AND clicked_at <> ''" : filter === 'unopened' ? "AND status = 'sent' AND opened_at = ''" : '';
  return db.prepare(`SELECT email, status, error, sent_at, opened_at, open_count, clicked_at, click_count FROM campaign_recipients
    WHERE campaign_id = ? ${w} ORDER BY clicked_at DESC, opened_at DESC, id LIMIT 500`).all(id);
}

function prettyUrl(u) {
  try {
    const x = new URL(u);
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'].forEach((k) => x.searchParams.delete(k));
    return (x.host + x.pathname + (x.search || '')).replace(/\/$/, '');
  } catch { return u; }
}

/** Итоги рассылок за последние N дней */
function summary(days = 30) {
  const ids = db.prepare("SELECT id FROM campaigns WHERE created_at >= datetime('now','localtime', ?)").all(`-${days} days`).map((r) => r.id);
  const t = { campaigns: ids.length, sent: 0, opened: 0, clicked: 0, clicks: 0 };
  ids.forEach((id) => { const st = campaignStats(id); t.sent += st.sent; t.opened += st.opened; t.clicked += st.clicked; t.clicks += st.clicks; });
  return { ...t, days, openRate: pct(t.opened, t.sent), clickRate: pct(t.clicked, t.sent), ctor: pct(t.clicked, t.opened) };
}

function getCampaign(id) { return db.prepare('SELECT * FROM campaigns WHERE id = ?').get(id); }
function lastArticleCampaign(articleId) {
  const c = db.prepare("SELECT * FROM campaigns WHERE article_id = ? AND kind = 'article' ORDER BY id DESC LIMIT 1").get(articleId);
  return c ? { ...c, stats: c.tracked ? campaignStats(c.id) : null } : null;
}

function createCampaign(kind, { articleId = null, subject, html, text }) {
  const subs = db.prepare("SELECT id, email, token FROM subscribers WHERE status = 'active'").all();
  const id = db.transaction(() => {
    const cid = db.prepare('INSERT INTO campaigns(kind, article_id, subject, html, text, status, total, tracked) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(kind, articleId, subject, html, text, subs.length ? 'sending' : 'done', subs.length, trackingEnabled() ? 1 : 0).lastInsertRowid;
    const ins = db.prepare('INSERT INTO campaign_recipients(campaign_id, subscriber_id, email, token) VALUES (?, ?, ?, ?)');
    for (const r of subs) ins.run(cid, r.id, r.email, r.token);
    if (!subs.length) db.prepare("UPDATE campaigns SET finished_at = datetime('now','localtime') WHERE id = ?").run(cid);
    return cid;
  })();
  kick();
  return { id, total: subs.length };
}

let busy = false;
let nextAt = 0;
let lastError = '';
async function tick() {
  if (busy || Date.now() < nextAt || !isConfigured()) return;
  const r = db.prepare(`SELECT r.*, c.subject, c.html, c.text, c.tracked FROM campaign_recipients r JOIN campaigns c ON c.id = r.campaign_id
    WHERE c.status = 'sending' AND r.status = 'pending' ORDER BY c.id, r.id LIMIT 1`).get();
  if (!r) return;
  busy = true;
  const s = settings.all();
  const perMin = Math.min(Math.max(parseFloat(s.mail_rate_per_minute) || 20, 1), 600);
  nextAt = Date.now() + 60000 / perMin;
  try {
    // Проверяем, не отписался ли человек, пока шла рассылка
    const sub = r.subscriber_id ? db.prepare('SELECT status FROM subscribers WHERE id = ?').get(r.subscriber_id) : null;
    if (sub && sub.status !== 'active') {
      db.prepare("UPDATE campaign_recipients SET status = 'skipped' WHERE id = ?").run(r.id);
    } else {
      const unsub = unsubscribeUrl(r.token);
      await send({
        to: r.email, subject: r.subject,
        html: r.tracked ? addTracking(personalize(r.html, r.token), r.id) : personalize(r.html, r.token),
        text: r.text.replace('{{unsubscribe_url}}', unsub),
        headers: { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', Precedence: 'bulk' },
      });
      db.prepare("UPDATE campaign_recipients SET status = 'sent', sent_at = datetime('now','localtime') WHERE id = ?").run(r.id);
      db.prepare('UPDATE campaigns SET sent = sent + 1 WHERE id = ?').run(r.campaign_id);
      lastError = '';
    }
  } catch (e) {
    lastError = e.message;
    const fatal = /логин или пароль|не найден|отказал|не ответил|шифрования|Сертификат/.test(e.message);
    if (fatal) {
      // Ошибка подключения — ставим рассылку на паузу, чтобы не «сжечь» весь список
      db.prepare("UPDATE campaigns SET status = 'paused' WHERE id = ?").run(r.campaign_id);
      console.error('[mail] Рассылка приостановлена:', e.message);
    } else {
      db.prepare("UPDATE campaign_recipients SET status = 'error', error = ? WHERE id = ?").run(e.message.slice(0, 500), r.id);
      db.prepare('UPDATE campaigns SET failed = failed + 1 WHERE id = ?').run(r.campaign_id);
    }
  } finally {
    const left = db.prepare("SELECT COUNT(*) AS n FROM campaign_recipients WHERE campaign_id = ? AND status = 'pending'").get(r.campaign_id).n;
    if (!left) db.prepare("UPDATE campaigns SET status = 'done', finished_at = datetime('now','localtime') WHERE id = ? AND status = 'sending'").run(r.campaign_id);
    busy = false;
  }
}
function kick() { setImmediate(() => tick().catch(() => {})); }

function setCampaignStatus(id, action) {
  if (action === 'pause') db.prepare("UPDATE campaigns SET status = 'paused' WHERE id = ? AND status = 'sending'").run(id);
  if (action === 'resume') { db.prepare("UPDATE campaigns SET status = 'sending' WHERE id = ? AND status = 'paused'").run(id); kick(); }
  if (action === 'cancel') {
    db.prepare("UPDATE campaign_recipients SET status = 'cancelled' WHERE campaign_id = ? AND status = 'pending'").run(id);
    db.prepare("UPDATE campaigns SET status = 'cancelled', finished_at = datetime('now','localtime') WHERE id = ? AND status IN ('sending','paused')").run(id);
  }
}

function campaigns(limit = 20) {
  return db.prepare(`SELECT c.id, c.kind, c.article_id, c.subject, c.status, c.total, c.sent, c.failed, c.created_at, c.finished_at, c.tracked,
    (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = c.id AND r.status = 'pending') AS pending
    FROM campaigns c ORDER BY c.id DESC LIMIT ?`).all(limit).map((c) => ({ ...c, stats: c.tracked ? campaignStats(c.id) : null }));
}

function status() {
  return { configured: isConfigured(), lastError, campaigns: campaigns(), active: activeCount() };
}

// ---------- Статьи и дайджест ----------
/** Создаёт рассылку для опубликованных статей с галочкой «Отправить подписчикам» */
function processArticleEmails({ onlyId = null } = {}) {
  if (!isConfigured()) return [];
  const rows = db.prepare(`${ARTICLE_SQL} WHERE a.send_to_email = 1 AND a.email_sent_at = '' AND a.status = 'published' AND a.published_at <= ?
    ${onlyId ? 'AND a.id = ?' : ''}`).all(...[nowLocal(), ...(onlyId ? [onlyId] : [])]);
  const out = [];
  for (const a of rows) {
    const m = articleEmail(a);
    const c = createCampaign('article', { articleId: a.id, ...m });
    db.prepare("UPDATE articles SET email_sent_at = datetime('now','localtime') WHERE id = ?").run(a.id);
    out.push({ id: a.id, campaign: c.id, total: c.total });
    console.log(`[mail] Статья #${a.id} поставлена в рассылку: ${c.total} получателей`);
  }
  return out;
}

function sendDigestNow() {
  const list = digestArticles();
  if (!list.length) return { skipped: true };
  const m = digestEmail(list);
  const c = createCampaign('digest', m);
  settings.setMany({ digest_last_sent: nowLocal() });
  return { campaign: c.id, total: c.total, articles: list.length };
}

function maybeSendDigest() {
  const s = settings.all();
  if (s.digest_enabled !== '1' || !isConfigured()) return;
  const now = new Date();
  const today = nowLocal().slice(0, 10);
  const weekday = now.getDay() === 0 ? 7 : now.getDay(); // 1 — понедельник … 7 — воскресенье
  if (weekday !== parseInt(s.digest_weekday, 10) || now.getHours() < parseInt(s.digest_hour, 10) || s.digest_last_run === today) return;
  settings.setMany({ digest_last_run: today });
  const r = sendDigestNow();
  console.log('[mail] Дайджест:', r.skipped ? 'новых статей нет, письмо не отправлялось' : `${r.articles} статей, ${r.total} получателей`);
}

function startScheduler() {
  setInterval(() => tick().catch(() => {}), 100).unref();
  setInterval(() => { try { processArticleEmails(); maybeSendDigest(); } catch (e) { console.error('[mail]', e.message); } }, 60 * 1000).unref();
}

// ---------- Подписка ----------
const newToken = () => crypto.randomBytes(18).toString('hex');

/** @returns {{ok:boolean, message:string}} */
async function subscribe(email) {
  const s = settings.all();
  const existing = db.prepare('SELECT * FROM subscribers WHERE email = ?').get(email);
  if (existing && existing.status === 'active') return { ok: true, message: 'Этот адрес уже подписан на обновления блога.' };
  const needConfirm = s.double_optin === '1' && isConfigured();
  let sub = existing;
  if (!sub) {
    const id = db.prepare('INSERT INTO subscribers(email, status, token) VALUES (?, ?, ?)').run(email, needConfirm ? 'pending' : 'active', newToken()).lastInsertRowid;
    sub = db.prepare('SELECT * FROM subscribers WHERE id = ?').get(id);
  } else {
    db.prepare("UPDATE subscribers SET status = ?, unsubscribed_at = '' WHERE id = ?").run(needConfirm ? 'pending' : 'active', sub.id);
  }
  if (!needConfirm) {
    db.prepare("UPDATE subscribers SET confirmed_at = datetime('now','localtime') WHERE id = ?").run(sub.id);
    return { ok: true, message: 'Спасибо! Вы подписались на обновления блога.' };
  }
  // Не отправляем письмо подтверждения чаще раза в 2 минуты на один адрес
  if (sub.confirm_sent_at && Date.now() - Date.parse(sub.confirm_sent_at.replace(' ', 'T')) < 120000) {
    return { ok: true, message: `Письмо уже отправлено на ${email}. Проверьте почту и папку «Спам».` };
  }
  try {
    await send({ to: email, ...confirmEmail(sub) });
    db.prepare("UPDATE subscribers SET confirm_sent_at = datetime('now','localtime') WHERE id = ?").run(sub.id);
    return { ok: true, message: `Почти готово! Мы отправили письмо на ${email} — подтвердите подписку по ссылке в нём.` };
  } catch (e) {
    console.error('[mail] Письмо подтверждения не отправлено:', e.message);
    return { ok: false, message: 'Не удалось отправить письмо подтверждения. Попробуйте позже.' };
  }
}

function confirm(token) {
  const sub = token && db.prepare('SELECT * FROM subscribers WHERE token = ?').get(String(token));
  if (!sub) return null;
  if (sub.status !== 'active') db.prepare("UPDATE subscribers SET status = 'active', confirmed_at = datetime('now','localtime'), unsubscribed_at = '' WHERE id = ?").run(sub.id);
  return sub;
}

function unsubscribe(token) {
  const sub = token && db.prepare('SELECT * FROM subscribers WHERE token = ?').get(String(token));
  if (!sub) return null;
  db.prepare("UPDATE subscribers SET status = 'unsubscribed', unsubscribed_at = datetime('now','localtime') WHERE id = ?").run(sub.id);
  return sub;
}

function findByToken(token) { return token ? db.prepare('SELECT * FROM subscribers WHERE token = ?').get(String(token)) : null; }

async function sendTest(to) {
  const s = settings.all();
  const html = layout({ title: 'Проверка рассылки', body: `<tr><td style="padding:28px;"><h1 style="margin:0 0 12px;font-size:22px;">Почта настроена ✅</h1><p style="margin:0;font-size:16px;line-height:1.6;color:#3b3f47;">Это тестовое письмо из админ-панели блога ${escapeHtml(s.site_name)}. Если оно пришло во «Входящие», а не в «Спам», — всё готово к рассылке.</p></td></tr>` });
  return send({ to, subject: 'Проверка рассылки блога', html: personalize(html, null), text: 'Почта настроена. Это тестовое письмо из админ-панели блога.' });
}

function preview(type, id) {
  if (type === 'confirm') return confirmEmail({ email: 'example@mail.by', token: 'preview' }).html;
  if (type === 'article') {
    const a = db.prepare(`${ARTICLE_SQL} WHERE a.id = ?`).get(id);
    return a ? personalize(articleEmail(a).html, 'preview') : null;
  }
  let list = digestArticles();
  let note = '';
  if (!list.length) { list = db.prepare(`${ARTICLE_SQL} WHERE a.status = 'published' AND a.published_at <= ? ORDER BY a.published_at DESC LIMIT 4`).all(nowLocal()); note = 'Новых статей для дайджеста пока нет — для примера показаны последние опубликованные.'; }
  const html = personalize(digestEmail(list).html, 'preview');
  return note ? html.replace(/<body([^>]*)>/, `<body$1><div style="background:#fff7e0;color:#5a4300;font:14px Arial;padding:12px;text-align:center;">${note}</div>`) : html;
}

module.exports = {
  recordOpen, recordClick, campaignStats, campaignLinks, campaignRecipients, summary, getCampaign, lastArticleCampaign, trackingEnabled,
  isConfigured, sendTest, subscribe, confirm, unsubscribe, findByToken, preview,
  createCampaign, setCampaignStatus, status, campaigns, processArticleEmails, sendDigestNow, digestArticles, startScheduler, activeCount,
};
