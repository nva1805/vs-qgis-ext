// @ts-check
// Hệ toạ độ: lấy chuỗi proj4 mà QGIS ghi sẵn trong project nên không cần cơ sở dữ liệu EPSG.
const lib = require('../../vendor/proj4.js');
const { child, text } = require('./xml');

const proj4 = lib.default?.defs ? lib.default : lib.default || lib;
/** @typedef {{ valid: boolean, id: string, name: string, geographic: boolean, proj: string }} Crs */
/** @typedef {(x: number, y: number) => number[]} Tf */

const WGS84 = { valid: true, id: 'EPSG:4326', name: 'WGS 84', geographic: true, proj: '+proj=longlat +datum=WGS84 +no_defs' };
const MERC = { valid: true, id: 'EPSG:3857', name: 'WGS 84 / Pseudo-Mercator', geographic: false, proj: '+proj=merc +a=6378137 +b=6378137 +lat_ts=0 +lon_0=0 +x_0=0 +y_0=0 +k=1 +units=m +nadgrids=@null +no_defs' };

/** @returns {Crs} */
function fromXml(/** @type {import('./xml').Node|undefined} */ node) {
  const s = node && child(node, 'spatialrefsys');
  const proj = s ? text(s, 'proj4') : '';
  if (!proj) return { valid: false, id: '', name: '', geographic: false, proj: '' };
  return { valid: true, id: text(s, 'authid') || '(custom)', name: text(s, 'description'), geographic: text(s, 'geographicflag') === 'true', proj };
}

/** Từ WKT trong .prj hoặc GeoPackage. Không đọc được thì coi như chưa rõ hệ. @returns {Crs} */
function fromWkt(/** @type {string} */ wkt, id = '') {
  try {
    const P = new proj4.Proj(wkt);
    if (!P.forward) throw new Error('crs');
    return { valid: true, id: id || (wkt.match(/(?:AUTHORITY|ID)\["EPSG",\s*"?(\d+)"?\]\]\s*$/) || []).slice(1).map((x) => 'EPSG:' + x)[0] || '(custom)', name: (wkt.match(/^\w+\["([^"]+)"/) || ['', ''])[1].replace(/_/g, ' '), geographic: /^GEOG/i.test(wkt), proj: wkt };
  } catch { return { valid: false, id: '', name: '', geographic: false, proj: '' }; }
}

/** Hàm chuyển toạ độ, `null` khi không cần chuyển. @returns {Tf|null} */
function transform(/** @type {Crs} */ from, /** @type {Crs} */ to) {
  if (!from.valid || !to.valid || from.proj === to.proj || (from.id === to.id && from.id !== '(custom)')) return null;
  const c = proj4(from.proj, to.proj);
  return (x, y) => { try { const p = c.forward([x, y]); return Number.isFinite(p[0]) && Number.isFinite(p[1]) ? p : [NaN, NaN]; } catch { return [NaN, NaN]; } };
}

/** Khung bao sau khi chuyển, lấy mẫu dọc các cạnh vì cạnh có thể cong. @returns {import('./geom').Box|null} */
function box(/** @type {ArrayLike<number>} */ b, /** @type {Tf|null} */ tf) {
  if (!tf) return [b[0], b[1], b[2], b[3]];
  let a = Infinity, c = Infinity, d = -Infinity, e = -Infinity;
  for (let i = 0; i <= 12; i++) for (let j = 0; j <= 12; j++) {
    const p = tf(b[0] + (b[2] - b[0]) * i / 12, b[1] + (b[3] - b[1]) * j / 12);
    if (Number.isNaN(p[0])) continue;
    a = Math.min(a, p[0]); c = Math.min(c, p[1]); d = Math.max(d, p[0]); e = Math.max(e, p[1]);
  }
  return a <= d ? [a, c, d, e] : null;
}

/**
 * Xấp xỉ phép chuyển trong một khung bằng lưới nội suy (nhanh hơn hàng chục lần khi vẽ).
 * Sai số lớn hơn `tol` thì dùng phép chuyển thật.
 */
function gridded(/** @type {Tf} */ tf, /** @type {ArrayLike<number>} */ b, /** @type {number} */ tol, n = 32) {
  const w = (b[2] - b[0]) / n, h = (b[3] - b[1]) / n;
  if (!(w > 0) || !(h > 0)) return tf;
  const g = new Float64Array((n + 1) * (n + 1) * 2);
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) { const p = tf(b[0] + i * w, b[1] + j * h); if (Number.isNaN(p[0])) return tf; g.set(p, (j * (n + 1) + i) * 2); }
  const f = (/** @type {number} */ x, /** @type {number} */ y) => {
    const u = (x - b[0]) / w, v = (y - b[1]) / h;
    if (u < 0 || v < 0 || u > n || v > n) return tf(x, y);
    const i = Math.min(n - 1, u | 0), j = Math.min(n - 1, v | 0), s = u - i, t = v - j, k = (j * (n + 1) + i) * 2, m = k + (n + 1) * 2;
    const a = (1 - s) * (1 - t), c = s * (1 - t), d = (1 - s) * t, e = s * t;
    return [a * g[k] + c * g[k + 2] + d * g[m] + e * g[m + 2], a * g[k + 1] + c * g[k + 3] + d * g[m + 1] + e * g[m + 3]];
  };
  for (const [i, j] of [[0.5, 0.5], [n / 2 + 0.5, n / 2 + 0.5], [n - 0.5, 0.5], [0.5, n - 0.5], [n - 0.5, n - 0.5]]) {
    const x = b[0] + i * w, y = b[1] + j * h, p = tf(x, y), q = f(x, y);
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) > tol) return tf;
  }
  return f;
}

