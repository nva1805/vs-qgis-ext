// @ts-check
// Ảnh: GeoTIFF, VRT ghép ảnh, PNG/JPEG có file toạ độ, nền XYZ.
const fs = require('fs');
const path = require('path');
const { parseXml, child, all, text } = require('./xml');
const { overlaps } = require('./geom');

/** Ảnh không có pyramid mà phải đọc nhiều hơn mức này thì không vẽ, tránh treo máy. */
const MAX_PIXELS = 30e6;
/** @typedef {{ files: string[], gt: number[], w: number, h: number, bands: number[]|null, nodata: number|null }} Tile */

/** Đường dẫn ảo của GDAL trỏ tới file thường. */
const plainPath = (/** @type {string} */ p) => p.replace(/^\/vsisubfile\/0_\d+,/, '');

function worldFile(/** @type {string} */ file) {
  const m = file.match(/^(.*)\.(\w)\w*(\w)$/);
  if (!m) return null;
  const f = [`${m[1]}.${m[2]}${m[3]}w`, `${file}w`, `${m[1]}.wld`].find((x) => fs.existsSync(x));
  if (!f) return null;
  const [a, d, b, e, x, y] = fs.readFileSync(f, 'latin1').trim().split(/\s+/).map((s) => Number(s.replace(',', '.')));
  return [x - a / 2 - b / 2, a, b, y - d / 2 - e / 2, d, e];
}
const extentOf = (/** @type {number[]} */ g, /** @type {number} */ w, /** @type {number} */ h) => {
  const x = [g[0], g[0] + g[1] * w, g[0] + g[2] * h, g[0] + g[1] * w + g[2] * h], y = [g[3], g[3] + g[4] * w, g[3] + g[5] * h, g[3] + g[4] * w + g[5] * h];
  return /** @type {import('./geom').Box} */ ([Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)]);
};

class TiffRaster {
  /** @param {Tile[]} tiles @param {number[]} gt @param {number} w @param {number} h @param {string} kind @param {number} bandCount */
  constructor(tiles, gt, w, h, kind, bandCount) {
    this.gt = gt;
    this.tiles = tiles; this.w = w; this.h = h; this.kind = kind; this.bandCount = bandCount;
    this.extent = extentOf(gt, w, h);
    /** Các file đang mở, giữ tối đa 12. @type {Map<string, Promise<any[]>>} */
    this.open = new Map();
  }

  /** Mọi mức phân giải của một file (gồm .ovr), từ mịn tới thô. */
  images(/** @type {Tile} */ t) {
    const key = t.files[0];
    let p = this.open.get(key);
    if (!p) {
      p = (async () => {
        const { fromFile } = require('../../vendor/geotiff.js');
        const out = [];
        for (const f of [...t.files, ...t.files.map((x) => x + '.ovr')]) {
          if (!fs.existsSync(f)) continue;
          const tif = await fromFile(f);
          for (let i = 0, n = await tif.getImageCount(); i < n; i++) {
            const im = await tif.getImage(i);
            if ((im.fileDirectory.getValue?.('NewSubfileType') ?? im.fileDirectory.NewSubfileType ?? 0) & 4) continue; // mặt nạ
            out.push({ im, w: im.getWidth(), tif });
          }
        }
        return out.sort((a, b) => b.w - a.w);
      })();
      this.open.set(key, p);
      if (this.open.size > 12) { const [k, old] = this.open.entries().next().value || []; if (k) { this.open.delete(k); old?.then((l) => new Set(l.map((x) => x.tif)).forEach((x) => x.close?.())).catch(() => {}); } }
    }
    return p;
  }

