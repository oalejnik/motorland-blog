'use strict';
const db = require('./db');
const { nowLocal, articleUrl, topicUrl, subtopicUrl } = require('./util');

const ARTICLE_SELECT = `
  SELECT a.*, t.name AS topic_name, t.slug AS topic_slug, t.is_visible AS topic_visible,
         s.name AS subtopic_name, s.slug AS subtopic_slug
  FROM articles a
  JOIN topics t ON t.id = a.topic_id
  LEFT JOIN subtopics s ON s.id = a.subtopic_id`;

const PUBLISHED = `a.status = 'published' AND a.published_at <= @now`;

function withUrl(a) {
  if (!a) return a;
  a.url = articleUrl(a);
  return a;
}

// ---------- Темы ----------
function listTopics({ visibleOnly = false } = {}) {
  return db.prepare(`
    SELECT t.*,
      (SELECT COUNT(*) FROM subtopics s WHERE s.topic_id = t.id) AS subtopic_count,
      (SELECT COUNT(*) FROM articles a WHERE a.topic_id = t.id) AS article_count,
      (SELECT COUNT(*) FROM articles a WHERE a.topic_id = t.id AND ${PUBLISHED}) AS published_count
    FROM topics t ${visibleOnly ? 'WHERE t.is_visible = 1' : ''}
    ORDER BY t.sort_order, t.name`).all({ now: nowLocal() }).map((t) => ({ ...t, url: topicUrl(t) }));
}

function sidebarTopics() {
  return db.prepare(`
    SELECT t.*, (SELECT COUNT(*) FROM articles a WHERE a.topic_id = t.id AND ${PUBLISHED}) AS published_count
    FROM topics t WHERE t.is_visible = 1 AND t.show_in_sidebar = 1
    ORDER BY t.sidebar_order, t.sort_order, t.name`).all({ now: nowLocal() }).map((t) => ({ ...t, url: topicUrl(t) }));
}

function getTopic(id) { return db.prepare('SELECT * FROM topics WHERE id = ?').get(id); }
function getTopicBySlug(slug) { return db.prepare('SELECT * FROM topics WHERE slug = ?').get(slug); }

// ---------- Подтемы ----------
function listSubtopics({ topicId = null, visibleOnly = false, q = '' } = {}) {
  const where = [];
  const params = { topicId, now: nowLocal() };
  if (topicId) where.push('s.topic_id = @topicId');
  if (q) { where.push(`lower_ru(s.name || ' ' || COALESCE(s.h1, '') || ' ' || s.slug || ' ' || t.name) LIKE @q`); params.q = '%' + String(q).toLowerCase() + '%'; }
  if (visibleOnly) where.push('s.is_visible = 1');
  return db.prepare(`
    SELECT s.*, t.name AS topic_name, t.slug AS topic_slug,
      (SELECT COUNT(*) FROM articles a WHERE a.subtopic_id = s.id) AS article_count,
      (SELECT COUNT(*) FROM articles a WHERE a.subtopic_id = s.id AND ${PUBLISHED}) AS published_count
    FROM subtopics s JOIN topics t ON t.id = s.topic_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY t.sort_order, t.name, s.sort_order, s.name`).all(params)
    .map((s) => ({ ...s, url: subtopicUrl(s.topic_slug, s.slug) }));
}

function getSubtopic(id) { return db.prepare('SELECT * FROM subtopics WHERE id = ?').get(id); }
function getSubtopicBySlug(topicId, slug) { return db.prepare('SELECT * FROM subtopics WHERE topic_id = ? AND slug = ?').get(topicId, slug); }

