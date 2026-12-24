// @ts-check
// Biểu thức QGIS (tập con hay dùng). Hàm không hỗ trợ báo lỗi ngay khi biên dịch, không tính sai âm thầm.
/** @typedef {{ get: (name: string) => any, vars: Record<string, any>, area?: () => number, length?: () => number, xy?: () => number[], fid?: any }} Ctx */
/** @typedef {(c: Ctx) => any} Fn */

class ExprError extends Error {}
const nul = (/** @type {any} */ v) => v === null || v === undefined;
const num = (/** @type {any} */ v) => { if (typeof v === 'number') return v; if (typeof v === 'boolean') return +v; const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; if (Number.isNaN(n)) throw new ExprError(`Cannot convert '${v}' to a number`); return n; };
const isNum = (/** @type {any} */ v) => typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(Number(v)));
const str = (/** @type {any} */ v) => String(v);
const truth = (/** @type {any} */ v) => (nul(v) ? null : typeof v === 'string' ? (isNum(v) ? Number(v) !== 0 : v !== '') : !!v);
/** Hàm trả NULL khi có tham số NULL. */
const strict = (/** @type {(...a: any[]) => any} */ f) => (/** @type {any[]} */ ...a) => (a.some(nul) ? null : f(...a));
const re = (/** @type {string} */ s) => new RegExp(s, 'u');
const rx = (() => { const m = new Map(); return (/** @type {string} */ s) => { let r = m.get(s); if (!r) { try { r = re(s); } catch { r = new RegExp(s); } m.set(s, r); } return r; }; })();
const color = (/** @type {any} */ v) => { const s = String(v); let m = s.match(/^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i); if (m) return [1, 2, 3].map((i) => parseInt(m[i], 16)).concat(m[4] ? parseInt(m[4], 16) : 255); const p = s.split(',').map(Number); return p.length >= 3 && p.slice(0, 3).every((x) => !Number.isNaN(x)) ? [p[0], p[1], p[2], Number.isNaN(p[3] ?? NaN) ? 255 : p[3]] : null; };

/** @type {Record<string, [number, number, (...a: any[]) => any]>} */
const FUNCS = {
  lower: [1, 1, strict((s) => str(s).toLowerCase())], upper: [1, 1, strict((s) => str(s).toUpperCase())], trim: [1, 1, strict((s) => str(s).trim())],
  length: [1, 1, strict((s) => str(s).length)], left: [2, 2, strict((s, n) => str(s).slice(0, num(n)))], right: [2, 2, strict((s, n) => (num(n) <= 0 ? '' : str(s).slice(-num(n))))],
  substr: [2, 3, strict((s, a, n) => { const t = str(s), i = num(a) > 0 ? num(a) - 1 : t.length + num(a); return n === undefined ? t.slice(i) : t.slice(i, i + num(n)); })],
  replace: [3, 3, strict((s, a, b) => str(s).split(str(a)).join(str(b)))], strpos: [2, 2, strict((s, a) => str(s).indexOf(str(a)) + 1)],
  regexp_replace: [3, 3, strict((s, a, b) => str(s).replace(new RegExp(rx(str(a)).source, 'gu'), str(b).replace(/\\(\d)/g, '$$$1')))],
  regexp_match: [2, 2, strict((s, a) => str(s).search(rx(str(a))) + 1)],
  regexp_substr: [2, 2, strict((s, a) => { const m = str(s).match(rx(str(a))); return m ? m[1] ?? m[0] : ''; })],
  concat: [0, 99, (...a) => a.map((x) => (nul(x) ? '' : str(x))).join('')], coalesce: [1, 99, (...a) => a.find((x) => !nul(x)) ?? null],
  nullif: [2, 2, (a, b) => (a === b || str(a) === str(b) ? null : a)],
  to_string: [1, 1, strict(str)], to_int: [1, 1, strict((v) => Math.round(num(v)))], to_real: [1, 1, strict(num)],
  abs: [1, 1, strict((v) => Math.abs(num(v)))], sqrt: [1, 1, strict((v) => Math.sqrt(num(v)))], floor: [1, 1, strict((v) => Math.floor(num(v)))], ceil: [1, 1, strict((v) => Math.ceil(num(v)))],
  round: [1, 2, strict((v, d = 0) => { const k = 10 ** num(d); return Math.round((num(v) + Number.EPSILON) * k) / k; })],
  min: [1, 99, (...a) => { const b = a.filter((x) => !nul(x)).map(num); return b.length ? Math.min(...b) : null; }], max: [1, 99, (...a) => { const b = a.filter((x) => !nul(x)).map(num); return b.length ? Math.max(...b) : null; }],
  format_number: [1, 2, strict((v, d = 0) => num(v).toLocaleString('en-US', { minimumFractionDigits: num(d), maximumFractionDigits: num(d) }))],
  color_rgb: [3, 3, strict((r, g, b) => [r, g, b].map((x) => Math.round(num(x))).join(','))], color_rgba: [4, 4, strict((...a) => a.map((x) => Math.round(num(x))).join(','))],
  set_color_part: [3, 3, strict((c, p, v) => { const k = color(c), i = ['red', 'green', 'blue', 'alpha'].indexOf(str(p)); if (!k) return null; if (i < 0) throw new ExprError('set_color_part: ' + p); k[i] = num(v); return k.join(','); })],
};

