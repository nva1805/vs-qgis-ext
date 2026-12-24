// Bảng bên phải: kết quả tra cứu và kiểu hiển thị/thuộc tính lớp.
import { t } from './l10n.js';
import { h, icon, btn, css, hex, parseHex, fmt } from './ui.js';

const PENS = [['solid', t('Solid')], ['dash', t('Dash')], ['dot', t('Dot')], ['dashdot', t('Dash dot')], ['no', t('None')]];

export class Inspector {
  /** @param {any} app */
  constructor(app) {
    this.app = app;
    this.body = h('div.insp-body');
    this.title = h('b');
    this.el = h('aside.inspector', { hidden: true, 'aria-label': t('Details') }, h('div.panel-head', null, this.title, h('span.grow'), btn('close', t('Close'), () => this.close())), this.body);
  }
  show(title, ...kids) { this.title.textContent = title; this.body.replaceChildren(...kids); if (this.el.hidden) { this.el.hidden = false; this.app.layoutChanged(); } }
  close() { this.el.hidden = true; this.mode = null; this.props = null; this.features = null; this.app.tools.highlight = []; this.app.map.draw(); this.app.layoutChanged(); }

  // ---------- tra cứu ----------
  features_(list) {
    this.mode = 'features';
    this.features = list;
    if (!list.length) { this.show(t('Identify results'), h('p.muted', null, t('No features at this location.'))); return; }
    this.show(list.length > 1 ? t('Identify results ({0})', list.length) : t('Identify results'), ...list.map((f, i) => this.feature(f, i === 0)));
  }

  feature(f, open) {
    const { app } = this;
    const val = (a) => (f.editing && f.fid != null
      ? h('input', { type: 'text', value: a.value ?? '', placeholder: 'NULL', spellcheck: false, 'aria-label': a.name, onchange: async (e) => { const el = e.target; try { a.value = (await app.op('setAttr', { layer: f.layer, fid: f.fid, index: a.i, value: el.value })).value; } catch (x) { app.fail(x); } el.value = a.value ?? ''; } })
      : h('span' + (a.value == null ? '.null' : ''), null, a.value == null ? 'NULL' : String(a.value)));
    const d = h('details.feature', { open, ontoggle: () => { if (d.open) app.highlight(f.paths); } },
      h('summary', null, h('b', null, f.layerName), f.fid != null && h('span.muted', null, f.fid < 0 ? t('new') : `#${f.fid}`), h('span.grow'),
        f.fid != null && btn('zoomSel', t('Zoom to'), (e) => { e.preventDefault(); app.zoomFeature(f.layer, f.fid); })),
      h('div.kv', null, ...f.derived.flatMap(([k, v]) => [h('label.derived', null, k), h('span', null, v)]), ...f.attrs.flatMap((a) => [h('label', { title: `${a.name} ${a.type}` }, a.alias || a.name), val(a)])));
    return d;
  }

  // ---------- thuộc tính lớp ----------
  async layer(id) {
    const p = await this.app.op('layerProps', { layer: id });
    this.mode = 'layer';
    this.props = p;
    this.renderLayer();
  }

  async apply(patch) {
    try { this.props.style = await this.app.op('setStyle', { layer: this.props.id, patch }); return true; } catch (e) { this.app.fail(e); return false; }
  }
  /** Gộp thay đổi liên tục (kéo thanh trượt, chọn màu) thành một lệnh. */
  soon(patch) {
    const id = this.props.id;
    if (this.acc?.id !== id) this.acc = { id, patch: {} };
    for (const [k, v] of Object.entries(patch)) this.acc.patch[k] = v && typeof v === 'object' ? { ...this.acc.patch[k], ...v } : v;
    clearTimeout(this.t);
    this.t = setTimeout(() => {
      const a = this.acc;
      this.acc = null;
      if (this.props?.id === a.id) this.apply(a.patch);
      else this.app.op('setStyle', { layer: a.id, patch: a.patch }).catch((e) => this.app.fail(e));
    }, 120);
  }