// ---------- Статьи (публичные выборки) ----------
function publishedArticles({ topicId, subtopicId, recommended, popular, excludeNew, limit = 12, offset = 0, order = 'date', excludeIds = [] } = {}) {
  const where = [PUBLISHED];
  const params = { now: nowLocal(), limit, offset };
  if (topicId) { where.push('a.topic_id = @topicId'); params.topicId = topicId; }
  if (subtopicId) { where.push('a.subtopic_id = @subtopicId'); params.subtopicId = subtopicId; }
  if (recommended) where.push('a.is_recommended = 1');
  if (popular) where.push('a.is_popular = 1');
  if (excludeNew) where.push('a.exclude_from_new = 0');
  if (excludeIds.length) where.push(`a.id NOT IN (${excludeIds.map((n) => parseInt(n, 10)).join(',')})`);
  const orderBy = order === 'popular' ? 'a.popular_order, a.published_at DESC' : 'a.published_at DESC, a.id DESC';
  const sqlWhere = 'WHERE ' + where.join(' AND ');
  const items = db.prepare(`${ARTICLE_SELECT} ${sqlWhere} ORDER BY ${orderBy} LIMIT @limit OFFSET @offset`).all(params).map(withUrl);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM articles a ${sqlWhere}`).get(params).n;
  return { items, total };
}

function findPublishedArticle(topicId, subtopicId, slug) {
  const a = db.prepare(`${ARTICLE_SELECT} WHERE a.slug = @slug AND a.topic_id = @topicId AND ${subtopicId ? 'a.subtopic_id = @subtopicId' : 'a.subtopic_id IS NULL'} AND ${PUBLISHED}`)
    .get({ slug, topicId, subtopicId, now: nowLocal() });
  return withUrl(a);
}

function getArticle(id) { return withUrl(db.prepare(`${ARTICLE_SELECT} WHERE a.id = ?`).get(id)); }

function getFaqs(articleId) { return db.prepare('SELECT * FROM faqs WHERE article_id = ? ORDER BY sort_order, id').all(articleId); }

function getRelatedIds(articleId) {
  return db.prepare('SELECT related_id FROM related_articles WHERE article_id = ? ORDER BY sort_order').all(articleId).map((r) => r.related_id);
}

/** Похожие статьи: выбранные вручную, иначе — из той же подтемы/темы */
function relatedArticles(article, limit = 4) {
  const now = nowLocal();
  const manual = db.prepare(`${ARTICLE_SELECT} JOIN related_articles r ON r.related_id = a.id
    WHERE r.article_id = @id AND ${PUBLISHED} ORDER BY r.sort_order`).all({ id: article.id, now }).map(withUrl);
  if (manual.length) return manual.slice(0, limit);
  let items = [];
  if (article.subtopic_id) {
    items = publishedArticles({ subtopicId: article.subtopic_id, limit, excludeIds: [article.id] }).items;
  }
  if (items.length < limit) {
    const more = publishedArticles({ topicId: article.topic_id, limit: limit - items.length, excludeIds: [article.id, ...items.map((i) => i.id)] }).items;
    items = items.concat(more);
  }
  return items;
}

function searchArticles(q, { limit = 20, offset = 0 } = {}) {
  const words = String(q || '').toLowerCase().replace(/ё/g, 'е').split(/\s+/).filter((w) => w.length > 0).slice(0, 8);
  if (!words.length) return { items: [], total: 0 };
  const params = { now: nowLocal(), limit, offset };
  const hay = `lower_ru(a.title || ' ' || a.h1 || ' ' || a.excerpt || ' ' || a.body_text || ' ' || t.name || ' ' || COALESCE(s.name, ''))`;
  const conds = words.map((w, i) => { params['w' + i] = '%' + w.replace(/[%_\\]/g, (m) => '\\' + m) + '%'; return `${hay} LIKE @w${i} ESCAPE '\\'`; });
  const where = `WHERE ${PUBLISHED} AND ${conds.join(' AND ')}`;
  // Совпадения в заголовке — выше
  params.w0t = params.w0;
  const items = db.prepare(`${ARTICLE_SELECT} ${where}
    ORDER BY (lower_ru(a.title || ' ' || a.h1) LIKE @w0t ESCAPE '\\') DESC, a.published_at DESC LIMIT @limit OFFSET @offset`).all(params).map(withUrl);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM articles a JOIN topics t ON t.id = a.topic_id LEFT JOIN subtopics s ON s.id = a.subtopic_id ${where}`).get(params).n;
  return { items, total };
}

// ---------- Админские выборки ----------
function adminArticles({ q, status, topicId, subtopicId, limit = 50, offset = 0 } = {}) {
  const where = [];
  const params = { limit, offset };
  if (q) { where.push(`lower_ru(a.title || ' ' || a.h1 || ' ' || a.slug) LIKE @q`); params.q = '%' + String(q).toLowerCase() + '%'; }
  if (status) { where.push('a.status = @status'); params.status = status; }
  if (topicId) { where.push('a.topic_id = @topicId'); params.topicId = topicId; }
  if (subtopicId) { where.push('a.subtopic_id = @subtopicId'); params.subtopicId = subtopicId; }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const items = db.prepare(`${ARTICLE_SELECT} ${w} ORDER BY a.published_at DESC, a.id DESC LIMIT @limit OFFSET @offset`).all(params).map(withUrl);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM articles a ${w}`).get(params).n;
  return { items, total };
}

function allArticlesBrief() {
  return db.prepare(`${ARTICLE_SELECT} ORDER BY a.published_at DESC`).all().map((a) => ({
    id: a.id, title: a.title, status: a.status, topic: a.topic_name, subtopic: a.subtopic_name, url: articleUrl(a),
    is_popular: a.is_popular, popular_order: a.popular_order, is_recommended: a.is_recommended, exclude_from_new: a.exclude_from_new,
    published_at: a.published_at,
  }));
}

function isPublished(a) { return a && a.status === 'published' && a.published_at <= nowLocal(); }

module.exports = {
  listTopics, sidebarTopics, getTopic, getTopicBySlug,
  listSubtopics, getSubtopic, getSubtopicBySlug,
  publishedArticles, findPublishedArticle, getArticle, getFaqs, getRelatedIds, relatedArticles, searchArticles,
  adminArticles, allArticlesBrief, isPublished, withUrl,
};