  /**
   * Vẽ vào RGBA cỡ W×H. `inv(px, py)` cho toạ độ ảnh; `paint(values, out, o)` tô một điểm.
   * @param {{ W: number, H: number, box: import('./geom').Box, inv: (x: number, y: number) => number[], need: number, bands: number[], paint: (v: number[], out: Uint8ClampedArray, o: number, nodata: number|null) => void, alive: () => Promise<boolean> }} o
   */
  async draw(o) {
    const out = new Uint8ClampedArray(o.W * o.H * 4);
    // Toạ độ địa lý của từng điểm ảnh, tính theo lưới 16 px rồi nội suy.
    const S = 16, nx = Math.ceil(o.W / S) + 1, ny = Math.ceil(o.H / S) + 1, G = new Float64Array(nx * ny * 2);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) G.set(o.inv(i * S, j * S), (j * nx + i) * 2);
    let tooFine = false, missing = 0;
    for (const t of this.tiles) {
      if (!overlaps(extentOf(t.gt, t.w, t.h), o.box)) continue;
      if (!await o.alive()) return null;
      let list;
      try { list = await this.images(t); } catch { missing++; continue; }
      if (!list.length) { missing++; continue; }
      const g = t.gt, det = g[1] * g[5] - g[2] * g[4], full = Math.sqrt(Math.abs(det));
      // Mức thô nhất mà vẫn đủ nét cho màn hình.
      const pick = [...list].reverse().find((x) => full * t.w / x.w <= o.need * 1.35) || list[0];
      const im = pick.im, iw = pick.w, ih = im.getHeight(), kx = iw / t.w, ky = ih / t.h;
      const at = (/** @type {number} */ x, /** @type {number} */ y) => { const dx = x - g[0], dy = y - g[3]; return [(dx * g[5] - dy * g[2]) / det * kx, (dy * g[1] - dx * g[4]) / det * ky]; };
      let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      const Q = new Float64Array(nx * ny * 2);
      for (let k = 0; k < G.length; k += 2) { const p = at(G[k], G[k + 1]); Q[k] = p[0]; Q[k + 1] = p[1]; if (Number.isNaN(p[0])) continue; a = Math.min(a, p[0]); b = Math.min(b, p[1]); c = Math.max(c, p[0]); d = Math.max(d, p[1]); }
      const x0 = Math.max(0, Math.floor(a) - 1), y0 = Math.max(0, Math.floor(b) - 1), x1 = Math.min(iw, Math.ceil(c) + 1), y1 = Math.min(ih, Math.ceil(d) + 1);
      if (x1 <= x0 || y1 <= y0) continue;
      if ((x1 - x0) * (y1 - y0) > MAX_PIXELS) { tooFine = true; continue; }
      const samples = o.bands.map((n) => (t.bands ? t.bands[n - 1] : n) - 1);
      const have = im.getSamplesPerPixel();
      /** @type {ArrayLike<number>[]} */
      let R;
      try { const u = [...new Set(samples.map((s) => (s >= 0 && s < have ? s : 0)))]; const r = await im.readRasters({ window: [x0, y0, x1, y1], samples: u }); R = samples.map((s) => r[u.indexOf(s >= 0 && s < have ? s : 0)]); } catch { missing++; continue; }
      if (!await o.alive()) return null;
      const rw = x1 - x0, v = new Array(R.length);
      for (let y = 0; y < o.H; y++) {
        const j = (y / S) | 0, ty = (y + 0.5) / S - j;
        for (let x = 0; x < o.W; x++) {
          const i = (x / S) | 0, tx = (x + 0.5) / S - i, k = (j * nx + i) * 2, m = k + nx * 2;
          const px = (1 - ty) * ((1 - tx) * Q[k] + tx * Q[k + 2]) + ty * ((1 - tx) * Q[m] + tx * Q[m + 2]);
          const py = (1 - ty) * ((1 - tx) * Q[k + 1] + tx * Q[k + 3]) + ty * ((1 - tx) * Q[m + 1] + tx * Q[m + 3]);
          if (!(px >= x0 && py >= y0 && px < x1 && py < y1)) continue;
          const s = ((py | 0) - y0) * rw + (px | 0) - x0;
          for (let q = 0; q < v.length; q++) v[q] = R[q][s];
          o.paint(v, out, (y * o.W + x) * 4, t.nodata);
        }
      }
    }
    return { data: out, tooFine, missing };
  }

  async sample(/** @type {number} */ x, /** @type {number} */ y) {
    for (const t of this.tiles) {
      const g = t.gt, det = g[1] * g[5] - g[2] * g[4], dx = x - g[0], dy = y - g[3];
      const px = Math.floor((dx * g[5] - dy * g[2]) / det), py = Math.floor((dy * g[1] - dx * g[4]) / det);
      if (px < 0 || py < 0 || px >= t.w || py >= t.h) continue;
      const im = (await this.images(t).catch(() => []))[0]?.im;
      if (!im) continue;
      const r = await im.readRasters({ window: [px, py, px + 1, py + 1] });
      return Array.from({ length: this.bandCount }, (_, i) => r[t.bands ? t.bands[i] - 1 : i]?.[0] ?? null);
    }
    return null;
  }
  close() { for (const p of this.open.values()) p.then((l) => new Set(l.map((x) => x.tif)).forEach((x) => x.close?.())).catch(() => {}); this.open.clear(); }
}

