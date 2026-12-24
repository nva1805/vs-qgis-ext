// @ts-check
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Engine } = require('./engine');
const { locate, fromPath } = require('./locate');
const { t, setLanguage } = require('./l10n');
const { ProjectEditorProvider, VIEW_TYPE, DATA_VIEW_TYPE } = require('./editor');

const config = () => vscode.workspace.getConfiguration('vsQgis');
/** @typedef {import('./locate').QgisInstall} QgisInstall */

/** @type {Engine|undefined} */
let engine;

/** @param {vscode.ExtensionContext} context */
function activate(context) {
  setLanguage(config().get('language') || 'en');
  const log = vscode.window.createOutputChannel('QGIS');
  engine = new Engine(() => engineConfig(context, log));
  engine.on('started', () => {
    const q = engine?.install;
    log.appendLine(q ? `QGIS ${q.version}: ${q.root}` : 'Light mode');
    if (q) context.globalState.update('lastRoot', q.root);
  });
  engine.on('log', (s) => log.append(s));
  const provider = new ProjectEditorProvider(context, engine, { openDesktop, log });

  const cmd = (/** @type {string} */ id, /** @type {(...a: any[]) => any} */ fn) =>
    context.subscriptions.push(vscode.commands.registerCommand(id, async (...a) => {
      try { return await fn(...a); } catch (e) {
        if (!(e instanceof vscode.CancellationError)) vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
      }
    }));

  for (const type of [VIEW_TYPE, DATA_VIEW_TYPE, DATA_VIEW_TYPE + '.text']) context.subscriptions.push(vscode.window.registerCustomEditorProvider(type, provider, {
    // Không giữ webview khi ẩn: trạng thái nằm ở lõi QGIS nên dựng lại rất nhanh, đỡ tốn RAM.
    webviewOptions: { retainContextWhenHidden: false },
    supportsMultipleEditorsPerDocument: false,
  }));
  context.subscriptions.push(log);

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((e) => {
    if (!e.affectsConfiguration('vsQgis.language')) return;
    setLanguage(config().get('language') || 'en');
    provider.languageChanged().catch((x) => log.appendLine(String(x)));
  }));
  cmd('vsQgis.newProject', (uri) => newProject(uri));
  cmd('vsQgis.openData', (uri) => { const u = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri; return u && vscode.commands.executeCommand('vscode.openWith', u, DATA_VIEW_TYPE + '.text'); });
  cmd('vsQgis.showLog', () => log.show());
  cmd('vsQgis.openInQgis', (uri) => {
    const target = uri instanceof vscode.Uri ? uri : provider.active?.uri;
    if (!target) throw new Error(t('Open a QGIS project first'));
    return openDesktop(target.fsPath);
  });
  cmd('vsQgis.chooseQgis', async () => {
    const pick = await vscode.window.showOpenDialog({ canSelectFolders: process.platform !== 'darwin', canSelectFiles: process.platform === 'darwin', title: t('Choose the QGIS install folder (the one containing “bin”)') });
    if (!pick) return;
    const hit = fromPath(pick[0].fsPath);
    if (!hit.length) throw new Error(t('QGIS is not in this folder (bin\\python-qgis.bat not found)'));
    await useInstall(hit[0]);
    await provider.switchEngine();
  });
  cmd('vsQgis.restart', () => provider.switchEngine());
  cmd('vsQgis.selectVersion', async () => {
    if (await selectVersion(context)) await provider.switchEngine();
  });
}

const useInstall = async (/** @type {QgisInstall} */ q) => {
  await config().update('qgisPath', q.root, vscode.ConfigurationTarget.Global);
  if (config().get('engine') === 'light') await config().update('engine', undefined, vscode.ConfigurationTarget.Global);
};
const describe = (/** @type {QgisInstall} */ q) => ({ label: `QGIS ${q.version === '0' ? '' : q.version}`.trim(), description: q.root, install: q });

/** Cấu hình cho mỗi lần khởi động lõi. Có nhiều bản QGIS mà chưa chọn thì hỏi một lần rồi nhớ. */
async function engineConfig(/** @type {vscode.ExtensionContext} */ context, /** @type {vscode.OutputChannel} */ log) {
  const mode = /** @type {'auto'|'qgis'|'light'} */ (config().get('engine') || 'auto');
  const base = { mode, threads: Number(config().get('renderThreads')) || undefined, cacheMB: Number(config().get('renderCacheMB')) || undefined };
  if (mode === 'light') return { ...base, installs: [], traces: [] };
  const configured = String(config().get('qgisPath') || '');
  const found = await locate({ configured, last: context.globalState.get('lastRoot') });
  log.appendLine('QGIS: ' + (found.installs.map((q) => `${q.version} (${q.root}, ${q.from})`).join('; ') || 'not found') + (found.scanned ? ' [disk scan]' : ''));
  for (const x of found.traces) log.appendLine(`  trace: ${x.from}: ${x.detail}`);
  if (found.badSetting && found.installs.length) {
    vscode.window.showWarningMessage(t('QGIS is not in the configured folder “{0}”. Using QGIS {1} instead.', configured, found.installs[0].version), t('Choose version…')).then((x) => { if (x) vscode.commands.executeCommand('vsQgis.selectVersion'); });
  } else if (!configured) {
    const seen = found.installs.map((q) => q.root).sort().join('|');
    if (found.installs.length > 1 && context.globalState.get('askedFor') !== seen) {
      const pick = await vscode.window.showQuickPick(found.installs.map(describe), { title: t('Several QGIS versions are installed. Which one should be used?'), placeHolder: t('You can change this later from the map status bar'), ignoreFocusOut: true });
      await context.globalState.update('askedFor', seen);
      if (pick) { await useInstall(pick.install); found.installs = [pick.install, ...found.installs.filter((q) => q !== pick.install)]; }
    }
  }
  return { ...base, installs: found.installs, traces: found.traces };
}

