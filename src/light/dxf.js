// @ts-check
// Bộ đọc DXF dạng văn bản. Cột và chuỗi kiểu (OGR_STYLE) theo đúng cách GDAL đặt để biểu thức màu trong project dùng được.
const { memory, whole } = require('./source');

/** @typedef {import('./source').Feature & { st?: string }} Feature */
/** @typedef {Map<number, string[]> & { kind?: string, seq?: [number, string][], kids?: Ent[] }} Ent */

// Bảng màu AutoCAD (ACI 1–255) trích từ GDAL.
const ACI = 'ff0000ffff0000ff0000ffff0000ffff00ff0000007f7f7fbfbfbfff0000ff7f7fa50000a552527f00007f3f3f4c00004c2626260000261313ff3f00ff9f7fa52900a567527f1f007f4f3f4c13004c2f26260900261713ff7f00ffbf7fa55200a57c527f3f007f5f3f4c26004c3926261300261c13ffbf00ffdf7fa57c00a591527f5f007f6f3f4c39004c4226261c00262113ffff00ffff7fa5a500a5a5527f7f007f7f3f4c4c004c4c26262600262613bfff00dfff7f7ca50091a5525f7f006f7f3f394c00424c261c26002126137fff00bfff7f52a5007ca5523f7f005f7f3f264c00394c261326001c26133fff009fff7f29a50067a5521f7f004f7f3f134c002f4c2609260017261300ff007fff7f00a50052a552007f003f7f3f004c00264c2600260013261300ff3f7fff9f00a52952a567007f1f3f7f4f004c13264c2f00260913261700ff7f7fffbf00a55252a57c007f3f3f7f5f004c26264c3900261313261c00ffbf7fffdf00a57c52a591007f5f3f7f6f004c39264c4200261c13262100ffff7fffff00a5a552a5a5007f7f3f7f7f004c4c264c4c00262613262600bfff7fdfff007ca55291a5005f7f3f6f7f00394c26424c001c26132126007fff7fbfff0052a5527ca5003f7f3f5f7f00264c26394c001326131c26003fff7f9fff0029a55267a5001f7f3f4f7f00134c262f4c0009261317260000ff7f7fff0000a55252a500007f3f3f7f00004c26264c0000261313263f00ff9f7fff2900a56752a51f007f4f3f7f13004c2f264c0900261713267f00ffbf7fff5200a57c52a53f007f5f3f7f26004c39264c1300261c1326bf00ffdf7fff7c00a59152a55f007f6f3f7f39004c42264c1c0026211326ff00ffff7fffa500a5a552a57f007f7f3f7f4c004c4c264c260026261326ff00bfff7fdfa5007ca552917f005f7f3f6f4c00394c264226001c261321ff007fff7fbfa50052a5527c7f003f7f3f5f4c00264c263926001326131cff003fff7f9fa50029a552677f001f7f3f4f4c00134c262f260009261317545454767676989898bababadcdcdcffffff';

const FIELDS = ['Layer', 'PaperSpace', 'SubClasses', 'Linetype', 'EntityHandle', 'Text'].map((name) => ({ name, type: 'String', numeric: false }));
const aci = (/** @type {number} */ n) => (n >= 1 && n <= 255 ? '#' + ACI.slice((n - 1) * 6, n * 6) : null);
const trim = (/** @type {number} */ v) => String(Number(v.toPrecision(6)));

function pairs(/** @type {string} */ s) {
  /** @type {[number, string][]} */
  const out = [];
  let i = 0;
  const line = () => { let e = s.indexOf('\n', i); if (e < 0) e = s.length; const l = s.slice(i, s[e - 1] === '\r' ? e - 1 : e); i = e + 1; return l; };
  while (i < s.length) { const c = line(); if (i > s.length) break; out.push([parseInt(c, 10), line()]); }
  return out;
}

