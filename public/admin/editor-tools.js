/* Собственные блоки редактора: изображение, акцентный блок, CTA, внутренняя ссылка */
(function () {
  function el(tag, cls, attrs) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (attrs) Object.keys(attrs).forEach(function (k) { if (k === 'text') e.textContent = attrs[k]; else if (k === 'html') e.innerHTML = attrs[k]; else e.setAttribute(k, attrs[k]); });
    return e;
  }
  function editable(cls, html, placeholder) {
    var d = el('div', 'ce ' + (cls || ''), { contenteditable: 'true', 'data-placeholder': placeholder || '' });
    d.innerHTML = html || '';
    return d;
  }
  function pickFile(cb) {
    var i = el('input', '', { type: 'file', accept: 'image/jpeg,image/png,image/webp,image/gif,image/avif' });
    i.addEventListener('change', function () { if (i.files[0]) cb(i.files[0]); });
    i.click();
  }

  /* ---------- Изображение ---------- */
  function ImageTool(opts) {
    this.api = opts.api; this.block = opts.block; this.readOnly = opts.readOnly;
    this.data = Object.assign({ url: '', alt: '', caption: '', align: 'full' }, opts.data || {});
    if (opts.data && opts.data.file && opts.data.file.url && !this.data.url) this.data.url = opts.data.file.url;
  }
  ImageTool.toolbox = { title: 'Изображение', icon: '<svg width="17" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/></svg>' };
  ImageTool.prototype.render = function () {
    var self = this;
    this.wrap = el('div', 'ed-image');
    this.draw();
    if (!this.data.url && !this._autoOpened) { this._autoOpened = true; setTimeout(function () { self.choose(); }, 50); }
    return this.wrap;
  };
  ImageTool.prototype.choose = function () {
    var self = this;
    pickFile(function (f) {
      self.wrap.classList.add('loading');
      uploadImage(f).then(function (url) { self.data.url = url; self.draw(); })
        .catch(function (e) { alert(e.message); })
        .finally(function () { self.wrap.classList.remove('loading'); });
    });
  };
  ImageTool.prototype.remove = function () {
    var idx = this.api.blocks.getBlockIndex ? this.api.blocks.getBlockIndex(this.block.id) : this.api.blocks.getCurrentBlockIndex();
    this.api.blocks.delete(idx);
  };
  ImageTool.prototype.draw = function () {
    var self = this, d = this.data;
    this.wrap.innerHTML = '';
    if (!d.url) {
      var b = el('button', 'ed-upload', { type: 'button', html: '<b>Загрузить изображение</b><span>JPG, PNG, WebP, GIF до 10 МБ</span>' });
      b.addEventListener('click', function () { self.choose(); });
      this.wrap.appendChild(b);
      return;
    }
    var fig = el('div', 'ed-image-fig align-' + d.align);
    fig.appendChild(el('img', '', { src: d.url, alt: d.alt }));
    this.wrap.appendChild(fig);
    var row = el('div', 'ed-image-fields');
    this.altIn = el('input', '', { placeholder: 'Например: Радиатор охлаждения VW Passat B6 с трещиной в бачке', value: d.alt });
    this.capIn = el('input', '', { placeholder: 'Например: Трещина в пластиковом бачке радиатора', value: d.caption });
    var align = el('select');
    [['full', 'Во всю ширину'], ['center', 'По центру'], ['left', 'Слева, текст обтекает'], ['right', 'Справа, текст обтекает']].forEach(function (o) {
      var op = el('option', '', { value: o[0], text: o[1] }); if (o[0] === d.align) op.selected = true; align.appendChild(op);
    });
    align.addEventListener('change', function () { d.align = align.value; fig.className = 'ed-image-fig align-' + d.align; });
    var rep = el('button', 'ed-btn', { type: 'button', text: 'Заменить' });
    rep.addEventListener('click', function () { self.choose(); });
    var del = el('button', 'ed-btn danger', { type: 'button', text: 'Удалить' });
    del.addEventListener('click', function () { if (confirm('Удалить изображение из статьи?')) self.remove(); });
    function labeled(title, hint, input) {
      var f = el('label', 'ed-image-field');
      f.appendChild(el('span', 'ed-image-field-title', { html: title + (hint ? ' <i>' + hint + '</i>' : '') }));
      f.appendChild(input);
      return f;
    }
    row.appendChild(labeled('ALT (альтернативный текст)', '— не виден читателю, нужен для поисковиков: что изображено на фото', this.altIn));
    row.appendChild(labeled('Подпись под изображением', '— видна читателю под фото, необязательно', this.capIn));
    var tools = el('div', 'ed-image-tools'); tools.appendChild(el('span', 'ed-label', { text: 'Расположение:' })); tools.appendChild(align); tools.appendChild(rep); tools.appendChild(del);
    row.appendChild(tools);
    this.wrap.appendChild(row);
  };
  ImageTool.prototype.save = function () {
    return { url: this.data.url, alt: this.altIn ? this.altIn.value.trim() : this.data.alt, caption: this.capIn ? this.capIn.value.trim() : this.data.caption, align: this.data.align };
  };
  ImageTool.prototype.validate = function (d) { return !!d.url; };

  /* ---------- Акцентный блок ---------- */
  var CALLOUTS = { important: 'Важно', attention: 'Обратите внимание', tip: 'Совет Моторлэнд' };
  function CalloutTool(opts) { this.data = Object.assign({ type: 'important', text: '' }, opts.data || {}); this.api = opts.api; }
  CalloutTool.toolbox = { title: 'Акцентный блок', icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/></svg>' };
  CalloutTool.enableLineBreaks = true;
  CalloutTool.sanitize = { text: { b: true, i: true, a: { href: true }, br: true } };
  CalloutTool.prototype.render = function () {
    var self = this;
    var w = el('div', 'ed-callout callout-' + this.data.type);
    var sel = el('select', 'ed-callout-type');
    Object.keys(CALLOUTS).forEach(function (k) { var o = el('option', '', { value: k, text: CALLOUTS[k] }); if (k === self.data.type) o.selected = true; sel.appendChild(o); });
    sel.addEventListener('change', function () { self.data.type = sel.value; w.className = 'ed-callout callout-' + sel.value; });
    this.textEl = editable('ed-callout-text', this.data.text, 'Текст блока, например: перед покупкой двигателя проверьте его совместимость с автомобилем.');
    w.appendChild(sel); w.appendChild(this.textEl);
    return w;
  };
  CalloutTool.prototype.save = function () { return { type: this.data.type, text: this.textEl.innerHTML.trim() }; };
  CalloutTool.prototype.validate = function (d) { return d.text.replace(/<[^>]+>/g, '').trim().length > 0; };

  /* ---------- CTA / переход в каталог ---------- */
  function CtaTool(opts) {
    this.data = Object.assign({ title: 'Ищете двигатель?', text: '', buttonText: 'Перейти в каталог', buttonUrl: '', image: '' }, opts.data || {});
  }
  CtaTool.toolbox = { title: 'Блок CTA (каталог)', icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="6" width="18" height="12" rx="3"/><path d="M8 12h8M13 9l3 3-3 3"/></svg>' };
  CtaTool.prototype.render = function () {
    var self = this, d = this.data;
    var w = el('div', 'ed-cta');
    w.appendChild(el('div', 'ed-cta-label', { text: 'Блок CTA — переход в каталог' }));
    var grid = el('div', 'ed-cta-grid');
    function inp(key, ph) { var i = el('input', '', { placeholder: ph, value: d[key] || '' }); i.addEventListener('input', function () { d[key] = i.value; }); return i; }
    this.title = inp('title', 'Заголовок, например: Ищете двигатель?');
    this.text = el('textarea', '', { placeholder: 'Текст (необязательно)', rows: '2' }); this.text.value = d.text || ''; this.text.addEventListener('input', function () { d.text = self.text.value; });
    this.btn = inp('buttonText', 'Текст кнопки');
    this.url = inp('buttonUrl', 'URL кнопки, например https://motorland.by/catalog/dvigateli/');
    grid.appendChild(this.title); grid.appendChild(this.text);
    var r = el('div', 'ed-cta-row'); r.appendChild(this.btn); r.appendChild(this.url); grid.appendChild(r);
    var imgRow = el('div', 'ed-cta-img');
    function drawImg() {
      imgRow.innerHTML = '';
      if (d.image) {
        imgRow.appendChild(el('img', '', { src: d.image, alt: '' }));
        var rm = el('button', 'ed-btn danger', { type: 'button', text: 'Убрать изображение' });
        rm.addEventListener('click', function () { d.image = ''; drawImg(); });
        imgRow.appendChild(rm);
      } else {
        var add = el('button', 'ed-btn', { type: 'button', text: '+ Изображение (необязательно)' });
        add.addEventListener('click', function () { pickFile(function (f) { uploadImage(f).then(function (u) { d.image = u; drawImg(); }).catch(function (e) { alert(e.message); }); }); });
        imgRow.appendChild(add);
      }
    }
    drawImg();
    grid.appendChild(imgRow);
    w.appendChild(grid);
    return w;
  };
  CtaTool.prototype.save = function () { return { title: this.data.title.trim(), text: (this.data.text || '').trim(), buttonText: this.data.buttonText.trim(), buttonUrl: this.data.buttonUrl.trim(), image: this.data.image }; };
  CtaTool.prototype.validate = function (d) { return !!(d.title || d.text); };


  /* ---------- Подборка запчастей из товарного фида ---------- */
  function ProductsTool(opts) {
    this.data = Object.assign({ title: '', subtitle: '', mode: 'filter', skus: '', vendor: '', model: '', part: '', partExact: false, sort: 'cheap', limit: 4, onlyAvailable: true, allText: 'Смотреть все предложения в каталоге', allUrl: '' }, opts.data || {});
    this.uid = 'pt' + Math.random().toString(36).slice(2, 8);
  }
  ProductsTool.toolbox = { title: 'Подборка запчастей', icon: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 6h2l2 10h11l2-7H7"/><circle cx="9" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/></svg>' };
  ProductsTool.prototype.render = function () {
    var self = this, d = this.data, u = this.uid;
    var w = el('div', 'ed-products');
    w.innerHTML =
      '<div class="ed-products-label">Подборка запчастей из фида</div>' +
      '<div class="ed-products-grid">' +
      '<input data-k="title" placeholder="Заголовок блока, например: Радиаторы для VW Passat B6">' +
      '<input data-k="subtitle" placeholder="Подзаголовок (необязательно)">' +
      '<div class="ed-products-modes">' +
        '<label><input type="radio" name="' + u + '" value="filter"> По марке, модели и запчасти</label>' +
        '<label><input type="radio" name="' + u + '" value="skus"> По артикулам</label>' +
      '</div>' +
      '<div class="ed-mode-filter ed-products-row3">' +
        '<label><span>Марка</span><input data-k="vendor" list="' + u + 'v" placeholder="Volkswagen" autocomplete="off"><datalist id="' + u + 'v"></datalist></label>' +
        '<label><span>Модель</span><input data-k="model" list="' + u + 'm" placeholder="Любая" autocomplete="off"><datalist id="' + u + 'm"></datalist></label>' +
        '<label><span>Запчасть</span><input data-k="part" list="' + u + 'p" placeholder="радиатор" autocomplete="off"><datalist id="' + u + 'p"></datalist></label>' +
      '</div>' +
      '<label class="ed-mode-filter ed-check"><input type="checkbox" data-k="partExact"> Точное совпадение названия запчасти (иначе — по вхождению слова)</label>' +
      '<label class="ed-mode-skus"><span>Артикулы или id товаров — через запятую или с новой строки, в нужном порядке</span><textarea data-k="skus" rows="2" placeholder="21534162, 21535003"></textarea></label>' +
      '<div class="ed-products-row3">' +
        '<label><span>Показывать предложений</span><input type="number" min="1" max="24" data-k="limit"></label>' +
        '<label class="ed-mode-filter"><span>Сортировка</span><select data-k="sort"><option value="cheap">Сначала дешёвые</option><option value="expensive">Сначала дорогие</option><option value="discount">Сначала со скидкой</option><option value="new">Сначала новые поступления</option></select></label>' +
        '<label class="ed-check ed-check-pad"><input type="checkbox" data-k="onlyAvailable"> Только в наличии</label>' +
      '</div>' +
      '<div class="ed-products-row2">' +
        '<label><span>Текст кнопки «все предложения»</span><input data-k="allText"></label>' +
        '<label><span>Ссылка на все предложения</span><input data-k="allUrl" placeholder="https://motorland.by/auto-parts/volkswagen/passat/…"></label>' +
      '</div>' +
      '</div>' +
      '<div class="ed-products-preview"><div class="ed-pp-head"></div><div class="ed-pp-items"></div></div>';
    this.wrap = w;
    w.querySelectorAll('[data-k]').forEach(function (inp) {
      var k = inp.dataset.k;
      if (inp.type === 'checkbox') inp.checked = !!d[k]; else inp.value = d[k] == null ? '' : d[k];
      var ev = inp.type === 'checkbox' || inp.tagName === 'SELECT' ? 'change' : 'input';
      inp.addEventListener(ev, function () {
        d[k] = inp.type === 'checkbox' ? inp.checked : (inp.type === 'number' ? parseInt(inp.value, 10) || 4 : inp.value);
        if (k === 'vendor' || k === 'model' || k === 'part') self.suggest(k);
        if (k === 'vendor') { self.suggest('model'); self.suggest('part'); }
        if (k === 'model') self.suggest('part');
        self.schedulePreview();
      });
      inp.addEventListener('focus', function () { if (k === 'vendor' || k === 'model' || k === 'part') self.suggest(k); });
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter' && inp.tagName !== 'TEXTAREA') e.preventDefault(); e.stopPropagation(); });
      inp.addEventListener('paste', function (e) { e.stopPropagation(); });
    });
    w.querySelectorAll('input[type=radio]').forEach(function (r) {
      r.checked = r.value === d.mode;
      r.addEventListener('change', function () { d.mode = r.value; self.applyMode(); self.schedulePreview(); });
    });
    this.applyMode();
    this.preview();
    return w;
  };
  ProductsTool.prototype.applyMode = function () {
    var m = this.data.mode;
    this.wrap.querySelectorAll('.ed-mode-filter').forEach(function (e) { e.style.display = m === 'filter' ? '' : 'none'; });
    this.wrap.querySelectorAll('.ed-mode-skus').forEach(function (e) { e.style.display = m === 'skus' ? '' : 'none'; });
  };
  ProductsTool.prototype.suggest = function (field) {
    var d = this.data, list = this.wrap.querySelector('#' + this.uid + field.charAt(0));
    var qs = new URLSearchParams({ field: field, vendor: d.vendor || '', model: d.model || '', q: field === 'part' ? (d.part || '') : (field === 'vendor' ? d.vendor : d.model) || '' });
    clearTimeout(this['_s' + field]);
    var self = this, sq = this['_sq' + field] = (this['_sq' + field] || 0) + 1;
    this['_s' + field] = setTimeout(function () {
      fetch(`${document.body.dataset.adminPath}/api/products/suggest?${qs}`).then(function (r) { return r.json(); }).then(function (items) {
        if (sq !== self['_sq' + field]) return;
        list.innerHTML = '';
        items.forEach(function (it) { var o = document.createElement('option'); o.value = it.value; o.label = it.n + ' шт.'; list.appendChild(o); });
      });
    }, 200);
  };
  ProductsTool.prototype.schedulePreview = function () { var self = this; clearTimeout(this._pt); this._pt = setTimeout(function () { self.preview(); }, 400); };
  ProductsTool.prototype.preview = function () {
    var self = this, head = this.wrap.querySelector('.ed-pp-head'), box = this.wrap.querySelector('.ed-pp-items');
    head.textContent = 'Подбираю товары…';
    var seq = this._seq = (this._seq || 0) + 1;
    fetch(`${document.body.dataset.adminPath}/api/products/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.CSRF }, body: JSON.stringify(this.save()) })
      .then(function (r) { return r.json(); })
      .then(function (res) {
        if (seq !== self._seq) return; // пришёл ответ на устаревший запрос
        box.innerHTML = '';

        if (res.feedEmpty)
        {
          head.innerHTML = `Товарный фид ещё не загружен. Укажите его адрес в разделе <a href="${document.body.dataset.adminPath}/feed" target="_blank">«Товарный фид»</a>.`;

          return;
        }

        var d = self.data;
        var empty = d.mode === 'skus' ? !String(d.skus || '').trim() : !(d.vendor || d.model || d.part);
        if (empty) { head.textContent = d.mode === 'skus' ? 'Укажите артикулы' : 'Укажите марку, модель или запчасть'; return; }
        head.textContent = res.total ? ('Найдено предложений: ' + res.total + (res.total > res.items.length ? ', в статье покажется ' + res.items.length : '')) : 'Ничего не найдено — блок не будет показан' + (d.allUrl ? ' (останется только кнопка)' : '');
        res.items.forEach(function (p) {
          var c = el('a', 'ed-pp-card' + (p.available ? '' : ' sold'), { href: p.url, target: '_blank' });
          c.appendChild(p.picture ? el('img', '', { src: p.picture, alt: '' }) : el('span', 'ed-pp-noimg', { text: 'нет фото' }));
          c.appendChild(el('b', '', { text: p.name }));
          c.appendChild(el('small', '', { text: (p.vendor + ' ' + p.model).trim() + ' · арт. ' + (p.vendor_code || p.id) }));
          c.appendChild(el('em', '', { text: (Math.round(p.price * 100) / 100).toLocaleString('ru-RU') + ' ' + (res.currency || '') + (p.available ? '' : ' · продано') }));
          box.appendChild(c);
        });
      }).catch(function () { head.textContent = 'Не удалось получить товары'; });
  };
  ProductsTool.prototype.save = function () {
    var d = this.data;
    return { title: (d.title || '').trim(), subtitle: (d.subtitle || '').trim(), mode: d.mode, skus: (d.skus || '').trim(), vendor: (d.vendor || '').trim(), model: (d.model || '').trim(), part: (d.part || '').trim(), partExact: !!d.partExact, sort: d.sort, limit: Math.min(Math.max(parseInt(d.limit, 10) || 4, 1), 24), onlyAvailable: !!d.onlyAvailable, allText: (d.allText || '').trim(), allUrl: (d.allUrl || '').trim() };
  };

  /* ---------- Внутренняя ссылка (инлайн) ---------- */
  function InternalLink(opts) { this.api = opts.api; this.button = null; }
  InternalLink.isInline = true;
  InternalLink.title = 'Внутренняя ссылка';
  InternalLink.sanitize = { a: { href: true } };
  InternalLink.prototype.render = function () {
    this.button = el('button', 'ce-inline-tool', { type: 'button', title: 'Внутренняя ссылка: статья, тема, подтема, каталог, страница', html: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/><circle cx="19" cy="19" r="3" fill="currentColor" stroke="none"/></svg>' });
    return this.button;
  };
  InternalLink.prototype.surround = function (range) {
    if (!range) return;
    var anchor = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer.closest('a') : range.commonAncestorContainer.parentElement.closest('a');
    if (anchor) { // повторное нажатие на ссылку — снять её
      var p = anchor.parentNode; while (anchor.firstChild) p.insertBefore(anchor.firstChild, anchor); p.removeChild(anchor);
      return;
    }
    var saved = range.cloneRange();
    var api = this.api;
    openLinkModal(function (url) {
      var a = document.createElement('a'); a.href = url;
      a.appendChild(saved.extractContents());
      saved.insertNode(a);
      api.inlineToolbar.close && api.inlineToolbar.close();
    });
  };
  InternalLink.prototype.checkState = function () {
    var s = window.getSelection(); if (!s || !s.anchorNode) return false;
    var n = s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement;
    var on = !!(n && n.closest && n.closest('a'));
    if (this.button) this.button.classList.toggle('ce-inline-tool--active', on);
    return on;
  };

  var modalCb = null, searchTimer = null;
  function openLinkModal(cb) {
    modalCb = cb;
    var m = document.getElementById('link-modal'); m.hidden = false;
    var s = document.getElementById('link-search'); s.value = ''; document.getElementById('link-manual').value = '';
    search(''); setTimeout(function () { s.focus(); }, 30);
  }
  function closeModal() { document.getElementById('link-modal').hidden = true; modalCb = null; }
  function choose(url) { var cb = modalCb; closeModal(); if (cb && url) cb(url); }
  function search(q) {
    fetch(`${document.body.dataset.adminPath}/api/link-search?q=${encodeURIComponent(q)}`).then(function (r) { return r.json(); }).then(function (items) {
      var box = document.getElementById('link-results');
      box.innerHTML = items.length ? '' : '<div class="sub">Ничего не найдено</div>';
      items.slice(0, 40).forEach(function (it) {
        var b = el('button', 'link-res', { type: 'button' });
        b.appendChild(el('em', '', { text: it.type })); b.appendChild(el('span', '', { text: it.title })); b.appendChild(el('small', '', { text: it.url }));
        b.addEventListener('click', function () { choose(it.url); });
        box.appendChild(b);
      });
    });
  }
  document.addEventListener('DOMContentLoaded', function () {
    var m = document.getElementById('link-modal'); if (!m) return;
    m.addEventListener('click', function (e) { if (e.target === m || e.target.closest('[data-close]')) closeModal(); });
    document.getElementById('link-search').addEventListener('input', function (e) { clearTimeout(searchTimer); var v = e.target.value; searchTimer = setTimeout(function () { search(v); }, 200); });
    document.getElementById('link-search').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); var b = document.querySelector('#link-results .link-res'); if (b) b.click(); } if (e.key === 'Escape') closeModal(); });
    var manual = document.getElementById('link-manual');
    document.getElementById('link-manual-ok').addEventListener('click', function () { choose(manual.value.trim()); });
    manual.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); choose(manual.value.trim()); } });
  });

  window.EditorTools = { ImageTool: ImageTool, CalloutTool: CalloutTool, CtaTool: CtaTool, ProductsTool: ProductsTool, InternalLink: InternalLink };
})();
