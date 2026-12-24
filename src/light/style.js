// @ts-check
// Đọc ký hiệu, cách phân loại và nhãn của QGIS thành lệnh vẽ đơn giản cho canvas.
const { child, text, all } = require('./xml');
const { compile, truth, color } = require('./expr');

/** @typedef {import('./xml').Node} Node */
/** @typedef {import('./expr').Ctx} Ctx */
/** Chiều dài kèm đơn vị; `px(res)` đổi ra pixel. @typedef {{ v: number, u: string }} Len */
/** @typedef {{ kind: 'fill'|'line'|'point', o: Record<string, string>, dd: Record<string, (c: Ctx) => any>, alpha: number, off?: boolean }} Prim */
/** @typedef {{ prims: Prim[], alpha: number, approx: boolean }} Sym */

function options(/** @type {Node|undefined} */ n) {
  /** @type {Record<string, string>} */
  const o = {};
  if (!n) return o;
  for (const p of n.c) {
    if (p.n === 'prop') o[p.a.k] = p.a.v;
    if (p.n === 'Option' && p.a.type === 'Map') for (const x of p.c) if (x.a.name && x.a.value !== undefined) o[x.a.name] = x.a.value;
  }
  return o;
}

/** Thuộc tính theo dữ liệu. Biểu thức không hỗ trợ thì dùng giá trị tĩnh và đánh dấu gần đúng. */
function overrides(/** @type {Node|undefined} */ n, /** @type {string[]} */ fields, /** @type {() => void} */ miss) {
  /** @type {Record<string, (c: Ctx) => any>} */
  const out = {};
  const props = n && all(n, 'Option').find((x) => x.a.name === 'properties');
  for (const p of props?.c || []) {
    const get = (/** @type {string} */ k) => p.c.find((x) => x.a.name === k)?.a.value;
    if (get('active') !== 'true' && get('active') !== '1') continue;
    try {
      const t = get('type');
      if (t === '1') { const v = get('val') ?? null; out[p.a.name] = () => v; } else out[p.a.name] = t === '2' ? compile('"' + (get('field') || '').replace(/"/g, '""') + '"', { fields }) : compile(get('expression') || 'NULL', { fields });
      if (p.c.some((x) => x.a.name === 'transformer' && x.c.length)) miss();
    } catch { miss(); }
  }
  return out;
}

/** @returns {Sym} */
function symbol(/** @type {Node|undefined} */ n, /** @type {string[]} */ fields) {
  /** @type {Sym} */
  const s = { prims: [], alpha: Number(n?.a.alpha ?? 1), approx: false };
  const miss = () => { s.approx = true; };
  for (const l of n?.c.filter((x) => x.n === 'layer') || []) {
    if (l.a.enabled === '0') continue;
    const o = options(l), cls = l.a.class;
    const dd = overrides(child(l, 'data_defined_properties'), fields, miss);
    const sub = child(l, 'symbol');
    /** @type {Prim['kind']} */
    let kind = n?.a.type === 'fill' ? 'fill' : n?.a.type === 'line' ? 'line' : 'point';
    if (cls === 'SimpleFill') { if (!['solid', 'no'].includes(o.style || 'solid')) { miss(); o.alphaFactor = '0.35'; } } else if (cls === 'SimpleLine') { if (n?.a.type === 'fill') kind = 'line'; if (Number(o.offset || 0)) miss(); } else if (cls === 'SimpleMarker') { /* đủ */ } else {
      miss();
      if (cls === 'SvgMarker' || cls === 'FontMarker' || cls === 'RasterMarker' || cls === 'EllipseMarker' || cls === 'FilledMarker') { o.name = 'circle'; o.color ||= '120,120,120,255'; if (sub) { const p = symbol(sub, fields).prims[0]; if (p) o.color = p.o.color; } } else if (cls === 'GradientFill' || cls === 'ShapeburstFill') o.style = 'solid';
      else if (/PatternFill$/.test(cls)) { const p = symbol(sub, fields).prims[0]; o.color = p?.o.line_color || p?.o.color || '120,120,120,255'; o.style = 'solid'; o.outline_style = 'no'; o.alphaFactor = '0.3'; } else if (cls === 'ArrowLine' || cls === 'InterpolatedLine' || cls === 'LineburstLine') { o.line_color ||= '80,80,80,255'; o.line_width ||= '0.5'; } else continue; // ký hiệu phụ dọc đường, tâm vùng… bỏ qua
    }
    s.prims.push({ kind, o, dd, alpha: 1 });
  }
  return s;
}

/** Màu CSS từ "r,g,b,a,rgb:…" hoặc #rrggbb. */
function css(/** @type {any} */ v, k = 1) {
  const c = v === null || v === undefined ? null : color(v);
  return c ? `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${+(c[3] / 255 * k).toFixed(3)})` : null;
}

/** @typedef {{ dpi: number, res: number, metersPerUnit: number }} View */
/** Đổi độ dài sang pixel. */
function px(/** @type {any} */ v, /** @type {string|undefined} */ unit, /** @type {View} */ w) {
  const n = Number(v) || 0;
  switch (unit) {
    case 'Pixel': return n * w.dpi / 96;
    case 'Point': case 'Points': return n * w.dpi / 72;
    case 'Inch': case 'Inches': return n * w.dpi;
    case 'MapUnit': return n / w.res;
    case 'RenderMetersInMapUnits': case 'MetersInMapUnits': return n / w.metersPerUnit / w.res;
    default: return n * w.dpi / 25.4; // MM
  }
}

/** Kiểu vẽ canvas của một lớp ký hiệu cho một đối tượng. */
function paint(/** @type {Prim} */ p, /** @type {Ctx|null} */ c, /** @type {View} */ w, /** @type {number} */ alpha, /** @type {boolean} */ selected) {
  const { o, dd } = p;
  const get = (/** @type {string} */ k, /** @type {any} */ d) => { const f = dd[k]; if (!f || !c) return d; try { const v = f(c); return v === null || v === undefined ? d : v; } catch { return d; } };
  if (dd.enabled && !truth(get('enabled', true))) return null;
  const a = alpha * Number(o.alphaFactor || 1);
  if (p.kind === 'line') {
    const style = o.line_style || o.outline_style || 'solid';
    if (style === 'no') return null;
    const s = selected ? '#ffff00' : css(get('outlineColor', o.line_color ?? o.color ?? o.outline_color), a);
    const lw = px(get('outlineWidth', o.line_width ?? o.width ?? o.outline_width ?? 0.26), o.line_width_unit ?? o.outline_width_unit, w);
    let dash = DASH[style];
    if (o.use_custom_dash === '1') { const u = o.customdash_unit; dash = (o.customdash || '').split(';').map((x) => px(x, u, w)); return { s, w: lw, d: dash, c: o.capstyle, j: o.joinstyle }; }
    return { s, w: lw, d: dash?.map((x) => x * Math.max(1, lw)), c: o.capstyle, j: o.joinstyle };
  }
  const stroke = (o.outline_style || 'solid') === 'no' ? null : selected && p.kind === 'point' ? '#ffff00' : css(get('outlineColor', o.outline_color ?? o.color_border), a);
  const lw = stroke ? px(get('outlineWidth', get('strokeWidth', o.outline_width ?? o.width_border ?? 0.26)), o.outline_width_unit, w) : 0;
  if (p.kind === 'fill') {
    const f = (o.style || 'solid') === 'no' ? null : selected ? '#ffff00' : css(get('fillColor', o.color), a);
    return { f, s: stroke, w: lw, d: DASH[o.outline_style]?.map((x) => x * Math.max(1, lw)), j: o.joinstyle };
  }
  return { f: LINE_MARK.has(o.name) ? null : selected ? '#ffff00' : css(get('fillColor', o.color), a), s: stroke, w: lw, m: o.name || 'circle', z: px(get('size', o.size ?? 2), o.size_unit, w), r: Number(get('angle', o.angle || 0)) };
}
/** @type {Record<string, number[]>} */
const DASH = { dash: [4, 2], dot: [1, 2], 'dash dot': [4, 2, 1, 2], 'dash dot dot': [4, 2, 1, 2, 1, 2] };
const LINE_MARK = new Set(['cross', 'cross2', 'line', 'arrowhead']);

/** @typedef {{ sym: Sym|null, label: string, key: string, on: boolean, level: number, checkable: boolean }} Item */
/** @typedef {{ items: Item[], pick: (c: Ctx, scale: number) => Item[], approx: boolean, type: string }} Renderer */

/** @returns {Renderer} */
function renderer(/** @type {Node|undefined} */ r, /** @type {string[]} */ fields) {
  const type = r?.a.type || 'none';
  const symbols = new Map((child(r, 'symbols')?.c || []).map((x) => [x.a.name, x]));
  /** @type {Map<string, Sym>} */
  const cache = new Map();
  const sym = (/** @type {string} */ k) => { let s = cache.get(k); if (!s) { s = symbol(symbols.get(k), fields); cache.set(k, s); } return s; };
  const item = (/** @type {Partial<Item>} */ x) => /** @type {Item} */ ({ sym: null, label: '', key: '', on: true, level: 0, checkable: false, ...x });
  const field = (/** @type {string} */ a) => (fields.includes(a) ? compile('"' + a.replace(/"/g, '""') + '"', { fields }) : compile(a, { fields }));
  const approx = () => [...cache.values()].some((s) => s.approx);

  if (type === 'nullSymbol') return { items: [], pick: () => [], approx: false, type };
  if (type === 'singleSymbol') { const it = item({ sym: sym('0') }); return { items: [it], pick: () => [it], approx: approx(), type }; }
  if (type === 'categorizedSymbol') {
    const f = field(r?.a.attr || 'NULL');
    /** @type {Map<string, Item>} */
    const map = new Map();
    /** @type {Item|null} */
    let other = null;
    const norm = (/** @type {any} */ v) => (typeof v === 'boolean' ? (v ? 'true' : 'false') : typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)) ? String(Number(v)) : String(v));
    const items = (child(r, 'categories')?.c || []).map((c, i) => {
      const it = item({ sym: sym(c.a.symbol), label: c.a.label || (c.a.value ?? ''), key: c.a.uuid || String(i), on: c.a.render !== 'false', checkable: true });
      const vals = c.c.filter((x) => x.n === 'val').map((x) => x.a.value);
      if (vals.length) vals.forEach((v) => map.set(norm(v), it)); else if (c.a.value === '' || c.a.value === undefined || c.a.type === 'NULL') other = it; else map.set(norm(c.a.value), it);
      return it;
    });
    return { items, approx: approx(), type, pick: (c) => { const v = f(c); const it = (v === null || v === undefined ? null : map.get(norm(v))) || other; return it ? [it] : []; } };
  }
  if (type === 'graduatedSymbol') {
    const f = field(r?.a.attr || 'NULL');
    const items = (child(r, 'ranges')?.c || []).map((c, i) => Object.assign(item({ sym: sym(c.a.symbol), label: c.a.label, key: c.a.uuid || String(i), on: c.a.render !== 'false', checkable: true }), { lo: +c.a.lower, hi: +c.a.upper }));
    return { items, approx: approx(), type, pick: (c) => { const v = f(c); if (v === null || v === undefined || v === '') return []; const it = items.find((x) => v >= x.lo - 1e-9 && v <= x.hi + 1e-9); return it ? [it] : []; } };
  }
  if (type === 'RuleRenderer') {
    /** @type {Item[]} */
    const items = [];
    const parse = (/** @type {Node} */ n, /** @type {number} */ level) => {
      const flt = n.a.filter, isElse = /^\s*else\s*$/i.test(flt || '');
      const it = item({ sym: n.a.symbol !== undefined ? sym(n.a.symbol) : null, label: n.a.label || flt || '', key: n.a.key || String(items.length), on: n.a.checkstate !== '0', checkable: true, level });
      if (level >= 0) items.push(it);
      const kids = n.c.filter((x) => x.n === 'rule').map((x) => parse(x, level + 1));
      return { it, isElse, test: flt && !isElse ? compile(flt, { fields }) : null, min: +(n.a.scalemindenom || 0), max: +(n.a.scalemaxdenom || 0), kids: /** @type {any[]} */ (kids) };
    };
    const root = child(r, 'rules');
    const tree = parse(root || { n: '', a: {}, c: [], t: '' }, -1);
    const run = (/** @type {typeof tree} */ q, /** @type {Ctx} */ c, /** @type {number} */ scale, /** @type {Item[]} */ out) => {
      if (!q.it.on || (q.min && scale < q.min) || (q.max && scale > q.max) || (q.test && truth(q.test(c)) !== true)) return false;
      if (q.it.sym) out.push(q.it);
      let any = false;
      for (const k of q.kids) if (!k.isElse && run(k, c, scale, out)) any = true;
      if (!any) for (const k of q.kids) if (k.isElse) run(k, c, scale, out);
      return true;
    };
    return { items, approx: approx(), type, pick: (c, scale) => { /** @type {Item[]} */ const o = []; run(tree, c, scale, o); return o; } };
  }
  const inner = r && child(r, 'renderer-v2');
  if (inner) return { ...renderer(inner, fields), approx: true, type };
  if (symbols.size) { const it = item({ sym: sym([...symbols.keys()][0]) }); return { items: [it], pick: () => [it], approx: true, type }; }
  throw new Error(`Renderer ${type} is not supported in light mode`);
}

/** Ảnh SVG nhỏ cho chú giải. */
function icon(/** @type {Sym|null} */ s, /** @type {number} */ geom) {
  if (!s) return '';
  const w = { dpi: 96, res: 1e9, metersPerUnit: 1 };
  const body = s.prims.map((p) => {
    const k = paint(p, null, w, s.alpha, false);
    if (!k) return '';
    const f = 'f' in k && k.f ? k.f : 'none', st = k.s ? ` stroke="${k.s}" stroke-width="${Math.min(4, Math.max(0.6, k.w || 0))}"` : '';
    if (geom === 1) { const r = Math.min(7, Math.max(2, ('z' in k ? Number(k.z) : 6) / 2)); return 'm' in k && /square|rect/.test(String(k.m)) ? `<rect x="${9 - r}" y="${9 - r}" width="${2 * r}" height="${2 * r}" fill="${f}"${st}/>` : `<circle cx="9" cy="9" r="${r}" fill="${f}"${st}/>`; }
    return geom === 2 ? `<path d="M1 9h16" fill="none"${st}/>` : `<rect x="1.5" y="3.5" width="15" height="11" fill="${f}"${st}/>`;
  }).join('');
  return 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18">${body}</svg>`).toString('base64');
}

/** @typedef {{ text: (c: Ctx) => any, test: ((c: Ctx) => any)|null, dd: Record<string, (c: Ctx) => any>, o: Record<string, string>, buf: Record<string, string>, place: Record<string, string>, min: number, max: number }} Label */
/** @returns {{ rules: Label[], approx: boolean }} */
function labels(/** @type {Node|undefined} */ layer, /** @type {string[]} */ fields) {
  const lab = child(layer, 'labeling');
  let approx = false;
  if (!lab || layer?.a.labelsEnabled !== '1') return { rules: [], approx };
  const one = (/** @type {Node} */ s, /** @type {Node|null} */ rule) => {
    const ts = child(s, 'text-style');
    if (!ts || !ts.a.fieldName) return;
    try {
      const src = ts.a.isExpression === '1' ? ts.a.fieldName : '"' + ts.a.fieldName.replace(/"/g, '""') + '"';
      const rd = child(s, 'rendering')?.a || {};
      const sc = rd.scaleVisibility === '1';
      const flt = rule?.a.filter;
      if (/^\s*else\s*$/i.test(flt || '')) { approx = true; return; }
      rules.push({ text: compile(src, { fields }), test: flt ? compile(flt, { fields }) : null, dd: overrides(child(s, 'dd_properties'), fields, () => { approx = true; }), o: ts.a, buf: child(ts, 'text-buffer')?.a || {}, place: child(s, 'placement')?.a || {}, min: sc ? +rd.scaleMin : +(rule?.a.scalemindenom || 0), max: sc ? +rd.scaleMax : +(rule?.a.scalemaxdenom || 0) });
    } catch { approx = true; }
  };
  /** @type {Label[]} */
  const rules = [];
  if (lab.a.type === 'simple') { const s = child(lab, 'settings'); if (s) one(s, null); } else for (const r of all(lab, 'rule')) { const s = child(r, 'settings'); if (s && r.a.active !== '0') one(s, r); }
  return { rules, approx };
}

module.exports = { renderer, labels, paint, px, css, icon, text };
