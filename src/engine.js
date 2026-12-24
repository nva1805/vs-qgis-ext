// @ts-check
// Quản lý tiến trình QGIS chạy ngầm. Không phụ thuộc module `vscode` để test được bằng Node.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { t, language } = require('./l10n');

const IDLE_MS = 60_000;

/** @typedef {import('./locate').QgisInstall} QgisInstall */
/** @typedef {{ mode: 'auto'|'qgis'|'light', threads?: number, cacheMB?: number, installs: QgisInstall[], traces: import('./locate').Trace[], badSetting?: boolean }} EngineConfig */

// Lần chạy đầu sau khi cài QGIS, Windows có thể mất gần một phút để đọc và quét virus các file.
const START_TIMEOUT = 180_000;

const exists = (/** @type {string} */ p) => fs.existsSync(p);

/** Profile QGIS của người dùng (hệ toạ độ tự định nghĩa, proxy…). */
function findProfile() {
  const base = process.platform === 'win32' ? process.env.APPDATA
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
      : path.join(os.homedir(), '.local', 'share');
  return (/** @type {string} */ version) => {
    const names = Number(version.split('.')[0]) === 3 ? ['QGIS3'] : ['QGIS4', 'QGIS3'];
    return names.map((n) => path.join(base || '', 'QGIS', n)).find((p) => exists(path.join(p, 'profiles', 'default'))) || null;
  };
}

/**
 * Sự kiện: 'event' (msg, binary) từ QGIS, 'exit' khi tiến trình chết ngoài ý muốn, 'log'.
 */
