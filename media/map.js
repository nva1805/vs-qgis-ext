// Khung bản đồ: chỉ vẽ ảnh do lõi QGIS trả về, cộng lớp phủ (chọn, vẽ dở, đỉnh).
// Kéo/phóng dùng lại ảnh cũ ngay lập tức rồi mới yêu cầu ảnh mới, nên luôn mượt.
import { t } from './l10n.js';
import { h } from './ui.js';

export class MapView {
  /** @param {{ op: (name: string, args?: any) => Promise<any>, onView: () => void, onMove: (p: number[]) => void }} api */
  constructor(api) {
    this.api = api;
    this.base = h('canvas');
    this.over = h('canvas.over', { tabIndex: 0, 'aria-label': t('Map') });
    this.el = h('div.map', null, this.base, this.over);
    this.view = null; // { cx, cy, res } – res: đơn vị bản đồ trên 1 px CSS
    this.pendingExtent = null;
    this.frame = null;
    this.background = '#ffffff';
    this.w = this.h = 0;
    this.seq = 0;
    this.scale = 0;
    this.rendering = false;
    this.history = [];
    this.hpos = -1;
    this.painters = [];
    this.raf = 0;
    this.anim = null;
    new ResizeObserver(() => this.resize()).observe(this.el);
    this.over.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
  }

  resize() {
    const r = this.el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    this.dpr = devicePixelRatio || 1;
    this.w = r.width;
    this.h = r.height;
    for (const c of [this.base, this.over]) { c.width = Math.round(r.width * this.dpr); c.height = Math.round(r.height * this.dpr); }
    if (this.pendingExtent) { const [e, pad] = this.pendingExtent; this.pendingExtent = null; this.setExtent(e, pad); }
    this.draw();
    this.request(120);
  }

  toScreen(x, y) { const v = this.view; return [(x - v.cx) / v.res + this.w / 2, this.h / 2 - (y - v.cy) / v.res]; }
  toMap(px, py) { const v = this.view; return [v.cx + (px - this.w / 2) * v.res, v.cy - (py - this.h / 2) * v.res]; }
  extent() { const [x0, y1] = this.toMap(0, 0); const [x1, y0] = this.toMap(this.w, this.h); return [x0, y0, x1, y1]; }

  setExtent(e, pad = 1.05) {
    if (!e || e.some((v) => !Number.isFinite(v))) return;
    if (!this.w) { this.pendingExtent = [e, pad]; return; }
    let [w, ht] = [e[2] - e[0], e[3] - e[1]];
    const min = Math.max(1e-7, Math.abs(e[0]) * 1e-9, this.geographic ? 0.0005 : 20); // một điểm vẫn có khung nhìn hợp lý
    if (w < min && ht < min) w = ht = min;
    this.view = { cx: (e[0] + e[2]) / 2, cy: (e[1] + e[3]) / 2, res: Math.max(w / this.w, ht / this.h) * pad };
    this.changed(0);
  }

  changed(delay) { this.draw(); this.api.onView(); this.request(delay); }

  wheel(e) {
    e.preventDefault();
    if (!this.view) return;
    const step = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    this.zoomAt(2 ** (Math.max(-300, Math.min(300, step)) / (e.ctrlKey ? 100 : 180)), e.offsetX, e.offsetY);
  }

  zoomAt(factor, px = this.w / 2, py = this.h / 2) {
    const goal = Math.max(1e-9, Math.min(1e7, (this.anim?.goal ?? this.view.res) * factor));
    const [mx, my] = this.toMap(px, py);
    this.anim = { goal, from: this.view.res, t0: performance.now(), px, py, mx, my };
    this.request(140);
    this.tick();
  }

  tick() {
    const a = this.anim;
    if (!a) return;
    const k = Math.min(1, (performance.now() - a.t0) / 110);
    const res = a.from * (a.goal / a.from) ** (1 - (1 - k) ** 2);
    this.view = { res, cx: a.mx - (a.px - this.w / 2) * res, cy: a.my + (a.py - this.h / 2) * res };
    if (k >= 1) { this.anim = null; this.changed(90); return; }
    this.draw();
    requestAnimationFrame(() => this.tick());
  }

  panBy(dx, dy) {
    this.anim = null;
    this.view.cx -= dx * this.view.res;
    this.view.cy += dy * this.view.res;
    this.draw();
    if (!this.covered()) this.request(180, true); // sắp lộ vùng trống: vẽ ngay khi đang kéo
  }

  covered() {
    const f = this.frame;
    if (!f) return false;
    const e = this.extent();
    return f.ext[0] <= e[0] && f.ext[1] <= e[1] && f.ext[2] >= e[2] && f.ext[3] >= e[3];
  }

