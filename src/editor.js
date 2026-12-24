// @ts-check
const vscode = require('vscode');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { t, language, catalog } = require('./l10n');

const VIEW_TYPE = 'vsQgis.project';
const DATA_VIEW_TYPE = 'vsQgis.data';
/** Mở thẳng file dữ liệu (.shp, .gpkg…) thay vì project. */
const isData = (/** @type {vscode.Uri} */ u) => !/\.qg[sz]$/i.test(u.fsPath);
// Lệnh nội bộ, webview không được gọi trực tiếp.
const HOST_ONLY = new Set(['save', 'backup']);

/** Một project đang mở. Trạng thái thật nằm trong tiến trình QGIS, ở đây chỉ giữ tham chiếu. */
class ProjectDocument {
  /** @param {vscode.Uri} uri @param {import('./engine').Engine} engine @param {string|undefined} backup */
  constructor(uri, engine, backup) {
    this.uri = uri;
    this.engine = engine;
    this.backup = backup;
    this.id = crypto.randomUUID();
    /** @type {Promise<any>|undefined} */
    this.opened = undefined;
    /** @type {vscode.WebviewPanel|undefined} */
    this.panel = undefined;
    this.disposed = false;
    /** @type {() => void} */
    this.onDispose = () => {};
    engine.retain();
  }

  open() {
    if (!this.opened) {
      const p = this.opened = this.engine.request(this.id, 'session.open', { path: this.uri.fsPath, backup: this.backup && fs.existsSync(this.backup) ? this.backup : undefined, data: isData(this.uri) });
      p.catch(() => { if (this.opened === p) this.opened = undefined; });
    }
    return this.opened;
  }

  /** @param {string} op @param {any} [args] */
  async request(op, args) {
    await this.open();
    return this.engine.request(this.id, op, args);
  }

  dispose() {
    this.disposed = true;
    if (this.engine.running && this.opened) this.engine.request(this.id, 'session.close').catch(() => {});
    this.engine.release();
    this.onDispose();
  }
}

/** @implements {vscode.CustomEditorProvider<ProjectDocument>} */
class ProjectEditorProvider {
  /** @param {vscode.ExtensionContext} context @param {import('./engine').Engine} engine
   *  @param {{ openDesktop: (f: string) => void, log: vscode.OutputChannel }} host */
  constructor(context, engine, host) {
    this.context = context;
    this.engine = engine;
    this.host = host;
    /** @type {Map<string, ProjectDocument>} */
    this.docs = new Map();
    /** @type {ProjectDocument|undefined} */
    this.active = undefined;
    /** @type {vscode.EventEmitter<vscode.CustomDocumentContentChangeEvent<ProjectDocument>>} */
    this._change = new vscode.EventEmitter();
    this.onDidChangeCustomDocument = this._change.event;

    engine.on('event', (msg, bin) => {
      const doc = this.docs.get(msg.doc);
      if (!doc) return;
      if (msg.ev === 'dirty') this._change.fire({ document: doc });
      // Sao chép sang vùng nhớ riêng để VS Code chuyển thẳng ArrayBuffer, không mã hoá base64.
      else doc.panel?.webview.postMessage({ t: 'ev', msg, bin: bin.length ? new Uint8Array(bin) : undefined });
    });
    engine.on('exit', (code) => {
      this.host.log.appendLine(t('The QGIS engine stopped unexpectedly (code {0})', code));
      for (const d of this.docs.values()) {
        d.opened = undefined;
        d.panel?.webview.postMessage({ t: 'dead', error: t('The QGIS engine stopped unexpectedly.'), restorable: !!d.backup });
      }
    });
  }

  /** @param {vscode.Uri} uri @param {vscode.CustomDocumentOpenContext} ctx */
  openCustomDocument(uri, ctx) {
    if (uri.scheme !== 'file') throw new Error(t('Only projects stored on disk can be opened'));
    const doc = new ProjectDocument(uri, this.engine, ctx.backupId);
    this.docs.set(doc.id, doc);
    doc.onDispose = () => { this.docs.delete(doc.id); if (this.active === doc) this.active = undefined; };
    // Khởi động lõi ngay, song song với việc dựng giao diện.
    doc.open().catch(() => {});
    return doc;
  }