/**
 * Đo trên ellipsoid như QGIS. `null` nếu project đặt đo phẳng.
 * @returns {{ length: (r: ArrayLike<number>) => number, area: (r: ArrayLike<number>) => number }}
 */
function measurer(/** @type {Crs} */ crs, /** @type {boolean} */ ellipsoidal) {
  const planarArea = (/** @type {ArrayLike<number>} */ r) => { let s = 0; for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) s += (r[j] - r[0]) * (r[i + 1] - r[1]) - (r[i] - r[0]) * (r[j + 1] - r[1]); return s / 2; };
  if (!crs.valid || !ellipsoidal) return { length: (r) => { let s = 0; for (let i = 2; i < r.length; i += 2) s += Math.hypot(r[i] - r[i - 2], r[i + 1] - r[i - 1]); return s; }, area: planarArea };
  // Bỏ dịch chuyển datum: chỉ cần kinh/vĩ độ trên chính ellipsoid của hệ này.
  const own = crs.proj.replace(/\+(towgs84|nadgrids)=\S+/g, '');
  const P = new proj4.Proj(own);
  const a = P.a || 6378137, es = P.es || 0.00669437999014, e = Math.sqrt(es), f = 1 - Math.sqrt(1 - es), b = a * (1 - f);
  const geo = proj4(own, `+proj=longlat +a=${a} +b=${b} +no_defs`);
  const ll = (/** @type {ArrayLike<number>} */ r) => { const o = new Float64Array(r.length); for (let i = 0; i < r.length; i += 2) { const p = crs.geographic ? [r[i], r[i + 1]] : geo.forward([r[i], r[i + 1]]); o[i] = p[0] * Math.PI / 180; o[i + 1] = p[1] * Math.PI / 180; } return o; };
  /** Vincenty nghịch. */
  const dist = (/** @type {number} */ l1, /** @type {number} */ p1, /** @type {number} */ l2, /** @type {number} */ p2) => {
    if (l1 === l2 && p1 === p2) return 0;
    const L = l2 - l1, U1 = Math.atan((1 - f) * Math.tan(p1)), U2 = Math.atan((1 - f) * Math.tan(p2)), s1 = Math.sin(U1), c1 = Math.cos(U1), s2 = Math.sin(U2), c2 = Math.cos(U2);
    let la = L, sS = 0, cS = 1, S = 0, cA = 1, cM = 0;
    for (let i = 0; i < 100; i++) {
      const sl = Math.sin(la), cl = Math.cos(la);
      sS = Math.hypot(c2 * sl, c1 * s2 - s1 * c2 * cl);
      if (!sS) return 0;
      cS = s1 * s2 + c1 * c2 * cl; S = Math.atan2(sS, cS);
      const sA = c1 * c2 * sl / sS; cA = 1 - sA * sA; cM = cA ? cS - 2 * s1 * s2 / cA : 0;
      const C = f / 16 * cA * (4 + f * (4 - 3 * cA)), was = la;
      la = L + (1 - C) * f * sA * (S + C * sS * (cM + C * cS * (2 * cM * cM - 1)));
      if (Math.abs(la - was) < 1e-12) break;
    }
    const u = cA * (a * a - b * b) / (b * b), A = 1 + u / 16384 * (4096 + u * (u * (320 - 175 * u) - 768)), B = u / 1024 * (256 + u * (u * (74 - 47 * u) - 128));
    return b * A * (S - B * sS * (cM + B / 4 * (cS * (2 * cM * cM - 1) - B / 6 * cM * (4 * sS * sS - 3) * (4 * cM * cM - 3))));
  };
  // Phép chiếu trụ đẳng tích: diện tích phẳng trên đó bằng diện tích trên ellipsoid.
  const y = (/** @type {number} */ p) => { const s = Math.sin(p); return e ? (1 - es) * (s / (1 - es * s * s) - Math.log((1 - e * s) / (1 + e * s)) / (2 * e)) / 2 : s; };
  return {
    length(r) { const p = ll(r); let s = 0; for (let i = 2; i < p.length; i += 2) s += dist(p[i - 2], p[i - 1], p[i], p[i + 1]); return s; },
    area(r) { const p = ll(r); const q = new Float64Array(p.length); for (let i = 0; i < p.length; i += 2) { q[i] = a * (p[i] - p[0]); q[i + 1] = a * y(p[i + 1]); } return planarArea(q); },
  };
}

module.exports = { fromXml, fromWkt, transform, box, gridded, measurer, WGS84, MERC };
