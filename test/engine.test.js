// Chạy: npm test  — kiểm tra lõi với QGIS thật, chỉ dùng dữ liệu tự tạo trong thư mục tạm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const l10n = require('../src/l10n');
l10n.setLanguage('vi');
const { Engine } = require('../src/engine');
const { locate } = require('../src/locate');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsqgis ế '));
const f = (n) => path.join(dir, n);
const eng = new Engine(async () => { const r = await locate({ configured: process.env.QGIS_PATH }); return { ...r, mode: 'qgis', installs: r.installs.slice(0, 1) }; });
const frames = [];
const events = [];
eng.on('event', (m, b) => { events.push(m); if (m.ev === 'frame') frames.push([m, Buffer.from(b)]); });
eng.on('log', (s) => process.env.VERBOSE && process.stderr.write(s));
const R = (op, args) => eng.request('d', op, args);
const wait = async (fn, ms = 15000) => { const t = Date.now(); for (;;) { const r = fn(); if (r) return r; if (Date.now() - t > ms) throw new Error('hết giờ: ' + fn); await new Promise((r) => setTimeout(r, 10)); } };
let seq = 0;
const render = async (extent, w = 400, h = 300) => { const s = ++seq; await R('render', { extent, w, h, dpr: 1, seq: s }); return wait(() => frames.find(([m]) => m.seq === s && !m.partial)); };
const layerOf = async (i = 0) => (await R('state')).tree.filter((n) => n.kind === 'layer')[i];

const PRJ = f('dự án.qgz');
let poly, pt;

