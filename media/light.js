// Vẽ dữ liệu của lõi nhẹ lên canvas ngoài màn hình, chia nhỏ theo nhịp 8 ms để giao diện không khựng.
export class LightCanvas {
  /** @param {(msg: any, bmp: ImageBitmap) => void} onFrame @param {() => number} current */
  constructor(onFrame, current) { this.onFrame = onFrame; this.current = current; this.queue = []; this.busy = false; }

  push(msg, bin) {
    if (msg.first) this.queue = this.queue.filter((q) => q[0].seq === msg.seq);
    this.queue.push([msg, bin]);
    if (!this.busy) { this.busy = true; this.run().catch((e) => console.error(e)).finally(() => { this.busy = false; }); }
  }

  async run() {
    let t = performance.now();
    const pause = async () => { if (performance.now() - t > 8) { await new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }); t = performance.now(); } };
    while (this.queue.length) {
      const [m, bin] = this.queue.shift();
      if (m.seq !== this.current()) continue;
      if (m.first) {
        this.info = m;
        this.cv = new OffscreenCanvas(m.w, m.h);
        this.c = this.cv.getContext('2d', { alpha: false });
        this.c.fillStyle = m.background;
        this.c.fillRect(0, 0, m.w, m.h);
        this.shown = performance.now();
        continue;
      }
      if (!this.cv || this.info.seq !== m.seq) continue;
      if (m.img) await this.image(m.img, bin);
      else if (bin?.length) { if (!await this.shapes(m, bin, pause)) continue; }
      if (m.texts) for (const x of m.texts) { this.text(x); await pause(); }
      if (m.done) this.onFrame({ ...this.info, partial: false, ms: m.ms, error: m.error, zoomIn: m.zoomIn }, this.cv.transferToImageBitmap());
      else if (performance.now() - this.shown > 400) { this.shown = performance.now(); this.onFrame({ ...this.info, partial: true }, await createImageBitmap(this.cv)); }
      await pause();
    }
  }

  async image(i, bin) {
    let b;
    try { b = i.rgba ? await createImageBitmap(new ImageData(new Uint8ClampedArray(bin.buffer, bin.byteOffset, bin.byteLength), i.w, i.h)) : await createImageBitmap(new Blob([bin], { type: i.mime })); } catch { return; }
    const c = this.c, [x0, y0, x1, y1, x2, y2] = i.quad;
    c.save();
    c.globalAlpha = i.alpha;
    // Nới nửa điểm ảnh để các ô nền liền nhau không hở.
    const e = i.rgba ? 0 : 0.5;
    c.setTransform((x1 - x0) / b.width, (y1 - y0) / b.width, (x2 - x0) / b.height, (y2 - y0) / b.height, x0, y0);
    c.drawImage(b, 0, 0, b.width + e, b.height + e);
    c.restore();
    b.close();
  }

  async shapes(m, bin, pause) {
    const n = new DataView(bin.buffer, bin.byteOffset).getUint32(0, true);
    const raw = bin.byteOffset % 4 ? bin.slice() : bin; // Int32Array cần căn 4 byte
    const ops = new Int32Array(raw.buffer, raw.byteOffset + 4, n), xy = new Float32Array(raw.buffer, raw.byteOffset + 4 + n * 4);
    const c = this.c;
    let k = 0, last = -1, s = null, count = 0;
    c.save();
    for (let i = 0; i < n;) {
      const si = ops[i++], type = ops[i++], parts = ops[i++];
      if (si !== last) {
        last = si;
        s = m.styles[si];
        if (s.f) c.fillStyle = s.f;
        if (s.s) c.strokeStyle = s.s;
        c.lineWidth = Math.max(1, s.w || 0); // QGIS vẽ nét 0 thành nét mảnh 1 px
        c.setLineDash(s.d || []);
        c.lineCap = s.c === 'round' ? 'round' : s.c === 'square' ? 'square' : 'butt';
        c.lineJoin = s.j === 'round' ? 'round' : s.j === 'miter' ? 'miter' : 'bevel';
      }
      if (type === 4) { const f = c.fillStyle; c.fillStyle = s.s || s.f || '#0000'; c.fillRect(Math.floor(xy[k]), Math.floor(xy[k + 1]), 1.5, 1.5); c.fillStyle = f; i++; k += 2; } else if (type === 1) { for (let q = ops[i++]; q > 0; q--) this.marker(s, xy[k++], xy[k++]); } else {
        c.beginPath();
        for (let p = 0; p < parts; p++) {
          const len = ops[i++];
          c.moveTo(xy[k], xy[k + 1]);
          for (let q = 1; q < len; q++) c.lineTo(xy[k + q * 2], xy[k + q * 2 + 1]);
          k += len * 2;
          if (type === 3) c.closePath();
        }
        if (type === 3 && s.f) c.fill('evenodd');
        if (s.s) c.stroke();
      }
      if ((++count & 127) === 0) { await pause(); if (m.seq !== this.current()) { c.restore(); return false; } }
    }
    c.restore();
    return true;
  }

  marker(s, x, y) {
    const c = this.c, r = s.z / 2;
    c.beginPath();
    if (s.r || !/^(circle|square)$/.test(s.m)) {
      c.save();
      c.translate(x, y);
      c.rotate(s.r * Math.PI / 180);
      const poly = (pts) => pts.forEach(([a, b], i) => (i ? c.lineTo(a * r, b * r) : c.moveTo(a * r, b * r)));
      const ngon = (n, inner) => poly(Array.from({ length: inner ? n * 2 : n }, (_, i) => { const a = i * Math.PI * 2 / (inner ? n * 2 : n) - Math.PI / 2, q = inner && i % 2 ? inner : 1; return [Math.cos(a) * q, Math.sin(a) * q]; }));
      switch (s.m) {
        case 'square': case 'rectangle': c.rect(-r, -r, 2 * r, 2 * r); break;
        case 'diamond': poly([[0, -1], [1, 0], [0, 1], [-1, 0]]); c.closePath(); break;
        case 'triangle': case 'equilateral_triangle': poly([[0, -1], [1, 1], [-1, 1]]); c.closePath(); break;
        case 'pentagon': ngon(5); c.closePath(); break;
        case 'hexagon': ngon(6); c.closePath(); break;
        case 'star': ngon(5, 0.38); c.closePath(); break;
        case 'cross': poly([[-1, 0], [1, 0]]); c.moveTo(0, -r); c.lineTo(0, r); break;
        case 'cross2': poly([[-1, -1], [1, 1]]); c.moveTo(-r, r); c.lineTo(r, -r); break;
        case 'cross_fill': poly([[-1, -0.2], [-0.2, -0.2], [-0.2, -1], [0.2, -1], [0.2, -0.2], [1, -0.2], [1, 0.2], [0.2, 0.2], [0.2, 1], [-0.2, 1], [-0.2, 0.2], [-1, 0.2]]); c.closePath(); break;
        case 'line': poly([[0, -1], [0, 1]]); break;
        case 'arrow': poly([[0, -1], [0.5, -0.5], [0.25, -0.5], [0.25, 1], [-0.25, 1], [-0.25, -0.5], [-0.5, -0.5]]); c.closePath(); break;
        default: c.arc(0, 0, r, 0, 7);
      }
      c.restore();
    } else if (s.m === 'square') c.rect(x - r, y - r, 2 * r, 2 * r);
    else c.arc(x, y, r, 0, 7);
    if (s.f) c.fill();
    if (s.s) c.stroke();
  }

  text(x) {
    if (!x.c) return;
    const c = this.c;
    c.save();
    c.translate(x.x, x.y);
    if (x.r) c.rotate(x.r * Math.PI / 180);
    c.font = `${x.i ? 'italic ' : ''}${x.b ? 'bold ' : ''}${x.z}px "${String(x.f || '').replace(/["\\]/g, '')}", sans-serif`;
    c.textBaseline = 'middle';
    const lh = x.z * 1.2;
    x.t.forEach((s, i) => {
      const left = -c.measureText(s).width * x.ax, top = (i + 0.5 - x.ay * x.t.length) * lh;
      if (x.h && x.hc) { c.strokeStyle = x.hc; c.lineWidth = x.h * 2; c.lineJoin = 'round'; c.strokeText(s, left, top); }
      c.fillStyle = x.c;
      c.fillText(s, left, top);
    });
    c.restore();
  }
}
