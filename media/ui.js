// Tiện ích giao diện: dựng DOM, biểu tượng, menu, hộp thoại, thông báo.

import { t, locale } from './l10n.js';
/** h('div.lop', {onclick}, con…) */
export function h(tag, props, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}

const P = {
  add: '<path d="M2 5l6-3 6 3-6 3z"/><path d="M2 8.5l4 2M12.5 9.5v5M10 12h5"/>',
  newLayer: '<path d="M3 14V2h6l4 4v2"/><path d="M9 2v4h4M12 10v5M9.5 12.500h5"/>',
  pan: '<path d="M8 1.500v13M1.5 8h13M6 3.500l2-2 2 2M6 12.500l2 2 2-2M3.5 6l-2 2 2 2M12.5 6l2 2-2 2"/>',
  zoomBox: '<circle cx="6.5" cy="6.5" r="4.5"/><path d="M10 10l4.5 4.500M6.5 4.500v4M4.5 6.500h4"/>',
  full: '<path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/><rect x="5.5" y="5.5" width="5" height="5"/>',
  zoomSel: '<circle cx="6.5" cy="6.5" r="4.5"/><path d="M10 10l4.5 4.5"/><rect x="4.7" y="4.7" width="3.6" height="3.6" fill="currentColor"/>',
  prev: '<path d="M10 3L5 8l5 5"/>', next: '<path d="M6 3l5 5-5 5"/>',
  identify: '<circle cx="8" cy="8" r="6.3"/><path d="M8 7.200v4M8 4.600v.8"/>',
  select: '<path d="M2 2h2M6 2h2M10 2h1M2 6v2M2 10v1M11 4v1" /><path d="M7 7l7 3-3 1-1 3z" fill="currentColor"/>',
  expr: '<path d="M12.5 3H4l4.5 5L4 13h8.5"/>',
  clear: '<rect x="2" y="2" width="9" height="9" stroke-dasharray="2 1.5"/><path d="M10 10l4.5 4.500M14.5 10L10 14.5"/>',
  length: '<path d="M1.5 11.500l10-10 3 3-10 10z"/><path d="M4.5 8.500l1.5 1.500M7 6l1.5 1.500M9.5 3.500L11 5"/>',
  area: '<path d="M3 12.500l-1-8L9 2l5 5-2 6z"/><path d="M5.5 9.500l4-4M7.5 11l3.5-3.5"/>',
  edit: '<path d="M2 14l.8-3.500L11 2.300l2.7 2.7-8.2 8.200z"/><path d="M9.3 4l2.7 2.7"/>',
  save: '<path d="M2.5 2.500h9l2 2v9h-11z"/><path d="M5 2.500v3.500h5V2.500M5 13.500V9h6v4.5"/>',
  point: '<circle cx="8" cy="8" r="3" fill="currentColor"/>',
  line: '<path d="M2.5 12.500L6 5l4 5 3.5-7"/>',
  polygon: '<path d="M3 13L2 5l6-3 6 4-2 7z"/>',
  none: '<rect x="2" y="3" width="12" height="10"/><path d="M2 6.500h12M6 3v10"/>',
  raster: '<rect x="2" y="2" width="12" height="12"/><path d="M2 6h12M2 10h12M6 2v12M10 2v12"/>',
  addFeature: '<path d="M2.5 12L2 5l5-3 4.5 3"/><path d="M11.5 8.500v6M8.5 11.500h6"/>',
  vertex: '<path d="M4 12.500L12 4"/><rect x="1.5" y="11" width="3.5" height="3.5" fill="currentColor"/><rect x="11" y="1.5" width="3.5" height="3.5" fill="currentColor"/>',
  move: '<path d="M2 11V5l4-2.500L9.5 5v3.500L6 11z"/><path d="M9 13h5.500M12.5 11l2 2-2 2"/>',
  trash: '<path d="M3 4.500h10M6 4.500V2.500h4v2M4.5 4.500l.7 9h5.600l.7-9"/>',
  split: '<path d="M2 3h12v10H2z"/><path d="M10 1L6 15" stroke-dasharray="2.2 1.5"/>',
  merge: '<path d="M6.5 3H2v10h4.500M9.5 3H14v10H9.5"/><path d="M4.5 8h3M11.5 8h-3M6.5 6.500L8 8 6.5 9.500M9.5 6.500L8 8l1.5 1.5"/>',
  undo: '<path d="M5.5 3L2.5 6l3 3"/><path d="M2.5 6H10a3.5 3.5 0 010 7H6"/>',
  redo: '<path d="M10.5 3l3 3-3 3"/><path d="M13.5 6H6a3.5 3.5 0 000 7h4"/>',
  snap: '<path d="M3 2v6a5 5 0 0010 0V2h-3v6a2 2 0 01-4 0V2z"/><path d="M3 5h3M10 5h3"/>',
  print: '<path d="M4 6V2h8v4M4 12H2V6h12v6h-2"/><path d="M4 9.500h8V14H4z"/>',
  export: '<path d="M8 10V2M5 5l3-3 3 3"/><path d="M2.5 9v5h11V9"/>',
  tools: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.500v2.300M8 12.200v2.300M1.5 8h2.300M12.2 8h2.300M3.4 3.400L5 5M11 11l1.6 1.600M12.6 3.400L11 5M5 11l-1.6 1.6"/>',
  qgis: '<circle cx="7.5" cy="7.5" r="5.5"/><path d="M8 8l6 6M8 8v3.500M8 8h3.5"/>',
  table: '<rect x="1.5" y="2.5" width="13" height="11"/><path d="M1.5 6h13M1.5 9.700h13M6 6v7.5"/>',
  group: '<path d="M1.5 13V3h4.500l1.5 2h7v8z"/>',
  style: '<path d="M8 2a6 6 0 100 12c1.5 0 1.5-1 1-1.8-.6-1.2.2-2.2 1.5-2.200H12c1.5 0 2-1 2-2.200C14 4.5 11.5 2 8 2z"/><circle cx="5" cy="7" r=".6"/><circle cx="8" cy="5" r=".6"/><circle cx="11" cy="6.5" r=".6"/>',
  collapse: '<path d="M2 2.5h12v11H2zM6 2.5v11M12 6l-2 2 2 2"/>',
  expand: '<path d="M2 2.5h12v11H2zM6 2.5v11M10 6l2 2-2 2"/>',
  close: '<path d="M3.5 3.500l9 9M12.5 3.500l-9 9"/>',
  chevron: '<path d="M6 4l4 4-4 4"/>', down: '<path d="M4 6l4 4 4-4"/>',
  filter: '<path d="M2 3h12L9.5 8.500V13l-3-1.500v-3z"/>',
  warn: '<path d="M8 2l6.5 11.500h-13z"/><path d="M8 6.500v3.500M8 11.500v.5"/>',
  calc: '<rect x="3" y="1.5" width="10" height="13"/><path d="M5 4.500h6M5.5 8h.5M8 8h.5M10.5 8h.5M5.5 11h.5M8 11h.5M10.5 11h.5"/>',
  field: '<path d="M2 2.500h5v11H2zM12 5v6M9 8h6"/>',
  fieldDel: '<path d="M2 2.500h5v11H2zM9.5 8H15"/>',
  more: '<circle cx="3" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="13" cy="8" r="1" fill="currentColor"/>',
};