function lex(/** @type {string} */ s) {
  /** @type {{ t: string, v: any }[]} */
  const out = [];
  const R = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?)|'((?:[^'\\]|''|\\[\s\S])*)'|"((?:[^"]|"")*)"|([@$][\p{L}_][\p{L}\p{N}_]*)|([\p{L}_][\p{L}\p{N}_]*)|(\|\||<>|!=|<=|>=|!~|\/\/|[-+*/%^=<>~(),:])/iuy;
  while (R.lastIndex < s.length) {
    const at = R.lastIndex, m = R.exec(s);
    if (!m) throw new ExprError(`syntax error at “${s.slice(at, at + 12)}”`);
    if (m[1] !== undefined) out.push({ t: 'n', v: Number(m[1]) });
    else if (m[2] !== undefined) out.push({ t: 's', v: m[2].replace(/''|\\([\s\S])/g, (x, e) => (x === "''" ? "'" : { n: '\n', t: '\t' }[/** @type {'n'|'t'} */ (e)] ?? (e === '\\' || e === "'" ? e : '\\' + e))) });
    else if (m[3] !== undefined) out.push({ t: 'c', v: m[3].replace(/""/g, '"') });
    else if (m[4]) out.push({ t: 'v', v: m[4] });
    else if (m[5]) out.push({ t: 'w', v: m[5] });
    else if (m[6]) out.push({ t: 'o', v: m[6] });
  }
  return out;
}

const compare = (/** @type {any} */ a, /** @type {any} */ b, /** @type {boolean} */ ci) => {
  if (isNum(a) && isNum(b)) return num(a) - num(b);
  let x = str(a), y = str(b);
  if (ci) { x = x.toLowerCase(); y = y.toLowerCase(); }
  return x < y ? -1 : x > y ? 1 : 0;
};
const BIN = { OR: 1, AND: 2, '=': 4, '<>': 4, '!=': 4, '<': 4, '>': 4, '<=': 4, '>=': 4, '~': 4, LIKE: 4, ILIKE: 4, IN: 4, IS: 4, BETWEEN: 4, NOT: 4, '||': 5, '+': 6, '-': 6, '*': 7, '/': 7, '//': 7, '%': 7, '^': 8 };

/**
 * Biên dịch biểu thức thành hàm. `ci`: so sánh chuỗi không phân biệt hoa thường (kiểu SQL của OGR).
 * @param {string} src @param {{ ci?: boolean, fields?: string[] }} [opt] @returns {Fn & { fields: Set<string>, geom: boolean }}
 */