/** @returns {import('./source').Source} */
function dxf(/** @type {string} */ file, /** @type {string|undefined} */ styleField) {
  const raw = whole(file);
  if (raw.subarray(0, 18).toString('latin1') === 'AutoCAD Binary DXF') throw new Error('Binary DXF is not supported');
  const latin = raw.subarray(0, 4000).toString('latin1');
  const ver = latin.match(/\$ACADVER\s+1\s+(AC\d+)/)?.[1] || 'AC1009';
  const page = latin.match(/\$DWGCODEPAGE\s+3\s+(\S+)/)?.[1];
  let dec = new TextDecoder('utf-8');
  if (ver < 'AC1021') { try { dec = new TextDecoder(page ? page.replace(/^ANSI_/i, 'windows-').toLowerCase() : 'windows-1252'); } catch { dec = new TextDecoder('latin1'); } }
  const P = pairs(dec.decode(raw));

  /** @type {Map<string, { color: number, tc: string|null, lt: string, off: boolean }>} */
  const layers = new Map();
  /** Tên font theo kiểu chữ. @type {Map<string, string>} */
  const fonts = new Map();
  /** @type {Map<string, { x: number, y: number, ents: Ent[] }>} */
  const blocks = new Map();
  /** @type {Ent[]} */
  const ents = [];
  let section = '', i = 0;
  /** Đọc một thực thể từ nhóm mã 0 tới nhóm mã 0 kế. @returns {Ent} */
  const entity = () => {
    /** @type {Ent} */
    const e = new Map();
    e.kind = P[i][1].trim();
    e.seq = [];
    for (i++; i < P.length && P[i][0] !== 0; i++) { const [c, v] = P[i]; const a = e.get(c); a ? a.push(v) : e.set(c, [v]); e.seq.push([c, v]); }
    return e;
  };
  const S = (/** @type {Ent} */ e, /** @type {number} */ c, d = '') => e.get(c)?.[0].trim() ?? d;
  const N = (/** @type {Ent} */ e, /** @type {number} */ c, d = 0) => { const v = e.get(c); return v ? parseFloat(v[0]) : d; };
  const collect = (/** @type {Ent[]} */ into) => {
    const e = entity();
    if (e.kind === 'POLYLINE' || (e.kind === 'INSERT' && N(e, 66) === 1)) { e.kids = []; while (i < P.length && P[i][1].trim() !== 'SEQEND' && P[i][1].trim() !== 'ENDSEC') e.kids.push(entity()); if (P[i]?.[1].trim() === 'SEQEND') entity(); }
    into.push(e);
  };
  while (i < P.length) {
    const [c, v0] = P[i], v = v0.trim();
    if (c === 0 && v === 'SECTION') { section = P[i + 1]?.[1].trim() || ''; i += 2; } else if (c === 0 && v === 'ENDSEC') { section = ''; i++; } else if (c === 0 && section === 'TABLES' && v === 'LAYER') {
      const e = entity();
      const n = N(e, 62, 7);
      layers.set(S(e, 2), { color: Math.abs(n), tc: e.has(420) ? '#' + N(e, 420).toString(16).padStart(6, '0') : null, lt: S(e, 6), off: n < 0 || (N(e, 70) & 1) === 1 });
    } else if (c === 0 && section === 'TABLES' && v === 'STYLE') {
      const e = entity();
      const f = e.get(1000)?.[0].trim() || S(e, 3).replace(/\.[^.]*$/, '');
      if (f) fonts.set(S(e, 2).toUpperCase(), f);
    } else if (c === 0 && section === 'BLOCKS' && v === 'BLOCK') {
      const b = entity();
      /** @type {Ent[]} */
      const list = [];
      while (i < P.length && P[i][1].trim() !== 'ENDBLK' && P[i][1].trim() !== 'ENDSEC') collect(list);
      blocks.set(S(b, 2), { x: N(b, 10), y: N(b, 20), ents: list });
    } else if (c === 0 && section === 'ENTITIES') collect(ents);
    else i++;
  }

  const color = (/** @type {Ent} */ e, /** @type {string|null} */ byBlock) => {
    if (e.has(420)) return '#' + N(e, 420).toString(16).padStart(6, '0');
    const n = N(e, 62, 256);
    if (n === 0) return byBlock || '#000000';
    if (n > 0 && n < 256) return aci(n) || '#000000';
    const l = layers.get(S(e, 8));
    return l?.tc || aci(l?.color ?? 7) || '#000000';
  };
  /** Cung thành chuỗi điểm, bước tối đa 4 độ như GDAL. */
  const arc = (/** @type {number} */ cx, /** @type {number} */ cy, /** @type {number} */ rx, /** @type {number} */ ry, /** @type {number} */ rot, /** @type {number} */ a0, /** @type {number} */ a1) => {
    const n = Math.max(2, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 45)) + 1), o = [];
    for (let k = 0; k < n; k++) { const a = a0 + (a1 - a0) * k / (n - 1), x = rx * Math.cos(a), y = ry * Math.sin(a); o.push(cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)); }
    return o;
  };
  /** Nối các đỉnh, đoạn có bulge là cung tròn. */
  const poly = (/** @type {number[][]} */ v, /** @type {boolean} */ closed) => {
    /** @type {number[]} */
    const o = [];
    const n = v.length;
    for (let k = 0; k < n; k++) {
      const [x, y, b] = v[k];
      o.push(x, y);
      if (k === n - 1 && !closed) break;
      const [x2, y2] = v[(k + 1) % n];
      if (b) {
        const th = 4 * Math.atan(b), d = Math.hypot(x2 - x, y2 - y);
        if (d) { const r = d / 2 / Math.sin(th / 2), m = Math.sqrt(Math.max(0, r * r - d * d / 4)) * Math.sign(Math.PI - Math.abs(th)) * Math.sign(b); const cx = (x + x2) / 2 - (y2 - y) / d * m, cy = (y + y2) / 2 + (x2 - x) / d * m; const a = Math.atan2(y - cy, x - cx); o.push(...arc(cx, cy, Math.abs(r), Math.abs(r), 0, a, a + th).slice(2, -2)); }
      }
    }
    if (closed && n > 1) o.push(v[0][0], v[0][1]);
    return o;
  };
  const verts = (/** @type {Ent} */ e) => {
    /** @type {number[][]} */
    const v = [];
    for (const [c, x] of e.seq || []) { if (c === 10) v.push([parseFloat(x), 0, 0]); else if (v.length && c === 20) v[v.length - 1][1] = parseFloat(x); else if (v.length && c === 42) v[v.length - 1][2] = parseFloat(x); }
    return v;
  };
  const hatch = (/** @type {Ent} */ e) => {
    /** @type {number[][]} */
    const rings = [];
    const s = e.seq || [];
    let k = s.findIndex((x) => x[0] === 91);
    if (k < 0) return rings;
    const loops = parseInt(s[k++][1], 10);
    const next = (/** @type {number} */ c) => { while (k < s.length && s[k][0] !== c) k++; return k < s.length ? parseFloat(s[k++][1]) : NaN; };
    for (let l = 0; l < loops && k < s.length; l++) {
      const flag = next(92);
      if (flag & 2) {
        const bulge = next(72); next(73);
        const n = next(93);
        /** @type {number[][]} */
        const v = [];
        for (let j = 0; j < n; j++) { v.push([next(10), next(20), bulge && s[k]?.[0] === 42 ? next(42) : 0]); }
        rings.push(poly(v, true));
      } else {
        const n = next(93);
        /** @type {number[]} */
        const o = [];
        for (let j = 0; j < n; j++) {
          const t = next(72);
          if (t === 1) o.push(next(10), next(20), next(11), next(21));
          else if (t === 2) { const x = next(10), y = next(20), r = next(40), a = next(50) * Math.PI / 180, b = next(51) * Math.PI / 180, ccw = next(73); o.push(...(ccw ? arc(x, y, r, r, 0, a, b) : arc(x, y, r, r, 0, -a, -b))); } else if (t === 3) { const x = next(10), y = next(20), mx = next(11), my = next(21), q = next(40), a = next(50) * Math.PI / 180, b = next(51) * Math.PI / 180, ccw = next(73), r = Math.hypot(mx, my); o.push(...arc(x, y, r, r * q, Math.atan2(my, mx), ccw ? a : -a, ccw ? b : -b)); } else return []; // cạnh spline: bỏ cả hatch, không vẽ sai
        }
        if (o.length > 5) { if (o[0] !== o[o.length - 2] || o[1] !== o[o.length - 1]) o.push(o[0], o[1]); rings.push(o); }
      }
    }
    return rings.filter((r) => r.length >= 8);
  };
  const plain = (/** @type {string} */ s) => s.replace(/%%c/gi, 'Ø').replace(/%%d/gi, '°').replace(/%%p/gi, '±').replace(/%%[uo]/gi, '').replace(/\\U\+([\da-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  const mtext = (/** @type {string} */ s) => plain(s).replace(/\\P/g, '\n').replace(/\\~/g, ' ').replace(/\\[ACcFfHQTWp][^;]*;/g, '').replace(/\\[LlOoKk]/g, '').replace(/(^|[^\\])[{}]/g, '$1').replace(/\\([\\{}])/g, '$1');

  /** @type {Feature[]} */
  const out = [];
  let fid = 0, skipped = 0;
  /** Biến đổi của block lồng nhau: [a b c d e f]. */
  const emit = (/** @type {Ent} */ e, /** @type {number[]|null} */ M, /** @type {string|null} */ byBlock, /** @type {string|null} */ layer0, depth = 0) => {
    const name = S(e, 8);
    const layer = layer0 && name === '0' ? layer0 : name;
    if (layers.get(name)?.off) { fid++; return; }
    const ap = (/** @type {number[]} */ c) => { const o = new Float64Array(c.length); for (let k = 0; k < c.length; k += 2) { const [x, y] = [c[k], c[k + 1]]; o[k] = M ? M[0] * x + M[2] * y + M[4] : x; o[k + 1] = M ? M[1] * x + M[3] * y + M[5] : y; } return o; };
    const col = color(e, byBlock);
    const add = (/** @type {number} */ t, /** @type {number[][]} */ r, /** @type {string} */ st, /** @type {string|null} */ txt = null) => {
      const sub = (e.get(100) || []).map((x) => x.trim()).join(':');
      const lt = S(e, 6);
      out.push({ fid: fid++, g: { t, r: r.map(ap) }, a: [layer, N(e, 67) === 1 ? '1' : null, sub || null, lt && !/^bylayer$/i.test(lt) ? lt : null, S(e, 5) || null, txt, ...(styleField ? [st] : [])], st });
    };
    const w = N(e, 370);
    const pen = `PEN(c:${col}${w > 0 ? `,w:${trim(w / 100)}g` : ''})`;
    // Mặt phẳng vẽ lật (0,0,-1): trục X đổi dấu.
    if (N(e, 230, 1) < 0 && !['LINE', 'POINT', 'MTEXT', 'ELLIPSE', 'INSERT'].includes(e.kind || '')) M = M ? [-M[0], -M[1], M[2], M[3], M[4], M[5]] : [-1, 0, 0, 1, 0, 0];
    switch (e.kind) {
      case 'POINT': add(1, [[N(e, 10), N(e, 20)]], `PEN(c:${col})`); break;
      case 'LINE': add(2, [[N(e, 10), N(e, 20), N(e, 11), N(e, 21)]], pen); break;
      case 'LWPOLYLINE': { const v = verts(e); if (v.length > 1) add(2, [poly(v, (N(e, 70) & 1) === 1)], pen); else if (v.length) add(1, [[v[0][0], v[0][1]]], pen); break; }
      case 'POLYLINE': { const v = (e.kids || []).filter((k) => k.kind === 'VERTEX' && !(N(k, 70) & 16)).map((k) => [N(k, 10), N(k, 20), N(k, 42)]); if (N(e, 70) & 80) { skipped++; fid++; } else if (v.length > 1) add(2, [poly(v, (N(e, 70) & 1) === 1)], pen); else fid++; break; }
      case 'CIRCLE': add(2, [arc(N(e, 10), N(e, 20), N(e, 40), N(e, 40), 0, 0, 2 * Math.PI)], pen); break;
      case 'ARC': { const a = N(e, 50) * Math.PI / 180; let b = N(e, 51) * Math.PI / 180; if (b < a) b += 2 * Math.PI; add(2, [arc(N(e, 10), N(e, 20), N(e, 40), N(e, 40), 0, a, b)], pen); break; }
      case 'ELLIPSE': { const mx = N(e, 11), my = N(e, 21), r = Math.hypot(mx, my), a = N(e, 41); let b = N(e, 42, 2 * Math.PI); if (b < a) b += 2 * Math.PI; add(2, [arc(N(e, 10), N(e, 20), r, r * N(e, 40, 1), Math.atan2(my, mx), a, b)], pen); break; }
      case 'SOLID': case 'TRACE': { const p = [10, 11, 13, 12].map((c) => [N(e, c, N(e, 12)), N(e, c + 10, N(e, 22))]); add(3, [[...p.flat(), ...p[0]]], `BRUSH(fc:${col})`); break; }
      case '3DFACE': { const p = [10, 11, 12, 13].map((c) => [N(e, c), N(e, c + 10)]); add(3, [[...p.flat(), ...p[0]]], pen); break; }
      case 'HATCH': { const r = hatch(e); if (r.length) add(3, r, `BRUSH(fc:${col})`, S(e, 2) || null); else { skipped++; fid++; } break; }
      case 'TEXT': case 'ATTRIB': case 'MTEXT': {
        const m = e.kind === 'MTEXT';
        const s = m ? mtext((e.get(3) || []).concat(e.get(1) || []).join('')) : plain(e.get(1)?.[0] || '');
        const hj = N(e, 72), vj = N(e, m ? 71 : 73), al = !m && (hj || vj) && e.has(11) && hj !== 3 && hj !== 5;
        let an = m && e.has(11) ? Math.atan2(N(e, 21), N(e, 11)) * 180 / Math.PI : N(e, 50) * (m && Math.abs(N(e, 50)) <= 2 * Math.PI && !e.has(11) ? 1 : 1);
        if (M) an += Math.atan2(M[1], M[0]) * 180 / Math.PI;
        const anchor = m ? (vj ? [0, 7, 8, 9, 4, 5, 6, 1, 2, 3][vj] : 7) : 1 + (hj === 4 ? 1 : Math.min(hj, 2)) + 3 * (hj === 4 ? 1 : [0, 0, 1, 2][vj] ?? 0);
        const size = N(e, 40, 1) * (M ? Math.hypot(M[2], M[3]) : 1);
        const head = `LABEL(f:"${fonts.get(S(e, 7, 'STANDARD').toUpperCase()) || 'Arial'}",t:"${s.replace(/"/g, '\\"')}"`;
        const ang = an ? `,a:${trim(an)}` : '';
        const dx = al ? N(e, 11) - N(e, 10) : 0, dy = al ? N(e, 21) - N(e, 20) : 0;
        // Điểm luôn là điểm chèn (10,20); điểm căn chữ nằm ở dx, dy. Thứ tự tham số theo GDAL.
        add(1, [[N(e, 10), N(e, 20)]], m ? `${head}${ang},s:${Number(size.toPrecision(3))}g,p:${anchor},c:${col})` : `${head},p:${anchor}${ang},s:${Number(size.toPrecision(3))}g${dx ? `,dx:${trim(dx)}g` : ''}${dy ? `,dy:${trim(dy)}g` : ''},c:${col})`, s);
        break;
      }
      case 'INSERT': {
        const b = blocks.get(S(e, 2));
        if (!b || depth > 8) { fid++; break; }
        const a = N(e, 50) * Math.PI / 180, sx = N(e, 41, 1), sy = N(e, 42, 1), c = Math.cos(a), s = Math.sin(a);
        const base = [c * sx, s * sx, -s * sy, c * sy, 0, 0];
        const from = out.length, id0 = fid;
        for (let r = 0; r < Math.max(1, N(e, 71, 1)); r++) for (let q = 0; q < Math.max(1, N(e, 70, 1)); q++) {
          const ox = q * N(e, 44), oy = r * N(e, 45);
          const T = [...base];
          T[4] = N(e, 10) + c * ox - s * oy - (T[0] * b.x + T[2] * b.y);
          T[5] = N(e, 20) + s * ox + c * oy - (T[1] * b.x + T[3] * b.y);
          const F = M ? [M[0] * T[0] + M[2] * T[1], M[1] * T[0] + M[3] * T[1], M[0] * T[2] + M[2] * T[3], M[1] * T[2] + M[3] * T[3], M[0] * T[4] + M[2] * T[5] + M[4], M[1] * T[4] + M[3] * T[5] + M[5]] : T;
          for (const k of b.ents) if (k.kind !== 'ATTDEF') emit(k, F, col, layer, depth + 1);
        }
        // Như GDAL: nét cùng loại, cùng kiểu trong một block gộp thành một đối tượng; chữ giữ riêng.
        if (depth === 0) {
          /** @type {Map<string, Feature>} */
          const same = new Map();
          const made = out.splice(from);
          fid = id0;
          for (const x of made) {
            const key = x.a[5] === null && x.g ? x.g.t + '|' + (x.st || '') : '';
            const m = key && same.get(key);
            if (m && m.g && x.g) { m.g.r.push(...x.g.r); continue; }
            x.fid = fid++;
            if (key) { x.a[0] = layer; x.a[2] = (e.get(100) || []).map((z) => z.trim()).join(':') || null; x.a[4] = S(e, 5) || null; same.set(key, x); }
            out.push(x);
          }
          if (!made.length) fid++;
        }
        for (const k of e.kids || []) if (k.kind === 'ATTRIB') emit(k, null, col, layer, depth + 1);
        break;
      }
      case 'ATTDEF': case 'VIEWPORT': break;
      default: skipped++; fid++;
    }
  };
  for (const e of ents) emit(e, null, null, null);
  const src = memory('AutoCAD DXF', styleField ? [...FIELDS, { name: styleField, type: 'String', numeric: false }] : FIELDS, out);
  return Object.assign(src, { skipped });
}

module.exports = { dxf };