/** Ghép ma trận: ảnh con đặt vào ô đích của ảnh mẹ. */
const place = (/** @type {number[]} */ G, /** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ kx, /** @type {number} */ ky) => [G[0] + x * G[1] + y * G[2], G[1] * kx, G[2] * ky, G[3] + x * G[4] + y * G[5], G[4] * kx, G[5] * ky];

function vrtTiles(/** @type {string} */ file, depth = 0) {
  if (depth > 4) throw new Error('VRT');
  const v = child(parseXml(fs.readFileSync(file, 'utf8')), 'VRTDataset');
  if (!v) throw new Error('Not a valid VRT');
  if (v.a.subClass) throw new Error(`VRT of type ${v.a.subClass} is not supported`);
  const w = +v.a.rasterXSize, h = +v.a.rasterYSize;
  const gt = text(v, 'GeoTransform').split(',').map(Number);
  if (gt.length !== 6 || gt.some(Number.isNaN)) throw new Error('The VRT has no georeference');
  /** @type {Map<string, Tile>} */
  const tiles = new Map();
  const bands = v.c.filter((x) => x.n === 'VRTRasterBand');
  bands.forEach((b, i) => {
    const nd = text(b, 'NoDataValue');
    for (const s of b.c.filter((x) => /^(Simple|Complex|Averaged)Source$/.test(x.n))) {
      const f = child(s, 'SourceFilename'), dst = child(s, 'DstRect'), src = child(s, 'SrcRect'), p = child(s, 'SourceProperties');
      if (!f) continue;
      let name = plainPath(f.t.trim());
      if (f.a.relativeToVRT === '1') name = path.join(path.dirname(file), name);
      const D = dst ? [+dst.a.xOff, +dst.a.yOff, +dst.a.xSize, +dst.a.ySize] : [0, 0, w, h], sw = +(p?.a.RasterXSize || w), sh = +(p?.a.RasterYSize || h);
      const R = src ? [+src.a.xOff, +src.a.yOff, +src.a.xSize, +src.a.ySize] : [0, 0, sw, sh];
      const key = name + D + R;
      let t = tiles.get(key);
      if (!t) {
        const kx = D[2] / R[2], ky = D[3] / R[3];
        const nodata = text(s, 'NODATA') || nd;
        t = { files: [name], gt: place(gt, D[0] - R[0] * kx, D[1] - R[1] * ky, kx, ky), w: sw, h: sh, bands: [], nodata: nodata === '' ? null : Number(nodata) };
        tiles.set(key, t);
      }
      /** @type {number[]} */ (t.bands)[i] = parseInt(text(s, 'SourceBand') || '1', 10) || 1;
    }
  });
  /** @type {Tile[]} */
  const flat = [];
  for (const t of tiles.values()) {
    if (!/\.vrt$/i.test(t.files[0])) { flat.push(t); continue; }
    const sub = vrtTiles(t.files[0], depth + 1), S = sub.gt, G = t.gt, det = S[1] * S[5] - S[2] * S[4];
    for (const x of sub.tiles) {
      const ox = x.gt[0] - S[0], oy = x.gt[3] - S[3], px = (ox * S[5] - oy * S[2]) / det, py = (oy * S[1] - ox * S[4]) / det;
      flat.push({ ...x, gt: place(G, px, py, x.gt[1] / S[1], x.gt[5] / S[5]), bands: (t.bands || []).map((b) => (x.bands ? x.bands[b - 1] : b)) });
    }
  }
  return { tiles: flat, gt, w, h, bands: bands.length };
}

