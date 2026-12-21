'use strict';
/**
 * Заменяет обложки демо-статей в уже работающем блоге, не трогая остальной контент.
 * Запуск: npm run demo-covers
 */
const db = require('../src/db');
const IMG = require('./demo-covers').install();

const BY_SLUG = {
  'pochemu-peregrevaetsya-dvigatel': IMG.overheat,
  'kak-vybrat-kontraktnyy-dvigatel': IMG.engine,
  'kogda-menyat-remen-grm': IMG.belt,
  'pinaetsya-akpp-prichiny': IMG.akpp,
  'skripyat-tormoza': IMG.brake,
  'gorit-check-engine': IMG.check,
  'kak-podobrat-zapchast-po-vin': IMG.vin,
  'ne-rabotayut-fary': IMG.light,
  'podgotovka-avtomobilya-k-zime': IMG.winter,
  'primer-novyy-punkt-vydachi': IMG.pvz,
};

let n = 0;
for (const [slug, url] of Object.entries(BY_SLUG)) {
  const a = db.prepare('SELECT id, image, body_json FROM articles WHERE slug = ?').get(slug);
  if (!a) continue;
  // Меняем только демо-обложки (svg-заглушки) или пустые — свои картинки не трогаем
  if (a.image && !/^\/uploads\/demo\/.+\.svg$/.test(a.image) && a.image !== url) continue;
  const body = a.body_json.replace(/\/uploads\/demo\/radiator\.svg/g, IMG.coolant)
    .replace('"alt":"Радиатор охлаждения двигателя"', '"alt":"Расширительный бачок с отметками MIN и MAX"')
    .replace('"caption":"Забитые соты радиатора ухудшают теплоотдачу"', '"caption":"Уровень охлаждающей жидкости проверяют на холодном двигателе"');
  db.prepare('UPDATE articles SET image = ?, body_json = ? WHERE id = ?').run(url, body, a.id);
  n++;
}
console.log(`Обложки обновлены в статьях: ${n}`);
