// @ts-check
// Nguồn vector. Mọi nguồn có chung giao diện: fields, count, extent, scan(), get().
const fs = require('fs');
const { fromWkb, bbox, overlaps } = require('./geom');
const { compile, truth } = require('./expr');

/** @typedef {import('./geom').Geom} Geom */
/** @typedef {import('./geom').Box} Box */
/** @typedef {{ fid: number, g: Geom|null, a: any[] }} Feature */
/** @typedef {{ name: string, type: string, numeric: boolean }} Field */
/** @typedef {{ bbox?: Box|null, geom?: boolean, attrs?: boolean }} Query */
/** @typedef {{ kind: string, fields: Field[], count: number, extent: Box|null, crs?: string, wkt?: string, scan: (q: Query) => Iterable<Feature>, get: (fid: number) => Feature|null, ids?: (sort: number, desc: boolean) => Iterable<number>, close: () => void }} Source */

const MAX_MEMORY_FILE = 400 << 20;
const merge = (/** @type {Box|null} */ a, /** @type {Box} */ b) => /** @type {Box} */ (a ? [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])] : [...b]);
const q = (/** @type {string} */ s) => '"' + s.replace(/"/g, '""') + '"';

// ---------------------------------------------------------------- GeoPackage
/** Tên các lớp trong GeoPackage. */
function gpkgLayers(/** @type {string} */ file) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try { return /** @type {string[]} */ (db.prepare("select table_name n from gpkg_contents where data_type in ('features','attributes') order by 1").all().map((/** @type {any} */ x) => x.n)); } finally { db.close(); }
}

