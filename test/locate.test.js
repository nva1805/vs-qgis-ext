// Dò QGIS: dựng các kiểu cài đặt giả trong thư mục tạm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { locate, fromPath, pathsIn, pathsInLnk, parseReg, deepScan } = require('../src/locate');

const win = { skip: process.platform !== 'win32' };
const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dò qgis ')));
const put = (...p) => { const f = path.join(dir, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, ''); return f; };
const fake = (root, flavor = '') => { put(root, 'bin', `python-qgis${flavor}.bat`); put(root, 'bin', `qgis${flavor}.bat`); put(root, 'apps', 'x'); return path.join(dir, root); };
const noScan = async () => ({ found: [], complete: true });
const src = (...s) => async () => s;
test.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));

const v4 = fake('Phần mềm/QGIS 4.2.3');
const v3 = fake('Phần mềm/QGIS 3.44.16', '-ltr');
const osgeo = fake('cu/OSGeo4W');
put('cu/OSGeo4W', 'bin', 'python-qgis-dev.bat');
fs.mkdirSync(path.join(osgeo, 'etc/setup'), { recursive: true });
fs.writeFileSync(path.join(osgeo, 'etc/setup/installed.db'), 'INSTALLED.DB 2\nqgis-common qgis-common-3.40.5-1.tar.bz2 0\nqgis-dev qgis-dev-4.3.0-9.tar.bz2 0\n');

test('nhận mọi kiểu đường dẫn người dùng có thể chọn', win, () => {
  for (const p of [v3, path.join(v3, 'bin'), path.join(v3, 'bin', 'qgis-ltr.bat'), path.join(v3, 'bin', 'không-có.exe'), path.join(v3, 'apps', 'qgis-ltr', 'bin')]) assert.equal(fromPath(p)[0]?.version, '3.44.16', p);
  assert.equal(fromPath(path.join(dir, 'Phần mềm')).length, 2); // chọn nhầm thư mục cha
  assert.deepEqual(fromPath(path.join(dir, 'không có')), []);
});

test('OSGeo4W: đọc phiên bản từ danh sách gói, bản dev xếp sau', win, () => {
  const r = fromPath(osgeo);
  assert.deepEqual(r.map((x) => x.version), ['3.40.5', '4.3.0']);
});

test('môi trường conda', win, () => {
  put('env/python.exe'); put('env/Library/python/qgis/__init__.py'); put('env/conda-meta/qgis-3.40.2-py312.json');
  const [c] = fromPath(path.join(dir, 'env'));
  assert.deepEqual([c.kind, c.version], ['conda', '3.40.2']);
});

test('bản người dùng chọn luôn đứng đầu, kể cả khi cũ hơn', win, async () => {
  const r = await locate({ configured: v3, sources: src({ from: 'x', paths: [v4, v3, osgeo], strong: true }), scan: noScan });
  assert.equal(r.installs[0].version, '3.44.16');
  assert.equal(r.installs.length, 4); // không đếm trùng
  const auto = await locate({ sources: src({ from: 'x', paths: [v3, v4], strong: true }), scan: noScan });
  assert.equal(auto.installs[0].version, '4.2.3');
});

test('đường dẫn cài đặt sai vẫn tự tìm tiếp và báo lại', win, async () => {
  const r = await locate({ configured: 'Q:\\đã xoá\\QGIS', sources: src({ from: 'x', paths: [v4], strong: true }), scan: noScan });
  assert.equal(r.badSetting, true);
  assert.equal(r.installs.length, 1);
});

test('có dấu vết nhưng không dùng được thì phải báo, không coi như chưa cài', win, async () => {
  const r = await locate({ sources: src({ from: 'installed apps', paths: [], strong: true, note: 'QGIS 3.40' }, { from: 'shortcut', paths: ['C:\\đã gỡ\\QGIS 3.1\\bin\\qgis.bat'], strong: true }), scan: noScan });
  assert.equal(r.installs.length, 0);
  assert.equal(r.traces.length, 2);
  assert.equal(r.scanned, true);
});

test('máy sạch: không có bản nào, không có dấu vết', win, async () => {
  const r = await locate({ sources: src(), scan: noScan });
  assert.deepEqual([r.installs, r.traces], [[], []]);
});

test('quét ổ đĩa tìm ra bản cài ở thư mục lạ', win, async () => {
  const deep = fake('a/b/c/ten la hoac');
  const r = await deepScan(8000, [dir]);
  assert.ok(r.found.some((x) => x.root === deep));
  assert.ok(r.complete);
  const viaLocate = await locate({ sources: src(), scan: () => deepScan(8000, [dir]) });
  assert.ok(viaLocate.installs.length >= 4);
});

test('tên ngắn 8.3 và chữ hoa/thường không tạo bản trùng', win, async () => {
  const r = await locate({ sources: src({ from: 'x', paths: [v4, v4.toUpperCase()], strong: true }), scan: noScan });
  assert.equal(r.installs.length, 1);
});

test('đọc registry và shortcut', () => {
  assert.deepEqual(pathsIn('"C:\\PROGRA~1\\QGIS34~1.16\\bin\\qgis-ltr.bat" "%1"'), ['C:\\PROGRA~1\\QGIS34~1.16\\bin\\qgis-ltr.bat']);
  assert.deepEqual(pathsIn('C:\\QGIS\\a.ico,0'), ['C:\\QGIS\\a.ico']);
  const k = parseReg('\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\A\r\n    DisplayName    REG_SZ    QGIS 3.44\r\n    (Mặc định)    REG_SZ    x\r\n');
  assert.equal(k[0].values.DisplayName, 'QGIS 3.44');
  const p = 'D:\\Phần mềm\\QGIS 3.44\\bin\\qgis.bat';
  for (const pad of [4, 5]) assert.deepEqual(pathsInLnk(Buffer.concat([Buffer.alloc(pad, 1), Buffer.from(p + '\0', 'utf16le')])), [p]);
  assert.deepEqual(pathsInLnk(Buffer.from('\x01\x02D:\\QGIS\\bin\\qgis.bat\0', 'latin1')), ['D:\\QGIS\\bin\\qgis.bat']);
});

test('trên máy này, từng nguồn dò độc lập đều dẫn tới QGIS thật', win, async (t) => {
  const { windowsSources } = require('../src/locate');
  const all = await windowsSources(process.env);
  const real = all.filter((s) => s.paths.some((p) => fromPath(p).length)).map((s) => s.from);
  if (!real.length) { t.skip('máy không cài QGIS'); return; }
  t.diagnostic([...new Set(real)].join(', '));
});