class Engine extends EventEmitter {
  /** @param {() => Promise<EngineConfig>} getConfig */
  constructor(getConfig) {
    super();
    this.getConfig = getConfig;
    /** @type {import('child_process').ChildProcessWithoutNullStreams|null} */
    this.proc = null;
    /** @type {Worker|null} */
    this.worker = null;
    /** @type {'qgis'|'light'|null} */
    this.mode = null;
    /** Bản QGIS đang chạy. @type {QgisInstall|null} */
    this.install = null;
    /** Người dùng đã bấm “dùng chế độ nhẹ” khi QGIS trên máy không chạy được. */
    this.allowLight = false;
    /** @type {Promise<string>|null} */
    this.starting = null;
    this.nextId = 1;
    /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void }>} */
    this.pending = new Map();
    this.users = 0;
    /** @type {NodeJS.Timeout|undefined} */
    this.idle = undefined;
  }

  get running() { return !!(this.proc || this.worker); }

  /** Giữ tiến trình sống khi còn tab mở; tắt sau 60 giây không dùng để trả RAM. */
  retain() { this.users++; clearTimeout(this.idle); }
  release() {
    this.users--;
    clearTimeout(this.idle);
    if (this.users <= 0) this.idle = setTimeout(() => this.stop(), IDLE_MS);
  }

  start() {
    if (this.starting) return this.starting;
    const p = this.starting = this._spawn();
    p.catch(() => { if (this.starting === p) this.starting = null; });
    return p;
  }

  /**
   * Thử lần lượt mọi bản QGIS tìm được. Chỉ tự dùng chế độ nhẹ khi máy KHÔNG có dấu vết QGIS nào;
   * có dấu vết mà không chạy được thì báo lỗi để người dùng quyết định.
   * @returns {Promise<string>}
   */
  async _spawn() {
    const cfg = await this.getConfig();
    if (cfg.mode === 'light' || (this.allowLight && cfg.mode !== 'qgis')) return this._spawnLight();
    /** @type {string[]} */
    const problems = [];
    for (const q of cfg.installs) {
      try {
        const v = await this._spawnQgis(q, cfg);
        if (problems.length) this.emit('log', problems.join('\n') + '\n');
        return v;
      } catch (e) {
        problems.push(`${q.root}: ${e instanceof Error ? e.message : e}`);
        this.emit('log', problems[problems.length - 1] + '\n');
      }
    }
    const detail = [...problems, ...(cfg.installs.length ? [] : cfg.traces.map((x) => `${x.from}: ${x.detail}`))];
    if (detail.length) throw Object.assign(new Error(t('QGIS seems to be installed on this computer, but it could not be used:') + '\n' + detail.slice(0, 5).join('\n')), { code: 'QGIS_BROKEN' });
    if (cfg.mode === 'qgis') throw Object.assign(new Error(t('QGIS was not found on this computer')), { code: 'NO_QGIS' });
    return this._spawnLight();
  }

  /** @param {QgisInstall} qgis */
  _command(qgis) {
    const script = path.join(__dirname, '..', 'engine', 'server.py');
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env };
    // Bỏ biến môi trường Python/Qt/GDAL của máy, tránh nạp nhầm thư viện của phần mềm khác.
    for (const k of Object.keys(env)) if (/^(PYTHONHOME|PYTHONPATH|VIRTUAL_ENV|ELECTRON_RUN_AS_NODE|QT_PLUGIN_PATH|QT_QPA_PLATFORM_PLUGIN_PATH|QGIS_PREFIX_PATH|GDAL_DATA|GDAL_DRIVER_PATH|PROJ_LIB|PROJ_DATA|OSGEO4W_ROOT)$/i.test(k)) delete env[k];
    if (qgis.kind === 'bat') return { env, file: 'cmd.exe', args: ['/d', '/s', '/c', `""${qgis.python}" "${script}""`], verbatim: true };
    if (qgis.kind === 'conda') {
      const lib = path.join(qgis.root, 'Library');
      const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
      env[key] = [path.join(lib, 'bin'), qgis.root, path.join(qgis.root, 'Scripts'), env[key]].join(';');
      env.PYTHONPATH = path.join(lib, 'python');
      env.QGIS_PREFIX_PATH = lib;
      env.QT_PLUGIN_PATH = [path.join(lib, 'plugins'), path.join(lib, 'qtplugins')].join(';');
      env.GDAL_DATA = path.join(lib, 'share', 'gdal');
      env.PROJ_DATA = env.PROJ_LIB = path.join(lib, 'share', 'proj');
    }
    if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) env.QT_QPA_PLATFORM = 'offscreen';
    return { env, file: qgis.python, args: [script], verbatim: false };
  }

  /** @param {QgisInstall} qgis @param {EngineConfig} cfg @returns {Promise<string>} */
  _spawnQgis(qgis, cfg) {
    return new Promise((resolve, reject) => {
      const cmd = this._command(qgis);
      Object.assign(cmd.env, {
        PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1',
        VSQGIS_CONFIG: JSON.stringify({ threads: cfg.threads, cacheMB: cfg.cacheMB, lang: language(), profile: findProfile()(qgis.version) }),
      });
      const proc = spawn(cmd.file, cmd.args, { env: cmd.env, windowsHide: true, windowsVerbatimArguments: cmd.verbatim });
      this.proc = proc;
      let tail = '';
      let ready = false;
      const fail = (/** @type {Error} */ e) => {
        clearTimeout(timer);
        if (this.proc === proc) this.proc = null;
        reject(e);
      };
      const timer = setTimeout(() => { fail(new Error(t('no response after {0} seconds', START_TIMEOUT / 1000))); killTree(proc); }, START_TIMEOUT);
      proc.stderr.on('data', (d) => { const s = d.toString('utf8'); tail = (tail + s).slice(-2000); this.emit('log', s); });
      proc.stdin.on('error', () => {});
      this._reader(proc, (msg, bin) => {
        if (msg.ev !== 'ready') { this._receive(msg, bin); return; }
        clearTimeout(timer);
        ready = true;
        this.mode = 'qgis';
        this.install = { ...qgis, version: String(msg.version).split('-')[0] };
        this.emit('started');
        resolve(msg.version);
      });
      proc.on('error', fail);
      proc.on('exit', (code) => {
        if (!ready) { fail(new Error(tail.trim().split('\n').slice(-3).join('\n') || t('The QGIS engine has stopped (code {0})', code))); return; }
        if (this.proc === proc) this._died(code);
      });
    });
  }

  /** Lõi nhẹ tự viết: chỉ xem, chạy trong luồng riêng. @returns {Promise<string>} */
  _spawnLight() {
    return new Promise((resolve, reject) => {
      const w = new Worker(path.join(__dirname, 'light', 'worker.js'), { workerData: { lang: language() } });
      this.worker = w;
      w.on('message', ({ msg, bin }) => {
        if (msg.ev === 'ready') { this.mode = 'light'; this.install = null; this.emit('started'); resolve('light'); } else this._receive(msg, bin || new Uint8Array(0));
      });
      w.on('error', (e) => { this.emit('log', (e.stack || e.message) + '\n'); reject(e); if (this.worker === w) this._died(1); });
      w.on('exit', (code) => { if (this.worker === w) this._died(code); });
    });
  }

  /** @param {any} msg @param {Uint8Array} bin */
  _receive(msg, bin) {
    if (msg.ev) { this.emit('event', msg, bin); return; }
    const w = this.pending.get(msg.id);
    if (!w) return;
    this.pending.delete(msg.id);
    msg.ok ? w.resolve(msg.result) : w.reject(new Error(msg.error));
  }

  /** @param {number|null} code */
  _died(code) {
    this.proc = null;
    this.worker = null;
    this.starting = null;
    const err = new Error(t('The QGIS engine has stopped (code {0})', code));
    for (const w of this.pending.values()) w.reject(err);
    this.pending.clear();
    this.emit('exit', code);
  }

  /** @param {import('child_process').ChildProcessWithoutNullStreams} proc @param {(m: any, b: Buffer) => void} on */
  _reader(proc, on) {
    // Gom mảnh vào danh sách và chỉ nối khi đủ một khung, tránh copy O(n²) với ảnh lớn.
    /** @type {Buffer[]} */
    let chunks = [];
    let size = 0;
    let need = 8;
    proc.stdout.on('data', (d) => {
      chunks.push(d);
      size += d.length;
      while (size >= need) {
        let buf = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
        const n = buf.readUInt32LE(0);
        const m = buf.readUInt32LE(4);
        const total = 8 + n + m;
        if (size < total) { chunks = [buf]; need = total; return; }
        const msg = JSON.parse(buf.toString('utf8', 8, 8 + n));
        const bin = buf.subarray(8 + n, total);
        buf = buf.subarray(total);
        chunks = buf.length ? [buf] : [];
        size = buf.length;
        need = 8;
        on(msg, bin);
      }
    });
  }

  /** @param {string} doc @param {string} op @param {any} [args] @returns {Promise<any>} */
  async request(doc, op, args) {
    await this.start();
    return new Promise((resolve, reject) => {
      if (!this.running) { reject(new Error(t('The QGIS engine is not running'))); return; }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      if (this.worker) { this.worker.postMessage({ id, doc, op, args }); return; }
      const body = Buffer.from(JSON.stringify({ id, doc, op, args }), 'utf8');
      const head = Buffer.alloc(8);
      head.writeUInt32LE(body.length, 0);
      this.proc?.stdin.write(Buffer.concat([head, body]));
    });
  }

  stop() {
    const p = this.proc;
    const w = this.worker;
    this.proc = null;
    this.worker = null;
    this.starting = null;
    for (const x of this.pending.values()) x.reject(new Error(t('The QGIS engine was shut down')));
    this.pending.clear();
    w?.terminate();
    if (p) p.stdin.end(); // Python tự thoát khi stdin đóng (tối đa 5 giây)
  }
}

/** cmd.exe → python.exe: phải tắt cả cây. */
function killTree(/** @type {import('child_process').ChildProcess} */ p) {
  if (process.platform === 'win32' && p.pid) spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
  else p.kill('SIGKILL');
}

module.exports = { Engine };
