// @ts-check
// Hình học: { t: 1 điểm | 2 đường | 3 vùng, r: Float64Array[] } – mỗi phần/vòng là [x,y,x,y…].
/** @typedef {{ t: number, r: Float64Array[] }} Geom */
/** @typedef {[number, number, number, number]} Box */

/** Đọc WKB (kể cả Z/M, EWKB, multi, collection). @returns {Geom|null} */
function fromWkb(/** @type {Uint8Array} */ buf, at = 0) {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  /** @type {Float64Array[]} */
  const r = [];
  let t = 0, p = at;
  const read = () => {
    const le = v.getUint8(p) === 1;
    let k = v.getUint32(p + 1, le);
    p += 5;
    let dim = 2;
    if (k & 0x80000000) dim++;
    if (k & 0x40000000) dim++;
    if (k & 0x20000000) p += 4;
    k &= 0x0fffffff;
    if (k >= 3000) dim = 4; else if (k >= 1000) dim = 3;
    k %= 1000;
    const pts = (/** @type {number} */ n) => {
      const a = new Float64Array(n * 2);
      for (let i = 0; i < n; i++, p += dim * 8) { a[i * 2] = v.getFloat64(p, le); a[i * 2 + 1] = v.getFloat64(p + 8, le); }
      return a;
    };
    const n = () => { const x = v.getUint32(p, le); p += 4; return x; };
    if (k === 1) { t = Math.max(t, 1); const a = pts(1); if (!Number.isNaN(a[0])) r.push(a); } else if (k === 2) { t = Math.max(t, 2); r.push(pts(n())); } else if (k === 3) { t = 3; for (let c = n(); c > 0; c--) r.push(pts(n())); } else if (k >= 4 && k <= 7) { for (let c = n(); c > 0; c--) read(); } else throw new Error('Curved geometry is not supported');
  };
  read();
  return r.length ? { t, r } : null;
}

/** @returns {Box} */
function bbox(/** @type {Geom} */ g) {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const r of g.r) for (let i = 0; i < r.length; i += 2) { if (r[i] < a) a = r[i]; if (r[i] > c) c = r[i]; if (r[i + 1] < b) b = r[i + 1]; if (r[i + 1] > d) d = r[i + 1]; }
  return [a, b, c, d];
}
const overlaps = (/** @type {ArrayLike<number>} */ a, /** @type {ArrayLike<number>} */ b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

function inRing(/** @type {ArrayLike<number>} */ r, /** @type {number} */ x, /** @type {number} */ y) {
  let k = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) if ((r[i + 1] > y) !== (r[j + 1] > y) && x < (r[j] - r[i]) * (y - r[i + 1]) / (r[j + 1] - r[i + 1]) + r[i]) k = !k;
  return k;
}
const inside = (/** @type {Geom} */ g, /** @type {number} */ x, /** @type {number} */ y) => g.r.reduce((k, r) => k !== inRing(r, x, y), false);

/** Khoảng cách từ điểm tới hình (0 nếu nằm trong vùng). */
function distance(/** @type {Geom} */ g, /** @type {number} */ x, /** @type {number} */ y) {
  if (g.t === 3 && inside(g, x, y)) return 0;
  let best = Infinity;
  for (const r of g.r) {
    if (r.length === 2) best = Math.min(best, Math.hypot(r[0] - x, r[1] - y));
    for (let i = 2; i < r.length; i += 2) {
      const dx = r[i] - r[i - 2], dy = r[i + 1] - r[i - 1];
      const k = Math.max(0, Math.min(1, ((x - r[i - 2]) * dx + (y - r[i - 1]) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(r[i - 2] + k * dx - x, r[i - 1] + k * dy - y));
    }
  }
  return best;
}

/** Hình có giao với khung chữ nhật không. */
function hitsBox(/** @type {Geom} */ g, /** @type {Box} */ b) {
  for (const r of g.r) {
    for (let i = 0; i < r.length; i += 2) if (r[i] >= b[0] && r[i] <= b[2] && r[i + 1] >= b[1] && r[i + 1] <= b[3]) return true;
    for (let i = 2; i < r.length; i += 2) if (clipSeg(r[i - 2], r[i - 1], r[i], r[i + 1], b)) return true;
  }
  return g.t === 3 && inside(g, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2);
}

/** Liang–Barsky. @returns {number[]|null} */
function clipSeg(/** @type {number} */ x0, /** @type {number} */ y0, /** @type {number} */ x1, /** @type {number} */ y1, /** @type {Box} */ b) {
  const dx = x1 - x0, dy = y1 - y0;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, x0 - b[0]], [dx, b[2] - x0], [-dy, y0 - b[1]], [dy, b[3] - y0]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

/** Cắt đường theo khung: có thể ra nhiều đoạn. */
function clipLine(/** @type {number[]} */ r, /** @type {Box} */ b) {
  /** @type {number[][]} */
  const out = [];
  /** @type {number[]|null} */
  let cur = null;
  for (let i = 2; i < r.length; i += 2) {
    const s = clipSeg(r[i - 2], r[i - 1], r[i], r[i + 1], b);
    if (!s) { cur = null; continue; }
    if (cur && cur[cur.length - 2] === s[0] && cur[cur.length - 1] === s[1]) cur.push(s[2], s[3]);
    else { cur = [...s]; out.push(cur); }
  }
  return out;
}
/** Sutherland–Hodgman cho một vòng. */
function clipRing(/** @type {number[]} */ r, /** @type {Box} */ b) {
  let a = r;
  for (const [k, s, v] of /** @type {[number, number, number][]} */ ([[0, 1, b[0]], [0, -1, b[2]], [1, 1, b[1]], [1, -1, b[3]]])) {
    /** @type {number[]} */
    const o = [];
    for (let i = 0, j = a.length - 2; i < a.length; j = i, i += 2) {
      const p = (a[i + k] - v) * s >= 0, q = (a[j + k] - v) * s >= 0;
      if (p !== q) { const f = (v - a[j + k]) / (a[i + k] - a[j + k]); o.push(a[j] + f * (a[i] - a[j]), a[j + 1] + f * (a[i + 1] - a[j + 1])); }
      if (p) o.push(a[i], a[i + 1]);
    }
    a = o;
    if (!a.length) break;
  }
  return a;
}

module.exports = { fromWkb, bbox, overlaps, inRing, inside, distance, hitsBox, clipLine, clipRing };
