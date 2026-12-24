// @ts-check
// Một project mở ở chế độ nhẹ. Chỉ đọc: không có lệnh nào ghi vào project hay dữ liệu.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { t, language } = require('../l10n');
const { parseXml, child, text, all } = require('./xml');
const crs = require('./crs');
const G = require('./geom');
const S = require('./source');
const { dxf } = require('./dxf');
const { compile, truth } = require('./expr');
const R = require('./raster');
const style = require('./style');

/** @typedef {import('./geom').Box} Box */
/**
 * @typedef {object} Layer
 * @property {string} id
 * @property {import('./xml').Node} xml
 * @property {string} type
 * @property {string} name
 * @property {string} provider
 * @property {string} uri
 * @property {import('./crs').Crs} crs
 * @property {string} [error]
 * @property {string[]} notes
 * @property {import('./source').Source} [src]
 * @property {any} [raster]
 * @property {import('./raster').Tiles} [tiles]
 * @property {import('./style').Renderer} [renderer]
 * @property {ReturnType<typeof import('./style').labels>} [labels]
 * @property {Set<number>} sel
 * @property {number} opacity
 * @property {[number, number]|null} scale
 * @property {number} geom
 */

const nextTick = () => new Promise((r) => setImmediate(r));
const GEOM = ['none', 'point', 'line', 'polygon'];

/** Đọc một mục trong file zip mà không cần thư viện. */
class Zip {
  constructor(/** @type {string} */ file) {
    this.b = fs.readFileSync(file);
    /** @type {Map<string, { m: number, c: number, o: number }>} */
    this.items = new Map();
    let e = this.b.length - 22;
    while (e >= 0 && this.b.readUInt32LE(e) !== 0x06054b50) e--;
    if (e < 0) throw new Error(t('the file is damaged or has the wrong format'));
    let p = this.b.readUInt32LE(e + 16);
    for (let n = this.b.readUInt16LE(e + 10); n > 0; n--) {
      const l = this.b.readUInt16LE(p + 28);
      this.items.set(this.b.toString('utf8', p + 46, p + 46 + l), { m: this.b.readUInt16LE(p + 10), c: this.b.readUInt32LE(p + 20), o: this.b.readUInt32LE(p + 42) });
      p += 46 + l + this.b.readUInt16LE(p + 30) + this.b.readUInt16LE(p + 32);
    }
  }
  read(/** @type {string} */ name) {
    const i = this.items.get(name);
    if (!i) return null;
    const s = i.o + 30 + this.b.readUInt16LE(i.o + 26) + this.b.readUInt16LE(i.o + 28), d = this.b.subarray(s, s + i.c);
    return i.m === 8 ? zlib.inflateRawSync(d) : Buffer.from(d);
  }
}

