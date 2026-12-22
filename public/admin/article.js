/* Форма статьи: редактор, связка тема → подтема, сохранение */
document.addEventListener('DOMContentLoaded', function () {
  var form = document.getElementById('article-form');
  var hidden = document.getElementById('body_json');
  var topicSel = document.getElementById('topic_id');
  var subSel = document.getElementById('subtopic_id');
  var prefixEl = document.querySelector('[data-url-prefix]');

  // ---- Тема → подтема: показываем только подтемы выбранной темы ----
  function fillSubtopics() {
    var tid = +topicSel.value, current = subSel.value || subSel.dataset.selected;
    var list = (window.SUBTOPICS || []).filter(function (s) { return s.topic_id === tid; });
    subSel.innerHTML = '<option value="">' + (tid ? (list.length ? '— без подтемы —' : 'У темы нет подтем') : 'Сначала выберите тему') + '</option>' +
      list.map(function (s) { return '<option value="' + s.id + '"' + (String(s.id) === String(current) ? ' selected' : '') + '>' + s.name.replace(/</g, '&lt;') + '</option>'; }).join('');
    subSel.disabled = !tid || !list.length;
    subSel.dataset.selected = '';
    updatePrefix();
  }
  function updatePrefix() {
    var t = topicSel.selectedOptions[0];
    var sub = (window.SUBTOPICS || []).find(function (s) { return String(s.id) === subSel.value; });
    prefixEl.textContent = window.BLOG_BASE + (t && t.dataset.slug ? t.dataset.slug + '/' : '…/') + (sub ? sub.slug + '/' : '');
    document.dispatchEvent(new Event('url-prefix-change'));
  }
  topicSel.addEventListener('change', function () { subSel.value = ''; fillSubtopics(); });
  subSel.addEventListener('change', updatePrefix);
  fillSubtopics();

  // ---- Редактор ----
  var initial;
  try { initial = JSON.parse(hidden.value || '{}'); } catch (e) { initial = { blocks: [] }; }
  var T = window.EditorTools;
  var editor = new EditorJS({
    holder: 'editor',
    data: initial,
    placeholder: 'Начните писать текст статьи…',
    inlineToolbar: ['bold', 'italic', 'link', 'internalLink'],
    tools: {
      header: { class: Header, inlineToolbar: ['italic', 'internalLink', 'link'], config: { levels: [2, 3, 4], defaultLevel: 2, placeholder: 'Заголовок' } },
      list: { class: EditorjsList, inlineToolbar: true, config: { defaultStyle: 'unordered' } },
      image: { class: T.ImageTool },
      table: { class: Table, inlineToolbar: true, config: { rows: 3, cols: 3, withHeadings: true } },
      callout: { class: T.CalloutTool, inlineToolbar: true },
      cta: { class: T.CtaTool },
      products: { class: T.ProductsTool },
      internalLink: { class: T.InternalLink },
    },
    i18n: {
      messages: {
        ui: {
          blockTunes: { toggler: { 'Click to tune': 'Настроить', 'or drag to move': 'или перетащите' } },
          inlineToolbar: { converter: { 'Convert to': 'Преобразовать в' } },
          toolbar: { toolbox: { Add: 'Добавить блок' } },
          popover: { Filter: 'Поиск', 'Nothing found': 'Ничего не найдено', 'Convert to': 'Преобразовать в' },
        },
        toolNames: {
          Text: 'Текст', Heading: 'Заголовок', 'Unordered List': 'Маркированный список', 'Ordered List': 'Нумерованный список', List: 'Список',
          Table: 'Таблица', Bold: 'Жирный', Italic: 'Курсив', Link: 'Ссылка', Checklist: 'Чек-лист',
        },
        tools: {
          link: { 'Add a link': 'Вставьте ссылку' },
          stub: { 'The block can not be displayed correctly.': 'Блок не может быть отображён' },
          header: { 'Heading 2': 'Заголовок H2', 'Heading 3': 'Заголовок H3', 'Heading 4': 'Заголовок H4' },
          list: { Unordered: 'Маркированный', Ordered: 'Нумерованный', Checklist: 'Чек-лист', 'Start with': 'Начать с', 'Counter type': 'Тип нумерации' },
          table: {
            'With headings': 'С заголовками', 'Without headings': 'Без заголовков', Heading: 'Заголовок',
            'Add column to left': 'Столбец слева', 'Add column to right': 'Столбец справа', 'Delete column': 'Удалить столбец',
            'Add row above': 'Строка выше', 'Add row below': 'Строка ниже', 'Delete row': 'Удалить строку',
          },
        },
        blockTunes: {
          delete: { Delete: 'Удалить', 'Click to delete': 'Нажмите для подтверждения' },
          moveUp: { 'Move up': 'Переместить выше' },
          moveDown: { 'Move down': 'Переместить ниже' },
        },
      },
    },
  });

  // ---- DeepSeek: Title, Description и анонс по тексту статьи ----
  var aiBtn = document.getElementById('ai-seo');
  if (aiBtn) aiBtn.addEventListener('click', function () {
    var label = aiBtn.textContent;
    aiBtn.disabled = true; aiBtn.textContent = 'DeepSeek думает…';
    editor.save().then(function (data) {
      var strip = function (h) { var d = document.createElement('div'); d.innerHTML = h || ''; return d.textContent; };
      var text = data.blocks.map(function (b) {
        var d = b.data || {};
        if (b.type === 'list') return (d.items || []).map(function (i) { return strip(typeof i === 'string' ? i : i.content); }).join('; ');
        if (b.type === 'table') return (d.content || []).map(function (r) { return r.map(strip).join(' | '); }).join('\n');
        return strip(d.text || d.title || '');
      }).filter(Boolean).join('\n');
      if (text.length < 200) throw new Error('Сначала напишите текст статьи — по нему DeepSeek составит SEO-поля.');
      return fetch(`${document.body.dataset.adminPath}/api/ai/seo`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.CSRF }, body: JSON.stringify({ title: form.elements.title.value, text: text }) })
        .then(function (r) { return r.json(); });
    }).then(function (d) {
      if (!d.ok) throw new Error(d.error);
      var set = function (name, v) { var el = form.elements[name]; if (el && v) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); el.classList.add('ai-filled'); setTimeout(function () { el.classList.remove('ai-filled'); }, 2000); } };
      set('meta_title', d.meta_title); set('meta_description', d.meta_description);
      if (!form.elements.excerpt.value.trim()) set('excerpt', d.excerpt);
      window.showToast && showToast('SEO-поля заполнены — проверьте и сохраните статью');
    }).catch(function (e) { alert(e.message); })
      .finally(function () { aiBtn.disabled = false; aiBtn.textContent = label; });
  });

  // ---- Сохранение ----
  var submitting = false, dirty = false;
  form.addEventListener('input', function () { dirty = true; });
  document.getElementById('editor').addEventListener('input', function () { dirty = true; });
  window.addEventListener('beforeunload', function (e) { if (dirty && !submitting) { e.preventDefault(); e.returnValue = ''; } });

  form.querySelectorAll('button[type=submit]').forEach(function (b) { b.addEventListener('click', function () { form.elements._after.value = b.dataset.after || ''; }); });

  // ---- Кнопки отправки в Telegram и подписчикам: подтверждение и защита от двойного нажатия ----
  document.querySelectorAll('[data-send-confirm]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      if (b.dataset.sent) { e.preventDefault(); return; }
      if (dirty) { e.preventDefault(); alert('В статье есть несохранённые изменения. Сначала сохраните статью, затем отправляйте.'); return; }
      if (!confirm(b.dataset.sendConfirm)) { e.preventDefault(); return; }
      b.dataset.sent = '1'; submitting = true;
      setTimeout(function () { b.disabled = true; b.textContent = 'Отправляется…'; }, 0);
    });
  });
  form.addEventListener('submit', function (e) {
    if (submitting) return;
    e.preventDefault();
    editor.save().then(function (data) {
      hidden.value = JSON.stringify(data);
      submitting = true;
      form.submit();
    }).catch(function (err) { alert('Не удалось сохранить текст статьи: ' + err.message); });
  });
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit')); }
  });
});