export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 16 16');
  s.setAttribute('class', 'icon');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = P[name] || '';
  return s;
}

export function btn(name, title, onclick, label) {
  return h('button.btn', { title, 'aria-label': title, onclick, type: 'button' }, icon(name), label && h('span', null, label));
}

// ---------- menu ----------
let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; }
/** items: [{label, icon, run, disabled, checked}] hoặc null = vạch ngăn */
export function menu(x, y, items) {
  closeMenu();
  const el = openMenu = h('div.menu', { role: 'menu' }, items.filter((x) => x !== false).map((it) => it
    ? h('button.item', { role: 'menuitem', type: 'button', disabled: it.disabled, title: it.hint, onclick: () => { closeMenu(); it.run(); } }, it.icon ? icon(it.icon) : h('span.icon', null, it.checked ? '✓' : ''), h('span', null, it.label))
    : h('hr')));
  document.body.append(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
  el.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
  el.querySelector('button:not(:disabled)')?.focus();
  el.addEventListener('keydown', (e) => {
    const list = [...el.querySelectorAll('button:not(:disabled)')];
    const i = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') list[(i + 1) % list.length].focus();
    else if (e.key === 'ArrowUp') list[(i - 1 + list.length) % list.length].focus();
    else if (e.key === 'Escape') closeMenu();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
}
export function menuFrom(el, items) { const r = el.getBoundingClientRect(); menu(r.left, r.bottom + 2, items); }
addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }, true);
addEventListener('blur', closeMenu);

// ---------- thông báo ----------
let toastBox;
export function toast(text, kind = 'info') {
  if (!text) return;
  toastBox ||= document.body.appendChild(h('div.toasts', { role: 'status' }));
  const el = h('div.toast.' + kind, null, h('span', null, text), h('button.btn', { type: 'button', title: t('Close'), onclick: () => el.remove() }, icon('close')));
  toastBox.append(el);
  while (toastBox.children.length > 3) toastBox.firstChild.remove();
  setTimeout(() => el.remove(), kind === 'error' ? 9000 : 3500);
}

// ---------- hộp thoại ----------
/**
 * Hiện biểu mẫu, trả về giá trị hoặc null khi huỷ. `submit(values)` có thể ném lỗi để giữ hộp thoại mở.
 * fields: {key,label,type,value,options,hint,required,show(values)} ; type: text number select check textarea crs checks custom
 */
export function dialog({ title, fields = [], ok = t('OK'), danger, text, submit, wide, crsSearch }) {
  return new Promise((resolve) => {
    const back = document.activeElement;
    const getters = {};
    const rows = [];
    const values = () => Object.fromEntries(Object.entries(getters).map(([k, g]) => [k, g()]));
    const refresh = () => { const v = values(); for (const [f, el] of rows) if (f.show) el.hidden = !f.show(v); };
    const err = h('div.error', { role: 'alert', hidden: true });
    const okBtn = h('button.primary' + (danger ? '.danger' : ''), { type: 'submit' }, ok);
    const form = h('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const v = values();
        const miss = rows.find(([f, el]) => f.required && !el.hidden && (v[f.key] == null || v[f.key] === '' || v[f.key].length === 0));
        if (miss) { err.textContent = t('Enter “{0}”', miss[0].label); err.hidden = false; return; }
        okBtn.disabled = true;
        try { finish(submit ? (await submit(v)) ?? v : v); } catch (x) { err.textContent = x.message; err.hidden = false; } finally { okBtn.disabled = false; }
      },
    });
    for (const f of fields) {
      const c = control(f, refresh, crsSearch);
      getters[f.key] = c.get;
      const inline = f.type === 'check';
      const row = h(inline ? 'label.row.inline' : f.type === 'custom' || f.type === 'checks' ? 'div.row' : 'label.row', null,
        inline ? [c.el, h('span', null, f.label)] : [f.label && h('span', null, f.label), c.el], f.hint && h('small', null, f.hint));
      rows.push([f, row]);
    }
    form.append(h('h2', null, title), text ? h('p', null, text) : '', h('div.body', null, rows.map((r) => r[1])), err,
      h('div.actions', null, h('button', { type: 'button', onclick: () => finish(null) }, t('Cancel')), okBtn));
    const wrap = h('div.modal', { role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, form);
    if (wide) form.classList.add('wide');
    wrap.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') finish(null);
      if (e.key === 'Tab') {
        const list = [...form.querySelectorAll('input,select,textarea,button')].filter((x) => x.offsetParent && !x.disabled);
        const edge = e.shiftKey ? list[0] : list.at(-1);
        if (document.activeElement === edge) { e.preventDefault(); (e.shiftKey ? list.at(-1) : list[0]).focus(); }
      }
    });
    function finish(v) { wrap.remove(); back?.focus?.(); resolve(v); }
    document.body.append(wrap);
    refresh();
    (form.querySelector('.body input:not([type=checkbox]),.body select,.body textarea') || okBtn).focus();
    form.querySelector('.body input[type=text]')?.select();
  });
}