/** Danh sách mọi bản QGIS tìm được, kèm chế độ nhẹ. @returns {Promise<boolean>} có thay đổi không */
async function selectVersion(/** @type {vscode.ExtensionContext} */ context) {
  const found = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: t('Looking for QGIS…') }, () => locate({ configured: String(config().get('qgisPath') || ''), last: context.globalState.get('lastRoot') }));
  const now = engine?.install?.root;
  /** @type {(vscode.QuickPickItem & { install?: QgisInstall, act?: string })[]} */
  const items = found.installs.map((q) => ({ ...describe(q), detail: q.root === now ? t('In use') : undefined }));
  items.push({ label: '', kind: vscode.QuickPickItemKind.Separator }, { label: '$(folder) ' + t('Choose QGIS folder…'), act: 'browse' }, { label: '$(eye) ' + t('Light mode'), description: t('view only, does not use QGIS'), act: 'light', detail: engine?.mode === 'light' ? t('In use') : undefined });
  const pick = await vscode.window.showQuickPick(items, { title: t('Choose the QGIS version'), placeHolder: found.installs.length ? '' : t('QGIS was not found on this computer') });
  if (!pick) return false;
  if (pick.act === 'browse') { await vscode.commands.executeCommand('vsQgis.chooseQgis'); return false; }
  if (pick.act === 'light') { await config().update('engine', 'light', vscode.ConfigurationTarget.Global); return true; }
  if (pick.install) await useInstall(pick.install);
  return true;
}

async function newProject(/** @type {unknown} */ folder) {
  if (!engine) return;
  await engine.start();
  if (engine.mode === 'light') throw new Error(t('Creating projects needs QGIS. Light mode is view-only.'));
  const base = folder instanceof vscode.Uri ? folder : vscode.workspace.workspaceFolders?.[0]?.uri;
  const uri = await vscode.window.showSaveDialog({
    title: t('Create QGIS project'), filters: { 'QGIS project': ['qgz', 'qgs'] },
    defaultUri: base && vscode.Uri.joinPath(base, 'project.qgz'),
  });
  if (!uri) return;
  const crs = await pickCrs(engine);
  if (!crs) return;
  const bg = await vscode.window.showQuickPick([
    { label: t('Empty project'), map: false },
    { label: t('With OpenStreetMap basemap'), description: t('needs Internet'), map: true },
  ], { title: t('Basemap') });
  if (!bg) return;
  await engine.request('new', 'session.create', { path: uri.fsPath, crs, basemap: bg.map });
  await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE);
}

/** @param {Engine} eng @returns {Promise<string|undefined>} */
function pickCrs(eng) {
  return new Promise((resolve) => {
    const qp = vscode.window.createQuickPick();
    qp.title = t('Project CRS');
    qp.placeholder = t('Type an EPSG code or name, for example: 4326, VN-2000, UTM 48N');
    qp.matchOnDescription = true;
    let seq = 0;
    const search = async (/** @type {string} */ q) => {
      const n = ++seq;
      qp.busy = true;
      try {
        const found = await eng.request('new', 'crs.search', { q });
        if (n !== seq) return;
        qp.items = found.map((/** @type {any} */ c) => ({ label: c.id, description: c.name, alwaysShow: true }));
      } catch (e) {
        qp.hide();
        vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
      } finally { if (n === seq) qp.busy = false; }
    };
    qp.onDidChangeValue(search);
    qp.onDidAccept(() => { const it = qp.selectedItems[0]; if (it) { resolve(it.label); qp.hide(); } });
    qp.onDidHide(() => { resolve(undefined); qp.dispose(); });
    qp.show();
    search('');
  });
}

/** Mở file bằng phần mềm QGIS đầy đủ. */
async function openDesktop(/** @type {string} */ file) {
  const root = engine?.install?.root || String(config().get('qgisPath') || '');
  const q = (root && fromPath(root)[0]) || (await locate({ deep: false })).installs[0];
  if (!q?.desktop || !fs.existsSync(q.desktop)) throw new Error(t('The QGIS application was not found. Run “QGIS: Choose QGIS Install Folder…”.'));
  const opt = { detached: true, stdio: /** @type {'ignore'} */ ('ignore'), windowsHide: true, cwd: path.dirname(file) };
  const p = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/s', '/c', `""${q.desktop}" "${file}""`], { ...opt, windowsVerbatimArguments: true })
    : spawn(q.desktop, [file], opt);
  p.on('error', (e) => vscode.window.showErrorMessage(t('Cannot open QGIS: ') + e.message));
  p.unref();
}

function deactivate() { engine?.stop(); }

module.exports = { activate, deactivate };
