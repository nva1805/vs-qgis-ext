// Bản dịch được extension nhúng sẵn vào trang, có ngay trước khi dựng giao diện.
const catalog = JSON.parse(document.getElementById('l10n').textContent);
export const locale = document.documentElement.lang === 'vi' ? 'vi-VN' : 'en-US';
export const t = (text, ...args) => (catalog[text] ?? text).replace(/\{(\d)\}/g, (_, i) => String(args[i]));
