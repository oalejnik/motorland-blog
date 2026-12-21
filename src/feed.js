'use strict';
/**
 * Импорт товарного фида (YML) в таблицу products.
 * Фид разбирается потоково, поэтому подходят файлы на сотни тысяч предложений.
 */
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const sax = require('sax');
const db = require('./db');
const settings = require('./settings');
const config = require('./config');

const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
const isTrue = (v) => /^(true|1|да|yes)$/i.test(String(v || '').trim());

let running = null;
// Состояние текущей загрузки — для прогресс-бара в админке
let progress = { stage: 'idle', bytes: 0, totalBytes: 0, offers: 0, startedAt: 0, message: '' };
const setStage = (stage, message = '') => { progress.stage = stage; progress.message = message; };

function status() {
  const s = settings.all();
  return {
    running: !!running,
    progress: { ...progress, elapsed: progress.startedAt ? Math.round((Date.now() - progress.startedAt) / 1000) : 0 },
    lastImport: s.feed_last_import || '',
    lastCount: parseInt(s.feed_last_count || '0', 10),
    lastError: s.feed_last_error || '',
    lastDuration: s.feed_last_duration || '',
    total: db.prepare('SELECT COUNT(*) AS n FROM products').get().n,
    available: db.prepare('SELECT COUNT(*) AS n FROM products WHERE available = 1').get().n,
  };
}

function explainFetchError(e, src) {
  const c = e.cause || {};
  const code = c.code || e.code || '';
  const map = {
    ENOTFOUND: 'сервер не найден — проверьте адрес',
    ECONNREFUSED: 'сервер отказал в соединении',
    ECONNRESET: 'соединение оборвалось',
    ETIMEDOUT: 'сервер не ответил вовремя',
    UND_ERR_CONNECT_TIMEOUT: 'сервер не ответил вовремя',
    CERT_HAS_EXPIRED: 'у сайта истёк SSL-сертификат',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'не удалось проверить SSL-сертификат сайта',
    SELF_SIGNED_CERT_IN_CHAIN: 'не удалось проверить SSL-сертификат — возможно, мешает антивирус или прокси. Попробуйте запустить блог командой: set NODE_OPTIONS=--use-system-ca && npm start',
    UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'не удалось проверить SSL-сертификат — возможно, мешает антивирус или прокси. Попробуйте запустить блог командой: set NODE_OPTIONS=--use-system-ca && npm start',
  };
  return new Error(`Не удалось скачать фид (${src}): ${map[code] || c.message || e.message}${code ? ` [${code}]` : ''}`);
}

async function openSource(src) {
  if (/^https?:\/\//i.test(src)) {
    let res;
    try {
      res = await fetch(src, { headers: { 'User-Agent': 'Mozilla/5.0 (MotorlandBlog feed import)', Accept: 'application/xml,text/xml,*/*' }, redirect: 'follow' });
    } catch (e) { throw explainFetchError(e, src); }
    if (!res.ok) throw new Error(`Сервер вернул ошибку HTTP ${res.status} ${res.statusText || ''} для ${src}`.trim());
    const len = parseInt(res.headers.get('content-length') || '0', 10);
    const gz = /gzip|deflate|br/i.test(res.headers.get('content-encoding') || '');
    progress.totalBytes = gz ? 0 : len; // при сжатии размер в заголовке не совпадает с распакованными данными
    let stream = Readable.fromWeb(res.body);
    if (/\.gz($|\?)/i.test(src) && !gz) stream = stream.pipe(require('zlib').createGunzip());
    return stream;
  }
  const file = path.isAbsolute(src) ? src : path.join(config.root, src);
  if (!fs.existsSync(file)) throw new Error('Файл фида не найден: ' + file);
  let stream = fs.createReadStream(file);
  if (/\.gz$/i.test(file)) stream = stream.pipe(require('zlib').createGunzip());
  else progress.totalBytes = fs.statSync(file).size;
  return stream;
}

/** Определяет кодировку по XML-декларации и превращает байты в текст UTF-8 для парсера */
function decoder() {
  const { Transform } = require('stream');
  let dec = null;
  let head = Buffer.alloc(0);
  return new Transform({
    readableObjectMode: false,
    transform(chunk, enc, cb) {
      progress.bytes += chunk.length;
      try {
        if (!dec) {
          head = Buffer.concat([head, chunk]);
          if (head.length < 200 && !head.includes(0x3e)) return cb(); // ждём конца декларации
          let start = 0;
          if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) start = 3; // BOM
          const decl = head.slice(start, Math.min(head.length, start + 300)).toString('latin1');
          const m = decl.match(/<\?xml[^>]*encoding=["']([^"']+)["']/i);
          let label = (m ? m[1] : 'utf-8').toLowerCase();
          if (label === 'cp1251') label = 'windows-1251';
          try { dec = new TextDecoder(label); } catch { throw new Error(`Неподдерживаемая кодировка фида: ${m && m[1]}`); }
          let text = dec.decode(head.slice(start), { stream: true });
          text = text.replace(/(<\?xml[^>]*encoding=["'])[^"']+(["'])/i, '$1UTF-8$2');
          head = null;
          return cb(null, text);
        }
        cb(null, dec.decode(chunk, { stream: true }));
      } catch (e) { cb(e); }
    },
    flush(cb) {
      if (!dec && head && head.length) { dec = new TextDecoder('utf-8'); return cb(null, dec.decode(head)); }
      cb(null, dec ? dec.decode() : '');
    },
  });
}

