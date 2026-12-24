// Công cụ tương tác trên bản đồ: kéo, phóng khung, tra cứu, chọn, đo, vẽ, sửa đỉnh, cắt, dời.
import { t } from './l10n.js';
import { strokePaths } from './map.js';

const SKETCH = { add: 1, split: 1, length: 1, area: 1 };
const HIT = 9;
const BLUE = '#0a84ff';

export class Tools {
  /** @param {import('./map.js').MapView} map @param {any} app */
  constructor(map, app) {
    this.map = map;
    this.app = app;
    this.name = 'pan';
    this.sketch = [];   // điểm đang vẽ (toạ độ bản đồ)
    this.cursor = null; // vị trí chuột (toạ độ bản đồ)
    this.snapOn = true;
    this.snapPt = null;
    this.edit = null;   // { layer, fid, parts } đang sửa đỉnh
    this.active = -1;   // đỉnh đang chọn
    this.drag = null;
    this.highlight = [];
    this.queue = Promise.resolve();
    map.painters.push((o) => this.paint(o));
    const el = map.over;
    el.addEventListener('pointerdown', (e) => this.down(e));
    el.addEventListener('pointermove', (e) => this.move(e));
    el.addEventListener('pointerup', (e) => this.up(e));
    el.addEventListener('pointercancel', () => { this.drag = null; map.draw(); });
    el.addEventListener('dblclick', (e) => this.dbl(e));
    el.addEventListener('pointerleave', () => { this.snapPt = null; map.draw(); });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (SKETCH[this.name]) this.finish(); });
    addEventListener('keydown', (e) => this.key(e));
  }

  set(name) {
    if (this.name !== name) { this.sketch = []; this.edit = null; this.active = -1; this.app.hint(''); }
    this.name = name;
    this.snapPt = null;
    this.map.over.dataset.tool = name;
    this.app.toolChanged();
    this.map.draw();
    if (name === 'vertex' || name === 'add') this.highlight = [];
    const tip = { add: t('Click to add points, right-click or Enter to finish, Backspace to step back, Esc to cancel'), split: t('Draw a line across the features, right-click to split'), vertex: t('Click a feature to show its vertices. Drag to move, double-click an edge to add, Delete to remove'), move: t('Drag to move the selected features'), length: t('Click the points to measure, right-click to finish'), area: t('Click around the area to measure, right-click to finish') }[name];
    this.app.hint(tip || '');
  }

  // Các thao tác bấm chạy lần lượt để không lẫn thứ tự khi chờ bắt điểm.
  run(fn) { this.queue = this.queue.then(fn).catch((e) => this.app.fail(e)); return this.queue; }

  async snapAt(p) {
    if (!this.snapOn) return p;
    const s = await this.app.op('snap', { x: p[0], y: p[1] }).catch(() => null);
    return s ? [s.x, s.y] : p;
  }

  hoverSnap() {
    if (!this.snapOn || !this.snapping() || this.busySnap || !this.cursor) return;
    this.busySnap = true;
    const at = this.cursor;
    this.app.op('snap', { x: at[0], y: at[1] }).catch(() => null).then((s) => {
      this.busySnap = false;
      this.snapPt = s;
      this.map.draw();
      if (this.cursor !== at) this.hoverSnap();
    });
  }
  snapping() { return SKETCH[this.name] || (this.name === 'vertex' && this.drag?.vertex != null) || (this.name === 'move' && this.drag); }

  down(e) {
    const m = this.map;
    if (!m.view) return;
    m.over.focus({ preventScroll: true });
    const p = m.toMap(e.offsetX, e.offsetY);
    if (e.button === 2) return;
    m.over.setPointerCapture(e.pointerId);
    this.drag = { x: e.offsetX, y: e.offsetY, x0: e.offsetX, y0: e.offsetY, p0: p, moved: false, pan: e.button === 1 || this.space || this.name === 'pan' };
    if (e.button === 1) e.preventDefault();
    if (!this.drag.pan && this.name === 'vertex' && this.edit) {
      const hit = this.nearVertex(e.offsetX, e.offsetY);
      if (hit) { this.drag.vertex = hit.nr; this.active = hit.nr; m.draw(); }
    }
  }

  move(e) {
    const m = this.map;
    if (!m.view) return;
    const d = this.drag;
    this.cursor = m.toMap(e.offsetX, e.offsetY);
    this.app.moved(this.cursor);
    if (d) {
      if (Math.hypot(e.offsetX - d.x0, e.offsetY - d.y0) > 3) d.moved = true;
      const boxed = this.name === 'zoomBox' || this.name === 'select';
      // Công cụ không dùng thao tác kéo thì kéo = di chuyển bản đồ.
      if (d.moved && (d.pan || (!boxed && this.name !== 'move' && d.vertex == null))) { d.pan = true; m.panBy(e.offsetX - d.x, e.offsetY - d.y); m.over.classList.add('panning'); }
      d.x = e.offsetX;
      d.y = e.offsetY;
    }
    if (SKETCH[this.name] || d) { this.hoverSnap(); m.draw(); }
    if ((this.name === 'length' || this.name === 'area') && this.sketch.length) this.measure();
  }

  up(e) {
    const m = this.map, d = this.drag;
    this.drag = null;
    m.over.classList.remove('panning');
    if (!d) return;
    if (d.pan && d.moved) { m.changed(60); return; }
    if (e.button === 1) return;
    const p = m.toMap(e.offsetX, e.offsetY);
    const mode = e.ctrlKey || e.shiftKey ? 'add' : 'set';
    const rect = [Math.min(d.p0[0], p[0]), Math.min(d.p0[1], p[1]), Math.max(d.p0[0], p[0]), Math.max(d.p0[1], p[1])];
    const tol = 6 * m.view.res;
    switch (this.name) {
      case 'zoomBox':
        d.moved ? m.setExtent(rect, 1) : m.zoomAt(e.altKey || e.shiftKey ? 2 : 0.5, e.offsetX, e.offsetY);
        break;
      case 'identify':
        this.run(() => this.app.identify(p[0], p[1], tol));
        break;
      case 'select':
        this.run(() => this.app.select(d.moved ? { rect, mode } : { rect: [p[0] - tol, p[1] - tol, p[0] + tol, p[1] + tol], mode, click: true }));
        break;
      case 'length': case 'area': case 'add': case 'split':
        this.run(async () => {
          if (this.done) { this.sketch = []; this.done = false; }
          const q = await this.snapAt(p);
          const last = this.sketch.at(-1);
          if (last && last[0] === q[0] && last[1] === q[1]) return; // bỏ điểm trùng do bấm đúp
          this.sketch.push(q);
          m.draw();
          if (this.name === 'add' && this.app.activeGeom() === 'point') await this.finish();
          else if (this.name === 'length' || this.name === 'area') this.measure();
          this.app.persist();
        });
        break;
      case 'vertex':
        this.run(() => this.vertexUp(d, p, tol));
        break;
      case 'move':
        if (d.moved) this.run(async () => { const to = await this.snapAt(p); await this.app.op('moveSelected', { layer: this.app.active, frm: d.p0, to }); });
        break;
    }
    m.draw();
  }

  dbl(e) {
    const p = this.map.toMap(e.offsetX, e.offsetY);
    if (SKETCH[this.name]) { this.run(() => this.finish()); return; }
    if (this.name === 'pan') { this.map.zoomAt(0.5, e.offsetX, e.offsetY); return; }
    if (this.name !== 'vertex' || !this.edit) return;
    if (this.nearVertex(e.offsetX, e.offsetY)) return;
    const s = this.nearSegment(e.offsetX, e.offsetY);
    if (s) this.run(async () => this.setEdit(await this.app.op('insertVertex', { layer: this.edit.layer, fid: this.edit.fid, before: s.before, x: p[0], y: p[1] }), s.before));
  }

  finish() {
    const pts = this.sketch, m = this.map;
    if (this.name === 'length' || this.name === 'area') { this.done = true; m.draw(); return undefined; }
    if (!pts.length) return undefined;
    this.sketch = [];
    this.app.persist();
    m.draw();
    return this.name === 'split' ? this.app.op('split', { layer: this.app.active, pts }).catch((e) => this.app.fail(e)) : this.app.addFeature(pts).catch((e) => {
      this.sketch = pts; // không làm mất hình vừa vẽ
      m.draw();
      throw e;
    });
  }

  measure() {
    const area = this.name === 'area';
    const pts = this.done || !this.cursor ? [...this.sketch] : [...this.sketch, this.snapPt ? [this.snapPt.x, this.snapPt.y] : this.cursor];
    const [a, b] = [pts.at(-1), pts.at(-2)];
    if (b && a[0] === b[0] && a[1] === b[1]) pts.pop();
    this.nextMeasure = { pts, area };
    if (this.measuring) return;
    this.measuring = true;
    const go = async () => {
      while (this.nextMeasure) {
        const q = this.nextMeasure;
        this.nextMeasure = null;
        const r = await this.app.op('measure', q);
        if (this.name !== 'length' && this.name !== 'area') break;
        this.app.hint(q.area ? (r.text ? t('Area: {0} — Perimeter: {1}', r.text, r.perimeter) : '') : (r.text ? t('Total: {0} — Last segment: {1}', r.text, r.last) : ''), true);
      }
    };
    go().catch((e) => this.app.fail(e)).finally(() => { this.measuring = false; });
  }

  // ---------- sửa đỉnh ----------
  setEdit(e, active = -1) {
    this.edit = e;
    this.active = active;
    if (e?.warn) this.app.toast(e.warn, 'warn');
    this.map.draw();
  }
  async reloadEdit() {
    if (!this.edit) return;
    this.setEdit(await this.app.op('vertices', { layer: this.edit.layer, fid: this.edit.fid }).catch(() => null));
  }
  async vertexUp(d, p, tol) {
    const layer = this.app.active;
    if (d.vertex != null) {
      if (!d.moved) return;
      const to = await this.snapAt(p);
      try { this.setEdit(await this.app.op('moveVertex', { layer: this.edit.layer, fid: this.edit.fid, nr: d.vertex, x: to[0], y: to[1] }), d.vertex); } catch (e) { this.map.draw(); throw e; }
      return;
    }
    const s = this.nearSegment(d.x0, d.y0);
    if (s) return; // bấm lên cạnh của đối tượng đang sửa: chờ bấm đúp
    const hit = (await this.app.op('identify', { x: p[0], y: p[1], tol, layer })).find((f) => f.layer === layer);
    this.setEdit(hit ? await this.app.op('vertices', { layer, fid: hit.fid }) : null);
  }
  *vertices() {
    let nr = 0;
    for (const part of this.edit?.parts || []) for (let i = 0; i < part.c.length; i += 2) yield [nr++, part.c[i], part.c[i + 1], i, part];
  }
  nearVertex(px, py) {
    let best = null, bd = HIT;
    for (const [nr, x, y] of this.vertices()) {
      const [sx, sy] = this.map.toScreen(x, y);
      const dd = Math.hypot(sx - px, sy - py);
      if (dd < bd) { bd = dd; best = { nr, x, y }; }
    }
    return best;
  }
  nearSegment(px, py) {
    let best = null, bd = HIT, prev = null;
    for (const [nr, x, y, i] of this.vertices()) {
      const b = this.map.toScreen(x, y);
      if (i > 0 && prev) {
        const [ax, ay] = prev, dx = b[0] - ax, dy = b[1] - ay;
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
        const dd = Math.hypot(ax + t * dx - px, ay + t * dy - py);
        if (dd < bd) { bd = dd; best = { before: nr }; }
      }
      prev = b;
    }
    return best;
  }

  key(e) {
    if (e.key === ' ' && e.target === this.map.over) { this.space = e.type === 'keydown'; e.preventDefault(); addEventListener('keyup', () => { this.space = false; }, { once: true }); return; }
    if (e.target.closest?.('input,textarea,select,.modal')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') {
      if (this.sketch.length) { this.sketch = []; this.done = false; this.app.persist(); } else if (this.edit) this.setEdit(null);
      else if (this.name !== 'pan') this.set('pan');
      this.highlight = [];
      this.map.draw();
    } else if (e.key === 'Enter' && SKETCH[this.name]) this.run(() => this.finish());
    else if (e.key === 'Backspace' && this.sketch.length) { this.sketch.pop(); this.map.draw(); } else if (e.key === 'Delete' || e.key === 'Backspace') {
      if (this.name === 'vertex' && this.edit && this.active >= 0) {
        const nr = this.active;
        this.run(async () => this.setEdit(await this.app.op('deleteVertex', { layer: this.edit.layer, fid: this.edit.fid, nr })));
      } else this.app.deleteSelected();
    } else if (mod && e.key.toLowerCase() === 'z') e.shiftKey ? this.app.redo() : this.app.undo();
    else if (mod && e.key.toLowerCase() === 'y') this.app.redo();
    else if (!mod && !e.altKey && (e.key === '+' || e.key === '=')) this.map.zoomAt(0.5);
    else if (!mod && !e.altKey && e.key === '-') this.map.zoomAt(2);
    else if (e.target === this.map.over && e.key.startsWith('Arrow')) { const s = 80; this.map.panBy(e.key === 'ArrowLeft' ? s : e.key === 'ArrowRight' ? -s : 0, e.key === 'ArrowUp' ? s : e.key === 'ArrowDown' ? -s : 0); this.map.request(150); } else return;
    e.preventDefault();
  }

  // ---------- lớp phủ ----------
  paint(o) {
    const m = this.map, d = this.drag;
    if (this.highlight.length) strokePaths(o, m, this.highlight, '#ff3b30', 'rgba(255,59,48,.15)');
    if (d?.moved && !d.pan && (this.name === 'zoomBox' || this.name === 'select')) {
      o.fillStyle = 'rgba(10,132,255,.12)';
      o.strokeStyle = BLUE;
      o.lineWidth = 1;
      o.fillRect(d.x0, d.y0, d.x - d.x0, d.y - d.y0);
      o.strokeRect(d.x0 + 0.5, d.y0 + 0.5, d.x - d.x0, d.y - d.y0);
    }
    if (d?.moved && this.name === 'move' && !d.pan) {
      o.strokeStyle = BLUE; o.lineWidth = 2; o.beginPath(); o.moveTo(d.x0, d.y0); o.lineTo(d.x, d.y); o.stroke();
    }
    if (this.sketch.length) {
      const pts = this.sketch.map((p) => m.toScreen(...p));
      const live = this.done || !this.cursor ? [] : [this.snapPt ? m.toScreen(this.snapPt.x, this.snapPt.y) : m.toScreen(...this.cursor)];
      const poly = this.name === 'area' || (this.name === 'add' && this.app.activeGeom() === 'polygon');
      o.beginPath();
      [...pts, ...live].forEach(([x, y], i) => (i ? o.lineTo(x, y) : o.moveTo(x, y)));
      if (poly) { o.closePath(); o.fillStyle = 'rgba(10,132,255,.15)'; o.fill(); }
      o.strokeStyle = '#fff'; o.lineWidth = 4; o.stroke();
      o.strokeStyle = BLUE; o.lineWidth = 2; o.stroke();
      for (const [x, y] of pts) box(o, x, y, 5, '#fff', BLUE);
    }
    if (this.edit) this.paintEdit(o);
    if (this.snapPt && this.snapping()) {
      const [x, y] = m.toScreen(this.snapPt.x, this.snapPt.y);
      o.strokeStyle = '#d6219c'; o.lineWidth = 2; o.beginPath();
      if (this.snapPt.vertex) o.rect(x - 7, y - 7, 14, 14); else { o.moveTo(x - 7, y - 7); o.lineTo(x + 7, y + 7); o.moveTo(x + 7, y - 7); o.lineTo(x - 7, y + 7); }
      o.stroke();
    }
  }

  paintEdit(o) {
    const m = this.map, d = this.drag;
    let parts = this.edit.parts;
    if (d?.vertex != null && d.moved) {
      // Xem trước đỉnh đang kéo, kể cả điểm trùng đầu/cuối vòng.
      const to = this.snapPt ? [this.snapPt.x, this.snapPt.y] : m.toMap(d.x, d.y);
      let base = 0;
      parts = parts.map((p) => {
        const n = p.c.length / 2, i = d.vertex - base;
        base += n;
        if (i < 0 || i >= n) return p;
        const c = p.c.slice();
        const at = p.t === 'a' && (i === 0 || i === n - 1) ? [0, n - 1] : [i];
        for (const k of at) { c[k * 2] = to[0]; c[k * 2 + 1] = to[1]; }
        return { ...p, c };
      });
    }
    strokePaths(o, m, parts, BLUE, 'rgba(10,132,255,.1)');
    let nr = 0;
    for (const p of parts) {
      for (let i = 0; i < p.c.length; i += 2, nr++) {
        const [x, y] = m.toScreen(p.c[i], p.c[i + 1]);
        if (x < -9 || y < -9 || x > m.w + 9 || y > m.h + 9) continue;
        box(o, x, y, nr === this.active ? 9 : 7, nr === this.active ? '#ff3b30' : '#fff', BLUE);
      }
    }
  }
}

function box(o, x, y, s, fill, stroke) {
  o.fillStyle = fill;
  o.strokeStyle = stroke;
  o.lineWidth = 1.5;
  o.beginPath();
  o.rect(x - s / 2, y - s / 2, s, s);
  o.fill();
  o.stroke();
}