  /** Gộp nhiều yêu cầu vẽ; `throttle` giữ nhịp đều thay vì dời mãi. */
  request(delay = 80, throttle = false) {
    if (throttle && this.timer) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = 0; this.render(); }, delay);
  }

  async render() {
    if (!this.view || !this.w || document.hidden) return;
    if (this.anim) { this.request(60); return; }
    const seq = ++this.seq;
    this.rendering = true;
    this.api.onView();
    this.remember();
    try {
      await this.api.op('render', { extent: this.extent(), w: this.w * this.dpr, h: this.h * this.dpr, dpr: this.dpr, seq });
    } catch (e) { if (seq === this.seq) { this.rendering = false; this.api.onView(e); } }
  }

  /** Ảnh xem trước chỉ cần khi ảnh cũ không còn phủ kín ở cùng tỷ lệ, để không chớp trắng. */
  wanted(msg) {
    if (msg.seq !== this.seq) return false;
    const old = this.frame;
    return !(msg.partial && old && !old.partial && this.covered() && Math.abs((msg.extent[2] - msg.extent[0]) / (old.ext[2] - old.ext[0]) - 1) < 0.02);
  }

  async onFrame(msg, bin) {
    if (this.wanted(msg)) this.show(msg, await createImageBitmap(new Blob([bin], { type: msg.mime })));
  }

  /** Nhận ảnh đã dựng, từ lõi QGIS hoặc từ bộ vẽ của chế độ nhẹ. */
  show(msg, bmp) {
    if (msg.seq !== this.seq || (this.frame?.seq === msg.seq && !this.frame.partial && msg.partial)) { bmp.close(); return; }
    this.frame?.bmp.close(); // trả bộ nhớ ngay, không chờ GC
    this.frame = { bmp, ext: msg.extent, seq: msg.seq, partial: msg.partial };
    this.scale = msg.scale;
    this.scaleRes = (msg.extent[2] - msg.extent[0]) / bmp.width * this.dpr;
    if (!msg.partial) { this.rendering = false; this.lastMs = msg.ms; }
    this.api.onView();
    this.draw();
  }

  currentScale() { return this.scaleRes ? this.scale * this.view.res / this.scaleRes : 0; }
  setScale(s) { const c = this.currentScale(); if (c && s > 0) { this.view.res *= s / c; this.changed(0); } }

  remember() {
    const v = this.view, c = this.history[this.hpos];
    if (c && c.cx === v.cx && c.cy === v.cy && c.res === v.res) return;
    this.history = [...this.history.slice(Math.max(0, this.hpos - 30), this.hpos + 1), { ...v }];
    this.hpos = this.history.length - 1;
  }
  go(d) { const v = this.history[this.hpos + d]; if (v) { this.hpos += d; this.view = { ...v }; this.changed(0); } }

  draw() { this.raf ||= requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }

  paint() {
    const c = this.base.getContext('2d', { alpha: false });
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = this.background;
    c.fillRect(0, 0, this.base.width, this.base.height);
    const o = this.over.getContext('2d');
    o.setTransform(1, 0, 0, 1, 0, 0);
    o.clearRect(0, 0, this.over.width, this.over.height);
    if (!this.view) return;
    const f = this.frame;
    if (f) {
      const d = this.dpr;
      const [x0, y0] = this.toScreen(f.ext[0], f.ext[3]);
      const [x1, y1] = this.toScreen(f.ext[2], f.ext[1]);
      const same = Math.abs((x1 - x0) * d - f.bmp.width) < 1.5; // đúng tỷ lệ: căn theo pixel để nét không nhoè
      c.imageSmoothingEnabled = !same;
      if (same) c.drawImage(f.bmp, Math.round(x0 * d), Math.round(y0 * d));
      else c.drawImage(f.bmp, x0 * d, y0 * d, (x1 - x0) * d, (y1 - y0) * d);
    }
    o.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    for (const p of this.painters) p(o, this);
  }
}

/** Vẽ danh sách hình [{t:'p'|'l'|'a', c:[x,y,…]}]. */
export function strokePaths(o, map, paths, color, fill) {
  o.lineWidth = 2;
  o.strokeStyle = color;
  o.lineJoin = 'round';
  o.beginPath();
  for (const p of paths) {
    if (p.t === 'p') { const [x, y] = map.toScreen(p.c[0], p.c[1]); o.moveTo(x + 7, y); o.arc(x, y, 7, 0, 7); continue; }
    for (let i = 0; i < p.c.length; i += 2) { const [x, y] = map.toScreen(p.c[i], p.c[i + 1]); i ? o.lineTo(x, y) : o.moveTo(x, y); }
  }
  if (fill && paths.some((p) => p.t === 'a')) { o.fillStyle = fill; o.fill('evenodd'); }
  o.stroke();
}
