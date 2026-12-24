// @ts-check
// Tìm QGIS trên máy. Nguyên tắc: thà báo "có dấu vết nhưng không dùng được" còn hơn im lặng bỏ sót,
// vì bỏ sót nghĩa là người dùng bị chuyển sang chế độ nhẹ dù máy có QGIS.
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/** @typedef {{ root: string, python: string, desktop: string|null, version: string, kind: 'bat'|'conda'|'unix', from?: string }} QgisInstall */
/** @typedef {{ from: string, detail: string }} Trace */

const NAME = /qgis|osgeo4w/i;
const SKIP_DIRS = /^(\$|windows$|winsxs|node_modules|\.git$|system volume information|recovery|programdata$|appdata$|temp$|tmp$|perflogs|windowsapps)/i;

const list = (/** @type {string} */ d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
const names = (/** @type {string} */ d) => list(d).map((e) => e.name);
const isFile = (/** @type {string} */ p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** Mở rộng tên ngắn 8.3 (PROGRA~1) và bỏ khác biệt hoa thường để không đếm trùng. */
const real = (/** @type {string} */ p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };

/** Phiên bản: từ tên thư mục, hoặc danh sách gói của OSGeo4W. */
function versionOf(/** @type {string} */ root, /** @type {string} */ flavor) {
  const inName = path.basename(root).match(/(\d+\.\d+(?:\.\d+)?)/);
  if (inName) return inName[1];
  for (const db of ['etc/setup/installed.db', 'etc/setup/installed.ini']) {
    try {
      const pkg = flavor ? `qgis${flavor}` : 'qgis';
      const m = fs.readFileSync(path.join(root, db), 'latin1').match(new RegExp(`^${pkg}(?:-common)?\\s+\\S*?-(\\d+\\.\\d+\\.\\d+)`, 'm'));
      if (m) return m[1];
    } catch { /* không có thì thôi */ }
  }
  return '0';
}

/** Các bản QGIS nằm đúng tại thư mục này (OSGeo4W có thể chứa cả bản thường, ltr và dev). @returns {QgisInstall[]} */
function inspectRoot(/** @type {string} */ root, platform = process.platform) {
  /** @type {QgisInstall[]} */
  const out = [];
  if (platform === 'win32') {
    const bin = path.join(root, 'bin');
    const files = names(bin);
    const find = (/** @type {string} */ n) => files.find((f) => f.toLowerCase() === n);
    for (const f of files) {
      const m = f.match(/^python-qgis(-[\w-]+)?\.bat$/i);
      if (!m) continue;
      const flavor = (m[1] || '').toLowerCase();
      const desk = find(`qgis${flavor}.bat`) || find(`qgis${flavor}-bin.exe`);
      out.push({ root, python: path.join(bin, f), desktop: desk ? path.join(bin, desk) : null, version: versionOf(root, flavor), kind: 'bat' });
    }
    // Bản dev xếp sau bản chính thức trong cùng một thư mục.
    out.sort((a, b) => Number(/-dev|-rel-dev/i.test(a.python)) - Number(/-dev|-rel-dev/i.test(b.python)));
    if (!out.length && isFile(path.join(root, 'python.exe')) && list(path.join(root, 'Library', 'python', 'qgis')).length) {
      const exe = path.join(root, 'Library', 'bin', 'qgis.exe');
      const meta = names(path.join(root, 'conda-meta')).find((n) => /^qgis-\d/.test(n));
      out.push({ root, python: path.join(root, 'python.exe'), desktop: isFile(exe) ? exe : null, version: meta?.match(/\d+(\.\d+)+/)?.[0] || '0', kind: 'conda' });
    }
  } else if (platform === 'darwin') {
    const mac = path.join(root, 'Contents', 'MacOS');
    const python = [path.join(mac, 'bin', 'python3'), path.join(mac, 'python3'), path.join(mac, 'python')].find(isFile);
    if (python) out.push({ root, python, desktop: path.join(mac, 'QGIS'), version: versionOf(root, ''), kind: 'unix' });
  } else {
    const desktop = path.join(root, 'bin', 'qgis');
    const python = path.join(root, 'bin', 'python3');
    if (isFile(desktop) && isFile(python)) out.push({ root, python, desktop, version: '0', kind: 'unix' });
  }
  return out;
}

/**
 * Từ một đường dẫn bất kỳ (exe, .bat, thư mục bin, thư mục cha…) tìm ra bản QGIS liên quan:
 * thử chính nó, các thư mục cha, rồi thư mục con tới 2 cấp.
 */
function fromPath(/** @type {string} */ p, platform = process.platform) {
  if (!p) return [];
  let dir = path.resolve(p);
  for (let i = 0; i < 8; i++) {
    const hit = inspectRoot(dir, platform);
    if (hit.length) return hit;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  /** @type {QgisInstall[]} */
  const out = [];
  const walk = (/** @type {string} */ d, /** @type {number} */ depth) => {
    for (const e of list(d)) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      const sub = path.join(d, e.name);
      const hit = inspectRoot(sub, platform);
      if (hit.length) out.push(...hit);
      else if (depth > 1 && !SKIP_DIRS.test(e.name)) walk(sub, depth - 1);
    }
  };
  walk(path.resolve(p), 2);
  return out;
}

/** Chạy lệnh, trả chuỗi rỗng nếu lỗi hoặc quá giờ. @returns {Promise<string>} */
function run(/** @type {string} */ file, /** @type {string[]} */ args, timeout = 6000, opt = {}) {
  return new Promise((resolve) => execFile(file, args, { timeout, windowsHide: true, maxBuffer: 32 << 20, encoding: 'utf8', ...opt }, (_e, out) => resolve(out || '')));
}
/** `chcp 65001` để đường dẫn có dấu tiếng Việt không bị hỏng. */
const reg = (/** @type {string} */ q) => run('cmd.exe', ['/d', '/s', '/c', `"chcp 65001>nul & reg query ${q}"`], 6000, { windowsVerbatimArguments: true });

/** Rút đường dẫn ra khỏi giá trị registry như `"C:\\…\\qgis.bat" "%1"` hoặc `C:\\…\\x.ico,0`. */
function pathsIn(/** @type {string} */ text) {
  const out = [];
  for (const m of text.matchAll(/"([a-z]:\\[^"]+)"|([a-z]:\\[^"<>|*?\r\n\0]+)/gi)) out.push((m[1] || m[2]).replace(/,-?\d+\s*$/, '').replace(/\s+%\d.*$/, '').trim());
  return out;
}

