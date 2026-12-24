// Bảng thuộc tính ảo hoá: DOM chỉ chứa các dòng đang nhìn thấy, dữ liệu tải theo trang 100 dòng.
import { t } from './l10n.js';
import { h, icon, btn, fmt, dialog } from './ui.js';

const ROW = 24, PAGE = 100, KEEP = 24, MAX_H = 15_000_000;

export class AttributeTable {
  /** @param {any} app */
  constructor(app) {
    this.app = app;
    this.pages = new Map();
    this.sort = null;
    this.desc = false;
    this.title = h('b');
    this.info = h('span.muted');
    this.filter = h('input.filter', { type: 'text', placeholder: t('Filter by expression, for example: "area" > 100'), spellcheck: false, 'aria-label': t('Filter table'), onkeydown: (e) => { if (e.key === 'Enter') this.reload(true); } });
    this.only = h('input', { type: 'checkbox', onchange: () => this.reload(true) });
    this.editBtns = [
      btn('field', t('Add field'), () => app.addField(this.layer)), btn('fieldDel', t('Delete field'), () => this.dropField()),
      btn('calc', t('Calculate field values'), () => app.calc(this.layer, this.meta.fields)), btn('trash', t('Delete selected features'), () => app.deleteSelected()),
    ];
    this.editBtn = btn('edit', t('Toggle editing'), () => app.toggleEdit(this.layer));
    this.head = h('div.thead');
    this.canvas = h('div.rows');
    this.scroll = h('div.tscroll', { onscroll: () => this.draw(), tabIndex: 0 }, this.head, this.canvas);
    this.el = h('section.table', { hidden: true, 'aria-label': t('Attribute table') },
      h('div.panel-head', null, icon('table'), this.title, this.info, this.editBtn, ...this.editBtns,
        h('span.sep'), btn('expr', t('Select by expression'), () => app.selectExpr(this.layer)), btn('clear', t('Deselect'), () => app.op('clearSelection')), btn('zoomSel', t('Zoom to selection'), () => app.zoomSelection(this.layer)),
        this.filter, h('label.inline', null, this.only, t('Selected only')), btn('close', t('Close table'), () => this.close())),
      this.scroll);
    new ResizeObserver(() => this.draw()).observe(this.scroll);
  }

  open(layer) {
    if (this.layer !== layer) { this.sort = null; this.filter.value = ''; this.only.checked = false; }
    this.layer = layer;
    this.el.hidden = false;
    this.app.layoutChanged();
    return this.reload(true);
  }
  close() { this.el.hidden = true; this.layer = null; this.pages.clear(); this.canvas.replaceChildren(); this.app.layoutChanged(); }

  async reload(top) {
    if (!this.layer) return;
    const run = this.run = (this.run || 0) + 1;
    try {
      const m = await this.app.op('tableOpen', { layer: this.layer, filter: this.filter.value.trim() || null, sort: this.sort, desc: this.desc, selected: this.only.checked });
      if (run !== this.run || !this.layer) return;
      this.meta = m;
      this.pages.clear();
      this.count = m.count < 0 ? 0 : m.count;
      this.editBtn.classList.toggle('on', m.editing);
      this.editBtn.disabled = this.app.light();
      for (const b of this.editBtns) b.disabled = !m.editing;
      this.title.textContent = this.app.nodeName(this.layer);
      this.header();
      this.status();
      if (top) this.scroll.scrollTop = 0;
      this.draw(true);
    } catch (e) { this.app.fail(e); }
  }
  status() { this.info.textContent = this.meta.count < 0 && !this.meta.done ? t('filtering…') : this.count === this.meta.total ? t('{0} rows', fmt(this.count)) : t('{0} / {1} rows', fmt(this.count), fmt(this.meta.total)); }
  done(msg) { if (msg.tid !== this.meta?.tid) return; this.meta.done = true; this.count = msg.count; this.status(); this.draw(true); }

  header() {
    this.widths = this.meta.fields.map((f) => Math.min(260, Math.max(f.numeric ? 90 : 130, (f.alias || f.name).length * 8 + 34)));
    this.width = 64 + this.widths.reduce((a, b) => a + b, 0);
    this.head.style.width = this.width + 'px';
    this.head.replaceChildren(h('div.cell.num', { style: { width: '64px' } }, '#'), ...this.meta.fields.map((f, i) => h('button.cell' + (f.numeric ? '.right' : ''), {
      type: 'button', style: { width: this.widths[i] + 'px' }, title: t('{0} ({1}) — click to sort', f.name, f.type),
      onclick: () => { if (this.sort === f.name) { if (this.desc) { this.sort = null; this.desc = false; } else this.desc = true; } else { this.sort = f.name; this.desc = false; } this.reload(true); },
    }, f.alias || f.name, this.sort === f.name ? (this.desc ? ' ▾' : ' ▴') : '')));
  }

