'use strict';
/**
 * Превращает JSON редактора (Editor.js) в HTML статьи, оглавление и простой текст для поиска.
 */
const sanitizeHtml = require('sanitize-html');
const config = require('./config');
const { escapeHtml, slugify, icon } = require('./util');

const siteHost = (() => { try { return new URL(config.siteUrl).host; } catch { return ''; } })();

function inline(html) {
  return sanitizeHtml(String(html ?? ''), {
    allowedTags: ['b', 'strong', 'i', 'em', 'a', 'br', 'u', 'mark', 'code'],
    allowedAttributes: { a: ['href', 'title'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowProtocolRelative: false,
    transformTags: {
      strong: 'b',
      em: 'i',
      a: (tagName, attribs) => {
        const href = attribs.href || '';
        const external = /^https?:\/\//i.test(href) && !href.includes('//' + siteHost) && !/motorland\.by/i.test(href);
        return { tagName: 'a', attribs: external ? { href, target: '_blank', rel: 'noopener' } : { href } };
      },
    },
  });
}

function plain(html) {
  return sanitizeHtml(String(html ?? ''), { allowedTags: [], allowedAttributes: {} })
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function safeUrl(u) {
  u = String(u || '').trim();
  if (/^(https?:\/\/|\/|#|mailto:|tel:)/i.test(u)) return u;
  return '';
}

function parse(json) {
  if (!json) return { blocks: [] };
  if (typeof json === 'object') return json;
  try { const d = JSON.parse(json); return d && Array.isArray(d.blocks) ? d : { blocks: [] }; } catch { return { blocks: [] }; }
}

// Выноски по дизайн-системе: «Важно» — красная, «Обратите внимание» — справочная синяя, «Совет Моторлэнд» — «Совет эксперта»
const CALLOUTS = {
  important: { label: 'Важно', icon: 'alert', tone: 'important' },
  attention: { label: 'Обратите внимание', icon: 'info', tone: 'info' },
  tip: { label: 'Совет Моторлэнд', icon: 'cap', tone: 'expert' },
};

function renderListItems(items, style) {
  const tag = style === 'ordered' ? 'ol' : 'ul';
  let out = '';
  for (const it of items || []) {
    if (typeof it === 'string') { out += `<li>${inline(it)}</li>`; continue; }
    const content = inline(it.content ?? '');
    const nested = it.items && it.items.length ? `<${tag}>${renderListItems(it.items, style)}</${tag}>` : '';
    out += `<li>${content}${nested}</li>`;
  }
  return out;
}

function listText(items) {
  return (items || []).map((it) => (typeof it === 'string' ? plain(it) : plain(it.content) + ' ' + listText(it.items))).join(' ');
}

/**
 * @returns {{html: string, toc: Array<{level:number,id:string,text:string}>, text: string}}
 */
function renderBody(json) {
  const data = parse(json);
  const usedIds = new Set();
  const toc = [];
  const text = [];
  let html = '';

  const uniqueId = (t) => {
    let base = slugify(t) || 'section';
    let id = base, i = 2;
    while (usedIds.has(id)) id = `${base}-${i++}`;
    usedIds.add(id);
    return id;
  };

  for (const block of data.blocks || []) {
    const d = block.data || {};
    switch (block.type) {
      case 'paragraph': {
        const c = inline(d.text);
        if (!plain(c)) break;
        html += `<p>${c}</p>\n`;
        text.push(plain(c));
        break;
      }
      case 'header': {
        let level = parseInt(d.level, 10) || 2;
        if (level < 2) level = 2; // H1 в тексте запрещён — он задаётся отдельным полем
        if (level > 4) level = 4;
        const t = plain(d.text);
        if (!t) break;
        const id = uniqueId(t);
        if (level <= 3) toc.push({ level, id, text: t });
        html += `<h${level} id="${id}">${inline(d.text)}</h${level}>\n`;
        text.push(t);
        break;
      }
      case 'list': {
        const style = d.style === 'ordered' ? 'ordered' : 'unordered';
        const tag = style === 'ordered' ? 'ol' : 'ul';
        html += `<${tag}>${renderListItems(d.items, style)}</${tag}>\n`;
        text.push(listText(d.items));
        break;
      }
      case 'table': {
        const rows = Array.isArray(d.content) ? d.content : [];
        if (!rows.length) break;
        let t = '<div class="table-wrap"><table>';
        let start = 0;
        if (d.withHeadings) {
          t += '<thead><tr>' + rows[0].map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead>';
          start = 1;
        }
        t += '<tbody>';
        for (let i = start; i < rows.length; i++) t += '<tr>' + rows[i].map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>';
        t += '</tbody></table></div>\n';
        html += t;
        text.push(rows.flat().map(plain).join(' '));
        break;
      }
      case 'image': {
        const url = safeUrl(d.url || (d.file && d.file.url));
        if (!url) break;
        const align = ['full', 'center', 'left', 'right'].includes(d.align) ? d.align : 'full';
        const cap = inline(d.caption);
        html += `<figure class="article-figure align-${align}"><img src="${escapeHtml(url)}" alt="${escapeHtml(d.alt || plain(d.caption) || '')}" loading="lazy">${plain(cap) ? `<figcaption>${cap}</figcaption>` : ''}</figure>\n`;
        if (d.alt) text.push(d.alt);
        break;
      }
      case 'callout': {
        const type = CALLOUTS[d.type] ? d.type : 'important';
        const c = inline(d.text);
        if (!plain(c)) break;
        html += `<aside class="ml-callout ml-callout--${CALLOUTS[type].tone} callout-${type}"><div class="ml-callout__icon">${icon(CALLOUTS[type].icon, 20)}</div><div class="ml-callout__body"><div class="ml-callout__title">${CALLOUTS[type].label}</div><div class="ml-callout__text">${c}</div></div></aside>\n`;
        text.push(CALLOUTS[type].label + ': ' + plain(c));
        break;
      }
      case 'cta': {
        const url = safeUrl(d.buttonUrl);
        const img = safeUrl(d.image);
        // CTA = PromoBanner (широкий вариант) из дизайн-системы
        html += `<section class="ml-promo ml-promo--wide cta-block">` +
          `<div class="ml-promo__text">${d.title ? `<h3>${escapeHtml(d.title)}</h3>` : ''}${d.text ? `<p>${inline(d.text)}</p>` : ''}</div>` +
          (img ? `<img class="ml-promo__img" src="${escapeHtml(img)}" alt="" loading="lazy">` : `<span class="ml-promo__img ml-promo__img--empty" aria-hidden="true">${icon('part', 40)}</span>`) +
          `${url && d.buttonText ? `<a class="ml-btn ml-btn--primary ml-btn--md ml-promo__cta" href="${escapeHtml(url)}">${escapeHtml(d.buttonText)}${icon('arrowRight', 18)}</a>` : ''}` +
          `</section>\n`;
        text.push([d.title, plain(d.text)].filter(Boolean).join(' '));
        break;
      }
      case 'products': {
        const out = renderProducts(d);
        if (out) html += out + '\n';
        if (d.title) text.push(d.title);
        break;
      }
      case 'delimiter':
        html += '<hr>\n';
        break;
      default:
        break;
    }
  }

  return { html, toc, text: text.join('\n') };
}

function formatPrice(n) {
  const v = Math.round(Number(n) * 100) / 100;
  return v.toLocaleString('ru-RU', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }).replace(/\u00a0/g, ' ');
}

/** Блок «Подборка запчастей»: товары берутся из фида на момент открытия страницы */
function renderProducts(d) {
  const feed = require('./feed');
  const settings = require('./settings');
  const s = settings.all();
  let res;
  try { res = feed.selectProducts(d); } catch (e) { console.error('[products]', e.message); return ''; }
  const allUrl = safeUrl(d.allUrl);
  if (!res.items.length && !allUrl) return '';
  const cur = s.currency_label || '';
  const idField = s.cart_id_field === 'vendor_code' ? 'vendor_code' : 'id';
  const title = d.title || s.products_title;
  let h = `<section class="products-block">`;
  h += `<div class="products-head"><div><div class="products-title">${escapeHtml(title)}</div>`;
  if (d.subtitle) h += `<div class="products-sub">${escapeHtml(d.subtitle)}</div>`;
  h += `</div>`;
  if (allUrl && res.total > res.items.length) h += `<a class="products-all-top" href="${escapeHtml(allUrl)}">Все предложения${d.mode !== 'skus' ? ` (${res.total})` : ''} →</a>`;
  h += `</div>`;
  if (res.items.length) {
    // Галерея с прокруткой: на десктопе видно 3 карточки, на телефоне — 1
    h += `<div class="products-gallery">`;
    h += `<button type="button" class="pg-arrow pg-prev" aria-label="Назад" hidden>${icon('chevronRight', 20, 'flip')}</button>`;
    h += `<button type="button" class="pg-arrow pg-next" aria-label="Вперёд" hidden>${icon('chevronRight', 20)}</button>`;
    h += `<div class="products-grid" tabindex="0" aria-label="${escapeHtml(title)}">`;
    for (const p of res.items) {
      const url = safeUrl(p.url);
      const badges = [];
      if (p.discount) badges.push('<span class="pbadge pbadge-sale">Скидка</span>');
      if (p.is_new) badges.push('<span class="pbadge pbadge-new">Новое поступление</span>');
      const meta = [p.vendor && p.model ? `${p.vendor} ${p.model}` : '', p.year ? `${p.year} г.` : '', p.engine_marking ? `двиг. ${p.engine_marking}` : ''].filter(Boolean).join(' · ');
      h += `<div class="pcard${p.available ? '' : ' pcard-sold'}">` +
        `<a class="pcard-img" href="${escapeHtml(url)}" target="_blank" rel="noopener">${p.picture ? `<img src="${escapeHtml(safeUrl(p.picture))}" alt="${escapeHtml(p.name)}" loading="lazy">` : '<span class="pcard-noimg">Нет фото</span>'}${badges.length ? `<span class="pbadges">${badges.join('')}</span>` : ''}</a>` +
        `<div class="pcard-body">` +
        `<a class="pcard-name" href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(p.name)}</a>` +
        (meta ? `<div class="pcard-meta">${escapeHtml(meta)}</div>` : '') +
        `<div class="pcard-meta">Арт. ${escapeHtml(p.vendor_code || p.id)}${p.construct_number ? ` · № ${escapeHtml(p.construct_number)}` : ''}</div>` +
        `<div class="pcard-price">${formatPrice(p.price)} ${escapeHtml(cur)}</div>` +
        (p.available
          ? `<button type="button" class="btn btn-cart" data-cart-id="${escapeHtml(p[idField])}" data-url="${escapeHtml(url)}">В корзину</button>`
          : `<span class="pcard-soldout">Продано</span>`) +
        `</div></div>`;
    }
    h += `</div></div>`;
  }
  if (allUrl) h += `<a class="products-all" href="${escapeHtml(allUrl)}">${escapeHtml(d.allText || 'Смотреть все предложения в каталоге')}</a>`;
  h += `</section>`;
  return h;
}

module.exports = { renderBody, plain, inline };