test.after(async () => {
  const p = eng.proc;
  const gone = new Promise((r) => (p ? p.on('exit', r) : r()));
  eng.stop();
  await gone; // tiến trình phải tự thoát khi stdin đóng
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('tạo và mở project mới', async () => {
  await eng.request('tmp', 'session.create', { path: PRJ, crs: 'EPSG:3405' });
  const s = await R('session.open', { path: PRJ });
  assert.equal(s.crs.id, 'EPSG:3405');
  assert.deepEqual(s.tree, []);
});

test('file .qgz rỗng mở như project mới', async () => {
  fs.writeFileSync(f('rong.qgz'), '');
  const s = await eng.request('e', 'session.open', { path: f('rong.qgz') });
  assert.equal(s.crs.id, 'EPSG:4326');
  await eng.request('e', 'save', {});
  assert.ok(fs.statSync(f('rong.qgz')).size > 0);
  await eng.request('e', 'session.close');
});

test('project hỏng báo lỗi rõ', async () => {
  fs.writeFileSync(f('hong.qgz'), 'không phải zip');
  await assert.rejects(eng.request('h', 'session.open', { path: f('hong.qgz') }), /không đọc được/);
});

test('tạo lớp, trùng tên bị chặn', async () => {
  const fields = [{ name: 'TEN', type: 'text' }, { name: 'SO', type: 'int' }, { name: 'DT', type: 'real' }, { name: 'NGAY', type: 'date' }];
  poly = await R('createLayer', { path: f('dl.gpkg'), name: 'thửa', geom: 'polygon', crs: 'EPSG:3405', fields });
  pt = await R('createLayer', { path: f('dl.gpkg'), name: 'mốc', geom: 'point', crs: 'EPSG:3405', fields });
  await assert.rejects(R('createLayer', { path: f('dl.gpkg'), name: 'mốc', geom: 'point', crs: 'EPSG:3405', fields }), /đã có lớp/);
  await R('createLayer', { path: f('duong.shp'), name: 'đường', geom: 'line', crs: 'EPSG:4326', fields });
});

test('vẽ, sửa đỉnh, cắt, gộp, undo', async () => {
  await assert.rejects(R('addFeature', { layer: poly, pts: [[0, 0], [1, 1], [1, 0]] }), /chưa bật chỉnh sửa/);
  await R('editStart', { layer: poly });
  const X = 500000, Y = 1700000;
  const a = await R('addFeature', { layer: poly, pts: [[X, Y], [X + 100, Y], [X + 100, Y + 100], [X, Y + 100]] });
  assert.equal(a.warn, '');
  assert.match((await R('feature', { layer: poly, fid: a.fid })).attrs[0].value, /tự sinh/);
  const bow = await R('addFeature', { layer: poly, pts: [[X + 300, Y], [X + 400, Y + 100], [X + 400, Y], [X + 300, Y + 100]] });
  assert.match(bow.warn, /tự cắt/);
  await R('undo', { layer: poly });
  let v = await R('vertices', { layer: poly, fid: a.fid });
  assert.equal(v.parts[0].c.length, 10);
  v = await R('moveVertex', { layer: poly, fid: a.fid, nr: 0, x: X - 10, y: Y - 10 });
  assert.deepEqual(v.parts[0].c.slice(0, 2), v.parts[0].c.slice(-2)); // vòng vẫn khép kín
  assert.equal(v.parts[0].c[0], X - 10);
  v = await R('insertVertex', { layer: poly, fid: a.fid, before: 1, x: X + 50, y: Y - 5 });
  assert.equal(v.parts[0].c.length, 12);
  v = await R('deleteVertex', { layer: poly, fid: a.fid, nr: 1 });
  assert.equal(v.parts[0].c.length, 10);
  await R('split', { layer: poly, pts: [[X + 50, Y - 50], [X + 50, Y + 150]] });
  await assert.rejects(R('split', { layer: poly, pts: [[0, 0], [1, 1]] }), /không cắt qua/);
  await R('selectAll', { layer: poly });
  let t = await R('tableOpen', { layer: poly });
  assert.equal(t.count, 2);
  await R('merge', { layer: poly });
  t = await R('tableOpen', { layer: poly });
  assert.equal(t.count, 1);
  await R('undo', { layer: poly });
  t = await R('tableOpen', { layer: poly });
  assert.equal(t.count, 2);
});

test('thuộc tính, tính trường, kiểm tra kiểu', async () => {
  let t = await R('tableOpen', { layer: poly });
  const i = Object.fromEntries(t.fields.map((x, k) => [x.name, k]));
  const { rows } = await R('tableRows', { tid: t.tid, start: 0, n: 100 });
  await R('setAttr', { layer: poly, fid: rows[0][0], index: i.TEN, value: 'Thửa số 1 – ấp Đông' });
  assert.equal((await R('setAttr', { layer: poly, fid: rows[0][0], index: i.DT, value: '1,5' })).value, 1.5);
  assert.equal((await R('setAttr', { layer: poly, fid: rows[0][0], index: i.NGAY, value: '2026-12-24' })).value, '2026-12-24');
  await assert.rejects(R('setAttr', { layer: poly, fid: rows[0][0], index: i.SO, value: 'abc' }), /không hợp/);
  assert.equal((await R('calcField', { layer: poly, name: 'DT', expr: '$area' })).count, 2);
  assert.equal((await R('calcField', { layer: poly, name: 'SO', expr: '@row_number' })).count, 2);
  await assert.rejects(R('calcField', { layer: poly, name: 'DT', expr: '1 +' }), /cú pháp/);
  await R('addField', { layer: poly, name: 'ghi chú', type: 'text' });
  t = await R('tableOpen', { layer: poly, sort: 'DT', desc: true });
  const r = (await R('tableRows', { tid: t.tid, start: 0, n: 10 })).rows;
  assert.ok(r[0][2][i.DT] >= r[1][2][i.DT]);
  assert.equal((await R('tableOpen', { layer: poly, filter: '"TEN" like \'Thửa%\'' })).count, 1);
});

test('sao lưu kèm chỉnh sửa dở và khôi phục đúng; lưu ghi cả dữ liệu lẫn project', async () => {
  await R('backup', { path: f('bk0.qgz') });
  assert.ok(fs.existsSync(f('bk0.qgz.edits.json')));
  const rows = async (s) => { const t = await eng.request(s, 'tableOpen', { layer: poly, sort: 'SO' }); return [t.fields.map((x) => x.name), (await eng.request(s, 'tableRows', { tid: t.tid, start: 0, n: 9 })).rows.map((r) => r[2].slice(1))]; };
  const back = await eng.request('bk', 'session.open', { path: PRJ, backup: f('bk0.qgz') });
  assert.deepEqual(back.lost, []);
  assert.deepEqual(await rows('bk'), await rows('d'));
  assert.deepEqual(await eng.request('bk', 'extent', { layer: poly }), await R('extent', { layer: poly }));
  await eng.request('bk', 'session.close');
  assert.deepEqual(await R('save', {}), { ok: true });
  await R('backup', { path: f('bk.qgz') });
  assert.equal((await R('state')).path, PRJ);
  await R('editStop', { layer: poly, save: true });
  const s = await eng.request('d2', 'session.open', { path: PRJ });
  assert.equal(s.tree.length, 3);
  assert.ok(s.tree.every((n) => n.valid));
  await eng.request('d2', 'session.close');
});

test('file bị phần mềm khác đổi thì hỏi trước khi ghi đè', async () => {
  fs.utimesSync(PRJ, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(await R('save', {}), { conflict: true });
  assert.deepEqual(await R('save', { force: true }), { ok: true });
});

test('render, identify, chọn, bắt điểm, đo', async () => {
  const ext = await R('extent', { layer: poly });
  const [m, img] = await render([ext[0] - 20, ext[1] - 20, ext[0] + 140, ext[1] + 100]);
  assert.equal(m.mime, 'image/png');
  assert.equal(img.toString('latin1', 1, 4), 'PNG');
  const hit = await R('identify', { x: 500020, y: 1700050, tol: 1, layer: null });
  assert.equal(hit.length, 1);
  assert.match(hit[0].derived[0][1], /m²/);
  assert.equal((await R('selectRect', { layer: poly, rect: [500019, 1700049, 500021, 1700051], click: true })).count, 1);
  assert.equal((await R('selectExpr', { layer: poly, expr: '"SO" > 0' })).count, 2);
  const s = await R('snap', { x: 499990.4, y: 1699990.4 });
  assert.ok(s && s.vertex && Math.abs(s.x - 499990) < 1e-6);
  assert.match((await R('measure', { pts: [[500000, 1700000], [500100, 1700000]] })).text, / m$/);
});

test('yêu cầu vẽ mới huỷ yêu cầu cũ', async () => {
  const e = [499900, 1699900, 500300, 1700200];
  const a = seq + 1;
  for (let i = 0; i < 8; i++) R('render', { extent: e, w: 1200, h: 900, dpr: 1, seq: ++seq });
  await wait(() => frames.find(([m]) => m.seq === seq && !m.partial));
  assert.ok(frames.filter(([m]) => m.seq >= a && !m.partial).length < 8);
});

test('kiểu hiển thị: đơn, phân loại, phân cấp, nhãn', async () => {
  let s = await R('setStyle', { layer: poly, patch: { symbol: { color: [255, 0, 0, 0.5], stroke: [0, 0, 255, 1], width: 1.2 } } });
  assert.deepEqual(s.symbol.color, [255, 0, 0, 0.5]);
  s = await R('setStyle', { layer: poly, patch: { renderer: { type: 'categorized', field: 'SO', ramp: 'Spectral' } } });
  assert.equal(s.classes.length, 3);
  s = await R('setStyle', { layer: poly, patch: { classColor: { index: 0, color: [1, 2, 3, 1] } } });
  assert.deepEqual(s.classes[0].color, [1, 2, 3, 1]);
  s = await R('setStyle', { layer: poly, patch: { renderer: { type: 'graduated', field: 'DT', classes: 2, method: 'equal', ramp: 'Reds' } } });
  assert.equal(s.classes.length, 2);
  await assert.rejects(R('setStyle', { layer: poly, patch: { renderer: { type: 'graduated', field: 'TEN' } } }), /trường số/);
  s = await R('setStyle', { layer: poly, patch: { labels: { on: true, field: 'TEN', size: 12, buffer: 1 } } });
  assert.equal(s.labels.size, 12);
  s = await R('setStyle', { layer: poly, patch: { labels: { color: [9, 9, 9, 1] } } });
  assert.equal(s.labels.field, 'TEN');
  assert.ok((await R('ramps')).length > 10);
  await R('saveQml', { layer: poly, path: f('k.qml') });
  await R('loadQml', { layer: poly, path: f('k.qml') });
});

test('cây lớp: nhóm, di chuyển, đổi tên, xoá', async () => {
  await R('addGroup', { name: 'Nhóm A' });
  await R('move', { node: poly, parent: 'G:0', index: 0 });
  let s = await R('state');
  assert.equal(s.tree[0].children[0].id, poly);
  await new Promise((r) => setTimeout(r, 50)); // cầu nối cây lớp dọn dẹp trễ một nhịp
  assert.ok((await R('layerProps', { layer: poly })).valid);
  await assert.rejects(R('move', { node: 'G:0', parent: 'G:0', index: 0 }), /chính nó/);
  await R('rename', { node: poly, name: 'Thửa đất' });
  await R('duplicate', { layer: pt });
  await R('addGroup', { name: 'Xoá tôi' });
  await R('remove', { node: 'G:0' });
  s = await R('state');
  assert.equal(s.tree[0].children[0].name, 'Thửa đất');
  assert.equal(s.tree.length, 4);
});

test('hệ toạ độ', async () => {
  const c = await R('crsSearch', { q: 'VN-2000' });
  assert.ok(c.length > 10);
  assert.equal((await R('crsSearch', { q: '4326' }))[0].id, 'EPSG:4326');
  const r = await R('setCrs', { crs: 'EPSG:4326' });
  assert.ok(r.extent[0] > 100 && r.extent[0] < 110);
  await R('setCrs', { crs: 'EPSG:3405' });
  await assert.rejects(R('setCrs', { crs: 'EPSG:abc' }), /không hợp lệ/);
});

test('thêm CSV, file nhiều lớp con, file sai', async () => {
  fs.writeFileSync(f('điểm đo.csv'), 'ten;x;y\nA;500010;1700010\nB;500020;1700020\n');
  assert.deepEqual((await R('csvFields', { path: f('điểm đo.csv') })).fields, ['ten', 'x', 'y']);
  const id = await R('addCsv', { path: f('điểm đo.csv'), x: 'x', y: 'y', crs: 'EPSG:3405' });
  assert.equal((await R('layerProps', { layer: id })).count, 2);
  const r = await R('addFiles', { paths: [f('dl.gpkg'), f('hong.qgz')] });
  assert.equal(r.choices.length, 2);
  assert.equal(r.errors.length, 1);
  assert.equal((await R('addSublayers', { keys: [r.choices[0].key] })).added.length, 1);
});

test('xuất lớp, công cụ xử lý, in ấn', async () => {
  for (const n of ['x.shp', 'x.geojson', 'x.csv', 'x.dxf', 'x.gpkg', 'x.kml']) {
    await R('exportLayer', { layer: poly, path: f(n) });
    assert.ok(fs.statSync(f(n)).size > 0, n);
  }
  assert.ok(JSON.parse(fs.readFileSync(f('x.geojson'), 'utf8')).features[0].geometry.coordinates.flat(3)[0] < 110);
  await assert.rejects(R('exportLayer', { layer: poly, path: f('dl.gpkg') }), /đang được dùng/);
  const b = await R('runAlg', { alg: 'buffer', params: { INPUT: poly, DISTANCE: 5, DISSOLVE: true }, path: f('buf.gpkg'), name: 'đệm' });
  assert.equal(b.count, 1);
  for (const a of await R('algorithms')) {
    if (['buffer', 'polygonize'].includes(a.id)) continue;
    const p = {};
    for (const s of a.params) p[s.key] = s.type === 'layer' ? poly : s.type === 'layers' ? [poly, b.layer] : s.type === 'crs' ? 'EPSG:4326' : s.default;
    if (p.OVERLAY) p.OVERLAY = b.layer;
    await R('runAlg', { alg: a.id, params: p, path: f(a.id + '.gpkg'), name: a.id });
  }
  await render([499900, 1699900, 500300, 1700200]);
  await R('exportImage', { path: f('a.png'), dpi: 150 });
  assert.ok(fs.existsSync(f('a.pgw')));
  await R('createLayout', { name: 'In 1', title: 'BẢN ĐỒ THỬA ĐẤT', page: 'A4', landscape: true, scale: 2000, path: f('in.pdf') });
  assert.equal(fs.readFileSync(f('in.pdf')).toString('latin1', 0, 4), '%PDF');
  await R('exportLayout', { name: 'In 1', path: f('in.png'), dpi: 100 });
  if (process.env.KEEP) fs.cpSync(dir, process.env.KEEP, { recursive: true });
});

test('giữ khung nhìn và khối lạ khi lưu', async () => {
  await render([500000, 1700000, 500200, 1700150]);
  await R('save', {});
  await R('session.open', { path: PRJ });
  const s = await R('state');
  assert.ok(Math.abs(s.extent[0] - 500000) < 1, String(s.extent));
  assert.deepEqual(s.layouts, ['In 1']);
});

test('thẻ XML của plugin/ứng dụng QGIS không bị mất khi lưu', async () => {
  await eng.request('q', 'session.create', { path: f('p.qgs'), crs: 'EPSG:3405' });
  let xml = fs.readFileSync(f('p.qgs'), 'utf8').replace('</qgis>', '<pluginLa a="1"><b>giữ</b></pluginLa><mapcanvas name="phu"/></qgis>');
  fs.writeFileSync(f('p.qgs'), xml);
  await eng.request('q', 'session.open', { path: f('p.qgs') });
  await eng.request('q', 'addGroup', { name: 'g' });
  await eng.request('q', 'save', {});
  xml = fs.readFileSync(f('p.qgs'), 'utf8');
  assert.match(xml, /<pluginLa a="1">\s*<b>giữ<\/b>/);
  assert.match(xml, /name="phu"/);
  assert.equal(xml.match(/<Layouts/g).length, 1);
});

test('lõi nhẹ đọc cùng một project ra kết quả khớp với QGIS', async () => {
  const light = new Engine(async () => ({ mode: 'light', installs: [], traces: [] }));
  const got = [];
  light.on('event', (m, b) => { if (m.ev === 'geo') got.push([m, b.length]); });
  const L = (op, args) => light.request('n', op, args);
  try {
    const before = fs.statSync(PRJ).mtimeMs;
    const s = await L('session.open', { path: PRJ });
    const flat = (n) => n.flatMap((x) => (x.children ? flat(x.children) : [x]));
    const a = flat((await R('state')).tree), b = flat(s.tree);
    assert.deepEqual(b.map((x) => x.name), a.map((x) => x.name));
    let same = 0;
    for (const x of a) {
      const y = b.find((z) => z.id === x.id);
      if (!y.valid) continue; // CSV: chưa hỗ trợ
      const q = await R('layerProps', { layer: x.id }), n = await L('layerProps', { layer: x.id });
      assert.equal(n.count, q.count, x.name);
      assert.deepEqual(n.fields.map((f) => f.name), q.fields.map((f) => f.name));
      if (!q.count) continue;
      const rows = async (F) => { const t = await F('tableOpen', { layer: x.id }); return (await F('tableRows', { tid: t.tid, start: 0, n: 100 })).rows; };
      const ra = await rows(R), rb = await rows(L);
      assert.deepEqual(rb, ra, x.name);
      assert.deepEqual((await L('feature', { layer: x.id, fid: ra[0][0] })).derived, (await R('feature', { layer: x.id, fid: ra[0][0] })).derived.map((d) => d));
      same++;
    }
    assert.ok(same > 10, String(same));
    await L('render', { extent: [499900, 1699900, 500300, 1700200], w: 400, h: 300, dpr: 1, seq: 7 });
    await wait(() => got.find(([m]) => m.seq === 7 && m.done));
    assert.ok(got.some(([, n]) => n > 100));
    await assert.rejects(L('addGroup', {}), /chỉ để xem/);
    assert.equal(fs.statSync(PRJ).mtimeMs, before);
  } finally { light.stop(); }
});

test('mở thẳng file dữ liệu: cả hai lõi cho cùng kết quả, lưu không tạo project', async () => {
  const light = new Engine(async () => ({ mode: 'light', installs: [], traces: [] }));
  try {
    for (const n of ['x.shp', 'x.gpkg', 'x.geojson', 'dl.gpkg']) {
      const q = await eng.request('dt', 'session.open', { path: f(n), data: true }), l = await light.request('dt', 'session.open', { path: f(n), data: true });
      assert.equal(l.tree.length, q.tree.length, n);
      assert.ok(q.tree.length && l.tree.every((x) => x.valid), n);
      assert.equal(l.crs.id === '(custom)' ? q.crs.id : l.crs.id, q.crs.id, n);
      q.full?.forEach((v, i) => assert.ok(Math.abs(v - l.full[i]) < 0.01, n));
    }
    const s = await eng.request('dt', 'session.open', { path: f('x.gpkg'), data: true });
    const id = s.tree[0].id, count = async () => (await eng.request('dt', 'layerProps', { layer: id })).count, before = await count();
    events.length = 0;
    await eng.request('dt', 'rename', { node: id, name: 'tạm' });
    assert.ok(!events.some((e) => e.ev === 'dirty') && events.some((e) => e.ev === 'temporary'));
    await eng.request('dt', 'editStart', { layer: id });
    await eng.request('dt', 'addFeature', { layer: id, pts: [[500500, 1700000], [500600, 1700000], [500600, 1700100]] });
    assert.ok(events.some((e) => e.ev === 'dirty'));
    await eng.request('dt', 'backup', { path: f('dt.qgz') });
    const back = await eng.request('dt2', 'session.open', { path: f('x.gpkg'), backup: f('dt.qgz'), data: true });
    assert.equal((await eng.request('dt2', 'layerProps', { layer: back.tree[0].id })).count, before + 1);
    await eng.request('dt2', 'session.close');
    const files = fs.readdirSync(dir).length;
    await eng.request('dt', 'save', {});
    assert.equal(fs.readdirSync(dir).length, files);
    assert.equal(await count(), before + 1);
    await eng.request('dt', 'save', { path: f('từ dữ liệu.qgz') });
    assert.equal((await eng.request('dt2', 'session.open', { path: f('từ dữ liệu.qgz') })).tree[0].name, 'tạm');
    for (const d of ['dt', 'dt2']) await eng.request(d, 'session.close');
    await assert.rejects(eng.request('dt', 'session.open', { path: f('hong.qgz'), data: true }), /không được QGIS hỗ trợ/);
  } finally { light.stop(); }
});

test('mọi chuỗi giao diện đều có bản dịch và đổi ngôn ngữ được ngay', async () => {
  const root = path.join(__dirname, '..');
  const vi = JSON.parse(fs.readFileSync(path.join(root, 'l10n/vi.json'), 'utf8'));
  const keys = new Set();
  for (const d of ['src', 'src/light', 'media', 'engine']) for (const n of fs.readdirSync(path.join(root, d))) {
    if (!/\.(js|py)$/.test(n)) continue;
    const s = fs.readFileSync(path.join(root, d, n), 'utf8');
    for (const m of s.matchAll(/\bt\('((?:\\.|[^'\\])*)'/g)) keys.add(m[1].replace(/\\n/g, '\n').replace(/\\(.)/g, '$1'));
    for (const m of s.matchAll(/\btr\(("(?:\\.|[^"\\])*")/g)) keys.add(JSON.parse(m[1]));
  }
  for (const a of await R('algorithms')) assert.ok(Object.values(vi).includes(a.name), a.name);
  assert.ok(keys.size > 350);
  assert.deepEqual([...keys].filter((k) => !(k in vi)), []);
  await eng.request('', 'language', { code: 'en' });
  assert.equal((await R('algorithms'))[0].name, 'Buffer');
  await assert.rejects(R('setCrs', { crs: 'x' }), /Invalid CRS: x/);
});

test('QGIS 3 mở project do QGIS 4 lưu mà không mất hệ toạ độ và thiết lập', async (t) => {
  const { installs } = await locate();
  const v = (n) => installs.find((q) => q.version.startsWith(n + '.'));
  if (!v(3) || !v(4)) { t.skip('cần cả QGIS 3 và QGIS 4'); return; }
  const mk = (q) => new Engine(async () => ({ mode: 'qgis', installs: [q], traces: [] }));
  const [a, b] = [mk(v(3)), mk(v(4))];
  try {
    const file = f('tu4.qgz');
    await b.request('x', 'session.create', { path: file, crs: 'EPSG:5899' });
    const s = await a.request('x', 'session.open', { path: file });
    assert.equal(s.crs.id, 'EPSG:5899');
    assert.match(s.newerFile, /^4\./);
    const pts = [[500000, 1700000], [501000, 1700000]];
    const want = (await b.request('x', 'session.open', { path: file }), await b.request('x', 'measure', { pts })).text;
    assert.equal((await a.request('x', 'measure', { pts })).text, want);
    await a.request('x', 'save', {}); // vòng về: 3 lưu, 4 đọc lại
    assert.equal((await b.request('y', 'session.open', { path: file })).crs.id, 'EPSG:5899');
    assert.equal((await b.request('y', 'measure', { pts })).text, want);
  } finally { a.stop(); b.stop(); }
});