function importFeed(src) {
  if (running) return running;
  src = String(src || settings.get('feed_url') || '').trim();
  if (!src) return Promise.reject(new Error('Не указан адрес фида'));
  const started = Date.now();
  progress = { stage: 'connect', bytes: 0, totalBytes: 0, offers: 0, startedAt: started, message: '' };

  running = (async () => {
    const stream = await openSource(src);
    setStage('download');
    db.exec('DROP TABLE IF EXISTS products_import; CREATE TEMP TABLE products_import AS SELECT * FROM products WHERE 0;');
    const ins = db.prepare(`INSERT INTO products_import(id, vendor_code, available, url, price, currency, picture, name, vendor, model, part_name, category,
      construct_number, engine_marking, year, is_new, discount, vendor_l, model_l, part_l)
      VALUES (@id, @vendor_code, @available, @url, @price, @currency, @picture, @name, @vendor, @model, @part_name, @category,
      @construct_number, @engine_marking, @year, @is_new, @discount, @vendor_l, @model_l, @part_l)`);
    const flush = db.transaction((rows) => { for (const r of rows) ins.run(r); });

    let batch = [];
    let count = 0;
    let cur = null;
    let tag = null;
    let paramName = null;
    let text = '';
    let sawRoot = false;

    const parser = sax.createStream(true, { trim: false, normalize: false });
    parser.on('opentag', (node) => {
      const n = node.name;
      sawRoot = true;
      if (n === 'offer') {
        cur = { id: String(node.attributes.id || ''), available: node.attributes.available === undefined ? 1 : (isTrue(node.attributes.available) ? 1 : 0), params: {} };
      } else if (cur) {
        tag = n; text = '';
        paramName = n === 'param' ? String(node.attributes.name || '') : null;
      }
    });
    parser.on('text', (t) => { if (cur && tag) text += t; });
    parser.on('cdata', (t) => { if (cur && tag) text += t; });
    parser.on('closetag', (n) => {
      if (!cur) return;
      if (n === 'offer') {
        const p = cur.params;
        const descr = cur.description || '';
        const vendor = p['Марка'] || cur.vendor || '';
        const model = p['Модель'] || cur.model || '';
        const part = p['Название запчасти'] || cur.name || '';
        const row = {
          id: cur.id,
          vendor_code: cur.vendorCode || '',
          available: cur.available,
          url: cur.url || '',
          price: parseFloat(String(cur.price || '0').replace(/\s/g, '').replace(',', '.')) || 0,
          currency: cur.currencyId || '',
          picture: cur.picture || '',
          name: cur.name || part,
          vendor, model, part_name: part,
          category: p['Категория запчасти'] || '',
          construct_number: p['Конструкционный номер'] || '',
          engine_marking: p['Маркировка двигателя'] || '',
          year: (descr.match(/Год:\s*(\d{4})/) || [])[1] || '',
          is_new: isTrue(p['new']) ? 1 : 0,
          discount: isTrue(p['скидка']) ? 1 : 0,
          vendor_l: norm(vendor), model_l: norm(model), part_l: norm(part),
        };
        if (row.id) { batch.push(row); count++; progress.offers = count; }
        if (batch.length >= 2000) { flush(batch); batch = []; }
        cur = null; tag = null;
        return;
      }
      if (n === tag) {
        const v = text.trim();
        if (n === 'param') { if (paramName) cur.params[paramName] = v; }
        else if (n === 'picture') { if (!cur.picture) cur.picture = v; }
        else cur[n] = v;
        tag = null; paramName = null; text = '';
      }
    });

    await new Promise((resolve, reject) => {
      const fail = (e) => reject(e && /Line:|Unexpected|Invalid|Unclosed|Non-whitespace/i.test(e.message)
        ? new Error(`Фид повреждён или это не XML (после ${count} предложений): ${e.message.split('\n')[0]}`)
        : e);
      parser.on('error', fail);
      parser.on('end', resolve);
      const dec = decoder();
      dec.on('error', fail);
      stream.on('error', (e) => fail(explainFetchError(e, src)));
      stream.pipe(dec).pipe(parser);
    });
    if (batch.length) flush(batch);
    if (!count) throw new Error(sawRoot ? 'В фиде не найдено ни одного предложения <offer>' : 'Файл пустой или это не XML-фид');

    setStage('save');
    db.transaction(() => {
      db.exec('DELETE FROM products; INSERT OR REPLACE INTO products SELECT * FROM products_import;');
    })();
    db.exec('DROP TABLE IF EXISTS products_import;');
    cache.clear();
    const dur = ((Date.now() - started) / 1000).toFixed(1);
    settings.setMany({ feed_last_import: new Date().toISOString(), feed_last_count: count, feed_last_error: '', feed_last_duration: dur });
    setStage('done', `Загружено предложений: ${count}`);
    console.log(`[feed] Импортировано предложений: ${count} за ${dur} с`);
    return count;
  })().catch((e) => {
    try { db.exec('DROP TABLE IF EXISTS products_import;'); } catch { /* */ }
    setStage('error', e.message);
    settings.setMany({ feed_last_error: `${new Date().toLocaleString('ru-RU')}: ${e.message}` });
    console.error('[feed] Ошибка импорта:', e.message);
    throw e;
  }).finally(() => { running = null; });

  return running;
}