/** @returns {Source} */
function gpkg(/** @type {string} */ file, /** @type {string|undefined} */ layer, /** @type {string} */ subset) {
  const { DatabaseSync } = require('node:sqlite'); // có sẵn trong Node của VS Code, đọc thẳng từ đĩa
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const list = /** @type {any[]} */ (db.prepare("select c.table_name n, g.column_name g, c.srs_id s, c.min_x a, c.min_y b, c.max_x c, c.max_y d from gpkg_contents c left join gpkg_geometry_columns g on g.table_name=c.table_name where c.data_type in ('features','attributes')").all());
    const L = layer ? list.find((x) => x.n === layer) ?? list.find((x) => x.n.toLowerCase() === layer.toLowerCase()) : list[0];
    if (!L) throw new Error(`Layer “${layer ?? ''}” not found`);
    const cols = /** @type {any[]} */ (db.prepare(`pragma table_info(${q(L.n)})`).all());
    const pk = cols.find((c) => c.pk)?.name;
    const id = pk ? q(pk) : 'rowid';
    const use = cols.filter((c) => c.name !== L.g);
    const fields = use.map((c) => ({ name: c.name, type: c.type || 'TEXT', numeric: /INT|REAL|DOUBLE|FLOAT|NUM|DEC/i.test(c.type) }));
    // Bộ lọc là SQL gốc của GeoPackage nên giao thẳng cho SQLite.
    let from = q(L.n), where = '';
    if (/^\s*select\b/i.test(subset)) from = `(${subset})`;
    else if (subset) where = `(${subset})`;
    const rt = `rtree_${L.n}_${L.g}`;
    const hasRtree = !!L.g && !!db.prepare("select 1 from sqlite_master where type='table' and name=?").get(rt);
    const cond = (/** @type {string[]} */ ...c) => { const w = c.filter(Boolean); return w.length ? ' where ' + w.join(' and ') : ''; };
    const srs = /** @type {any} */ (db.prepare('select organization o, organization_coordsys_id i, definition d from gpkg_spatial_ref_sys where srs_id=?').get(L.s));
    const count = Number(/** @type {any} */ (db.prepare(`select count(*) n from ${from}${cond(where)}`).get()).n);
    /** @returns {Feature} */
    const row = (/** @type {any[]} */ r, /** @type {Query} */ o) => {
      let k = 1, g = null;
      if (o.geom && L.g) g = blob(r[k++]);
      return { fid: Number(r[0]), g, a: o.attrs ? r.slice(k).map((v) => (v instanceof Uint8Array ? `(binary, ${v.length} bytes)` : v)) : [] };
    };
    const select = (/** @type {Query} */ o) => `select ${[id, o.geom && L.g && q(L.g), ...(o.attrs ? use.map((c) => q(c.name)) : [])].filter(Boolean).join(',')} from ${from}`;
    const list1 = (/** @type {string} */ sql, /** @type {any[]} */ ...p) => { const s = db.prepare(sql); s.setReturnArrays(true); return /** @type {Iterable<any[]>} */ (/** @type {any} */ (s.iterate(...p))); };
    /** @type {Box|null} */
    let ext = null;
    if (L.g) {
      const e = hasRtree ? /** @type {any} */ (db.prepare(`select min(minx) a,min(miny) b,max(maxx) c,max(maxy) d from ${q(rt)}${subset ? ` where id in (select ${id} from ${from}${cond(where)})` : ''}`).get()) : L;
      if (e.a !== null) ext = [e.a, e.b, e.c, e.d];
    }
    return {
      kind: 'GeoPackage', fields, count, extent: ext, crs: srs && srs.i > 0 ? `${srs.o}:${srs.i}`.toUpperCase() : undefined, wkt: srs?.d,
      *scan(o) {
        const box = o.bbox && L.g ? o.bbox : null;
        const sql = select(o) + cond(where, box && hasRtree ? `${id} in (select id from ${q(rt)} where maxx>=? and minx<=? and maxy>=? and miny<=?)` : '') + (box ? '' : ` order by ${id}`);
        for (const r of list1(sql, ...(box && hasRtree ? [box[0], box[2], box[1], box[3]] : []))) {
          const f = row(r, o);
          if (box && !hasRtree && o.geom && f.g && !overlaps(bbox(f.g), box)) continue;
          yield f;
        }
      },
      get(fid) { for (const r of list1(select({ geom: true, attrs: true }) + cond(`${id}=?`), fid)) return row(r, { geom: true, attrs: true }); return null; },
      *ids(sort, desc) { for (const r of list1(`select ${id} from ${from}${cond(where)} order by ${sort >= 0 ? q(use[sort].name) + (desc ? ' desc' : '') + ',' : ''}${id}`)) yield Number(r[0]); },
      close: () => db.close(),
    };
  } catch (e) { db.close(); throw e; }
}
function blob(/** @type {Uint8Array|null} */ b) {
  if (!b || b.length < 8 || b[0] !== 0x47 || b[1] !== 0x50) return null;
  if (b[3] & 0x10) return null;
  return fromWkb(b, 8 + [0, 32, 48, 48, 64][(b[3] >> 1) & 7]);
}

// ---------------------------------------------------------------- Shapefile
/** Đọc file theo cửa sổ 1 MB: không nạp cả file vào RAM. */
class Reader {
  constructor(/** @type {string} */ file) { this.fd = fs.openSync(file, 'r'); this.size = fs.fstatSync(this.fd).size; this.buf = Buffer.alloc(0); this.at = 0; }
  read(/** @type {number} */ pos, /** @type {number} */ n) {
    if (pos < this.at || pos + n > this.at + this.buf.length) {
      const want = Math.min(Math.max(n, 1 << 20), Math.max(0, this.size - pos));
      // Cấp vùng nhớ mới vì hình học trả ra trước đó có thể còn trỏ vào vùng cũ.
      const b = Buffer.allocUnsafe(want);
      const got = want ? fs.readSync(this.fd, b, 0, want, pos) : 0;
      this.buf = b.subarray(0, got);
      this.at = pos;
    }
    return this.buf.subarray(pos - this.at, pos - this.at + n);
  }
  close() { fs.closeSync(this.fd); }
}