  renderLayer() {
    const p = this.props, s = p.style, { app } = this;
    const sec = (t, ...k) => h('details.sec', { open: true }, h('summary', null, t), ...k);
    const out = [];
    if (!p.valid) out.push(h('p.error', null, t('Cannot open the data source. ') + (p.error || '')));
    for (const n of p.notes || []) out.push(h('p.note', null, n));
    if (s && p.kind === 'vector') out.push(sec(t('Symbology'), ...this.vectorStyle(p, s)), sec(t('Labels'), ...this.labels(p, s.labels)));
    if (s && p.kind === 'raster') out.push(sec(t('Display'), ...this.rasterStyle(p, s)));
    if (s) {
      out.push(sec(t('Opacity and scale'), row(t('Opacity'), slider(Math.round(s.opacity * 100), 0, 100, (v) => this.soon({ opacity: v / 100 }), '%')),
        this.scale(s.scale), p.kind === 'vector' || p.kind === 'raster' ? h('div.btns', null, h('button', { type: 'button', onclick: () => app.loadQml(p.id) }, t('Load .qml style…')), h('button', { type: 'button', onclick: () => app.saveQml(p.id) }, t('Save .qml style…'))) : ''));
    }
    const info = [[t('Source'), p.source], [t('Storage'), p.storage || p.provider], [t('CRS'), p.crs.valid ? `${p.crs.id} – ${p.crs.name}` : t('none')],
      p.count != null && [t('Feature count'), fmt(p.count)], p.size?.[0] > 0 && [t('Size'), `${fmt(p.size[0])} × ${fmt(p.size[1])} px`],
      p.extent && [t('Extent'), p.extent.map((v) => fmt(v, p.crs.geographic ? 5 : 1)).join(' ; ')], p.readOnly && [t('Editing'), t('read-only')]].filter(Boolean);
    out.push(sec(t('Information'), h('div.kv', null, info.flatMap(([k, v]) => [h('label', null, k), h('span.wrap', null, v)])),
      !p.light && h('div.btns', null, h('button', { type: 'button', onclick: () => app.layerCrs(p.id) }, t('Set CRS…')), p.kind === 'vector' && h('button', { type: 'button', onclick: () => app.filterLayer(p.id) }, t('Filter…')))));
    if (p.fields?.length) out.push(sec(t('Fields ({0})', p.fields.length), h('div.kv', null, p.fields.flatMap((f) => [h('label', null, f.name), h('span.muted', null, f.type)]))));
    const top = this.body.scrollTop;
    this.show(p.name, ...out);
    this.body.scrollTop = top;
  }

  color(v, on, alpha = true) {
    let c = v.slice();
    const a = alpha && h('input', { type: 'range', min: 0, max: 100, value: Math.round(c[3] * 100), title: t('Color opacity'), oninput: () => { c[3] = a.value / 100; on(c); } });
    return h('span.color', null, h('input', { type: 'color', value: hex(c), oninput: (e) => { c = parseHex(e.target.value, c[3] || 1); if (a) a.value = c[3] * 100; on(c); } }), a);
  }