  /** @param {ProjectDocument} doc @param {vscode.WebviewPanel} panel */
  resolveCustomEditor(doc, panel) {
    doc.panel = panel;
    if (panel.active) this.active = doc;
    panel.onDidChangeViewState(() => { if (panel.active) this.active = doc; });
    panel.onDidDispose(() => { if (doc.panel === panel) doc.panel = undefined; });
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    panel.webview.options = { enableScripts: true, localResourceRoots: [media] };
    panel.webview.onDidReceiveMessage((m) => this._message(doc, panel, m));
    panel.webview.html = this._html(panel.webview, media);
  }

  /** @param {ProjectDocument} doc @param {vscode.WebviewPanel} panel @param {any} m */
  async _message(doc, panel, m) {
    try {
      const result = m.t === 'op' ? await this._op(doc, m) : await this._host(doc, m.name, m.args || {});
      panel.webview.postMessage({ t: 'res', id: m.id, ok: true, result });
    } catch (e) {
      const err = /** @type {any} */ (e);
      panel.webview.postMessage({ t: 'res', id: m.id, ok: false, error: err?.message || String(e), code: err?.code });
    }
  }

  /** @param {ProjectDocument} doc @param {any} m */
  _op(doc, m) {
    if (HOST_ONLY.has(m.op) || String(m.op).startsWith('session.')) throw new Error(t('Command not allowed'));
    return doc.request(m.op, m.args);
  }

