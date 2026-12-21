(function () {
  // Мобильное меню
  var burger = document.querySelector('.burger');
  if (burger) burger.addEventListener('click', function () { document.body.classList.toggle('nav-open'); });
  var topicsBtn = document.querySelector('.nav-topics-btn');
  if (topicsBtn) topicsBtn.addEventListener('click', function () {
    var p = topicsBtn.parentNode; p.classList.toggle('open'); topicsBtn.setAttribute('aria-expanded', p.classList.contains('open'));
  });

  // Фильтр «Все темы» — переход сразу при выборе
  document.querySelectorAll('[data-autosubmit]').forEach(function (el) {
    el.addEventListener('change', function () { el.form.submit(); });
  });

  // Подписка без перезагрузки
  document.querySelectorAll('.subscribe-form').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = form.querySelector('.subscribe-msg');
      var btn = form.querySelector('button'); btn.disabled = true;
      fetch(form.action, { method: 'POST', headers: { 'Accept': 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(new FormData(form)) })
        .then(function (r) { return r.json(); })
        .then(function (d) { msg.textContent = d.message; msg.className = 'subscribe-msg ' + (d.ok ? 'ok' : 'err'); if (d.ok) form.reset(); btn.disabled = false; })
        .catch(function () { msg.textContent = 'Не удалось отправить. Попробуйте позже.'; msg.className = 'subscribe-msg err'; btn.disabled = false; });
    });
  });
  var params = new URLSearchParams(location.search);
  if (params.has('subscribed')) {
    var m = document.querySelector('.subscribe-msg');
    if (m) { var ok = params.get('subscribed') === '1'; m.textContent = params.get('msg') || (ok ? 'Спасибо!' : 'Проверьте адрес электронной почты.'); m.className = 'subscribe-msg ' + (ok ? 'ok' : 'err'); }
  }

  // Кнопка «В корзину»: вызывает addToCart(id) основного сайта
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.btn-cart');
    if (!b) return;
    e.preventDefault();
    if (b.classList.contains('added')) return;
    var id = b.dataset.cartId;
    function done() { b.classList.remove('loading'); b.classList.add('added'); b.textContent = 'В корзине ✓'; }
    if (typeof window.addToCart !== 'function') { window.open(b.dataset.url, '_blank', 'noopener'); return; }
    try {
      b.classList.add('loading');
      var r = window.addToCart(id);
      if (r && typeof r.then === 'function') r.then(done, function () { b.classList.remove('loading'); window.open(b.dataset.url, '_blank', 'noopener'); });
      else done();
    } catch (err) { b.classList.remove('loading'); window.open(b.dataset.url, '_blank', 'noopener'); }
  });

  // Копирование ссылки
  document.querySelectorAll('[data-copy]').forEach(function (b) {
    b.addEventListener('click', function () {
      navigator.clipboard && navigator.clipboard.writeText(b.dataset.copy).then(function () { var t = b.textContent; b.textContent = 'Ссылка скопирована'; setTimeout(function () { b.textContent = t; }, 1800); });
    });
  });

  // FAQ: открыт не больше одного ответа (дизайн-система)
  document.querySelectorAll('.ml-faq').forEach(function (box) {
    box.querySelectorAll('details').forEach(function (d) {
      d.addEventListener('toggle', function () {
        if (d.open) box.querySelectorAll('details[open]').forEach(function (o) { if (o !== d) o.open = false; });
      });
    });
  });
  // Галерея товаров: стрелки на десктопе, прокрутка на карточку
  document.querySelectorAll('.products-gallery').forEach(function (g) {
    var track = g.querySelector('.products-grid'), prev = g.querySelector('.pg-prev'), next = g.querySelector('.pg-next');
    if (!track || !prev || !next) return;
    function step() { var c = track.querySelector('.pcard'); return c ? c.getBoundingClientRect().width + parseFloat(getComputedStyle(track).columnGap || 12) : track.clientWidth; }
    function upd() {
      var max = track.scrollWidth - track.clientWidth - 2;
      prev.hidden = track.scrollLeft <= 2;
      next.hidden = track.scrollLeft >= max;
    }
    prev.addEventListener('click', function () { track.scrollBy({ left: -step(), behavior: 'smooth' }); });
    next.addEventListener('click', function () { track.scrollBy({ left: step(), behavior: 'smooth' }); });
    track.addEventListener('scroll', upd, { passive: true });
    window.addEventListener('resize', upd);
    upd();
  });
})();