  vectorStyle(p, s) {
    const y = s.symbol, out = [];
    const types = [['single', t('Single symbol')], ['categorized', t('Categorized')], ['graduated', t('Graduated')]];
    if (s.type === 'other') types.unshift(['other', t('Keep QGIS style ({0})', s.rendererName)]);
    const draft = this.draft = { type: s.type, field: s.field || p.fields[0]?.name, ramp: s.type === 'graduated' ? 'Reds' : 'Spectral', method: 'quantile', classes: s.type === 'graduated' ? s.total : 5 };
    const more = h('div');
    const go = async () => { if (await this.apply({ renderer: draft })) this.renderLayer(); };
    const fill = async () => {
      if (draft.type !== 'categorized' && draft.type !== 'graduated') { more.replaceChildren(); return; }
      const grad = draft.type === 'graduated';
      const fields = p.fields.filter((f) => !grad || f.numeric);
      if (!fields.length) { more.replaceChildren(h('p.muted', null, t('The layer has no numeric fields.'))); return; }
      if (!fields.some((f) => f.name === draft.field)) draft.field = fields[0].name;
      const ramps = (this.app.ramps ||= await this.app.op('ramps'));
      const bar = h('div.ramp');
      const paint = () => { const r = ramps.find((x) => x.name === draft.ramp); if (r) bar.style.background = `linear-gradient(90deg, ${r.stops.map(css).join(',')})`; };
      paint();
      more.replaceChildren(row(t('Field'), select(fields.map((f) => [f.name, f.name]), draft.field, (v) => { draft.field = v; })),
        row(t('Color ramp'), select(ramps.map((r) => [r.name, r.name]), draft.ramp, (v) => { draft.ramp = v; paint(); })), row('', bar),
        ...(grad ? [row(t('Method'), select([['quantile', t('Equal count (quantile)')], ['equal', t('Equal interval')], ['jenks', t('Natural breaks (Jenks)')], ['pretty', t('Pretty breaks')]], draft.method, (v) => { draft.method = v; })), row(t('Classes'), num(draft.classes, (v) => { draft.classes = v; }, 1, 2, 50))] : []),
        h('div.btns', null, h('button.primary', { type: 'button', onclick: go }, s.type === draft.type ? t('Reclassify') : t('Apply'))));
    };
    out.push(row(t('Style'), select(types, s.type, (v) => { draft.type = v; if (v === 'single' && s.type !== 'single') go(); else fill(); })), more);
    fill();
    if (y) {
      const set = (k) => (v) => this.soon({ symbol: { [k]: v } });
      const single = s.type === 'single';
      if (single && y.kind === 'fill') out.push(row(t('Fill'), check(y.fill, async (v) => { if (await this.apply({ symbol: { fill: v } })) this.renderLayer(); })));
      if (single && (y.kind !== 'fill' || y.fill)) out.push(row(t('Color'), this.color(y.color, set('color'))));
      if (y.stroke) out.push(row(t('Stroke color'), this.color(y.stroke, set('stroke'))));
      if (y.size != null) out.push(row(t('Size (mm)'), num(y.size, set('size'), 0.5, 0)));
      if (y.width != null) out.push(row(y.kind === 'line' ? t('Width (mm)') : t('Stroke width (mm)'), num(y.width, set('width'), 0.1, 0)));
      if (y.pen) out.push(row(t('Stroke style'), select(PENS, y.pen, set('pen'))));
      if (!y.simple) out.push(h('p.muted', null, t('Multi-layer symbol: only the overall color can be changed here; everything else is kept.')));
    }
    if (s.classes.length) {
      out.push(h('div.classes', null, s.classes.map((c, i) => h('label', null, h('input', { type: 'color', value: hex(c.color), onchange: (e) => this.apply({ classColor: { index: i, color: parseHex(e.target.value, c.color[3] || 1) } }) }), h('span', null, c.label)))));
      if (s.total > s.classes.length) out.push(h('p.muted', null, t('… and {0} more values', s.total - s.classes.length)));
    }
    return out;
  }

  labels(p, l) {
    if (l.complex) return [row(t('Show labels'), check(l.on, (v) => this.apply({ labels: { on: v } }))), h('p.muted', null, t('Rule-based labels: edit the details in QGIS.'))];
    const isField = !l.field || p.fields.some((f) => f.name === l.field);
    const opts = [['', t('(none)')], ...p.fields.map((f) => [f.name, f.name]), ...(isField ? [] : [[l.field, l.field]])];
    const set = (k) => (v) => this.soon({ labels: { [k]: v } });
    const again = async (patch) => { if (await this.apply({ labels: patch })) this.renderLayer(); };
    const out = [row(t('Label field'), select(opts, l.on || l.field ? l.field : '', (v) => again({ field: v, on: !!v })))];
    if (l.field) {
      out.push(row(t('Show labels'), check(l.on, (v) => again({ on: v }))), row(t('Text size (pt)'), num(l.size, set('size'), 1, 1)), row(t('Text color'), this.color(l.color, set('color'), false)),
        row(t('Text buffer (mm)'), num(l.buffer, set('buffer'), 0.1, 0)), row(t('Stroke color'), this.color(l.bufferColor, set('bufferColor'), false)));
    }
    return out;
  }