/** Автообновление по расписанию из настроек */
function startScheduler() {
  const tick = () => {
    const s = settings.all();
    const hours = parseFloat(s.feed_interval_hours || '0');
    if (!s.feed_url || !hours) return;
    const last = s.feed_last_import ? Date.parse(s.feed_last_import) : 0;
    if (Date.now() - last >= hours * 3600 * 1000) importFeed().catch(() => {});
  };
  setTimeout(tick, 5000);
  setInterval(tick, 5 * 60 * 1000).unref();
}

// ---------- Выборка товаров для блока ----------
function parseSkus(s) {
  return [...new Set(String(s || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))].slice(0, 100);
}

const ORDER = {
  cheap: 'price ASC',
  expensive: 'price DESC',
  discount: 'discount DESC, price ASC',
  new: 'is_new DESC, CAST(id AS INTEGER) DESC',
};

/**
 * @param {object} cfg данные блока: mode ('skus'|'filter'), skus, vendor, model, part, sort, limit, onlyAvailable
 * @returns {{items: object[], total: number}}
 */
const cache = new Map(); // результаты подборок живут 10 минут и сбрасываются после импорта
function selectProducts(cfg = {}) {
  const key = JSON.stringify([cfg.mode, cfg.skus, cfg.vendor, cfg.model, cfg.part, cfg.partExact, cfg.sort, cfg.limit, cfg.onlyAvailable]);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.v;
  const v = selectProductsRaw(cfg);
  if (cache.size > 500) cache.clear();
  cache.set(key, { t: Date.now(), v });
  return v;
}

function selectProductsRaw(cfg = {}) {
  const limit = Math.min(Math.max(parseInt(cfg.limit, 10) || 4, 1), 24);
  const onlyAvail = cfg.onlyAvailable !== false;
  if (cfg.mode === 'skus') {
    const skus = parseSkus(cfg.skus);
    if (!skus.length) return { items: [], total: 0 };
    const ph = skus.map(() => '?').join(',');
    const rows = db.prepare(`SELECT * FROM products WHERE (vendor_code IN (${ph}) OR id IN (${ph}))${onlyAvail ? ' AND available = 1' : ''}`).all(...skus, ...skus);
    // Сохраняем порядок, в котором артикулы перечислены в блоке
    const pos = (r) => { const i = skus.indexOf(r.vendor_code); return i >= 0 ? i : skus.indexOf(r.id); };
    rows.sort((a, b) => pos(a) - pos(b));
    return { items: rows.slice(0, limit), total: rows.length };
  }
  const where = [];
  const params = {};
  if (cfg.vendor) { where.push('vendor_l = @vendor'); params.vendor = norm(cfg.vendor); }
  if (cfg.model) { where.push('model_l = @model'); params.model = norm(cfg.model); }
  if (cfg.part) {
    const p = norm(cfg.part);
    if (cfg.partExact) { where.push('part_l = @part'); params.part = p; } else { where.push("part_l LIKE @part ESCAPE '\\'"); params.part = '%' + p.replace(/[%_\\]/g, (m) => '\\' + m) + '%'; }
  }
  if (!where.length) return { items: [], total: 0 };
  if (onlyAvail) where.push('available = 1');
  const w = 'WHERE ' + where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS n FROM products ${w}`).get(params).n;
  const items = db.prepare(`SELECT * FROM products ${w} ORDER BY ${ORDER[cfg.sort] || ORDER.cheap} LIMIT ${limit}`).all(params);
  return { items, total };
}

/** Подсказки для полей «Марка», «Модель», «Запчасть» */
function suggest(field, { vendor, model, q } = {}) {
  const col = { vendor: 'vendor', model: 'model', part: 'part_name' }[field];
  if (!col) return [];
  const where = [];
  const params = {};
  if (field !== 'vendor' && vendor) { where.push('vendor_l = @vendor'); params.vendor = norm(vendor); }
  if (field === 'part' && model) { where.push('model_l = @model'); params.model = norm(model); }
  if (q) { where.push(`${col === 'part_name' ? 'part_l' : col + '_l'} LIKE @q`); params.q = '%' + norm(q) + '%'; }
  where.push(`${col} <> ''`);
  return db.prepare(`SELECT ${col} AS value, COUNT(*) AS n FROM products WHERE ${where.join(' AND ')} GROUP BY ${col} ORDER BY n DESC LIMIT 40`).all(params);
}

module.exports = { importFeed, startScheduler, status, selectProducts, suggest, parseSkus };
