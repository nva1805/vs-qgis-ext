// @ts-check
// Bộ đọc XML nhỏ, đủ cho file .qgs và .vrt.
/** @typedef {{ n: string, a: Record<string, string>, c: Node[], t: string }} Node */

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const decode = (/** @type {string} */ s) => (s.includes('&') ? s.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[/** @type {keyof ENT} */ (e)] ?? m)) : s);

/** @returns {Node} */
function parseXml(/** @type {string} */ s) {
  /** @type {Node} */
  const root = { n: '', a: {}, c: [], t: '' };
  const stack = [root];
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt < 0) break;
    const top = stack[stack.length - 1];
    if (lt > i) top.t += decode(s.slice(i, lt));
    if (s.startsWith('<!--', lt)) { i = s.indexOf('-->', lt) + 3; if (i < 3) break; continue; }
    if (s.startsWith('<![CDATA[', lt)) { const e = s.indexOf(']]>', lt); top.t += s.slice(lt + 9, e); i = e + 3; continue; }
    if (s[lt + 1] === '?') { i = s.indexOf('?>', lt) + 2; continue; }
    if (s[lt + 1] === '!') { i = s.indexOf('>', lt) + 1; continue; }
    if (s[lt + 1] === '/') { i = s.indexOf('>', lt) + 1; if (stack.length > 1) stack.pop(); continue; }
    // Dấu > có thể nằm trong giá trị thuộc tính.
    let e = lt + 1, q = '';
    for (; e < s.length; e++) { const ch = s[e]; if (q) { if (ch === q) q = ''; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '>') break; }
    if (e >= s.length) throw new Error('XML');
    const close = s[e - 1] === '/';
    const tag = s.slice(lt + 1, close ? e - 1 : e);
    /** @type {Node} */
    const node = { n: (tag.match(/^[^\s/]+/) || [''])[0], a: {}, c: [], t: '' };
    for (const m of tag.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.a[m[1]] = decode(m[2] ?? m[3]);
    top.c.push(node);
    if (!close) stack.push(node);
    i = e + 1;
  }
  return root;
}
const child = (/** @type {Node|undefined} */ x, /** @type {string} */ path) => { for (const p of path.split('/')) x = x?.c.find((y) => y.n === p); return x; };
const text = (/** @type {Node|undefined} */ x, /** @type {string} */ path) => child(x, path)?.t.trim() ?? '';
/** @returns {Node[]} */
const all = (/** @type {Node|undefined} */ x, /** @type {string} */ name) => (x ? x.c.flatMap((y) => (y.n === name ? [y] : []).concat(all(y, name))) : []);

module.exports = { parseXml, child, text, all };