  rasterStyle(p, s) {
    const out = [];
    if (!s.remote) {
      const bands = s.bands.map((b, i) => [String(i + 1), b]);
      const d = { type: s.type, band: s.band || 1, rgb: s.rgb || [1, Math.min(2, bands.length), Math.min(3, bands.length)], min: s.min, max: s.max, ramp: 'Viridis' };
      const go = async () => { if (await this.apply({ renderer: d })) this.renderLayer(); };
      const types = [...(bands.length >= 3 ? [['rgb', t('RGB color')]] : []), ['gray', t('Grayscale')], ['pseudo', t('Color ramp')]];
      if (s.type === 'other') types.unshift(['other', t('Keep QGIS style ({0})', s.rendererName)]);
      const more = h('div');
      const fill = async () => {
        if (d.type === 'rgb') more.replaceChildren(...[t('Red'), t('Green'), t('Blue')].map((n, i) => row(t('Band for ') + n, select(bands, String(d.rgb[i]), (v) => { d.rgb[i] = +v; }))));
        else if (d.type === 'other') { more.replaceChildren(); return; } else {
          const ramps = (this.app.ramps ||= await this.app.op('ramps'));
          more.replaceChildren(...(bands.length > 1 ? [row(t('Band'), select(bands, String(d.band), (v) => { d.band = +v; d.min = d.max = null; }))] : []),
            row(t('Minimum'), num(d.min, (v) => { d.min = v; })), row(t('Maximum'), num(d.max, (v) => { d.max = v; })), ...(d.type === 'pseudo' ? [row(t('Color ramp'), select(ramps.map((r) => [r.name, r.name]), d.ramp, (v) => { d.ramp = v; }))] : []));
        }
        more.append(h('div.btns', null, h('button.primary', { type: 'button', onclick: go }, t('Apply'))));
      };
      out.push(row(t('Style'), select(types, s.type, (v) => { if (v !== d.type) d.min = d.max = null; d.type = v; fill(); })), more);
      fill();
    }
    out.push(row(t('Brightness'), slider(s.brightness, -255, 255, (v) => this.soon({ brightness: v }))), row(t('Contrast'), slider(s.contrast, -100, 100, (v) => this.soon({ contrast: v }))), row(t('Saturation'), slider(s.saturation, -100, 100, (v) => this.soon({ saturation: v }))));
    return out;
  }

  scale(s) {
    const v = { ...s };
    const send = () => this.soon({ scale: { ...v } });
    const box = h("div", { hidden: !v.on }, row(t('Minimum 1:'), num(v.min || "", (x) => { v.min = x; send(); })), row(t('Maximum 1:'), num(v.max || "", (x) => { v.max = x; send(); })));
    return h("div", null, row(t('Scale-dependent'), check(v.on, (x) => { v.on = x; box.hidden = !x; send(); })), box);
  }
}

const row = (label, ...c) => h('label.frow', null, h('span', null, label), ...c);
const check = (v, on) => h('input', { type: 'checkbox', checked: v, onchange: (e) => on(e.target.checked) });
const num = (v, on, step = 'any', min) => h('input', { type: 'number', value: v ?? '', step, min, onchange: (e) => { if (e.target.value !== '') on(Number(e.target.value)); } });
const select = (opts, v, on) => { const el = h('select', { onchange: () => on(el.value) }, opts.map(([k, l]) => h('option', { value: k }, l))); el.value = v; return el; };
function slider(v, min, max, on, unit = '') {
  const out = h('output', null, v + unit);
  return h('span.slider', null, h('input', { type: 'range', min, max, value: v, oninput: (e) => { out.textContent = e.target.value + unit; on(Number(e.target.value)); } }), out);
}
