'use strict';
const db = require('./db');

const DEFAULTS = {
  // Общие
  site_name: 'Моторлэнд',
  main_site_url: 'https://motorland.by/',
  catalog_url: 'https://motorland.by/catalog/',
  catalog_button_text: 'Каталог запчастей',
  topbar_links: 'Пункты выдачи | https://motorland.by/\nДоставка | https://motorland.by/\nЗаказы | https://motorland.by/\nАкции / новости | https://motorland.by/',

  // Товарный фид и корзина
  feed_url: '',
  feed_interval_hours: '6',
  cart_script_url: '',
  cart_id_field: 'id',
  currency_label: 'BYN',
  products_title: 'Подходящие запчасти в наличии',

  // Telegram
  tg_button_show: '1',
  tg_channel_url: 'https://t.me/',
  tg_button_text: 'Telegram канал',
  tg_button_note: 'Новые статьи, советы и акции — в нашем канале',
  tg_bot_token: '',
  tg_chat_id: '',
  tg_title_source: 'meta',
  tg_read_text: 'Читать статью',
  tg_default_send: '1',

  // E-mail рассылка
  smtp_host: '',
  smtp_port: '465',
  smtp_secure: '1',
  smtp_user: '',
  smtp_pass: '',
  mail_from_name: 'Блог Моторлэнд',
  mail_from_email: '',
  mail_reply_to: '',
  mail_rate_per_minute: '20',
  double_optin: '1',
  confirm_subject: 'Подтвердите подписку на блог Моторлэнд',
  digest_enabled: '1',
  digest_weekday: '4',
  digest_hour: '10',
  digest_max: '6',
  digest_subject: 'Новое в блоге Моторлэнд за неделю',
  digest_intro: 'Собрали для вас новые статьи за неделю: советы по ремонту, подбору запчастей и новости компании.',
  digest_last_run: '',
  digest_last_sent: '',
  email_default_send: '0',

  // Нейросеть для статей — DeepSeek (API в формате OpenAI)
  ai_api_key: '',
  ai_model: 'deepseek-chat',
  ai_base_url: 'https://api.deepseek.com',
  ai_extra_prompt: '',

  // Главная блога
  home_h1: 'Блог Моторлэнд',
  home_description: 'Полезные статьи о ремонте и обслуживании автомобиля, подборе контрактных запчастей, диагностике и новостях компании.',
  home_meta_title: 'Блог Моторлэнд — статьи о ремонте авто и подборе запчастей',
  home_meta_description: 'Советы по ремонту и обслуживанию автомобиля, подбору б/у и новых запчастей, диагностике неисправностей. Новости и акции Моторлэнд.',
  show_popular: '1',
  popular_title: 'Популярное',
  popular_count: '4',
  show_new: '1',
  new_title: 'Новые статьи',
  new_count: '4',
  show_subscribe: '1',
  subscribe_title: 'Подпишитесь на обновления',
  subscribe_text: 'Раз в неделю присылаем новые статьи, советы по ремонту и акции Моторлэнд.',
  show_sidebar_topics: '1',
  sidebar_topics_title: 'Темы блога',
  all_title: 'Все статьи',
  per_page: '12',

  // Страница «Популярное»
  popular_page_h1: 'Популярные статьи',
  popular_page_description: 'Статьи, которые читают чаще всего: проверенные советы по выбору запчастей, ремонту и обслуживанию.',
  popular_page_meta_title: 'Популярные статьи — блог Моторлэнд',
  popular_page_meta_description: 'Самые читаемые статьи блога Моторлэнд о ремонте авто и подборе запчастей.',

  // Страница «Рекомендуем»
  recommended_page_h1: 'Рекомендуем прочитать',
  recommended_page_description: 'Подборка материалов, которые мы советуем прочитать перед покупкой запчастей и ремонтом.',
  recommended_page_meta_title: 'Рекомендуемые статьи — блог Моторлэнд',
  recommended_page_meta_description: 'Статьи, которые редакция Моторлэнд рекомендует прочитать автовладельцам.',
};

let cache = null;

function all() {
  if (!cache) {
    cache = { ...DEFAULTS };
    for (const row of db.prepare('SELECT key, value FROM settings').all()) cache[row.key] = row.value;
  }
  return cache;
}

function get(key) { return all()[key]; }

function setMany(obj) {
  const stmt = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const tx = db.transaction((o) => { for (const [k, v] of Object.entries(o)) stmt.run(k, String(v ?? '')); });
  tx(obj);
  cache = null;
}

module.exports = { all, get, setMany, DEFAULTS };