  /** Bảng rất dài vượt giới hạn chiều cao của trình duyệt thì co tỷ lệ thanh cuộn. */
  draw(force) {
    if (this.el.hidden || !this.meta) return;
    if (this.canvas.contains(document.activeElement) && document.activeElement.tagName === 'INPUT' && !force) return;
    const full = this.count * ROW, height = Math.min(full, MAX_H);
    this.canvas.style.height = height + 'px';
    this.canvas.style.width = this.width + 'px';
    const view = this.scroll.clientHeight - ROW;
    const top = this.scroll.scrollTop;
    const max = Math.max(1, height - view);
    const first = full > MAX_H ? Math.floor(top / max * (full - view) / ROW) : Math.floor(top / ROW);
    const n = Math.ceil(view / ROW) + 2;
    const offset = full > MAX_H ? top : first * ROW;
    const out = [];
    for (let i = Math.max(0, first); i < Math.min(this.count, first + n); i++) out.push(this.rowEl(i, offset + (i - first) * ROW));
    this.canvas.replaceChildren(...out);
    const need = new Set([Math.floor(first / PAGE), Math.floor(Math.min(this.count - 1, first + n) / PAGE)]);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => need.forEach((p) => p >= 0 && this.load(p)), this.pages.size ? 40 : 0);
  }

  async load(p) {
    if (this.pages.has(p) || p * PAGE >= this.count) return;
    const tid = this.meta.tid;
    this.pages.set(p, null);
    const r = await this.app.op('tableRows', { tid, start: p * PAGE, n: PAGE }).catch((e) => { this.app.fail(e); return null; });
    if (tid !== this.meta.tid) return;
    if (!r) { this.pages.delete(p); return; }
    this.pages.set(p, r.rows);
    for (const k of this.pages.keys()) { if (this.pages.size <= KEEP) break; if (k !== p) this.pages.delete(k); }
    this.draw();
  }

  row(i) { return this.pages.get(Math.floor(i / PAGE))?.[i % PAGE]; }

  rowEl(i, y) {
    const r = this.row(i);
    const cells = this.meta.fields.map((f, k) => {
      const v = r?.[2][k];
      return h('div.cell' + (f.numeric ? '.right' : '') + (v == null ? '.null' : ''), { style: { width: this.widths[k] + 'px' }, title: v == null ? '' : String(v), ondblclick: (e) => this.editCell(e.currentTarget, r, k) }, r ? (v == null ? 'NULL' : String(v)) : '…');
    });
    return h('div.tr' + (r?.[1] ? '.sel' : ''), { style: { transform: `translateY(${y}px)`, width: this.width + 'px' }, onclick: (e) => r && this.pick(e, i, r) },
      h('div.cell.num', { style: { width: '64px' }, title: t('Double-click to zoom to the feature'), ondblclick: () => r && this.app.zoomFeature(this.layer, r[0]) }, fmt(i + 1)), ...cells);
  }

  async pick(e, i, r) {
    if (e.target.tagName === 'INPUT') return;
    let fids = [r[0]], mode = 'set';
    if (e.shiftKey && this.anchor != null) {
      const [a, b] = [Math.min(this.anchor, i), Math.min(Math.max(this.anchor, i), Math.min(this.anchor, i) + 5000)];
      fids = [];
      for (let s = a; s <= b; s += 500) fids.push(...((await this.app.op('tableRows', { tid: this.meta.tid, start: s, n: Math.min(500, b - s + 1) }))?.rows.map((x) => x[0]) || []));
    } else {
      this.anchor = i;
      if (e.ctrlKey || e.metaKey) mode = r[1] ? 'remove' : 'add';
    }
    this.app.op('selectFids', { layer: this.layer, fids, mode }).catch((x) => this.app.fail(x));
  }

  async selectionChanged() {
    // Cập nhật cờ chọn, giữ nguyên vị trí cuộn.
    if (this.only.checked) return this.reload();
    const tid = this.meta?.tid;
    for (const p of [...this.pages.keys()]) {
      const r = await this.app.op('tableRows', { tid, start: p * PAGE, n: PAGE }).catch(() => null);
      if (tid !== this.meta?.tid) return undefined;
      if (r) this.pages.set(p, r.rows); else this.pages.delete(p);
    }
    this.draw();
    return undefined;
  }

  editCell(cell, r, k) {
    if (!r) return;
    if (!this.meta.editing) { this.app.toast(t('Turn on editing (pencil icon) to change attributes')); return; }
    const old = r[2][k];
    let done = false;
    const input = h('input', { type: 'text', value: old ?? '', spellcheck: false });
    const end = async (save) => {
      if (done) return;
      done = true;
      if (save && input.value !== String(old ?? '')) {
        try { r[2][k] = (await this.app.op('setAttr', { layer: this.layer, fid: r[0], index: k, value: input.value })).value; } catch (e) { this.app.fail(e); }
      }
      this.draw(true);
      this.scroll.focus({ preventScroll: true });
    };
    input.addEventListener('blur', () => end(true));
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); });
    cell.replaceChildren(input);
    input.focus();
    input.select();
  }

  async dropField() {
    await dialog({ title: t('Delete field'), danger: true, ok: t('Delete'), fields: [{ key: 'name', label: t('Field'), type: 'select', options: this.meta.fields.map((f) => [f.name, f.name]) }], submit: (v) => this.app.op('deleteField', { layer: this.layer, name: v.name }) });
  }
}
