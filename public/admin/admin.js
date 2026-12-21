/* Общие скрипты админ-панели */
(function () {
  var TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ў: 'u' };
  window.slugify = function (s) {
    return String(s || '').toLowerCase().split('').map(function (c) { return TR[c] !== undefined ? TR[c] : c; }).join('')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
  };
  window.CSRF = (document.querySelector('meta[name="csrf-token"]') || {}).content;

  window.uploadImage = function (file) {
    var fd = new FormData(); fd.append('image', file);
    return fetch('/admin/api/upload', { method: 'POST', body: fd, headers: { 'X-CSRF-Token': window.CSRF } })
      .then(function (r) { return r.json(); })
      .then(function (d) { if (!d.success) throw new Error(d.error || 'Ошибка загрузки'); return d.file.url; });
  };

  // Автозаполнение URL из названия (пока URL не правили вручную)
  document.querySelectorAll('[data-slug-form]').forEach(function (form) {
    var src = form.querySelector('[data-slug-source]'), dst = form.querySelector('[data-slug-target]');
    if (!src || !dst) return;
    var locked = dst.hasAttribute('data-slug-locked') && dst.value;
    dst.addEventListener('input', function () { locked = true; dst.value = dst.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'); });
    dst.addEventListener('blur', function () { if (!dst.value) { locked = false; dst.value = slugify(src.value); } dst.dispatchEvent(new Event('change')); });
    src.addEventListener('input', function () { if (!locked) { dst.value = slugify(src.value); dst.dispatchEvent(new Event('change')); } });
  });

  // Префикс URL подтемы при смене темы
  var tp = document.querySelector('[data-topic-prefix]');
  if (tp) tp.addEventListener('change', function () {
    var o = tp.selectedOptions[0], el = document.querySelector('[data-url-prefix]');
    if (el) el.textContent = (window.BLOG_BASE || '/blog/') + (o && o.dataset.slug ? o.dataset.slug + '/' : '…/');
  });
  if (!window.BLOG_BASE) { var bp = document.querySelector('[data-url-prefix]'); if (bp && tp) window.BLOG_BASE = bp.textContent.replace(/[^/]+\/$/, '').replace(/…\/$/, ''); }

  // Счётчики символов
  document.querySelectorAll('.counter[data-max]').forEach(function (c) {
    var field = c.closest('.field').querySelector('input, textarea');
    var max = parseInt(c.dataset.max, 10);
    function upd() { var n = field.value.length; c.textContent = n + ' / ' + max; c.classList.toggle('over', n > max); }
    field.addEventListener('input', upd); upd();
  });

  // Сниппет в поиске
  var serp = document.querySelector('.serp');
  if (serp) {
    var tIn = document.querySelector('[data-serp="title"]'), dIn = document.querySelector('[data-serp="desc"]');
    var tOut = serp.querySelector('[data-serp-title-out]'), dOut = serp.querySelector('[data-serp-desc-out]'), uOut = serp.querySelector('[data-serp-url]');
    var nameIn = document.querySelector('[data-slug-source]'), descFallback = document.querySelector('[name="excerpt"], [name="short_description"], [name="description"]');
    var slugIn = document.querySelector('[data-slug-target]'), prefixEl = document.querySelector('[data-url-prefix]');
    function upd() {
      var t = tIn.value || (nameIn && nameIn.value) || 'Заголовок страницы';
      var d = dIn.value || (descFallback && descFallback.value) || 'Описание страницы в результатах поиска.';
      tOut.textContent = t.length > 65 ? t.slice(0, 64) + '…' : t;
      dOut.textContent = d.length > 160 ? d.slice(0, 159) + '…' : d;
      if (slugIn && uOut) {
        var base = prefixEl ? prefixEl.textContent : (uOut.textContent.replace(/[^/]*\/$/, ''));
        uOut.textContent = base + (slugIn.value || '…') + '/';
      }
    }
    [tIn, dIn, nameIn, descFallback, slugIn].forEach(function (el) { if (el) { el.addEventListener('input', upd); el.addEventListener('change', upd); } });
    document.addEventListener('url-prefix-change', upd);
    upd();
  }

  // Подтверждение удаления
  document.querySelectorAll('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!confirm(f.dataset.confirm)) e.preventDefault(); });
  });

  document.querySelectorAll('[data-confirm-btn]').forEach(function (b) {
    b.addEventListener('click', function (e) { if (!confirm(b.dataset.confirmBtn)) e.preventDefault(); });
  });

  // Показ/скрытие связанных полей
  document.querySelectorAll('[data-toggle]').forEach(function (cb) {
    var t = document.querySelector(cb.dataset.toggle);
    cb.addEventListener('change', function () { if (t) t.hidden = !cb.checked; });
  });

  // Списки с перемещением/удалением (Популярное, похожие, FAQ, ссылки)
  document.addEventListener('click', function (e) {
    var mv = e.target.closest('[data-move]');
    if (mv) {
      var row = mv.closest('.pick-item, .faq-row');
      var dir = parseInt(mv.dataset.move, 10);
      if (dir < 0 && row.previousElementSibling) row.parentNode.insertBefore(row, row.previousElementSibling);
      if (dir > 0 && row.nextElementSibling) row.parentNode.insertBefore(row.nextElementSibling, row);
      return;
    }
    var rm = e.target.closest('[data-remove]');
    if (rm) { var r = rm.closest('.pick-item, .faq-row, .links-row'); if (r) r.remove(); refreshPickers(); }
  });

  // Перетаскивание
  function makeSortable(list, itemSel, onEnd) {
    var dragEl = null;
    list.querySelectorAll(itemSel).forEach(function (el) { el.draggable = true; });
    list.addEventListener('dragstart', function (e) {
      dragEl = e.target.closest(itemSel); if (!dragEl) return;
      if (e.target.closest('input, textarea, select')) { e.preventDefault(); return; }
      dragEl.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', ''); } catch (er) { /* */ }
    });
    list.addEventListener('dragover', function (e) {
      if (!dragEl) return; e.preventDefault();
      var over = e.target.closest(itemSel); if (!over || over === dragEl) return;
      var rect = over.getBoundingClientRect();
      over.parentNode.insertBefore(dragEl, (e.clientY - rect.top) > rect.height / 2 ? over.nextSibling : over);
    });
    list.addEventListener('dragend', function () { if (dragEl) dragEl.classList.remove('dragging'); dragEl = null; if (onEnd) onEnd(); });
    new MutationObserver(function () { list.querySelectorAll(itemSel).forEach(function (el) { el.draggable = true; }); }).observe(list, { childList: true });
  }
  document.querySelectorAll('.pick-list[data-sortable]').forEach(function (l) { makeSortable(l, '.pick-item'); });
  var fl = document.getElementById('faq-list'); if (fl) makeSortable(fl, '.faq-row');
  document.querySelectorAll('[data-sortable-rows]').forEach(function (tb) {
    makeSortable(tb, 'tr', function () {
      var url = tb.closest('table').dataset.sortUrl;
      var body = new URLSearchParams();
      tb.querySelectorAll('tr').forEach(function (tr) { body.append('ids', tr.dataset.id); });
      body.append('_csrf', window.CSRF);
      fetch(url, { method: 'POST', body: body }).then(function () { showToast('Порядок тем сохранён'); });
    });
  });

  window.showToast = function (msg) {
    var t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
    setTimeout(function () { t.classList.add('show'); }, 10);
    setTimeout(function () { t.classList.remove('show'); setTimeout(function () { t.remove(); }, 300); }, 2200);
  };

  // Выбор статей в списки
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function pickItemHtml(a, name, sortable) {
    var st = a.status !== 'published' ? ' <em class="tag tag-gray">' + (a.status === 'draft' ? 'черновик' : 'скрыто') + '</em>' : '';
    return '<li class="pick-item" data-id="' + a.id + '"><input type="hidden" name="' + name + '" value="' + a.id + '">' +
      (sortable ? '<span class="drag">⋮⋮</span>' : '') + '<span class="pick-title">' + esc(a.title) + st + '<small>' + esc(a.topic || '') + '</small></span>' +
      (sortable && name !== 'related_ids' ? '<button type="button" class="icon-btn" data-move="-1">↑</button><button type="button" class="icon-btn" data-move="1">↓</button>' : '') +
      '<button type="button" class="icon-btn danger" data-remove>✕</button></li>';
  }
  function listFor(name) { return document.querySelector('.pick-list[data-name="' + name + '"]'); }
  function chosen(name) { var l = listFor(name); return l ? Array.prototype.map.call(l.querySelectorAll('input[type=hidden]'), function (i) { return +i.value; }) : []; }
  function addTo(name, id) {
    var l = listFor(name); var a = (window.ARTICLES || []).find(function (x) { return x.id === +id; });
    if (!l || !a || chosen(name).indexOf(a.id) >= 0) return;
    var max = parseInt(l.dataset.max || '999', 10);
    if (chosen(name).length >= max) { showToast('Можно выбрать не больше ' + max); return; }
    l.insertAdjacentHTML('beforeend', pickItemHtml(a, name, l.hasAttribute('data-sortable')));
    refreshPickers();
  }
  function refreshPickers() {
    document.querySelectorAll('select.pick-add').forEach(function (sel) {
      var name = sel.dataset.target, ch = chosen(name), first = sel.options[0].outerHTML;
      sel.innerHTML = first + (window.ARTICLES || []).filter(function (a) { return ch.indexOf(a.id) < 0; })
        .map(function (a) { return '<option value="' + a.id + '">' + esc(a.title) + (a.status !== 'published' ? ' (не опубл.)' : '') + '</option>'; }).join('');
    });
  }
  window.refreshPickers = refreshPickers;
  document.querySelectorAll('select.pick-add').forEach(function (sel) {
    sel.addEventListener('change', function () { if (sel.value) addTo(sel.dataset.target, sel.value); sel.value = ''; });
  });
  refreshPickers();

  document.querySelectorAll('.search-pick').forEach(function (box) {
    var input = box.querySelector('input'), res = box.querySelector('.search-pick-results'), name = box.dataset.target;
    function render() {
      var q = input.value.trim().toLowerCase();
      if (!q) { res.innerHTML = ''; return; }
      var ch = chosen(name);
      var items = (window.ARTICLES || []).filter(function (a) { return ch.indexOf(a.id) < 0 && a.title.toLowerCase().indexOf(q) >= 0; }).slice(0, 8);
      res.innerHTML = items.length ? items.map(function (a) { return '<button type="button" data-id="' + a.id + '">' + esc(a.title) + '<small>' + esc(a.topic) + '</small></button>'; }).join('') : '<div class="sub">Ничего не найдено</div>';
    }
    input.addEventListener('input', render);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); var b = res.querySelector('button'); if (b) b.click(); } });
    res.addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; addTo(name, b.dataset.id); input.value = ''; render(); input.focus(); });
  });

  // Поле изображения (главное, OG)
  document.querySelectorAll('[data-img-field]').forEach(function (box) {
    var hidden = box.querySelector('input[type=hidden]'), file = box.querySelector('input[type=file]'), prev = box.querySelector('.img-preview');
    function set(url) {
      hidden.value = url || '';
      box.classList.toggle('has-image', !!url);
      prev.innerHTML = url ? '<img src="' + esc(url) + '" alt="">' : '<span>Изображение не выбрано</span>';
    }
    file.addEventListener('change', function () {
      if (!file.files[0]) return;
      prev.innerHTML = '<span>Загрузка…</span>';
      uploadImage(file.files[0]).then(set).catch(function (err) { alert(err.message); set(hidden.value); });
      file.value = '';
    });
    box.querySelector('[data-img-remove]').addEventListener('click', function () { set(''); });
  });

  // FAQ: добавить вопрос
  var faqAdd = document.getElementById('faq-add');
  if (faqAdd) faqAdd.addEventListener('click', function () {
    var tpl = document.getElementById('faq-tpl');
    document.getElementById('faq-list').appendChild(tpl.content.cloneNode(true));
    var rows = document.querySelectorAll('#faq-list .faq-row'); rows[rows.length - 1].querySelector('input').focus();
  });

  // Ссылки каталога
  var linkAdd = document.getElementById('link-add');
  if (linkAdd) linkAdd.addEventListener('click', function () {
    document.getElementById('links-table').appendChild(document.getElementById('link-tpl').content.cloneNode(true));
  });

  // Флеш-сообщение исчезает
  var fl2 = document.querySelector('.flash');
  if (fl2) setTimeout(function () { fl2.classList.add('fade'); }, 3500);
})();