async function openRaster(/** @type {string} */ src) {
  const file = plainPath(src);
  if (!fs.existsSync(file)) throw new Error('File not found');
  const ext = path.extname(file).toLowerCase();
  if (ext === '.vrt') {
    const v = vrtTiles(file);
    const n = v.tiles.filter((t) => fs.existsSync(t.files[0])).length;
    if (!n && v.tiles.length) throw new Error(`Image file not found: ${v.tiles[0].files[0]}`);
    // Pyramid của cả VRT: dùng khi thu nhỏ, đỡ phải mở mọi ảnh con.
    const r = new TiffRaster(v.tiles, v.gt, v.w, v.h, 'VRT', v.bands);
    return Object.assign(r, { ovr: fs.existsSync(file + '.ovr') ? new TiffRaster([{ files: [file + '.ovr'], gt: v.gt, w: v.w, h: v.h, bands: null, nodata: null }], v.gt, v.w, v.h, 'VRT', v.bands) : null });
  }
  if (ext === '.tif' || ext === '.tiff') {
    const { fromFile } = require('../../vendor/geotiff.js');
    const tif = await fromFile(file);
    const im = await tif.getImage(0);
    const w = im.getWidth(), h = im.getHeight();
    let gt = worldFile(file);
    try {
      const get = (/** @type {string} */ k) => im.fileDirectory.getValue?.(k) ?? im.fileDirectory[k];
      const M = get('ModelTransformation');
      if (M) gt = [M[3], M[0], M[1], M[7], M[4], M[5]]; else { const o = im.getOrigin(), r = im.getResolution(); gt = [o[0], r[0], 0, o[1], 0, r[1]]; }
      const area = im.getGeoKeys?.()?.GTRasterTypeGeoKey;
      if (area === 2 && gt) gt = [gt[0] - gt[1] / 2, gt[1], gt[2], gt[3] - gt[5] / 2, gt[4], gt[5]];
    } catch { /* dùng file toạ độ đi kèm */ }
    const nd = im.getGDALNoData?.();
    const bands = im.getSamplesPerPixel();
    await tif.close?.();
    if (!gt) throw new Error('The image has no georeference');
    return new TiffRaster([{ files: [file], gt, w, h, bands: null, nodata: nd ?? null }], gt, w, h, 'GeoTIFF', bands);
  }
  if (/^\.(png|jpe?g)$/.test(ext)) {
    const gt = worldFile(file);
    if (!gt) throw new Error('The image has no world file');
    const [w, h] = imageSize(file);
    return { kind: ext === '.png' ? 'PNG' : 'JPEG', image: file, gt, w, h, bandCount: 3, extent: extentOf(gt, w, h), close() {} };
  }
  throw new Error(`Image format ${ext || '?'} is not supported in light mode`);
}

function imageSize(/** @type {string} */ file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(1 << 18);
    const n = fs.readSync(fd, b, 0, b.length, 0);
    if (b[0] === 0x89) return [b.readUInt32BE(16), b.readUInt32BE(20)];
    for (let p = 2; p + 9 < n;) { if (b[p] !== 0xff) { p++; continue; } const m = b[p + 1]; if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(p + 7), b.readUInt16BE(p + 5)]; p += 2 + b.readUInt16BE(p + 2); }
  } finally { fs.closeSync(fd); }
  throw new Error('Cannot read the image size');
}