const fmt = (/** @type {number} */ v, /** @type {number} */ d) => v.toLocaleString(language() === 'vi' ? 'de-DE' : 'en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const len = (/** @type {number} */ m) => (m >= 10000 ? `${fmt(m / 1000, 3)} km` : `${fmt(m, 2)} m`);
const area = (/** @type {number} */ a) => `${fmt(a, 1)} m²` + (a >= 1e6 ? ` (${fmt(a / 1e6, 3)} km²)` : a >= 1000 ? ` (${fmt(a / 1e4, 4)} ha)` : '');

/** Thuộc tính project: QGIS 3 ghi <Measure><Ellipsoid>, QGIS 4 ghi <properties name="Measure"><properties name="Ellipsoid">. */
function property(/** @type {import('./xml').Node} */ q, /** @type {string} */ scope, /** @type {string} */ key) {
  const pick = (/** @type {import('./xml').Node|undefined} */ n, /** @type {string} */ k) => n?.c.find((x) => x.n === k || x.a.name === k);
  return pick(pick(child(q, 'properties'), scope), key)?.t.trim() || '';
}

class Session {
  /** @param {(ev: string, data: any, bin?: Uint8Array) => void} emit */
  constructor(emit) {
    this.emit = emit;
    /** @type {Map<string, Layer>} */
    this.layers = new Map();
    this.closed = false;
    this.seq = 0;
    /** @type {Map<number, { layer: string, ids: Float64Array }>} */
    this.tables = new Map();
    this.nextTable = 1;
    this.tmp = '';
    this.scale = 0;
  }

  async open(/** @type {{ path: string, backup?: string, data?: boolean }} */ { path: file, backup, data }) {
    if (backup) throw new Error(t('This project has unsaved changes that only QGIS can restore. They are kept until you open it with QGIS.'));
    this.path = file;
    if (data) return this.openData(file);
    if (!fs.statSync(file).size) throw new Error(t('This project is empty. Creating projects needs QGIS.'));
    let xml;
    if (/\.qgz$/i.test(file)) {
      this.zip = new Zip(file);
      const n = [...this.zip.items.keys()].find((k) => /\.qgs$/i.test(k));
      if (!n) throw new Error(t('the file is damaged or has the wrong format'));
      xml = /** @type {Buffer} */ (this.zip.read(n)).toString('utf8');
    } else xml = fs.readFileSync(file, 'utf8');
    const q = child(parseXml(xml), 'qgis');
    if (!q) throw new Error(t('the file is damaged or has the wrong format'));
    this.q = q;
    this.crs = crs.fromXml(child(q, 'projectCrs'));
    const el = property(q, 'Measure', 'Ellipsoid') || 'NONE';
    this.measure = crs.measurer(this.crs, el !== 'NONE');
    this.ellipsoidal = el !== 'NONE';
    const c = ['Red', 'Green', 'Blue'].map((k) => parseInt(property(q, 'Gui', `CanvasColor${k}Part`) || '255', 10));
    this.background = '#' + c.map((x) => x.toString(16).padStart(2, '0')).join('');
    const nodes = (child(q, 'projectlayers')?.c || []).filter((x) => x.n === 'maplayer');
    let i = 0;
    for (const n of nodes) {
      this.emit('progress', { text: t('Loading layer {0}/{1}', ++i, nodes.length) });
      await nextTick();
      if (this.closed) return null;
      const l = await this.load(n);
      this.layers.set(l.id, l);
    }
    this.root = this.group(child(q, 'layer-tree-group'));
    this.order = all(child(q, 'layer-tree-group/custom-order'), 'item').map((x) => x.t.trim());
    if (child(q, 'layer-tree-group/custom-order')?.a.enabled !== '1') this.order = [];
    return this.op_state();
  }

  /** Mở thẳng một file dữ liệu với kiểu hiển thị mặc định. */
  async openData(/** @type {string} */ file) {
    const esc = (/** @type {string} */ s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const base = path.basename(file).replace(/\.[^.]+$/, ''), ext = path.extname(file).toLowerCase();
    const raster = /^\.(tiff?|vrt|png|jpe?g)$/.test(ext);
    /** @type {[string, string][]} */
    let parts = [[base, file]];
    if (ext === '.gpkg') parts = S.gpkgLayers(file).slice(0, 30).map((n) => [n, `${file}|layername=${n}`]);
    else if (ext === '.dxf') parts = [['Text / Point', 'Point'], ['Line', 'LineString'], ['Polygon', 'Polygon']].map(([n, g]) => [`${base} – ${n}`, `${file}|geometrytype=${g}|subset=SELECT *, OGR_STYLE AS style FROM entities`]);
    const palette = ['225,89,137', '145,82,45', '66,133,190', '113,170,80', '183,72,75', '141,90,153'];
    const opt = (/** @type {Record<string, any>} */ o) => `<Option type="Map">${Object.entries(o).map(([k, v]) => `<Option name="${k}" value="${v}"/>`).join('')}</Option>`;
    const cad = "coalesce(regexp_substr(&quot;style&quot;, 'c:(#[0-9A-Fa-f]{6})'), '#000000')";
    const dd = (/** @type {string} */ k) => (ext === '.dxf' ? `<data_defined_properties><Option type="Map"><Option name="properties" type="Map"><Option name="${k}" type="Map"><Option name="active" value="true"/><Option name="expression" value="${cad}"/><Option name="type" value="3"/></Option></Option></Option></data_defined_properties>` : '');
    /** @type {any[]} */
    const tree = [];
    this.crs = { valid: false, id: '', name: '', geographic: false, proj: '' };
    for (const [i, [name, uri]] of parts.entries()) {
      const c = palette[i % palette.length] + ',255';
      const make = (/** @type {number} */ g) => /** @type {import('./xml').Node} */ (child(parseXml(`<maplayer type="${raster ? 'raster' : 'vector'}" geometry="${['', 'Point', 'Line', 'Polygon'][g] || ''}"><id>l${i}</id><datasource>${esc(uri)}</datasource><layername>${esc(name)}</layername><provider encoding="UTF-8">${raster ? 'gdal' : 'ogr'}</provider><renderer-v2 type="singleSymbol"><symbols><symbol name="0" alpha="1" type="${['', 'marker', 'line', 'fill'][g] || ''}">${['', `<layer class="SimpleMarker">${opt({ color: c, outline_color: '35,35,35,255', size: 2 })}${dd('fillColor')}</layer>`, `<layer class="SimpleLine">${opt({ line_color: c, line_width: 0.3 })}${dd('outlineColor')}</layer>`, `<layer class="SimpleFill">${opt({ color: c, outline_color: '35,35,35,255', outline_width: 0.26 })}${dd('fillColor')}</layer>`][g] || ''}</symbol></symbols></renderer-v2></maplayer>`), 'maplayer'));
      let l = await this.load(make(0));
      if (!l.error && l.src) {
        // Loại hình học lấy từ đối tượng đầu tiên có hình.
        let g = 0;
        for (const f of l.src.scan({ geom: true })) if (f.g) { g = f.g.t; break; }
        if (ext === '.dxf' && !l.src.count) continue;
        const src = l.src;
        if (ext !== '.dxf') src.close();
        if (g) l = await this.load(make(g)); else if (ext !== '.dxf') l = await this.load(make(0));
        const s = /** @type {any} */ (l.src);
        l.crs = s?.wkt && s.crs ? crs.fromWkt(s.wkt, s.crs) : s?.crs === 'EPSG:4326' ? crs.WGS84 : s?.crs ? crs.fromWkt(s.crs) : l.crs;
      }
      if (l.error && parts.length === 1) throw new Error(l.error);
      this.layers.set(l.id, l);
      if (!this.crs.valid && l.crs.valid) this.crs = l.crs;
      tree.push({ kind: 'layer', id: l.id, name: l.name, visible: true, expanded: false });
    }
    if (!tree.length) throw new Error(t('This layer has no data'));
    this.root = tree;
    this.order = [];
    this.background = '#ffffff';
    this.ellipsoidal = true;
    this.measure = crs.measurer(this.crs, true);
    return this.op_state();
  }

  /** @returns {any[]} */
  group(/** @type {import('./xml').Node|undefined} */ n) {
    return (n?.c || []).filter((x) => x.n === 'layer-tree-group' || x.n === 'layer-tree-layer').map((x) => (x.n === 'layer-tree-layer'
      ? { kind: 'layer', id: x.a.id, name: x.a.name, visible: x.a.checked !== 'Qt::Unchecked', expanded: x.a.expanded === '1' }
      : { kind: 'group', name: x.a.name, visible: x.a.checked !== 'Qt::Unchecked', expanded: x.a.expanded === '1', children: this.group(x) }));
  }

  resolve(/** @type {string} */ p) {
    const m = p.match(/^attachment:(?:\/\/\/)?(.*)$/);
    if (m) {
      const d = this.zip?.read(m[1]);
      if (!d) throw new Error(t('File not found'));
      this.tmp ||= fs.mkdtempSync(path.join(os.tmpdir(), 'vsqgis-light-'));
      const f = path.join(this.tmp, path.basename(m[1]));
      fs.writeFileSync(f, d);
      return f;
    }
    return /^([a-z]:[\\/]|[\\/])/i.test(p) ? p : path.resolve(path.dirname(this.path || ''), p);
  }

  /** @returns {Promise<Layer>} */
  async load(/** @type {import('./xml').Node} */ n) {
    const sc = n.a.hasScaleBasedVisibilityFlag === '1' ? /** @type {[number, number]} */ ([+(n.a.minScale || 0), +(n.a.maxScale || 0)]) : null;
    /** @type {Layer} */
    const l = { id: text(n, 'id'), xml: n, type: n.a.type, name: text(n, 'layername'), provider: text(n, 'provider'), uri: text(n, 'datasource'), crs: crs.fromXml(child(n, 'srs')), notes: [], sel: new Set(), opacity: Number(text(n, 'layerOpacity') || child(n, 'pipe/rasterrenderer')?.a.opacity || 1), scale: sc, geom: Math.max(0, ['', 'Point', 'Line', 'Polygon'].indexOf(n.a.geometry || '')) };
    try {
      if (l.type === 'vector') this.vector(l);
      else if (l.type === 'raster' && l.provider === 'wms' && /(^|&)type=xyz(&|$)/.test(l.uri)) { l.tiles = new R.Tiles(l.uri); l.crs = crs.MERC; } else if (l.type === 'raster' && l.provider === 'gdal') {
        l.raster = await R.openRaster(this.resolve(l.uri.replace(/^\/vsi\w+\/0_\d+,/, (m) => (m.startsWith('/vsisubfile/') ? '' : m))));
        l.paint = R.painter(child(n, 'pipe'), l.raster.bandCount);
        if (l.paint.approx) l.notes.push(t('Shown approximately; open it with QGIS for the exact style'));
      } else throw new Error(t('This layer type needs QGIS'));
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      l.error = /ENOENT|File not found/.test(m) ? t('File not found') + ': ' + l.uri.split('|')[0] : m;
    }
    return l;
  }

  vector(/** @type {Layer} */ l) {
    if (l.provider !== 'ogr') throw new Error(t('This layer type needs QGIS'));
    // "file|layername=x|geometrytype=Point|subset=…": subset luôn đứng cuối và có thể chứa dấu |.
    const cut = l.uri.search(/\|subset=/i);
    const subset = cut >= 0 ? l.uri.slice(cut + 8) : '';
    const [file, ...opt] = (cut >= 0 ? l.uri.slice(0, cut) : l.uri).split('|');
    const o = Object.fromEntries(opt.map((x) => { const i = x.indexOf('='); return [x.slice(0, i).toLowerCase(), x.slice(i + 1)]; }));
    const f = this.resolve(file), ext = path.extname(f).toLowerCase();
    if (!fs.existsSync(f)) throw new Error('File not found');
    const gt = o.geometrytype ? { point: 1, point25d: 1, multipoint: 1, linestring: 2, linestring25d: 2, multilinestring: 2, polygon: 3, polygon25d: 3, multipolygon: 3 }[o.geometrytype.toLowerCase().replace(/z?m?$/, '')] ?? null : null;
    if (ext === '.gpkg') l.src = S.gpkg(f, o.layername, subset);
    else if (ext === '.shp') l.src = S.filtered(S.shapefile(f, child(l.xml, 'provider')?.a.encoding || ''), subset, null);
    else if (ext === '.geojson' || ext === '.json') l.src = S.filtered(S.geojson(f), subset, gt);
    else if (ext === '.dxf') {
      const key = f + '|' + (subset.match(/OGR_STYLE\s+AS\s+"?(\w+)"?/i)?.[1] || '');
      // Nhiều lớp thường trỏ vào cùng một DXF: chỉ đọc một lần.
      this.dxf ||= new Map();
      let d = this.dxf.get(key);
      if (!d) { d = dxf(f, key.slice(f.length + 1) || undefined); this.dxf.set(key, d); }
      l.src = S.filtered(d, subset, gt);
      if (d.skipped) l.notes.push(t('{0} DXF entities of unsupported types are not shown', d.skipped));
    } else throw new Error(t('Format {0} is not supported in light mode', ext || '?'));
    if (!l.geom && gt) l.geom = gt;
    const names = l.src.fields.map((x) => x.name);
    if (l.geom) { l.renderer = style.renderer(child(l.xml, 'renderer-v2'), names); l.labels = style.labels(l.xml, names); }
    if (l.renderer?.approx || l.labels?.approx) l.notes.push(t('Shown approximately; open it with QGIS for the exact style'));
  }

  close() {
    this.closed = true;
    for (const l of this.layers.values()) { try { l.src?.close(); } catch { /* đã đóng cùng nguồn */ } l.raster?.close?.(); l.raster?.ovr?.close(); }
    this.layers.clear();
    // Thư mục tạm do chính phiên này tạo để giải nén file đính kèm.
    if (this.tmp) fs.rm(this.tmp, { recursive: true, force: true }, () => {});
  }

  // ---------------------------------------------------------------- trạng thái
  info(/** @type {import('./crs').Crs} */ c) { return { valid: c.valid, id: c.id, name: c.name, geographic: c.geographic }; }
  op_state() {
    return { mode: 'light', path: this.path, title: text(this.q, 'title'), crs: this.info(this.crs), extent: this.savedExtent(), full: this.op_extent({}), tree: this.tree(), layouts: [], background: this.background, lastSaved: this.q?.a.version || '', lost: [] };
  }
  savedExtent() {
    const m = (this.q?.c || []).find((x) => x.n === 'mapcanvas' && ['theMapCanvas', undefined, ''].includes(x.a.name));
    const e = ['xmin', 'ymin', 'xmax', 'ymax'].map((k) => Number(text(m, 'extent/' + k) || NaN));
    return e.every(Number.isFinite) && e[2] > e[0] ? e : null;
  }
  tree(list = this.root || [], p = '') {
    /** @type {any[]} */
    const out = [];
    list.forEach((n, i) => {
      const at = p ? `${p}/${i}` : String(i);
      if (n.kind === 'group') { out.push({ kind: 'group', id: 'G:' + at, name: n.name, visible: n.visible, expanded: n.expanded, children: this.tree(n.children, at) }); return; }
      const l = this.layers.get(n.id);
      if (!l) { out.push({ ...n, type: 'other', valid: false }); return; }
      out.push({ ...n, type: l.type === 'vector' || l.type === 'raster' ? l.type : 'other', valid: !l.error, error: l.error, notes: l.notes, geom: GEOM[l.geom], provider: l.provider, editing: false, modified: false, canEdit: false, selected: l.sel.size, noCrs: false, filter: '',
        legend: l.renderer?.items.slice(0, 200).map((x) => ({ label: x.label, key: x.key, icon: style.icon(x.sym, l.geom), checkable: x.checkable, on: x.on, level: x.level })) || [] });
    });
    return out;
  }
  refresh() { this.emit('tree', { tree: this.tree(), crs: this.info(this.crs), layouts: [] }); }
  node(/** @type {string} */ id) {
    if (id.startsWith('G:')) { let l = this.root || [], n = null; for (const i of id.slice(2).split('/')) { n = l[+i]; l = n?.children || []; } return n; }
    const find = (/** @type {any[]} */ l) => { /** @type {any} */ let r = null; for (const n of l) { r = n.kind === 'group' ? find(n.children) : n.id === id ? n : null; if (r) break; } return r; };
    return find(this.root || []);
  }
  // Bật tắt lớp chỉ ảnh hưởng phiên xem này, không ghi vào project.
  op_setVisible(/** @type {any} */ { node, on }) { const n = this.node(node); if (n) n.visible = !!on; this.refresh(); }
  op_setExpanded(/** @type {any} */ { node, on }) { const n = this.node(node); if (n) n.expanded = !!on; }
  op_legendCheck(/** @type {any} */ { layer, key, on }) { const x = this.layer(layer).renderer?.items.find((i) => i.key === key); if (x) x.on = !!on; this.refresh(); }

  layer(/** @type {string} */ id, vector = false) {
    const l = this.layers.get(id);
    if (!l) throw new Error(t('Select a layer in the Layers panel'));
    if (vector && !l.src) throw new Error(l.error || t('This action only works on vector layers'));
    return l;
  }
  /** Lớp đang hiện, từ trên xuống dưới. @returns {Layer[]} */
  visible() {
    /** @type {Layer[]} */
    const out = [];
    const walk = (/** @type {any[]} */ l) => l.forEach((n) => { if (!n.visible) return; if (n.kind === 'group') walk(n.children); else { const x = this.layers.get(n.id); if (x && !x.error) out.push(x); } });
    walk(this.root || []);
    if (this.order?.length) { const at = new Map(this.order.map((x, i) => [x, i])); out.sort((a, b) => (at.get(a.id) ?? 1e9) - (at.get(b.id) ?? 1e9)); }
    return out;
  }
  inScale(/** @type {Layer} */ l) { return !l.scale || !this.scale || ((!l.scale[0] || this.scale <= l.scale[0] * 1.000001) && (!l.scale[1] || this.scale >= l.scale[1] * 0.999999)); }

  op_extent(/** @type {{ layer?: string, selection?: boolean }} */ { layer, selection } = {}) {
    /** @type {Box|null} */
    let e = null;
    const add = (/** @type {Box|null} */ b, /** @type {Layer} */ l) => { const x = b && crs.box(b, crs.transform(l.crs, this.crs)); if (x && x.every(Number.isFinite)) e = e ? [Math.min(e[0], x[0]), Math.min(e[1], x[1]), Math.max(e[2], x[2]), Math.max(e[3], x[3])] : x; };
    if (selection) { for (const l of layer ? [this.layer(layer, true)] : this.layers.values()) for (const f of l.sel) { const g = l.src?.get(f)?.g; if (g) add(G.bbox(g), l); } return e; }
    const seen = this.visible().filter((l) => !l.tiles), use = layer ? [this.layer(layer)] : seen.length ? seen : [...this.layers.values()];
    for (const l of use) { if (l.tiles && (layer || use.length === 1)) add([-20037508, -20037508, 20037508, 20037508], l); else add(l.src?.extent || l.raster?.extent || null, l); }
    return e;
  }

  // ---------------------------------------------------------------- vẽ
  op_render(/** @type {any} */ { extent, w, h, dpr, seq, margin = 0.12 }) {
    this.seq = seq;
    const dx = (extent[2] - extent[0]) * margin, dy = (extent[3] - extent[1]) * margin, k = 1 + 2 * margin;
    const W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
    const res = (extent[2] - extent[0] + 2 * dx) / W, cy = (extent[1] + extent[3]) / 2;
    const x0 = extent[0] - dx, y1 = cy + res * H / 2;
    /** @type {Box} */
    const box = [x0, y1 - res * H, x0 + res * W, y1];
    const dpi = 96 * dpr;
    const mpu = this.crs?.geographic ? 111319.49 * Math.cos(Math.max(-89, Math.min(89, cy)) * Math.PI / 180) : 1;
    this.scale = res * mpu * dpi / 0.0254;
    this.draw({ W, H, res, box, x0, y1, dpi, mpu, seq, scale: this.scale, dpr }).catch((e) => { if (this.seq === seq) this.emit('geo', { seq, done: true, error: e.message }); });
  }

  async draw(/** @type {any} */ v) {
    const t0 = Date.now();
    let last = Date.now();
    const alive = async () => { if (Date.now() - last > 12) { await nextTick(); last = Date.now(); } return !this.closed && this.seq === v.seq; };
    this.emit('geo', { seq: v.seq, first: true, w: v.W, h: v.H, extent: v.box, scale: v.scale, background: this.background });
    /** @type {any[]} */
    const texts = [];
    const placed = new Boxes();
    /** @type {string[]} */
    const zoomIn = [];
    const list = this.visible().filter((l) => this.inScale(l)).reverse();
    for (const l of list) {
      if (l.src && l.renderer) { if (!await this.drawVector(l, v, alive)) return; } else if (l.raster) {
        if (!await this.drawRaster(l, v, alive)) return;
        if (l.tooFine) zoomIn.push(l.name);
      } else if (l.tiles && !await this.drawTiles(l, v, alive)) return;
    }
    // Nhãn của lớp trên được ưu tiên chỗ.
    for (const l of [...list].reverse()) if (l.labels?.rules.length && !await this.drawLabels(l, v, alive, texts, placed)) return;
    this.emit('geo', { seq: v.seq, done: true, texts, zoomIn, ms: Date.now() - t0 });
  }

  /** @param {Layer} l @param {any} v @param {() => Promise<boolean>} alive */
  async drawVector(l, v, alive) {
    const src = /** @type {import('./source').Source} */ (l.src), ren = /** @type {import('./style').Renderer} */ (l.renderer);
    const tf = crs.transform(l.crs, this.crs), back = tf && crs.transform(this.crs, l.crs);
    const box = back ? crs.box(v.box, back) : v.box;
    if (!box) return true;
    const pad = 20 * (box[2] - box[0]) / v.W;
    /** @type {Box} */
    const q = [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
    if (src.extent && !G.overlaps(src.extent, q)) return true;
    const fwd = tf && crs.gridded(tf, q, v.res * 0.25);
    const view = { dpi: v.dpi, res: v.res, metersPerUnit: v.mpu };
    const names = new Map(src.fields.map((f, i) => [f.name, i]));
    /** @type {any[]} */
    let styles = [];
    /** @type {Map<string, number>} */
    let index = new Map();
    let ops = new Grow(Int32Array), xy = new Grow(Float32Array);
    const flush = () => {
      if (!ops.n) return;
      const bin = new Uint8Array(4 + ops.n * 4 + xy.n * 4);
      new DataView(bin.buffer).setUint32(0, ops.n, true);
      bin.set(new Uint8Array(ops.a.buffer, 0, ops.n * 4), 4);
      bin.set(new Uint8Array(xy.a.buffer, 0, xy.n * 4), 4 + ops.n * 4);
      this.emit('geo', { seq: v.seq, styles }, bin);
      styles = []; index = new Map(); ops = new Grow(Int32Array); xy = new Grow(Float32Array);
    };
    const idx = (/** @type {any} */ s) => { const k = JSON.stringify(s); let i = index.get(k); if (i === undefined) { i = styles.length; styles.push(s); index.set(k, i); } return i; };
    const used = ren.items.some((x) => x.sym && x.sym.prims.some((p) => Object.keys(p.dd).length)) || ren.type !== 'singleSymbol';
    /** Kiểu tĩnh tính một lần. @type {Map<import('./style').Item, any[]>} */
    const fixed = new Map();
    // Hình nhỏ hơn một điểm ảnh: mỗi điểm chỉ vẽ một lần, nên lớp hàng trăm nghìn thửa vẫn nhanh.
    const dots = new Uint8Array(v.W * v.H);
    /** @type {Box} */
    const clip = [-60, -60, v.W + 60, v.H + 60];
    let n = 0, err = '';
    /** @type {import('./source').Feature} */
    let cur;
    /** @type {import('./expr').Ctx} */
    const ctx = { get: (f) => cur.a[/** @type {number} */ (names.get(f))], vars: { map_scale: v.scale }, get fid() { return cur.fid; }, area: () => this.areaOf(l, cur.g), length: () => this.lengthOf(l, cur.g), xy: () => (cur.g ? [cur.g.r[0][0], cur.g.r[0][1]] : []) };
    for (const f of src.scan({ bbox: q, geom: true, attrs: used })) {
      if ((++n & 255) === 0 && !await alive()) return false;
      if (!f.g) continue;
      cur = f;
      let items;
      try { items = ren.pick(ctx, v.scale); } catch (e) { err ||= e instanceof Error ? e.message : ''; continue; }
      if (!items.length) continue;
      const sel = l.sel.has(f.fid);
      /** @type {number[][]} */
      const rings = [];
      let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity, raw = 0;
      for (const r of f.g.r) {
        /** @type {number[]} */
        const o = [];
        let lx = NaN, ly = NaN;
        for (let i = 0; i < r.length; i += 2) {
          let x = r[i], y = r[i + 1];
          if (fwd) { const p = fwd(x, y); x = p[0]; y = p[1]; if (x !== x) continue; }
          x = (x - v.x0) / v.res; y = (v.y1 - y) / v.res;
          if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y;
          raw++;
          // Bỏ đỉnh cách đỉnh trước dưới nửa điểm ảnh, luôn giữ đỉnh cuối.
          if (f.g.t > 1 && Math.abs(x - lx) < 0.5 && Math.abs(y - ly) < 0.5 && i < r.length - 2) continue;
          o.push(x, y); lx = x; ly = y;
        }
        if (o.length) rings.push(o);
      }
      if (!raw || c < clip[0] || a > clip[2] || d < clip[1] || b > clip[3]) continue;
      const tiny = f.g.t > 1 && c - a < 1.2 && d - b < 1.2;
      if (tiny) { const p = (b | 0) * v.W + (a | 0); if (a >= 0 && b >= 0 && a < v.W && b < v.H) { if (dots[p] && !sel) continue; dots[p] = 1; } }
      const big = a < clip[0] || b < clip[1] || c > clip[2] || d > clip[3];
      for (const it of items) {
        if (!it.on || !it.sym) continue;
        const alpha = it.sym.alpha * l.opacity;
        let ps = sel ? undefined : fixed.get(it);
        if (!ps) {
          ps = it.sym.prims.map((p) => (Object.keys(p.dd).length && !sel ? p : { k: p.kind, s: style.paint(p, ctx, view, alpha, sel) }));
          if (!sel) fixed.set(it, ps);
        }
        for (const p of ps) {
          const kind = p.k || p.kind, s = p.k ? p.s : style.paint(p, ctx, view, alpha, false);
          if (!s) continue;
          const si = idx(s);
          if (tiny) { ops.push(si, 4, 1, 1); xy.push(a, b); continue; }
          if (kind === 'point') { for (const r of rings) { ops.push(si, 1, 1, r.length / 2); xy.all(r); } continue; }
          const poly = kind === 'fill' && f.g.t === 3;
          const parts = !big ? rings : poly ? rings.map((r) => G.clipRing(r, clip)).filter((r) => r.length > 4) : rings.flatMap((r) => G.clipLine(r, clip));
          if (!parts.length) continue;
          ops.push(si, poly ? 3 : 2, parts.length);
          for (const r of parts) { ops.push(r.length / 2); xy.all(r); }
        }
      }
      if (xy.n > 200000) { flush(); if (!await alive()) return false; }
    }
    flush();
    if (err && !l.notes.includes(err)) { l.notes.push(err); this.refresh(); }
    return true;
  }

  /** @param {any} l @param {any} v @param {() => Promise<boolean>} alive */
  async drawRaster(l, v, alive) {
    const r = l.raster, tf = crs.transform(this.crs, l.crs);
    const box = crs.box(v.box, tf);
    l.tooFine = false;
    if (!box || !G.overlaps(box, r.extent)) return true;
    if (r.image) {
      const fwd = crs.transform(l.crs, this.crs), g = r.gt;
      const quad = [[0, 0], [r.w, 0], [0, r.h]].flatMap(([x, y]) => { let p = [g[0] + g[1] * x + g[2] * y, g[3] + g[4] * x + g[5] * y]; if (fwd) p = fwd(p[0], p[1]); return [(p[0] - v.x0) / v.res, (v.y1 - p[1]) / v.res]; });
      const b = await fs.promises.readFile(r.image);
      if (!await alive()) return false;
      this.emit('geo', { seq: v.seq, img: { mime: r.kind === 'PNG' ? 'image/png' : 'image/jpeg', w: r.w, h: r.h, quad, alpha: l.opacity } }, new Uint8Array(b));
      return true;
    }
    const f = tf && crs.gridded(tf, v.box, 1e-9 + Math.abs(r.gt[1]) * 0.5);
    const need = (box[2] - box[0]) / v.W;
    const src = r.ovr && need > Math.abs(r.gt[1]) * 1.9 ? r.ovr : r;
    // Ảnh nằm trong vùng nhỏ của khung nhìn thì chỉ tính vùng đó.
    const out = await src.draw({ W: v.W, H: v.H, box, need, bands: l.paint.bands, paint: l.paint.paint, alive, inv: (/** @type {number} */ x, /** @type {number} */ y) => { const X = v.x0 + x * v.res, Y = v.y1 - y * v.res; return f ? f(X, Y) : [X, Y]; } });
    if (!out || !await alive()) return false;
    l.tooFine = out.tooFine;
    const note = t('{0} image files could not be read', out.missing);
    if (out.missing && !l.notes.includes(note)) { l.notes.push(note); this.refresh(); }
    this.emit('geo', { seq: v.seq, img: { rgba: true, w: v.W, h: v.H, quad: [0, 0, v.W, 0, 0, v.H], alpha: l.opacity } }, new Uint8Array(out.data.buffer));
    return true;
  }

  /** @param {any} l @param {any} v @param {() => Promise<boolean>} alive */
  async drawTiles(l, v, alive) {
    const box = crs.box(v.box, crs.transform(this.crs, crs.MERC)), fwd = crs.transform(crs.MERC, this.crs);
    if (!box) return true;
    const M = 20037508.342789244, need = (box[2] - box[0]) / v.W * v.dpr;
    const z = Math.max(l.tiles.zmin, Math.min(l.tiles.zmax, Math.round(Math.log2(2 * M / 256 / need)))), n = 2 ** z, s = 2 * M / n;
    const x0 = Math.max(0, Math.floor((box[0] + M) / s)), x1 = Math.min(n - 1, Math.floor((box[2] + M) / s)), y0 = Math.max(0, Math.floor((M - box[3]) / s)), y1 = Math.min(n - 1, Math.floor((M - box[1]) / s));
    const jobs = [];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) jobs.push([x, y]);
    if (jobs.length > 300) return true;
    let ok = true;
    const work = async () => {
      for (let j = jobs.pop(); j && ok; j = jobs.pop()) {
        const [x, y] = j, b = await l.tiles.get(z, x, y);
        if (!await alive()) { ok = false; return; }
        if (!b) continue;
        const quad = [[x, y], [x + 1, y], [x, y + 1]].flatMap(([i, k]) => { let p = [i * s - M, M - k * s]; if (fwd) p = fwd(p[0], p[1]); return [(p[0] - v.x0) / v.res, (v.y1 - p[1]) / v.res]; });
        this.emit('geo', { seq: v.seq, img: { mime: '', w: 0, h: 0, quad, alpha: l.opacity } }, new Uint8Array(b));
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
    return ok;
  }

  /** @param {any} l @param {any} v @param {() => Promise<boolean>} alive @param {any[]} out @param {Boxes} placed */
  async drawLabels(l, v, alive, out, placed) {
    const rules = l.labels.rules.filter((/** @type {any} */ r) => (!r.min || v.scale <= r.min) && (!r.max || v.scale >= r.max) || (!r.min && !r.max));
    if (!rules.length) return true;
    const tf = crs.transform(l.crs, this.crs), back = tf && crs.transform(this.crs, l.crs);
    const box = back ? crs.box(v.box, back) : v.box;
    if (!box) return true;
    const names = new Map(l.src.fields.map((/** @type {any} */ f, /** @type {number} */ i) => [f.name, i]));
    const view = { dpi: v.dpi, res: v.res, metersPerUnit: v.mpu };
    /** @type {any} */
    let cur;
    const ctx = { get: (/** @type {string} */ f) => cur.a[/** @type {number} */ (names.get(f))], vars: { map_scale: v.scale }, get fid() { return cur.fid; }, area: () => this.areaOf(l, cur.g), length: () => this.lengthOf(l, cur.g), xy: () => [cur.g.r[0][0], cur.g.r[0][1]] };
    let n = 0, err = '';
    for (const f of l.src.scan({ bbox: box, geom: true, attrs: true })) {
      if ((++n & 127) === 0 && !await alive()) return false;
      if (!f.g) continue;
      cur = f;
      for (const r of rules) {
        try {
          if (r.test && truth(r.test(ctx)) !== true) continue;
          const s = r.text(ctx);
          if (s === null || s === undefined || s === '') continue;
          const dd = (/** @type {string} */ k, /** @type {any} */ d) => { if (!r.dd[k]) return d; try { return r.dd[k](ctx) ?? d; } catch { return d; } }; // lỗi một thuộc tính: dùng giá trị mặc định như QGIS
          const size = style.px(dd('Size', r.o.fontSize), dd('FontSizeUnit', r.o.fontSizeUnit), view);
          if (size < 3) continue; // nhỏ hơn 3 px thì không đọc được
          let p = anchor(f.g);
          let rot = Number(dd('LabelRotation', r.place.rotationAngle || 0));
          if (f.g.t === 2 && !r.dd.LabelRotation) rot = p[2];
          if (tf) p = [...tf(p[0], p[1]), p[2]];
          const x = (p[0] - v.x0) / v.res, y = (v.y1 - p[1]) / v.res;
          if (!(x > -50 && y > -50 && x < v.W + 50 && y < v.H + 50)) continue;
          const lines = String(s).split('\n');
          const over = f.g.t !== 1 || r.place.placement === '1';
          const quad = over ? Number(dd('OffsetQuad', f.g.t === 1 ? r.place.quadOffset : 4)) : 2;
          const gap = f.g.t === 1 && !over ? Math.max(3, style.px(r.place.dist || 0, r.place.distUnits, view)) : 0;
          const w = Math.max(...lines.map((z) => z.length)) * size * 0.55, hh = lines.length * size * 1.2;
          const ax = [1, 0.5, 0][quad % 3], ay = [1, 0.5, 0][Math.floor(quad / 3)];
          const bx = [x - ax * w + gap, y - ay * hh - gap, x - ax * w + w + gap, y - ay * hh + hh - gap];
          if (r.place.overlapHandling !== 'AllowOverlapAtNoCost' && r.place.overlapHandling !== 'AllowOverlapIfRequired' && !(Math.abs(rot % 360) > 1 ? placed.add([x - size / 2, y - size / 2, x + size / 2, y + size / 2]) : placed.add(bx))) continue;
          const buf = r.buf.bufferDraw === '1' ? style.px(r.buf.bufferSize, r.buf.bufferSizeUnits, view) : 0;
          out.push({ x: x + gap, y: y - gap, t: lines, ax, ay, r: rot, z: size, f: r.o.fontFamily, b: Number(r.o.fontWeight) >= 600 || r.o.forcedBold === '1', i: r.o.fontItalic === '1', c: style.css(dd('Color', r.o.textColor), Number(r.o.textOpacity ?? 1)), h: buf, hc: buf ? style.css(r.buf.bufferColor, Number(r.buf.bufferOpacity ?? 1)) : null });
        } catch (e) { err ||= e instanceof Error ? e.message : String(e); }
      }
    }
    if (err && !l.notes.includes(err)) { l.notes.push(err); this.refresh(); }
    return true;
  }

  // ---------------------------------------------------------------- đo và tra cứu
  meter(/** @type {Layer} */ l) { const x = /** @type {any} */ (l); return (x.meter ||= crs.measurer(l.crs, !!this.ellipsoidal)); }
  areaOf(/** @type {Layer} */ l, /** @type {import('./geom').Geom|null} */ g) {
    if (!g || g.t !== 3) return 0;
    // Vòng nằm trong số lẻ vòng khác là lỗ.
    const m = this.meter(l);
    return Math.abs(g.r.reduce((s, r, i) => s + Math.abs(m.area(r)) * (g.r.reduce((k, o, j) => (i !== j && G.inRing(o, r[0], r[1]) ? !k : k), false) ? -1 : 1), 0));
  }
  lengthOf(/** @type {Layer} */ l, /** @type {import('./geom').Geom|null} */ g) { return g && g.t > 1 ? g.r.reduce((s, r) => s + this.meter(l).length(r), 0) : 0; }

  paths(/** @type {Layer} */ l, /** @type {import('./geom').Geom|null} */ g, tol = 0) {
    const tf = crs.transform(l.crs, this.crs);
    return (g?.r || []).map((r) => {
      /** @type {number[]} */
      const c = [];
      for (let i = 0; i < r.length; i += 2) { const p = tf ? tf(r[i], r[i + 1]) : [r[i], r[i + 1]]; if (tol && i && i < r.length - 2 && Math.hypot(p[0] - c[c.length - 2], p[1] - c[c.length - 1]) < tol) continue; c.push(p[0], p[1]); }
      return { t: 'pla'[/** @type {any} */ (g).t - 1], c };
    });
  }
  describe(/** @type {Layer} */ l, /** @type {import('./source').Feature} */ f, tol = 0) {
    const g = f.g, d = [];
    if (g?.t === 3) d.push([t('Area'), area(this.areaOf(l, g))], [t('Perimeter'), len(this.lengthOf(l, g))]);
    else if (g?.t === 2) d.push([t('Length'), len(this.lengthOf(l, g))]);
    else if (g) d.push([t('Coordinates'), `${g.r[0][0].toFixed(3)}, ${g.r[0][1].toFixed(3)}`]);
    return { layer: l.id, layerName: l.name, fid: f.fid, editing: false, attrs: l.src?.fields.map((x, i) => ({ i, name: x.name, alias: '', type: x.type, value: f.a[i] ?? null })) || [], paths: this.paths(l, g, tol), derived: d };
  }
  /** Khung quanh điểm bấm, tính trong hệ của lớp. */
  local(/** @type {Layer} */ l, /** @type {number[]} */ rect) { return crs.box(rect, crs.transform(this.crs, l.crs)); }

  async op_identify(/** @type {any} */ { x, y, tol, layer }) {
    const vis = this.visible().filter((l) => this.inScale(l)), only = layer && vis.find((l) => l.id === layer);
    const out = [];
    for (const l of only ? [only] : vis) {
      if (out.length >= 20) break;
      const b = this.local(l, [x - tol, y - tol, x + tol, y + tol]);
      if (!b) continue;
      if (l.src) {
        let n = 0;
        for (const f of l.src.scan({ bbox: b, geom: true, attrs: false })) if (f.g && G.hitsBox(f.g, b)) { out.push(this.describe(l, /** @type {any} */ (l.src.get(f.fid)), tol / 6)); if (++n >= 10) break; }
      } else if (l.raster && !l.raster.image) {
        const v = await l.raster.sample((b[0] + b[2]) / 2, (b[1] + b[3]) / 2).catch(() => null);
        if (v) out.push({ layer: l.id, layerName: l.name, fid: null, editing: false, paths: [], derived: [], attrs: v.map((/** @type {any} */ z, /** @type {number} */ i) => ({ i, name: `${t('Band')} ${i + 1}`, alias: '', type: '', value: z })) });
      }
    }
    return out;
  }
  op_feature(/** @type {any} */ { layer, fid }) { const l = this.layer(layer, true), f = l.src?.get(fid); if (!f) throw new Error(t('The feature no longer exists')); return this.describe(l, f); }
  op_measure(/** @type {any} */ { pts, area: a }) {
    const r = pts.flat(), m = /** @type {any} */ (this.measure);
    if (a) { const ring = [...r, r[0], r[1]]; return { text: pts.length > 2 ? area(Math.abs(m.area(ring))) : '', perimeter: pts.length > 1 ? len(m.length(ring)) : '' }; }
    return { text: pts.length > 1 ? len(m.length(r)) : '', last: pts.length > 1 ? len(m.length(r.slice(-4))) : '' };
  }
  /** Bắt điểm vào đỉnh gần nhất trong 12 px. */
  op_snap(/** @type {any} */ { x, y }) {
    if (!this.scale) return null;
    const tol = 12 * this.scale * 0.0254 / 96 / (this.crs?.geographic ? 111319.49 : 1);
    /** @type {any} */
    let best = null;
    let bd = tol, seen = 0;
    for (const l of this.visible()) {
      const b = l.src && this.inScale(l) ? this.local(l, [x - tol, y - tol, x + tol, y + tol]) : null;
      if (!b || !l.src || l.src.kind === 'ESRI Shapefile' && l.src.count > 200000) continue;
      const tf = crs.transform(l.crs, this.crs);
      for (const f of l.src.scan({ bbox: b, geom: true })) {
        if (++seen > 2000) return best;
        for (const r of f.g?.r || []) for (let i = 0; i < r.length; i += 2) {
          if (r[i] < b[0] || r[i] > b[2] || r[i + 1] < b[1] || r[i + 1] > b[3]) continue;
          const p = tf ? tf(r[i], r[i + 1]) : [r[i], r[i + 1]], d = Math.hypot(p[0] - x, p[1] - y);
          if (d < bd) { bd = d; best = { x: p[0], y: p[1], vertex: true }; }
        }
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- chọn
  select(/** @type {Layer} */ l, /** @type {number[]} */ ids, mode = 'set') {
    if (mode === 'set') l.sel = new Set(ids); else for (const i of ids) mode === 'add' ? l.sel.add(i) : l.sel.delete(i);
    this.changed(l);
    return { count: l.sel.size };
  }
  changed(/** @type {Layer} */ l) { this.emit('changed', { layer: l.id, data: false, selected: l.sel.size, modified: false, canUndo: false, canRedo: false }); }
  op_selectRect(/** @type {any} */ { layer, rect, mode, click }) {
    const l = this.layer(layer, true), b = this.local(l, rect);
    if (!b || !l.src) return { count: l.sel.size };
    const x = (b[0] + b[2]) / 2, y = (b[1] + b[3]) / 2;
    /** @type {number[]} */
    let ids = [];
    let bd = Infinity, ba = Infinity;
    for (const f of l.src.scan({ bbox: b, geom: true })) {
      if (!f.g || !G.hitsBox(f.g, b)) continue;
      if (!click) { ids.push(f.fid); continue; }
      const d = G.distance(f.g, x, y), a = f.g.t === 3 ? this.areaOf(l, f.g) : 0;
      if (d < bd || (d === bd && a < ba)) { bd = d; ba = a; ids = [f.fid]; }
    }
    return this.select(l, ids, click && mode === 'add' && ids.length && l.sel.has(ids[0]) ? 'remove' : mode);
  }
  op_selectFids(/** @type {any} */ { layer, fids, mode }) { return this.select(this.layer(layer, true), fids, mode); }
  async op_selectExpr(/** @type {any} */ { layer, expr, mode }) { const l = this.layer(layer, true); return this.select(l, [...await this.match(l, expr)], mode); }
  op_clearSelection() { for (const l of this.layers.values()) if (l.sel.size) { l.sel.clear(); this.changed(l); } }

  expr(/** @type {Layer} */ l, /** @type {string} */ s) { try { return compile(s, { fields: l.src?.fields.map((f) => f.name) }); } catch (e) { throw new Error(t('Expression error: ') + (e instanceof Error ? e.message : e)); } }
  ctx(/** @type {Layer} */ l, /** @type {() => import('./source').Feature} */ cur) {
    const names = new Map(l.src?.fields.map((f, i) => [f.name, i]));
    return { get: (/** @type {string} */ f) => cur().a[/** @type {number} */ (names.get(f))], vars: {}, get fid() { return cur().fid; }, area: () => this.areaOf(l, cur().g), length: () => this.lengthOf(l, cur().g), xy: () => { const g = cur().g; return g ? [g.r[0][0], g.r[0][1]] : []; } };
  }
  async match(/** @type {Layer} */ l, /** @type {string} */ s) {
    const e = this.expr(l, s);
    /** @type {any} */
    let cur;
    const c = this.ctx(l, () => cur), ids = new Grow(Float64Array);
    let n = 0;
    for (const f of l.src?.scan({ geom: e.geom, attrs: true }) || []) { cur = f; if (truth(e(c)) === true) ids.push(f.fid); if ((++n & 4095) === 0) await nextTick(); }
    return ids.a.slice(0, ids.n);
  }
  op_exprPreview(/** @type {any} */ { layer, expr }) {
    const l = this.layer(layer, true);
    try { const e = this.expr(l, expr); for (const f of l.src?.scan({ geom: true, attrs: true }) || []) return { ok: true, value: e(this.ctx(l, () => f)) }; return { ok: true, value: null }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
  }

  // ---------------------------------------------------------------- bảng
  async op_tableOpen(/** @type {any} */ { layer, filter, sort, desc, selected }) {
    const l = this.layer(layer, true), src = /** @type {import('./source').Source} */ (l.src);
    const col = sort ? src.fields.findIndex((f) => f.name === sort) : -1;
    /** @type {Float64Array} */
    let ids;
    if (src.ids && !filter && !selected) { const g = new Grow(Float64Array); for (const i of src.ids(col, desc)) g.push(i); ids = g.a.slice(0, g.n); } else {
      const keep = filter ? new Set(await this.match(l, filter)) : null;
      /** @type {[number, any][]} */
      const rows = [];
      let n = 0;
      for (const f of src.scan({ attrs: col >= 0 })) { if ((!keep || keep.has(f.fid)) && (!selected || l.sel.has(f.fid))) rows.push([f.fid, col >= 0 ? f.a[col] : 0]); if ((++n & 8191) === 0) await nextTick(); }
      if (col >= 0) rows.sort(([, a], [, b]) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0) * (desc ? -1 : 1)));
      ids = Float64Array.from(rows, (r) => r[0]);
    }
    for (const [k, x] of this.tables) if (x.layer === layer) this.tables.delete(k);
    const tid = this.nextTable++;
    this.tables.set(tid, { layer, ids });
    return { tid, count: ids.length, done: true, total: src.count, editing: false, fields: src.fields.map((f) => ({ ...f, alias: '' })) };
  }
  op_tableRows(/** @type {any} */ { tid, start, n }) {
    const x = this.tables.get(tid), l = x && this.layers.get(x.layer);
    if (!x || !l?.src) return null;
    const rows = [];
    for (const id of x.ids.subarray(start, start + Math.min(n, 500))) rows.push([id, l.sel.has(id), l.src.get(id)?.a || []]);
    return { start, rows };
  }

  op_layerProps(/** @type {any} */ { layer }) {
    const l = this.layer(layer), e = l.src?.extent || l.raster?.extent || null;
    return { id: l.id, name: l.name, source: l.uri.replace(/\|subset=[\s\S]*/i, ''), provider: l.provider, valid: !l.error, error: l.error || '', notes: l.notes, crs: this.info(l.crs), extent: e, kind: l.src ? 'vector' : l.type === 'raster' ? 'raster' : 'other', geom: GEOM[l.geom], light: true,
      count: l.src?.count, storage: l.src?.kind || l.raster?.kind, size: l.raster ? [l.raster.w, l.raster.h] : null, readOnly: true, fields: l.src?.fields || [], style: null };
  }
}

/** Mảng số tự giãn. */
class Grow {
  /** @param {any} T */
  constructor(T) { this.T = T; this.a = new T(1024); this.n = 0; }
  fit(/** @type {number} */ k) { if (this.n + k > this.a.length) { const b = new this.T(Math.max(this.a.length * 2, this.n + k)); b.set(this.a); this.a = b; } }
  push(/** @type {number[]} */ ...v) { this.fit(v.length); for (const x of v) this.a[this.n++] = x; }
  all(/** @type {ArrayLike<number>} */ v) { this.fit(v.length); this.a.set(v, this.n); this.n += v.length; }
}

/** Lưới kiểm tra nhãn chồng nhau. */
class Boxes {
  constructor() { /** @type {Map<number, number[][]>} */ this.m = new Map(); }
  add(/** @type {number[]} */ b) {
    const keys = [];
    for (let i = Math.floor(b[0] / 64); i <= Math.floor(b[2] / 64); i++) for (let j = Math.floor(b[1] / 64); j <= Math.floor(b[3] / 64); j++) keys.push(i * 100003 + j);
    for (const k of keys) for (const o of this.m.get(k) || []) if (o[0] < b[2] && o[2] > b[0] && o[1] < b[3] && o[3] > b[1]) return false;
    for (const k of keys) { const l = this.m.get(k); l ? l.push(b) : this.m.set(k, [b]); }
    return true;
  }
}

/** Điểm đặt nhãn: [x, y, góc]. */
function anchor(/** @type {import('./geom').Geom} */ g) {
  const r = g.r.reduce((a, b) => (b.length > a.length ? b : a));
  if (g.t === 1) return [r[0], r[1], 0];
  if (g.t === 2) {
    let best = 0, at = 2;
    for (let i = 2; i < r.length; i += 2) { const d = Math.hypot(r[i] - r[i - 2], r[i + 1] - r[i - 1]); if (d > best) { best = d; at = i; } }
    if (r.length < 4) return [r[0], r[1], 0];
    let a = -Math.atan2(r[at + 1] - r[at - 1], r[at] - r[at - 2]) * 180 / Math.PI;
    if (a > 90) a -= 180; if (a < -90) a += 180;
    return [(r[at] + r[at - 2]) / 2, (r[at + 1] + r[at - 1]) / 2, a];
  }
  let s = 0, x = 0, y = 0;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) { const k = (r[j] - r[0]) * (r[i + 1] - r[1]) - (r[i] - r[0]) * (r[j + 1] - r[1]); s += k; x += (r[j] + r[i] - 2 * r[0]) * k; y += (r[j + 1] + r[i + 1] - 2 * r[1]) * k; }
  if (!s) return [r[0], r[1], 0];
  const cx = r[0] + x / (3 * s), cy = r[1] + y / (3 * s);
  if (G.inside(g, cx, cy)) return [cx, cy, 0];
  // Tâm nằm ngoài vùng lõm: lấy giữa đoạn dài nhất của đường ngang qua tâm.
  /** @type {number[]} */
  const xs = [];
  for (const q of g.r) for (let i = 0, j = q.length - 2; i < q.length; j = i, i += 2) if ((q[i + 1] > cy) !== (q[j + 1] > cy)) xs.push(q[i] + (cy - q[i + 1]) / (q[j + 1] - q[i + 1]) * (q[j] - q[i]));
  xs.sort((a, b) => a - b);
  let bx = cx, bw = 0;
  for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > bw) { bw = xs[i + 1] - xs[i]; bx = (xs[i] + xs[i + 1]) / 2; }
  return [bx, cy, 0];
}

module.exports = { Session, Zip };
