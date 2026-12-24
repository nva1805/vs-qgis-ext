// Lõi nhẹ, không cần QGIS: dữ liệu tự dựng trong thư mục tạm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { Engine } = require('../src/engine');
const { compile } = require('../src/light/expr');
const { dxf } = require('../src/light/dxf');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lõi nhẹ '));
const f = (n) => path.join(dir, n);
const eng = new Engine(async () => ({ mode: 'auto', installs: [], traces: [] }));
const geo = [];
eng.on('event', (m, b) => { if (m.ev === 'geo') geo.push([m, Buffer.from(b)]); });
const L = (op, a) => eng.request('d', op, a);
const wait = async (fn) => { const t = Date.now(); for (;;) { const r = fn(); if (r) return r; if (Date.now() - t > 8000) throw new Error('hết giờ'); await new Promise((r) => setTimeout(r, 5)); } };
test.after(() => { eng.stop(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });

const D = (...p) => p.map(([c, v]) => `${c}\n${v}\n`).join('');
fs.writeFileSync(f('bản vẽ.dxf'), D([0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1024'], [0, 'ENDSEC'],
  [0, 'SECTION'], [2, 'TABLES'], [0, 'LAYER'], [2, 'Ranh'], [70, 0], [62, 3], [6, 'CONTINUOUS'], [0, 'LAYER'], [2, 'An'], [70, 0], [62, -1], [0, 'ENDSEC'],
  [0, 'SECTION'], [2, 'BLOCKS'], [0, 'BLOCK'], [2, 'B'], [10, 0], [20, 0], [0, 'LINE'], [8, '0'], [10, 0], [20, 0], [11, 1], [21, 0], [0, 'LINE'], [8, '0'], [10, 1], [20, 0], [11, 1], [21, 1], [0, 'ENDBLK'], [0, 'ENDSEC'],
  [0, 'SECTION'], [2, 'ENTITIES'],
  [0, 'LWPOLYLINE'], [8, 'Ranh'], [90, 3], [70, 1], [10, 0], [20, 0], [10, 100], [20, 0], [10, 100], [20, 100],
  [0, 'LINE'], [8, 'Ranh'], [62, 1], [10, 0], [20, 0], [11, 50], [21, 50],
  [0, 'LINE'], [8, 'An'], [10, 0], [20, 0], [11, 5], [21, 5],
  [0, 'TEXT'], [8, 'Ranh'], [10, 20], [20, 20], [40, 5], [1, 'Thửa ruộng số 1'],
  [0, 'INSERT'], [8, 'Ranh'], [2, 'B'], [10, 10], [20, 10], [41, 2], [42, 2], [50, 90],
  [0, 'ENDSEC'], [0, 'EOF']));

const opt = (o) => `<Option type="Map">${Object.entries(o).map(([k, v]) => `<Option name="${k}" type="QString" value="${v}"/>`).join('')}</Option>`;
const srs = '<spatialrefsys><proj4>+proj=utm +zone=48 +ellps=WGS84 +units=m +no_defs</proj4><authid>EPSG:3405</authid><description>VN-2000 / UTM zone 48N</description><geographicflag>false</geographicflag></spatialrefsys>';
const src = './bản vẽ.dxf|layerid=0|geometrytype=';
const sub = '|subset=SELECT *, OGR_STYLE AS kieu FROM entities';
const C = "regexp_substr(&quot;kieu&quot;, 'c:(#[0-9A-Fa-f]{6})')";
const xml = (properties) => `<!DOCTYPE qgis><qgis version="3.44.0"><title>thử</title><projectCrs>${srs}</projectCrs>
<layer-tree-group><layer-tree-group name="Nhóm" checked="Qt::Checked" expanded="1"><layer-tree-layer id="chu" name="Chữ" checked="Qt::Checked" expanded="1"/><layer-tree-layer id="net" name="Nét" checked="Qt::Checked"/></layer-tree-group><layer-tree-layer id="mat" name="Mất" checked="Qt::Checked"/></layer-tree-group>
<projectlayers>
<maplayer type="vector" geometry="Line"><id>net</id><datasource>${src}LineString${sub}</datasource><layername>Nét</layername><srs>${srs}</srs><provider encoding="UTF-8">ogr</provider><layerOpacity>1</layerOpacity>
<renderer-v2 type="RuleRenderer"><rules key="r"><rule key="a" filter="&quot;kieu&quot; LIKE '%#ff0000%'" symbol="0" label="đỏ"/><rule key="b" filter="ELSE" symbol="1" label="khác"/></rules><symbols>
<symbol type="line" name="0" alpha="1"><layer class="SimpleLine" enabled="1">${opt({ line_color: '255,0,0,255', line_width: '1', line_width_unit: 'MM', line_style: 'solid' })}</layer></symbol>
<symbol type="line" name="1" alpha="1"><layer class="SimpleLine" enabled="1">${opt({ line_color: '0,0,0,255', line_width: '0.5', line_width_unit: 'MM', line_style: 'solid' })}<data_defined_properties><Option type="Map"><Option name="properties" type="Map"><Option name="outlineColor" type="Map"><Option name="active" type="bool" value="true"/><Option name="expression" type="QString" value="${C}"/><Option name="type" type="int" value="3"/></Option></Option></Option></data_defined_properties></layer></symbol></symbols></renderer-v2></maplayer>
<maplayer type="vector" geometry="Point" labelsEnabled="1"><id>chu</id><datasource>${src}Point${sub}</datasource><layername>Chữ</layername><srs>${srs}</srs><provider>ogr</provider><renderer-v2 type="nullSymbol"/>
<labeling type="simple"><settings><text-style fieldName="Text" isExpression="0" fontSize="5" fontSizeUnit="MapUnit" textColor="0,0,0,255" fontFamily="Arial"/><placement placement="1" quadOffset="4"/><rendering scaleVisibility="0"/>
<dd_properties><Option type="Map"><Option name="properties" type="Map"><Option name="LabelRotation" type="Map"><Option name="active" type="bool" value="true"/><Option name="expression" type="QString" value="coalesce(-to_real(regexp_substr(&quot;kieu&quot;, 'a:(-?[0-9.]+)')), 0)"/><Option name="type" type="int" value="3"/></Option></Option></Option></dd_properties></settings></labeling></maplayer>
<maplayer type="vector" geometry="Point"><id>mat</id><datasource>./không có.shp</datasource><layername>Mất</layername><provider>ogr</provider></maplayer>
</projectlayers>${properties}</qgis>`;
const Q3 = '<properties><Measure><Ellipsoid type="QString">EPSG:7030</Ellipsoid></Measure></properties>';
const Q4 = '<properties><properties name="Measure"><properties name="Ellipsoid" type="QString">EPSG:7030</properties></properties></properties>';

/** Zip một file, nén deflate. */
function zip(name, data) {
  const n = Buffer.from(name), z = zlib.deflateRawSync(data), h = Buffer.alloc(30), c = Buffer.alloc(46), e = Buffer.alloc(22);
  h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(8, 8); h.writeUInt32LE(z.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
  c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(z.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(1, 8); e.writeUInt16LE(1, 10); e.writeUInt32LE(46 + n.length, 12); e.writeUInt32LE(30 + n.length + z.length, 16);
  return Buffer.concat([h, n, z, c, n, e]);
}

test('biểu thức QGIS', () => {
  const ev = (s, a = {}) => compile(s)({ get: (n) => a[n] ?? null, vars: {} });
  for (const [s, want, a] of [['1 + 2 * 3 ^ 2', 19], ["'a' || NULL", null], ['NULL = NULL', null], ['a IS NULL', true], ['a IN (1, 2)', true, { a: 2 }], ['a NOT IN (1, NULL)', null, { a: 2 }],
    ["CASE WHEN a > 5 THEN 'x' ELSE 'y' END", 'y', { a: 3 }], ["\"tên\" LIKE 'Thửa%'", true, { tên: 'Thửa 1' }], ["'A' = 'a'", false], ["to_int('7') // 2", 3], ['a BETWEEN 1 AND 3 AND NOT a = 2', false, { a: 2 }]]) assert.equal(ev(s, a), want, s);
  assert.throws(() => compile('buffer(1)'), /not supported/);
  assert.throws(() => compile('1 +'), /incomplete/);
});

test('DXF: màu theo lớp, lớp tắt, block gộp, chữ tiếng Việt', () => {
  const s = dxf(f('bản vẽ.dxf'), 'kieu');
  const list = [...s.scan({})];
  const kieu = s.fields.findIndex((x) => x.name === 'kieu');
  assert.equal(list.length, 4);
  assert.match(list[0].a[kieu], /c:#00ff00/);
  assert.match(list[1].a[kieu], /c:#ff0000/);
  assert.equal(list[2].a[5], 'Thửa ruộng số 1');
  assert.equal(list[3].g.r.length, 2); // hai nét trong block thành một đối tượng
  const p = [...list[3].g.r[0]].map((v) => Math.round(v * 1e6) / 1e6);
  assert.deepEqual(p, [10, 10, 10, 12]); // phóng 2 lần, xoay 90 độ
});

for (const [name, props] of [['QGIS 3', Q3], ['QGIS 4', Q4]]) {
  test(`mở .qgz kiểu ${name}: cây lớp, quy tắc, nhãn, đo trên ellipsoid`, async () => {
    fs.writeFileSync(f('p.qgz'), zip('p.qgs', Buffer.from(xml(props))));
    const s = await L('session.open', { path: f('p.qgz') });
    assert.equal(eng.mode, 'light');
    assert.equal(s.crs.id, 'EPSG:3405');
    const [chu, net] = s.tree[0].children;
    assert.ok(chu.valid && net.valid, chu.error || net.error);
    assert.deepEqual(net.legend.map((x) => x.label), ['đỏ', 'khác']);
    assert.equal(s.tree[1].valid, false);
    assert.match(s.tree[1].error, /không có\.shp/);
    geo.length = 0;
    await L('render', { extent: [-10, -10, 110, 110], w: 400, h: 400, dpr: 1, seq: 1 });
    const end = await wait(() => geo.find(([m]) => m.done));
    assert.deepEqual(end[0].texts.map((x) => x.t[0]), ['Thửa ruộng số 1']); // lỗi ở biểu thức xoay không làm mất nhãn
    const colors = geo.flatMap(([m]) => m.styles || []).map((x) => x.s);
    assert.ok(colors.includes('rgba(255,0,0,1)') && colors.includes('rgba(0,255,0,1)'), colors.join());
    assert.equal((await L('measure', { pts: [[500000, 1700000], [500100, 1700000]] })).text, '100.04 m');
    const t = await L('tableOpen', { layer: 'net', filter: '"kieu" LIKE \'%ff0000%\'' });
    assert.equal(t.count, 1);
    assert.equal((await L('selectRect', { layer: 'net', rect: [24, 24, 26, 26], mode: 'set', click: true })).count, 1);
  });
}

test('chỉ xem: mọi lệnh ghi bị từ chối', async () => {
  for (const op of ['save', 'backup', 'addFeature', 'setStyle', 'addFiles', 'remove', 'setAttr']) await assert.rejects(L(op, {}), /view-only/, op);
});

test('có dấu vết QGIS thì không tự chuyển sang chế độ nhẹ', async () => {
  const mk = (x) => new Engine(async () => ({ mode: 'auto', installs: [], traces: [{ from: 'shortcut', detail: 'C:\\x\\qgis.bat' }], ...x }));
  const a = mk({});
  await assert.rejects(a.start(), (e) => e.code === 'QGIS_BROKEN' && /qgis\.bat/.test(e.message));
  a.allowLight = true; // người dùng tự bấm chọn
  assert.equal(await a.start(), 'light');
  a.stop();
  await assert.rejects(mk({ mode: 'qgis', traces: [] }).start(), (e) => e.code === 'NO_QGIS');
});

test('project có thay đổi chưa lưu không bị mở đè ở chế độ nhẹ', async () => {
  await assert.rejects(eng.request('b', 'session.open', { path: f('p.qgz'), backup: f('bk') }), /unsaved changes/);
});