// ---------------------------------------------------------------- màu
/** Hàm tô điểm ảnh theo <rasterrenderer> của QGIS. */
function painter(/** @type {import('./xml').Node|undefined} */ pipe, /** @type {number} */ bandCount) {
  const r = pipe && child(pipe, 'rasterrenderer');
  const type = r?.a.type || (bandCount >= 3 ? 'multibandcolor' : 'singlebandgray');
  const bc = pipe && child(pipe, 'brightnesscontrast');
  const br = +(bc?.a.brightness || 0), cf = ((+(bc?.a.contrast || 0) + 100) / 100) ** 2;
  const adj = (/** @type {number} */ v) => (br || cf !== 1 ? ((v / 255 - 0.5) * cf + 0.5) * 255 + br : v);
  const stretch = (/** @type {string} */ tag) => {
    const e = r && child(r, tag);
    const lo = parseFloat(text(e, 'minValue')), hi = parseFloat(text(e, 'maxValue'));
    return e && text(e, 'algorithm') !== 'NoEnhancement' && hi > lo ? (/** @type {number} */ v) => (v - lo) / (hi - lo) * 255 : (/** @type {number} */ v) => v;
  };
  const empty = (/** @type {number} */ v, /** @type {number|null} */ nd) => v === nd || v !== v;
  const alpha = +(r?.a.alphaBand || -1);
  if (type === 'multibandcolor') {
    const b = ['redBand', 'greenBand', 'blueBand'].map((k, i) => +(r?.a[k] || i + 1)).map((x) => (x > 0 ? x : 1));
    const f = ['redContrastEnhancement', 'greenContrastEnhancement', 'blueContrastEnhancement'].map(stretch);
    const bands = alpha > 0 && alpha <= bandCount ? [...b, alpha] : b;
    return { approx: false, bands, paint(/** @type {number[]} */ v, /** @type {Uint8ClampedArray} */ o, /** @type {number} */ i, /** @type {number|null} */ nd) {
      if (empty(v[0], nd) && empty(v[1], nd) && empty(v[2], nd)) return;
      const a = v.length > 3 ? v[3] : 255;
      if (!a) return;
      o[i] = adj(f[0](v[0])); o[i + 1] = adj(f[1](v[1])); o[i + 2] = adj(f[2](v[2])); o[i + 3] = a;
    } };
  }
  const band = +(r?.a.grayBand || r?.a.band || 1);
  /** @type {(v: number) => number[]|null} */
  let map;
  let approx = false;
  const rgb = (/** @type {string} */ c, /** @type {string|undefined} */ a) => { const h = c.replace('#', ''); return [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16)).concat(a === undefined ? 255 : +a); };
  if (type === 'paletted') { const m = new Map(all(r, 'paletteEntry').map((e) => [+e.a.value, rgb(e.a.color, e.a.alpha)])); map = (v) => m.get(v) || null; } else if (type === 'singlebandpseudocolor') {
    const sh = all(r, 'colorrampshader')[0], kind = sh?.a.colorRampType || 'INTERPOLATED';
    const it = all(sh, 'item').map((e) => ({ v: e.a.value === 'inf' ? Infinity : +e.a.value, c: rgb(e.a.color, e.a.alpha) }));
    const clip = sh?.a.clip === '1';
    map = (v) => {
      if (!it.length) return null;
      if (kind === 'EXACT') return it.find((x) => x.v === v)?.c || null;
      let a = 0, b = it.length;
      while (a < b) { const m = (a + b) >> 1; if (it[m].v < v) a = m + 1; else b = m; }
      if (kind === 'DISCRETE') return it[a]?.c || null;
      if (a === 0) return v < it[0].v && clip ? null : it[0].c;
      if (a >= it.length) return clip ? null : it[it.length - 1].c;
      const p = it[a - 1], q = it[a], k = (v - p.v) / (q.v - p.v);
      return p.c.map((x, i) => x + (q.c[i] - x) * k);
    };
  } else {
    approx = type !== 'singlebandgray';
    const f = stretch('contrastEnhancement'), inv = r?.a.gradient === 'WhiteToBlack';
    map = (v) => { let g = f(v); if (inv) g = 255 - g; return [g, g, g, 255]; };
  }
  return { approx, bands: [band], paint(/** @type {number[]} */ v, /** @type {Uint8ClampedArray} */ o, /** @type {number} */ i, /** @type {number|null} */ nd) { if (empty(v[0], nd)) return; const c = map(v[0]); if (!c) return; o[i] = adj(c[0]); o[i + 1] = adj(c[1]); o[i + 2] = adj(c[2]); o[i + 3] = c[3]; } };
}

// ---------------------------------------------------------------- XYZ
class Tiles {
  constructor(/** @type {string} */ uri) {
    const p = new URLSearchParams(uri);
    this.url = p.get('url') || '';
    this.zmin = +(p.get('zmin') || 0);
    this.zmax = +(p.get('zmax') || 18);
    /** @type {Map<string, Promise<Buffer|null>>} */
    this.cache = new Map();
  }
  get(/** @type {number} */ z, /** @type {number} */ x, /** @type {number} */ y) {
    const k = `${z}/${x}/${y}`;
    let p = this.cache.get(k);
    if (p) { this.cache.delete(k); this.cache.set(k, p); return p; }
    let quad = '';
    for (let i = z; i > 0; i--) quad += ((x >> (i - 1)) & 1) + 2 * ((y >> (i - 1)) & 1);
    const url = this.url.replace(/\{z\}/g, String(z)).replace(/\{x\}/g, String(x)).replace(/\{y\}/g, String(y)).replace(/\{-y\}/g, String(2 ** z - 1 - y)).replace(/\{q\}/g, quad);
    p = fetch(url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'Mozilla/5.0 vs-qgis-ext' } }).then(async (r) => (r.ok ? Buffer.from(await r.arrayBuffer()) : null)).catch(() => null);
    p.then((b) => { if (!b) this.cache.delete(k); });
    this.cache.set(k, p);
    if (this.cache.size > 160) this.cache.delete(this.cache.keys().next().value || '');
    return p;
  }
}

module.exports = { openRaster, painter, Tiles, extentOf };