const sibling = (/** @type {string} */ file, /** @type {string} */ ext) => [ext, ext.toUpperCase()].map((e) => file.replace(/\.[^.\\/]+$/, '.' + e)).find((f) => fs.existsSync(f));
const encoding = (/** @type {string} */ name) => { const n = name.trim().toLowerCase().replace(/^cp|^ansi\s*/, 'windows-').replace(/^(\d{3,5})$/, (m) => (m === '65001' ? 'utf-8' : m === '88591' ? 'latin1' : 'windows-' + m)).replace(/^system$/, 'utf-8'); try { return new TextDecoder(n); } catch { return new TextDecoder('latin1'); } };

/** @returns {Source} */
function shapefile(/** @type {string} */ file, /** @type {string} */ enc) {
  const shx = sibling(file, 'shx'), dbfPath = sibling(file, 'dbf');
  const shp = new Reader(file);
  const head = shp.read(0, 100);
  if (head.length < 100 || head.readInt32BE(0) !== 9994) throw new Error('Not a valid shapefile');
  const type = head.readInt32LE(32) % 10;
  /** Vị trí từng bản ghi. @type {Float64Array} */
  let pos;
  if (shx) {
    const x = fs.readFileSync(shx);
    pos = new Float64Array(Math.floor((x.length - 100) / 8));
    for (let i = 0; i < pos.length; i++) pos[i] = x.readInt32BE(100 + i * 8) * 2;
  } else {
    const list = [];
    for (let p = 100; p + 8 <= shp.size;) { list.push(p); p += 8 + shp.read(p + 4, 4).readInt32BE(0) * 2; }
    pos = Float64Array.from(list);
  }
  /** @type {Field[]} */
  const fields = [];
  /** @type {{ off: number, len: number, type: string }[]} */
  const layout = [];
  /** @type {Reader|null} */
  let dbf = null;
  let recLen = 0, headLen = 0, rows = 0;
  const cpg = sibling(file, 'cpg');
  const dec = encoding(cpg ? fs.readFileSync(cpg, 'latin1') : enc || 'latin1');
  if (dbfPath) {
    dbf = new Reader(dbfPath);
    const h = dbf.read(0, 32);
    rows = h.readUInt32LE(4); headLen = h.readUInt16LE(8); recLen = h.readUInt16LE(10);
    const d = Buffer.from(dbf.read(32, headLen - 32));
    let off = 1;
    for (let i = 0; i + 32 <= d.length && d[i] !== 13; i += 32) {
      const z = d.subarray(i, i + 11);
      const t = String.fromCharCode(d[i + 11]), len = d[i + 16], dp = d[i + 17];
      fields.push({ name: dec.decode(z.subarray(0, z.indexOf(0) < 0 ? 11 : z.indexOf(0))).trim(), type: { C: 'String', N: dp ? 'Real' : 'Integer', F: 'Real', D: 'Date', L: 'Boolean' }[t] || t, numeric: t === 'N' || t === 'F' });
      layout.push({ off, len, type: t });
      off += len;
    }
  }
  const attrs = (/** @type {number} */ i) => {
    if (!dbf || i >= rows) return fields.map(() => null);
    const r = dbf.read(headLen + i * recLen, recLen);
    return layout.map((f) => {
      const b = r.subarray(f.off, f.off + f.len);
      const s = f.type === 'C' ? dec.decode(b).replace(/[\0 ]+$/, '') : b.toString('latin1').trim();
      if (f.type === 'C') return s === '' ? null : s;
      if (s === '' || s[0] === '*') return null;
      if (f.type === 'N' || f.type === 'F') { const n = Number(s); return Number.isNaN(n) ? null : n; }
      if (f.type === 'D') return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}` : s;
      if (f.type === 'L') return /[TY1]/i.test(s) ? true : /[FN0]/i.test(s) ? false : null;
      return s;
    });
  };
  const deleted = (/** @type {number} */ i) => !!dbf && i < rows && dbf.read(headLen + i * recLen, 1)[0] === 0x2a;
  /** `undefined` khi nằm ngoài khung. @returns {Geom|null|undefined} */
  const geom = (/** @type {number} */ i, /** @type {Box|null|undefined} */ box) => {
    const h = shp.read(pos[i], 12);
    if (h.length < 12) return null;
    const n = h.readInt32BE(4) * 2, k = h.readInt32LE(8);
    if (!k) return box ? undefined : null;
    const b = shp.read(pos[i] + 8, n), f = (/** @type {number} */ o) => b.readDoubleLE(o);
    const base = k % 10;
    if (base === 1) { const p = Float64Array.of(f(4), f(12)); return box && !overlaps([p[0], p[1], p[0], p[1]], box) ? undefined : { t: 1, r: [p] }; }
    if (box && !overlaps([f(4), f(12), f(20), f(28)], box)) return undefined;
    const coords = (/** @type {number} */ o, /** @type {number} */ c) => { const a = new Float64Array(c * 2); for (let j = 0; j < c * 2; j++) a[j] = f(o + j * 8); return a; };
    if (base === 8) { const a = coords(40, b.readInt32LE(36)); return { t: 1, r: Array.from({ length: a.length / 2 }, (_, j) => a.slice(j * 2, j * 2 + 2)) }; }
    const parts = b.readInt32LE(36), pts = b.readInt32LE(40);
    /** @type {Float64Array[]} */
    const r = [];
    for (let j = 0; j < parts; j++) { const s = b.readInt32LE(44 + j * 4), e = j + 1 < parts ? b.readInt32LE(48 + j * 4) : pts; if (e > s) r.push(coords(44 + parts * 4 + s * 16, e - s)); }
    return r.length ? { t: base === 5 ? 3 : 2, r } : null;
  };
  const prj = sibling(file, 'prj');
  let count = pos.length;
  if (dbf) for (let i = 0; i < pos.length; i++) if (deleted(i)) count--;
  return {
    kind: 'ESRI Shapefile', fields, count, extent: pos.length ? [head.readDoubleLE(36), head.readDoubleLE(44), head.readDoubleLE(52), head.readDoubleLE(60)] : null,
    crs: prj ? fs.readFileSync(prj, 'latin1') : undefined,
    *scan(o) {
      for (let i = 0; i < pos.length; i++) {
        let g = null;
        if (o.bbox || o.geom) { const x = geom(i, o.bbox); if (x === undefined) continue; g = x; }
        if (deleted(i)) continue;
        yield { fid: i, g, a: o.attrs ? attrs(i) : [] };
      }
    },
    get: (i) => (i >= 0 && i < pos.length && !deleted(i) ? { fid: i, g: geom(i, null) ?? null, a: attrs(i) } : null),
    close() { shp.close(); dbf?.close(); },
  };
}

// ---------------------------------------------------------------- nguồn nằm trong bộ nhớ
/** @param {string} kind @param {Field[]} fields @param {Feature[]} list @param {string} [crs] @returns {Source} */
function memory(kind, fields, list, crs) {
  /** @type {Box|null} */
  let ext = null;
  const boxes = new Float64Array(list.length * 4).fill(NaN);
  list.forEach((f, i) => { if (f.g) { const b = bbox(f.g); boxes.set(b, i * 4); ext = merge(ext, b); } });
  const byId = new Map(list.map((f, i) => [f.fid, i]));
  return {
    kind, fields, count: list.length, extent: ext, crs,
    *scan(o) { for (let i = 0; i < list.length; i++) if (!o.bbox || overlaps(boxes.subarray(i * 4, i * 4 + 4), o.bbox)) yield list[i]; },
    get: (fid) => { const i = byId.get(fid); return i === undefined ? null : list[i]; },
    close() { list.length = 0; },
  };
}
const whole = (/** @type {string} */ file) => { if (fs.statSync(file).size > MAX_MEMORY_FILE) throw new Error('The file is too large for light mode'); return fs.readFileSync(file); };

/** @returns {Source} */
function geojson(/** @type {string} */ file) {
  const j = JSON.parse(whole(file).toString('utf8').replace(/^\ufeff/, ''));
  const items = j.type === 'FeatureCollection' ? j.features : j.type === 'Feature' ? [j] : [{ geometry: j, properties: {} }];
  const names = new Map();
  for (const f of items) for (const [k, v] of Object.entries(f.properties || {})) if (!names.has(k) || (v !== null && names.get(k) === null)) names.set(k, v);
  const fields = [...names].map(([name, v]) => ({ name, type: typeof v === 'number' ? 'Real' : typeof v === 'boolean' ? 'Boolean' : 'String', numeric: typeof v === 'number' }));
  const flat = (/** @type {number[][]} */ a) => { const o = new Float64Array(a.length * 2); a.forEach((p, i) => { o[i * 2] = p[0]; o[i * 2 + 1] = p[1]; }); return o; };
  /** @returns {Geom|null} */
  const conv = (/** @type {any} */ g) => {
    const c = g?.coordinates;
    switch (g?.type) {
      case 'Point': return c.length ? { t: 1, r: [flat([c])] } : null;
      case 'MultiPoint': return { t: 1, r: c.map((/** @type {number[]} */ p) => flat([p])) };
      case 'LineString': return { t: 2, r: [flat(c)] };
      case 'MultiLineString': return { t: 2, r: c.map(flat) };
      case 'Polygon': return { t: 3, r: c.map(flat) };
      case 'MultiPolygon': return { t: 3, r: c.flat().map(flat) };
      case 'GeometryCollection': { const p = g.geometries.map(conv).filter(Boolean); const t = Math.max(0, ...p.map((/** @type {Geom} */ x) => x.t)); return p.length ? { t, r: p.filter((/** @type {Geom} */ x) => x.t === t).flatMap((/** @type {Geom} */ x) => x.r) } : null; }
      default: return null;
    }
  };
  const list = items.map((/** @type {any} */ f, /** @type {number} */ i) => ({ fid: Number.isInteger(f.id) ? f.id : i, g: conv(f.geometry), a: fields.map((x) => { const v = f.properties?.[x.name]; return v === undefined || v === null ? null : typeof v === 'object' ? JSON.stringify(v) : v; }) }));
  return memory('GeoJSON', fields, list, j.crs?.properties?.name?.replace(/^urn:ogc:def:crs:(\w+):.*?:(\w+)$/, (/** @type {string} */ _m, /** @type {string} */ a, /** @type {string} */ b) => (b === 'CRS84' ? 'EPSG:4326' : `${a}:${b}`)) || 'EPSG:4326');
}

/** Lọc nguồn không có SQL (SHP, GeoJSON, DXF) bằng biểu thức; so sánh chữ như SQL của OGR. @returns {Source} */
function filtered(/** @type {Source} */ s, /** @type {string} */ subset, /** @type {number|null} */ geomType) {
  let where = subset;
  const m = subset.match(/^\s*select\s+[\s\S]*?\bfrom\s+(?:"[^"]+"|'[^']+'|\S+)\s*(?:where\s+([\s\S]+))?$/i);
  if (m) { where = m[1] || ''; if (/\b(group|order|limit|join)\b/i.test(where.replace(/'[^']*'|"[^"]*"/g, ''))) throw new Error('Unsupported SQL filter'); }
  const names = s.fields.map((f) => f.name);
  const test = where.trim() ? compile(where, { ci: true, fields: names }) : null;
  if (!test && geomType === null) return s;
  const idx = new Map(names.map((n, i) => [n, i]));
  const ok = (/** @type {Feature} */ f) => (geomType === null || f.g?.t === geomType) && (!test || truth(test({ get: (n) => f.a[/** @type {number} */ (idx.get(n))], vars: {}, fid: f.fid })) === true);
  /** @type {Box|null} */
  let ext = null, count = 0;
  for (const f of s.scan({ attrs: !!test, geom: true })) if (ok(f)) { count++; if (f.g) ext = merge(ext, bbox(f.g)); }
  return {
    ...s, count, extent: ext,
    *scan(o) { for (const f of s.scan({ ...o, attrs: o.attrs || !!test, geom: o.geom || geomType !== null })) if (ok(f)) yield f; },
    get: (fid) => { const f = s.get(fid); return f && ok(f) ? f : null; },
  };
}

module.exports = { gpkg, gpkgLayers, shapefile, geojson, memory, filtered, whole };