  /** Việc cần API của VS Code. @param {ProjectDocument} doc @param {string} name @param {any} a @returns {Promise<any>} */
  async _host(doc, name, a) {
    const dir = path.dirname(doc.uri.fsPath);
    switch (name) {
      case 'open': {
        const state = await doc.open();
        const now = this.docs.has(doc.id) ? await doc.engine.request(doc.id, 'state') : state;
        const { lost, newerFile } = state;
        state.lost = [];
        state.newerFile = ''; // chỉ báo một lần
        return { ...now, lost, newerFile, data: isData(doc.uri), mode: this.engine.mode, version: this.engine.install?.version || '', auto: !this.engine.allowLight };
      }
      case 'reopen':
        doc.opened = undefined;
        return doc.open();
      case 'pickOpen': {
        const r = await vscode.window.showOpenDialog({ canSelectMany: !!a.many, filters: a.filters, title: a.title, defaultUri: vscode.Uri.file(dir) });
        return r ? r.map((u) => u.fsPath) : null;
      }
      case 'pickSave': {
        const r = await vscode.window.showSaveDialog({ filters: a.filters, title: a.title, defaultUri: vscode.Uri.file(path.join(dir, a.name.replace(/[\\/:*?"<>|]/g, '_'))) });
        return r ? r.fsPath : null;
      }
      case 'save':
        return vscode.commands.executeCommand('workbench.action.files.save');
      case 'done': {
        vscode.window.showInformationMessage(a.text, t('Open file'), t('Open folder')).then((x) => {
          const u = vscode.Uri.file(a.path);
          if (x === t('Open file')) vscode.env.openExternal(u);
          else if (x) vscode.commands.executeCommand('revealFileInOS', u);
        });
        return null;
      }
      case 'saveProject': {
        await doc.request('save', { path: a.path });
        await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(a.path), VIEW_TYPE);
        return null;
      }
      case 'openQgis':
        await vscode.commands.executeCommand('workbench.action.files.save');
        return this.host.openDesktop(doc.uri.fsPath);
      case 'chooseQgis':
        return vscode.commands.executeCommand('vsQgis.chooseQgis');
      case 'selectEngine':
        return vscode.commands.executeCommand('vsQgis.selectVersion');
      case 'rescan':
        return this.switchEngine();
      case 'useLight':
        this.engine.allowLight = true;
        return null;
      case 'log':
        return this.host.log.show();
      default:
        throw new Error(t('Unsupported command: ') + name);
    }
  }

  /** Nạp lại mọi tab bằng lõi vừa chọn. */
  async switchEngine() { this.engine.allowLight = false; await this.restart(); }

  /** Đổi ngôn ngữ: lõi QGIS và các tab đang mở cập nhật ngay, không mất trạng thái. */
  async languageChanged() {
    if (this.engine.running) await this.engine.request('', 'language', { code: language() });
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    for (const d of this.docs.values()) if (d.panel) d.panel.webview.html = this._html(d.panel.webview, media);
  }

  async restart() {
    const dirty = [...this.docs.values()].some((d) => vscode.window.tabGroups.all.some((g) => g.tabs.some(
      (t) => t.isDirty && t.input instanceof vscode.TabInputCustom && t.input.uri.toString() === d.uri.toString())));
    if (dirty) {
      const ok = await vscode.window.showWarningMessage(t('Restarting discards unsaved changes in the open projects.'), { modal: true }, t('Restart'));
      if (!ok) return;
    }
    this.engine.stop();
    for (const d of this.docs.values()) {
      d.opened = undefined;
      d.panel?.webview.postMessage({ t: 'reload' });
    }
  }

  /** @param {ProjectDocument} doc */
  async saveCustomDocument(doc) {
    if (this.engine.mode === 'light') throw new Error(t('Light mode is view-only. Install QGIS to edit and save.'));
    let r = await doc.request('save', {});
    if (r.conflict) {
      const pick = await vscode.window.showWarningMessage(t('“{0}” was changed by another program after it was opened here.', path.basename(doc.uri.fsPath)),
        { modal: true, detail: t('Overwriting discards the outside changes.') }, t('Overwrite'));
      if (pick !== t('Overwrite')) throw new vscode.CancellationError();
      r = await doc.request('save', { force: true });
    }
    doc.backup = undefined;
  }

  /** @param {ProjectDocument} doc @param {vscode.Uri} dest */
  async saveCustomDocumentAs(doc, dest) {
    if (!/\.qg[sz]$/i.test(dest.fsPath)) throw new Error(t('The file name must end in .qgz or .qgs'));
    // Chế độ nhẹ không sửa gì nên “lưu thành” chỉ là sao chép file.
    if (this.engine.mode === 'light') await fs.promises.copyFile(doc.uri.fsPath, dest.fsPath);
    else await doc.request('save', { path: dest.fsPath, force: true });
  }

  /** @param {ProjectDocument} doc */
  async revertCustomDocument(doc) {
    doc.backup = undefined;
    doc.opened = undefined;
    await doc.open();
    doc.panel?.webview.postMessage({ t: 'reload' });
  }

  /** @param {ProjectDocument} doc @param {vscode.CustomDocumentBackupContext} ctx */
  async backupCustomDocument(doc, ctx) {
    const file = ctx.destination.fsPath + '.qgz';
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await doc.request('backup', { path: file });
    doc.backup = file;
    return { id: file, delete: () => { for (const f of [file, file + '~', file + '.edits.json']) fs.rm(f, { force: true }, () => {}); } };
  }

  /** @param {vscode.Webview} webview @param {vscode.Uri} media */
  _html(webview, media) {
    const uri = (/** @type {string} */ f) => webview.asWebviewUri(vscode.Uri.joinPath(media, f)).toString();
    const csp = `default-src 'none'; img-src ${webview.cspSource} data: blob:; style-src ${webview.cspSource}; script-src ${webview.cspSource}; font-src ${webview.cspSource}`;
    return `<!DOCTYPE html>
<html lang="${language()}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${uri('style.css')}">
</head><body data-vscode-context='{"preventDefaultContextMenuItems": true}'><div id="app"></div><script type="application/json" id="l10n">${JSON.stringify(catalog()).replace(/</g, '\\u003c')}</script><script type="module" src="${uri('main.js')}"></script></body></html>`;
  }
}

module.exports = { ProjectEditorProvider, VIEW_TYPE, DATA_VIEW_TYPE };
