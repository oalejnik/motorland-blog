'use strict';
/** Копирует обложки демо-статей в папку загрузок и возвращает их адреса */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');

const FILES = {
  overheat: 'overheat.jpg', coolant: 'overheat-coolant.jpg', engine: 'engine.jpg', belt: 'belt.jpg', akpp: 'akpp.jpg',
  brake: 'brake.jpg', check: 'check.jpg', vin: 'vin.jpg', light: 'light.jpg', winter: 'winter.jpg', pvz: 'pvz.jpg',
};

function install() {
  const dir = path.join(config.uploadsDir, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  const urls = {};
  for (const [key, file] of Object.entries(FILES)) {
    fs.copyFileSync(path.join(__dirname, 'demo-covers', file), path.join(dir, file));
    urls[key] = `${config.uploadsPath}/demo/${file}`;
  }
  return urls;
}

module.exports = { install, FILES };