function control(f, changed, crsSearch) {
  if (f.type === 'custom') return { el: f.el, get: f.get };
  if (f.type === 'select') {
    const el = h('select', { onchange: changed }, f.options.map(([v, l]) => h('option', { value: v }, l)));
    if (f.value != null) el.value = f.value;
    return { el, get: () => el.value };
  }
  if (f.type === 'check') {
    const el = h('input', { type: 'checkbox', checked: !!f.value, onchange: changed });
    return { el, get: () => el.checked };
  }
  if (f.type === 'checks') {
    const boxes = f.options.map(([v, l, d]) => [v, h('input', { type: 'checkbox', checked: f.value?.includes(v) }), l, d]);
    const el = h('div.checks', null, boxes.length > 3 && h('button.link', { type: 'button', onclick: () => { const all = boxes.every((b) => b[1].checked); boxes.forEach((b) => { b[1].checked = !all; }); } }, t('Select / clear all')),
      boxes.map(([, box, l, d]) => h('label', null, box, h('span', null, l), d && h('small', null, d))));
    return { el, get: () => boxes.filter((b) => b[1].checked).map((b) => b[0]) };
  }
  if (f.type === 'crs') return crsControl(f, crsSearch);
  if (f.type === 'textarea') {
    const el = h('textarea', { value: f.value ?? '', rows: 3, spellcheck: false });
    return { el, get: () => el.value.trim() };
  }
  const el = h('input', { type: f.type === 'number' ? 'number' : 'text', step: 'any', min: f.min, max: f.max, value: f.value ?? '', placeholder: f.placeholder || '', spellcheck: false, oninput: changed });
  return { el, get: () => (f.type === 'number' ? (el.value === '' ? null : Number(el.value)) : el.value.trim()) };
}