/** Phân tích kết quả `reg query` thành các khoá. @returns {{ key: string, values: Record<string, string> }[]} */
function parseReg(/** @type {string} */ text) {
  /** @type {{ key: string, values: Record<string, string> }[]} */
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) out.push({ key: line.trim(), values: {} });
    else {
      const m = line.match(/^\s{2,}(.*?)\s{2,}(REG_\w+)\s*(.*)$/);
      if (m && out.length) out[out.length - 1].values[m[1]] = m[3];
    }
  }
  return out;
}

/** Đọc thô shortcut .lnk: đường dẫn nằm trong file ở dạng ANSI hoặc UTF-16. */
function pathsInLnk(/** @type {Buffer} */ buf) {
  const texts = [buf.toString('latin1'), buf.toString('utf16le'), buf.subarray(1).toString('utf16le')];
  return [...new Set(texts.flatMap((s) => [...s.matchAll(/[a-z]:\\[^\0-\x1f"<>|*?]{3,250}/gi)].map((m) => m[0])).filter((p) => NAME.test(p)))];
}

/** Nguồn dò trên Windows; mỗi nguồn trả về đường dẫn nghi vấn. @returns {Promise<{ from: string, paths: string[], strong: boolean, note?: string }[]>} */
async function windowsSources(/** @type {NodeJS.ProcessEnv} */ env) {
  /** @type {{ from: string, paths: string[], strong: boolean, note?: string }[]} */
  const out = [];
  const add = (/** @type {string} */ from, /** @type {(string|undefined)[]} */ paths, strong = false, note = '') => {
    const p = paths.filter((x) => !!x);
    if (p.length || note) out.push({ from, paths: /** @type {string[]} */ (p), strong, note });
  };
  add('environment', [env.QGIS_PREFIX_PATH, env.OSGEO4W_ROOT, env.QGIS_HOME, env.QGIS_PATH]);
  add('PATH', (env.PATH || env.Path || '').split(';').filter((d) => NAME.test(d) || names(d).some((f) => /^(python-)?qgis.*\.(bat|exe)$/i.test(f))));
  const parents = [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432, env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs'), env.SystemDrive && env.SystemDrive + '\\', env.USERPROFILE].filter((x) => !!x);
  add('standard folders', [...new Set(parents)].flatMap((d) => list(String(d)).filter((e) => !e.isFile() && NAME.test(e.name)).map((e) => path.join(String(d), e.name))));
  // Conda ghi mọi môi trường vào file này.
  try { add('conda', [env.CONDA_PREFIX, ...fs.readFileSync(path.join(os.homedir(), '.conda', 'environments.txt'), 'utf8').split(/\r?\n/)].filter((p) => p && inspectRoot(p).length)); } catch { /* không dùng conda */ }

  const lnk = [];
  const walk = (/** @type {string} */ d, /** @type {number} */ depth) => {
    for (const e of list(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth) walk(p, depth - 1); } else if (/\.lnk$/i.test(e.name) && (NAME.test(p))) lnk.push(p);
    }
  };
  for (const d of [env.ProgramData && path.join(env.ProgramData, 'Microsoft\\Windows\\Start Menu'), env.APPDATA && path.join(env.APPDATA, 'Microsoft\\Windows\\Start Menu'), env.PUBLIC && path.join(env.PUBLIC, 'Desktop'),
    env.USERPROFILE && path.join(env.USERPROFILE, 'Desktop'), env.OneDrive && path.join(env.OneDrive, 'Desktop'), env.APPDATA && path.join(env.APPDATA, 'Microsoft\\Internet Explorer\\Quick Launch')]) if (d) walk(d, 4);
  for (const f of lnk) { try { add('shortcut', pathsInLnk(fs.readFileSync(f)), true); } catch { /* bỏ qua shortcut hỏng */ } }

  const U = 'SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
  const [un, un32, unUser, a1, a2, ap, sw, sw32] = await Promise.all([
    reg(`"HKLM\\${U}" /s`), reg(`"HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall" /s`), reg(`"HKCU\\${U}" /s`),
    reg('HKCR /f qgis /k'), reg('HKCR\\.qgz /s'), reg('"HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths" /s /f qgis'),
    reg('HKLM\\SOFTWARE /k /f qgis'), reg('HKLM\\SOFTWARE /k /f osgeo4w'),
  ]);
  for (const k of [un, un32, unUser].flatMap(parseReg)) {
    if (!/qgis|osgeo4w/i.test(k.values.DisplayName || '')) continue;
    add('installed apps', ['InstallLocation', 'DisplayIcon', 'UninstallString', 'ModifyPath'].flatMap((n) => pathsIn(k.values[n] || '')).filter((p) => !/\\(windows|package cache)\\/i.test(p)), true, k.values.DisplayName.replace(/[^\x20-\u024f]/g, '').trim());
  }
  const ids = new Set(['QGIS Project', ...[a1, a2].flatMap(parseReg).flatMap((k) => [k.key.split('\\')[1], ...Object.values(k.values)]).filter((v) => /qgis/i.test(v || ''))]);
  const cmds = await Promise.all([...ids].filter((v) => !/["%&|<>^]/.test(v)).map((v) => reg(`"HKCR\\${v}\\shell" /s`)));
  add('.qgz file association', cmds.flatMap(pathsIn), true);
  add('App Paths', pathsIn(ap), true);
  for (const k of [sw, sw32].flatMap(parseReg)) add('registry', (await reg(`"${k.key.replace('HKEY_LOCAL_MACHINE', 'HKLM')}" /s`).then(pathsIn)));
  return out;
}

/** Quét các ổ cứng trong máy (bỏ ổ mạng), có giới hạn thời gian. Chỉ dùng khi các cách nhanh đều không ra. */
async function deepScan(budget = 12000, /** @type {string[]|undefined} */ roots = undefined) {
  if (!roots) {
    const text = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -in 2,3 } | ForEach-Object DeviceID"], 8000);
    roots = text.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^[A-Z]:$/i.test(s)).map((s) => s + '\\');
    if (!roots.length) roots = [(process.env.SystemDrive || 'C:') + '\\'];
  }
  const end = Date.now() + budget;
  /** @type {QgisInstall[]} */
  const found = [];
  let level = roots.map((r) => r);
  // Duyệt theo bề rộng: thư mục nông được xem trước.
  for (let depth = 0; depth < 6 && level.length; depth++) {
    /** @type {string[]} */
    const next = [];
    for (let i = 0; i < level.length; i += 64) {
      if (Date.now() > end) return { found, complete: false };
      const batch = await Promise.all(level.slice(i, i + 64).map(async (d) => { try { return [d, await fs.promises.readdir(d, { withFileTypes: true })]; } catch { return [d, []]; } }));
      for (const [d, entries] of /** @type {[string, fs.Dirent[]][]} */ (batch)) {
        const lower = new Set(entries.map((e) => e.name.toLowerCase()));
        if ((lower.has('bin') && (lower.has('apps') || lower.has('osgeo4w.bat'))) || lower.has('conda-meta')) {
          const hit = inspectRoot(d);
          if (hit.length) { found.push(...hit); continue; }
        }
        for (const e of entries) if (e.isDirectory() && !SKIP_DIRS.test(e.name)) next.push(path.join(d, e.name));
      }
    }
    level = next;
  }
  return { found, complete: true };
}

const newer = (/** @type {QgisInstall} */ a, /** @type {QgisInstall} */ b) => b.version.localeCompare(a.version, undefined, { numeric: true });

/**
 * @param {{ configured?: string, last?: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform, deep?: boolean,
 *   sources?: (env: NodeJS.ProcessEnv) => Promise<{ from: string, paths: string[], strong: boolean, note?: string }[]>, scan?: typeof deepScan }} [opt]
 * @returns {Promise<{ installs: QgisInstall[], traces: Trace[], scanned: boolean, complete: boolean, badSetting: boolean }>}
 */
async function locate(opt = {}) {
  const env = opt.env || process.env;
  const platform = opt.platform || process.platform;
  /** @type {Map<string, QgisInstall>} */
  const found = new Map();
  /** @type {Trace[]} */
  const traces = [];
  /** Bản mà Windows đang dùng để mở .qgz: mặc định hợp lý nhất khi người dùng chưa chọn. */
  let assoc = '';
  const add = (/** @type {QgisInstall[]} */ hits, /** @type {string} */ from) => {
    for (const h of hits) {
      const k = real(h.python).toLowerCase();
      if (!found.has(k)) found.set(k, { ...h, root: real(h.root), python: real(h.python), desktop: h.desktop && real(h.desktop), from });
    }
  };
  const chosen = opt.configured ? fromPath(opt.configured, platform) : [];
  add(chosen, 'setting');
  const first = [...found.values()].sort(newer);
  if (opt.last) add(fromPath(opt.last, platform), 'last used');

  /** @type {{ from: string, paths: string[], strong: boolean, note?: string }[]} */
  let src = [];
  if (opt.sources) src = await opt.sources(env);
  else if (platform === 'win32') src = await windowsSources(env);
  else if (platform === 'darwin') {
    const md = await run('mdfind', ["kMDItemCFBundleIdentifier == 'org.qgis.*'"]);
    src = [{ from: 'Applications', strong: true, paths: [...['/Applications', path.join(os.homedir(), 'Applications')].flatMap((d) => names(d).filter((n) => /qgis.*\.app$/i.test(n)).map((n) => path.join(d, n))), ...md.split('\n').filter(Boolean)] }];
  } else {
    const which = (await run('which', ['-a', 'qgis'])).split('\n').filter(Boolean);
    src = [{ from: 'PATH', strong: true, paths: ['/usr', '/usr/local', '/opt/qgis', env.CONDA_PREFIX || '', ...which.map((p) => path.dirname(path.dirname(p)))].filter((r) => r && isFile(path.join(r, 'bin', 'qgis'))) }];
    if (list('/var/lib/flatpak/app/org.qgis.qgis').length || list(path.join(os.homedir(), '.local/share/flatpak/app/org.qgis.qgis')).length) src.push({ from: 'Flatpak', strong: true, paths: [], note: 'org.qgis.qgis' });
  }
  for (const s of src) {
    let ok = false;
    for (const p of new Set(s.paths)) {
      const hits = fromPath(p, platform);
      if (hits.length) { add(hits, s.from); ok = true; if (s.from === '.qgz file association') assoc ||= real(hits[0].python).toLowerCase(); }
    }
    if (!ok && (s.strong || s.paths.length)) traces.push({ from: s.from, detail: [s.note, s.paths.find((p) => NAME.test(p)) || s.paths[0]].filter(Boolean).join(' – ') });
  }
  const isAssoc = (/** @type {QgisInstall} */ x) => Number(x.python.toLowerCase() === assoc);
  let scanned = false, complete = true;
  if (!found.size && platform === 'win32' && opt.deep !== false) {
    const r = await (opt.scan || deepScan)();
    scanned = true;
    complete = r.complete;
    add(r.found, 'disk scan');
  }
  const rest = [...found.values()].filter((x) => !first.includes(x)).sort((a, b) => isAssoc(b) - isAssoc(a) || newer(a, b));
  const uniq = traces.filter((x, i) => traces.findIndex((y) => y.detail === x.detail) === i);
  return { installs: [...first, ...rest], traces: uniq, scanned, complete, badSetting: !!opt.configured && !chosen.length };
}

module.exports = { locate, fromPath, inspectRoot, pathsIn, pathsInLnk, parseReg, deepScan, windowsSources };
