// @ts-check
// Khoá dịch là tiếng Anh; bản dịch nằm ở l10n/<mã>.json. Thêm ngôn ngữ: thêm file json và một mục trong package.json.
const fs = require('fs');
const path = require('path');

/** @type {Record<string, string>} */
let catalog = {};
let lang = 'en';

function setLanguage(/** @type {string} */ code) {
  catalog = {};
  lang = 'en';
  const file = path.join(__dirname, '..', 'l10n', `${code}.json`);
  if (/^[a-z]+$/.test(code) && code !== 'en' && fs.existsSync(file)) {
    catalog = JSON.parse(fs.readFileSync(file, 'utf8'));
    lang = code;
  }
}

const t = (/** @type {string} */ text, /** @type {any[]} */ ...args) => (catalog[text] ?? text).replace(/\{(\d)\}/g, (_, i) => String(args[i]));

module.exports = { t, setLanguage, language: () => lang, catalog: () => catalog };