/** Ô chọn hệ toạ độ có tìm kiếm. */
function crsControl(f, search) {
  let value = f.value || '';
  let timer, seq = 0;
  const list = h('div.crs-list', { role: 'listbox' });
  const input = h('input', { type: 'text', placeholder: t('Type an EPSG code or name: 4326, UTM 48N…'), value, oninput: () => { value = /^\w+:\w+$/.test(input.value.trim()) ? input.value.trim() : ''; clearTimeout(timer); timer = setTimeout(run, 150); } });
  async function run() {
    const n = ++seq;
    const found = await search(input.value).catch(() => []);
    if (n !== seq) return;
    list.replaceChildren(...found.map((c) => h('button', {
      type: 'button', role: 'option', 'aria-selected': String(c.id === value),
      onclick: () => { value = c.id; input.value = c.id; for (const b of list.children) b.setAttribute('aria-selected', String(b.dataset.id === value)); }, 'data-id': c.id,
    }, h('b', null, c.id), ' ', c.name)));
    for (const [i, b] of [...list.children].entries()) b.dataset.id = found[i].id;
    if (!found.length) list.replaceChildren(h('p', null, t('No matching CRS found')));
  }
  run();
  return { el: h('div.crs', null, input, list), get: () => value };
}

export const confirmBox = (title, text, ok = t('OK'), danger = true) => dialog({ title, text, ok, danger }).then((r) => r !== null);

// ---------- màu ----------
export const hex = (c) => '#' + c.slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join('');
export const css = (c) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] ?? 1})`;
export const parseHex = (s, a = 1) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)).concat(a);
export const fmt = (v, d = 0) => Number(v).toLocaleString(locale, { maximumFractionDigits: d, minimumFractionDigits: d });