function compile(src, opt = {}) {
  const T = lex(src), ci = !!opt.ci;
  const fields = new Set();
  let i = 0, geom = false;
  const kw = (/** @type {string} */ k) => T[i]?.t === 'w' && T[i].v.toUpperCase() === k;
  const op = (/** @type {string} */ o) => T[i]?.t === 'o' && T[i].v === o;
  const eat = (/** @type {boolean} */ ok, what = '') => { if (!ok) throw new ExprError(`expected ${what || 'more'} near “${T[i]?.v ?? 'end'}”`); i++; };
  const col = (/** @type {string} */ n) => {
    const real = opt.fields ? opt.fields.find((f) => f === n) ?? opt.fields.find((f) => f.toLowerCase() === n.toLowerCase()) : n;
    if (real === undefined) throw new ExprError(`field '${n}' not found`);
    fields.add(real);
    return (/** @type {Ctx} */ c) => c.get(real);
  };
  /** @returns {Fn[]} */
  const args = () => { const a = []; eat(op('('), '('); if (!op(')')) { do a.push(expr(0)); while (op(',') && ++i); } eat(op(')'), ')'); return a; };
  /** @returns {Fn} */
  function primary() {
    const k = T[i];
    if (!k) throw new ExprError('incomplete expression');
    i++;
    if (k.t === 'n' || k.t === 's') return () => k.v;
    if (k.t === 'c') return col(k.v);
    if (k.t === 'o') {
      if (k.v === '(') { const e = expr(0); eat(op(')'), ')'); return e; }
      if (k.v === '-') { const e = expr(7); return (c) => { const v = e(c); return nul(v) ? null : -num(v); }; }
      if (k.v === '+') return expr(7);
    }
    if (k.t === 'v') {
      const n = k.v.toLowerCase();
      if (n[0] === '@') { const name = n.slice(1); return (c) => { if (name in c.vars) return c.vars[name]; throw new ExprError(`variable ${k.v} is not available`); }; }
      if (n === '$id') return (c) => c.fid;
      geom = true;
      if (n === '$area') return (c) => c.area?.() ?? null;
      if (n === '$length' || n === '$perimeter') return (c) => c.length?.() ?? null;
      if (n === '$x' || n === '$y') return (c) => c.xy?.()[n === '$x' ? 0 : 1] ?? null;
      throw new ExprError(`${k.v} is not supported`);
    }
    if (k.t === 'w') {
      const w = k.v.toUpperCase();
      if (w === 'NULL') return () => null;
      if (w === 'TRUE' || w === 'FALSE') return () => w === 'TRUE';
      if (w === 'NOT') { const e = expr(3); return (c) => { const v = truth(e(c)); return v === null ? null : !v; }; }
      if (w === 'CASE') {
        /** @type {[Fn, Fn][]} */
        const when = [];
        /** @type {Fn} */
        let other = () => null;
        while (kw('WHEN')) { i++; const a = expr(0); eat(kw('THEN'), 'THEN'); when.push([a, expr(0)]); }
        if (kw('ELSE')) { i++; other = expr(0); }
        eat(kw('END'), 'END');
        return (c) => { for (const [a, b] of when) if (truth(a(c))) return b(c); return other(c); };
      }
      if (op('(')) {
        const n = k.v.toLowerCase();
        if (n === 'attribute' && T[i + 1]?.t === 's') { const f = T[i + 1].v; args(); return col(f); }
        const a = args();
        if (n === 'if') { if (a.length !== 3) throw new ExprError('if() needs 3 arguments'); return (c) => (truth(a[0](c)) ? a[1](c) : a[2](c)); }
        if (n === 'with_variable') { if (a.length !== 3) throw new ExprError('with_variable() needs 3 arguments'); return (c) => { const name = str(a[0](c)).toLowerCase(); return a[2]({ ...c, vars: { ...c.vars, [name]: a[1](c) } }); }; }
        const f = Object.hasOwn(FUNCS, n) ? FUNCS[n] : null;
        if (!f) throw new ExprError(`function ${k.v}() is not supported`);
        if (a.length < f[0] || a.length > f[1]) throw new ExprError(`wrong number of arguments for ${k.v}()`);
        return (c) => f[2](...a.map((x) => x(c)));
      }
      return col(k.v);
    }
    throw new ExprError(`unexpected “${k.v}”`);
  }
  /** @returns {Fn} */
  function expr(/** @type {number} */ min) {
    let L = primary();
    for (;;) {
      const k = T[i];
      if (!k || (k.t !== 'o' && k.t !== 'w')) return L;
      let o = k.t === 'w' ? k.v.toUpperCase() : k.v;
      const p = BIN[/** @type {keyof BIN} */ (o)];
      if (!p || p <= min) return L;
      i++;
      let not = false;
      if (o === 'NOT') { not = true; o = String(T[i]?.v).toUpperCase(); eat(['LIKE', 'ILIKE', 'IN', 'BETWEEN'].includes(o), 'LIKE/IN'); }
      const A = L;
      const flip = (/** @type {Fn} */ f) => (not ? (/** @type {Ctx} */ c) => { const v = f(c); return v === null ? null : !v; } : f);
      if (o === 'IS') { const n = kw('NOT'); if (n) i++; const B = expr(p); L = (c) => { const a = A(c), b = B(c); const same = nul(a) || nul(b) ? nul(a) && nul(b) : compare(a, b, ci) === 0; return n ? !same : same; }; continue; }
      if (o === 'IN') { const list = args(); L = flip((c) => { const a = A(c); if (nul(a)) return null; let seen = false; for (const x of list) { const v = x(c); if (nul(v)) seen = true; else if (compare(a, v, ci) === 0) return true; } return seen ? null : false; }); continue; }
      if (o === 'BETWEEN') { const lo = expr(4); eat(kw('AND'), 'AND'); const hi = expr(4); L = flip((c) => { const a = A(c), x = lo(c), y = hi(c); return nul(a) || nul(x) || nul(y) ? null : compare(a, x, ci) >= 0 && compare(a, y, ci) <= 0; }); continue; }
      const B = expr(o === '^' ? p - 1 : p);
      if (o === 'AND') L = (c) => { const a = truth(A(c)); if (a === false) return false; const b = truth(B(c)); return b === false ? false : a === null || b === null ? null : true; };
      else if (o === 'OR') L = (c) => { const a = truth(A(c)); if (a) return true; const b = truth(B(c)); return b ? true : a === null || b === null ? null : false; };
      else if (o === 'LIKE' || o === 'ILIKE') L = flip((c) => { const a = A(c), b = B(c); return nul(a) || nul(b) ? null : new RegExp('^' + str(b).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '[\\s\\S]*').replace(/_/g, '[\\s\\S]') + '$', ci || o === 'ILIKE' ? 'iu' : 'u').test(str(a)); });
      else {
        /** @type {(a: any, b: any) => any} */
        const f = {
          '=': (/** @type {any} */ a, /** @type {any} */ b) => compare(a, b, ci) === 0, '<>': (a, b) => compare(a, b, ci) !== 0, '!=': (a, b) => compare(a, b, ci) !== 0,
          '<': (a, b) => compare(a, b, ci) < 0, '>': (a, b) => compare(a, b, ci) > 0, '<=': (a, b) => compare(a, b, ci) <= 0, '>=': (a, b) => compare(a, b, ci) >= 0,
          '~': (a, b) => rx(str(b)).test(str(a)), '||': (a, b) => str(a) + str(b), '+': (a, b) => (isNum(a) && isNum(b) ? num(a) + num(b) : str(a) + str(b)), '-': (a, b) => num(a) - num(b),
          '*': (a, b) => num(a) * num(b), '/': (a, b) => (num(b) === 0 ? null : num(a) / num(b)), '//': (a, b) => (num(b) === 0 ? null : Math.floor(num(a) / num(b))), '%': (a, b) => (num(b) === 0 ? null : num(a) % num(b)), '^': (a, b) => num(a) ** num(b),
        }[/** @type {'='} */ (o)];
        L = (c) => { const a = A(c), b = B(c); return nul(a) || nul(b) ? null : f(a, b); };
      }
    }
  }
  const root = expr(0);
  if (i < T.length) throw new ExprError(`unexpected “${T[i].v}”`);
  return Object.assign(root, { fields, geom });
}

module.exports = { compile, truth, color, ExprError };
