// Điểm vào của giao diện: nối bản đồ, bảng lớp, bảng thuộc tính với lõi QGIS.
import { t } from './l10n.js';
import { h, icon, btn, menu, menuFrom, toast, dialog, confirmBox, fmt } from './ui.js';
import { MapView } from './map.js';
import { LightCanvas } from './light.js';
import { Tools } from './tools.js';
import { LayerPanel } from './layers.js';
import { AttributeTable } from './table.js';
import { Inspector } from './inspector.js';

const vscode = acquireVsCodeApi();
const saved = vscode.getState() || {};
const VECTOR = ['gpkg', 'shp', 'geojson', 'json', 'kml', 'kmz', 'dxf', 'dgn', 'tab', 'mif', 'gml', 'gpx', 'fgb', 'csv', 'xlsx', 'sqlite', 'gdb', 'qlr'];
const RASTER = ['tif', 'tiff', 'vrt', 'jpg', 'jpeg', 'png', 'ecw', 'jp2', 'img', 'asc', 'sid', 'mbtiles'];

// ---------- cầu nối ----------
let nextId = 1;
const waiting = new Map();
const call = (msg) => new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, { resolve, reject }); vscode.postMessage({ ...msg, id }); });
const host = (name, args) => call({ t: 'host', name, args });
const op = (name, args) => call({ t: 'op', op: name, args });

const app = {
  op, host, toast, active: saved.active || null,
  fail(e) { toast(e?.message || String(e), 'error'); },
  hint(text, live) { hintEl.textContent = text; hintEl.hidden = !text; hintEl.classList.toggle('live', !!live); },
  moved(p) { coordEl.textContent = p.map((v) => fmt(v, state.crs?.geographic ? 6 : 2)).join(' ; '); },
  light: () => state.mode === 'light',
  /** Chức năng cần QGIS: báo rõ thay vì im lặng khi ở chế độ nhẹ. */
  needQgis() { if (app.light()) { toast(t('This function needs QGIS. Light mode is view-only.'), 'warn'); return true; } return false; },
  node: (id = app.active) => layers.byId.get(id),
  nodeName: (id) => layers.byId.get(id)?.name || '',
  activeGeom: () => app.node()?.geom,
  persist,
  toolChanged() { updateToolbar(); persist(); },
  layoutChanged() { splitRight.hidden = inspector.el.hidden; splitBottom.hidden = table.el.hidden; persist(); },
  highlight(paths) { tools.highlight = paths; map.draw(); },

  setActive(id) {
    if (app.active !== id) {
      app.active = id;
      tools.setEdit(null);
      layers.render();
      updateToolbar();
      persist();
      if (!inspector.el.hidden && inspector.mode === 'layer' && app.node()?.kind === 'layer') inspector.layer(id).catch(app.fail);
    }
  },

  /** Lớp vector đang chọn, báo lỗi dễ hiểu nếu chưa chọn. */
  vector(editing) {
    const n = app.node();
    if (n?.type !== 'vector') throw new Error(t('Select a vector layer in the Layers panel'));
    if (editing && !n.editing) throw new Error(t('Turn on editing for layer “{0}” first (pencil icon)', n.name));
    return n;
  },

  async identify(x, y, tol) { const r = await op('identify', { x, y, tol, layer: null }); app.highlight(r[0]?.paths || []); inspector.features_(r); },
  async select(a) { const n = app.vector(); await op('selectRect', { layer: n.id, ...a }); },
  async zoomSelection(layer) { const e = await op('extent', { selection: true, layer: layer || null }); e ? map.setExtent(e, 1.4) : toast(t('No features selected')); },
  async zoomLayer(id) { const e = await op('extent', { layer: id }); e ? map.setExtent(e) : toast(t('This layer has no data')); },
  async zoomFeature(layer, fid) {
    try {
      const f = await op('feature', { layer, fid });
      if (!f.paths.length) { toast(t('The feature has no geometry')); return; }
      const e = [Infinity, Infinity, -Infinity, -Infinity];
      for (const p of f.paths) for (let i = 0; i < p.c.length; i += 2) { e[0] = Math.min(e[0], p.c[i]); e[1] = Math.min(e[1], p.c[i + 1]); e[2] = Math.max(e[2], p.c[i]); e[3] = Math.max(e[3], p.c[i + 1]); }
      app.highlight(f.paths);
      map.setExtent(e, 1.6);
    } catch (x) { app.fail(x); }
  },

  // ---- chỉnh sửa ----
  async toggleEdit(id = app.active) {
    const n = app.node(id);
    if (n?.type !== 'vector') { toast(t('Select a vector layer in the Layers panel')); return; }
    if (!n.editing) { await op('editStart', { layer: id }); return; }
    if (n.modified) {
      const r = await dialog({ title: t('Stop editing'), text: t('Layer “{0}” has unsaved edits.', n.name), ok: t('Continue'), fields: [{ key: 'save', label: t('Edits'), type: 'select', options: [['1', t('Save to the data file')], ['0', t('Discard all edits')]] }], submit: (v) => op('editStop', { layer: id, save: v.save === '1' }) });
      if (!r) return;
    } else await op('editStop', { layer: id, save: false });
    if (EDIT_TOOLS.includes(tools.name)) tools.set('pan');
  },
  async addFeature(pts) {
    const n = app.vector(true);
    const r = await op('addFeature', { layer: n.id, pts });
    if (r.warn) toast(r.warn, 'warn');
    const f = await op('feature', { layer: n.id, fid: r.fid });
    if (f.attrs.length) inspector.features_([f]);
  },
  async deleteSelected() {
    try { const n = app.vector(true); const r = await op('deleteSelected', { layer: n.id }); toast(t('Deleted {0} features (Ctrl+Z to undo)', r.count)); } catch (e) { app.fail(e); }
  },
  undo: () => editOp('undo'), redo: () => editOp('redo'),
  async addField(layer) {
    await dialog({ title: t('Add field'), ok: t('Add'), fields: [{ key: 'name', label: t('Field name'), required: true }, { key: 'type', label: t('Type'), type: 'select', options: TYPES }], submit: (v) => op('addField', { layer, ...v }) });
  },
  async calc(layer, fields) {
    const n = app.node(layer);
    await dialog({ title: t('Calculate field values'), ok: t('Calculate'), wide: true, fields: [{ key: 'name', label: t('Write to field'), type: 'select', options: fields.map((f) => [f.name, f.name]) }, exprField(layer, fields, t('Expression'), '$area'), n.selected > 0 && { key: 'selected', label: t('Only the {0} selected features', n.selected), type: 'check', value: true }].filter(Boolean),
      submit: async (v) => { const r = await op('calcField', { layer, name: v.name, expr: v.expr, selected: !!v.selected }); toast(t('Calculated {0} features', fmt(r.count))); } });
  },
  async selectExpr(layer = app.active) {
    const n = app.node(layer);
    if (n?.type !== 'vector') { toast(t('Select a vector layer in the Layers panel')); return; }
    const p = await op('layerProps', { layer });
    await dialog({ title: t('Select by expression – {0}', n.name), ok: t('Select'), wide: true, fields: [exprField(layer, p.fields, t('Condition'), ''), { key: 'mode', label: t('Selection mode'), type: 'select', options: [['set', t('New selection')], ['add', t('Add to current selection')], ['remove', t('Remove from current selection')]] }],
      submit: async (v) => { const r = await op('selectExpr', { layer, ...v }); toast(t('{0} features selected', fmt(r.count))); } });
  },

  // ---- lớp ----
  showProps: (id) => inspector.layer(id).catch(app.fail),
  openTable: (id = app.active) => { if (app.node(id)?.type !== 'vector') toast(t('Select a vector layer in the Layers panel')); else table.open(id); },
  rename: (n) => !app.needQgis() && dialog({ title: t('Rename'), fields: [{ key: 'name', label: t('Name'), value: n.name, required: true }], submit: (v) => op('rename', { node: n.id, name: v.name }) }),
  async removeNode(n) {
    if (app.needQgis()) return;
    const what = n.kind === 'group' ? t('group “{0}” and every layer in it', n.name) : t('layer “{0}”', n.name);
    if (await confirmBox(t('Remove from project'), t('Remove {0}? The source data file is not deleted.{1}', what, n.modified ? t(' Unsaved edits of the layer will be lost.') : ''), t('Remove'))) await op('remove', { node: n.id }).catch(app.fail);
  },
  layerCrs: (id) => dialog({ title: t('Layer CRS'), text: t('This only declares the CRS; the data is not transformed. To transform it, use the “Reproject layer” tool.'), crsSearch, wide: true, fields: [{ key: 'crs', label: t('CRS'), type: 'crs', required: true }], submit: (v) => op('setLayerCrs', { layer: id, crs: v.crs }).then(() => inspector.mode === 'layer' && inspector.layer(id)) }),
  filterLayer: (id) => dialog({ title: t('Layer filter'), text: t('Only show features matching an SQL condition, for example: "TYPE" = \'A\'. Leave empty to remove the filter.'), fields: [{ key: 'filter', label: t('Condition'), type: 'textarea', value: app.node(id)?.filter }], submit: async (v) => { const r = await op('setFilter', { layer: id, filter: v.filter }); toast(t('{0} features remain', fmt(r.count))); } }),
  async loadQml(id) { const p = await host('pickOpen', { title: t('Load style'), filters: { [t('QGIS style')]: ['qml'] } }); if (p) await op('loadQml', { layer: id, path: p[0] }).then(() => inspector.layer(id)).catch(app.fail); },
  async saveQml(id) { const p = await host('pickSave', { title: t('Save style'), name: app.nodeName(id) + '.qml', filters: { [t('QGIS style')]: ['qml'] } }); if (p) await op('saveQml', { layer: id, path: p }).then(() => toast(t('Style saved'))).catch(app.fail); },

  layerMenu(x, y, n) {
    const v = n.type === 'vector' && n.valid;
    if (app.light()) {
      if (n.kind === 'layer') menu(x, y, [{ label: t('Zoom to layer'), icon: 'full', disabled: !n.valid, run: () => app.zoomLayer(n.id).catch(app.fail) }, v && { label: t('Open attribute table'), icon: 'table', run: () => table.open(n.id) }, { label: t('Information'), icon: 'identify', run: () => app.showProps(n.id) }]);
      return;
    }
    menu(x, y, n.kind === 'group' ? [
      { label: t('Rename… (F2)'), run: () => app.rename(n) }, { label: t('Remove group…'), icon: 'trash', run: () => app.removeNode(n) },
    ] : [
      { label: t('Zoom to layer'), icon: 'full', disabled: !n.valid, run: () => app.zoomLayer(n.id).catch(app.fail) },
      v && { label: t('Open attribute table'), icon: 'table', run: () => table.open(n.id) },
      { label: t('Style and properties'), icon: 'style', run: () => app.showProps(n.id) },
      v && null,
      v && { label: n.editing ? t('Stop editing') : t('Start editing'), icon: 'edit', disabled: !n.canEdit, run: () => app.toggleEdit(n.id).catch(app.fail) },
      v && { label: t('Filter…'), icon: 'filter', run: () => app.filterLayer(n.id) },
      v && { label: t('Export layer to file…'), icon: 'export', run: () => exportLayer(n) },
      null,
      { label: t('Rename… (F2)'), run: () => app.rename(n) }, { label: t('Duplicate'), disabled: !n.valid, run: () => op('duplicate', { layer: n.id }).catch(app.fail) },
      { label: t('Set CRS…'), run: () => app.layerCrs(n.id) },
      { label: t('Remove from project…'), icon: 'trash', run: () => app.removeNode(n) },
    ]);
  },

  async addFiles(paths) {
    if (app.needQgis()) return;
    paths ||= await host('pickOpen', { many: true, title: t('Add layer'), filters: { [t('GIS data')]: [...VECTOR, ...RASTER], [t('All files')]: ['*'] } });
    if (!paths?.length) return;
    const first = !layers.byId.size;
    const csv = paths.filter((p) => /\.csv$/i.test(p));
    const rest = paths.filter((p) => !/\.csv$/i.test(p));
    let added = [];
    try {
      busy(t('Adding layers…'));
      const r = rest.length ? await op('addFiles', { paths: rest }) : { added: [], choices: [], errors: [] };
      busy('');
      added = r.added;
      r.errors.forEach((e) => toast(e, 'error'));
      if (r.choices.length) {
        const many = new Set(r.choices.map((c) => c.file)).size > 1;
        const pick = await dialog({ title: t('Choose layers to add'), ok: t('Add'), wide: true, fields: [{ key: 'keys', label: many ? '' : r.choices[0].file, type: 'checks', required: true, options: r.choices.map((c) => [c.key, many ? `${c.file} – ${c.label}` : c.label, c.description]), value: r.choices.length === 1 ? [r.choices[0].key] : [] }] });
        if (pick) { busy(t('Adding layers…')); const x = await op('addSublayers', pick); x.errors.forEach((e) => toast(e, 'error')); added = added.concat(x.added); }
      }
      for (const p of csv) { const id = await addCsv(p); if (id) added.push(id); }
    } finally { busy(''); }
    if (added.length) afterAdd(added.at(-1), first);
  },
};

const TYPES = [['text', t('Text')], ['int', t('Integer')], ['real', t('Decimal')], ['date', t('Date')]];
const EDIT_TOOLS = ['add', 'vertex', 'move', 'split'];
const crsSearch = (q) => op('crsSearch', { q });
const editOp = async (name) => { const n = app.node(); if (!n?.editing) return; try { await op(name, { layer: n.id }); await tools.reloadEdit(); } catch (e) { app.fail(e); } };

function afterAdd(id, first) {
  app.active = id;
  layers.render();
  updateToolbar();
  persist();
  if (first) refreshCrsThen(() => app.zoomLayer(id));
}
async function refreshCrsThen(fn) { const s = await op('state'); setCrs(s.crs); await fn(); }

async function addCsv(path) {
  const name = path.split(/[\\/]/).pop();
  const { fields, crs } = await op('csvFields', { path });
  const guess = (re) => fields.find((f) => re.test(f)) || '';
  const opts = [['', t('(table without coordinates)')], ...fields.map((f) => [f, f])];
  let id = null;
  await dialog({ title: t('Add {0}', name), ok: t('Add'), crsSearch, wide: true, fields: [
    { key: 'x', label: t('X column (longitude / easting)'), type: 'select', options: opts, value: guess(/^(x|lon|lng|long|longitude|kinh.?do|e|east.*|dong)$/i) },
    { key: 'y', label: t('Y column (latitude / northing)'), type: 'select', options: opts, value: guess(/^(y|lat|latitude|vi.?do|n|north.*|bac)$/i) },
    { key: 'crs', label: t('CRS of the data'), type: 'crs', value: crs, show: (v) => v.x && v.y }],
  submit: async (v) => { id = await op('addCsv', { path, x: v.x || null, y: v.y || null, crs: v.crs || crs }); } });
  return id;
}

/** Ô biểu thức có danh sách trường và xem trước kết quả. */
function exprField(layer, fields, label, value) {
  const out = h('small.preview');
  let timer, n = 0;
  const check = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (!ta.value.trim()) { out.textContent = ''; return; }
      const k = ++n, r = await op('exprPreview', { layer, expr: ta.value }).catch((e) => ({ ok: false, error: e.message }));
      if (k !== n) return;
      out.classList.toggle('bad', !r.ok);
      out.textContent = r.ok ? t('Preview: ') + (r.value ?? 'NULL') : r.error;
    }, 200);
  };
  const ta = h('textarea', { rows: 3, value, spellcheck: false, 'aria-label': label, oninput: check });
  const insert = (s) => { ta.setRangeText(s, ta.selectionStart, ta.selectionEnd, 'end'); ta.focus(); check(); };
  const chip = (s, tip) => h('button.chip', { type: 'button', title: tip || '', onclick: () => insert(s) }, s);
  check();
  return { key: 'expr', label, type: 'custom', required: true, get: () => ta.value.trim(), el: h('div.expr', null, ta, out,
    h('div.chips', null, fields.map((f) => chip(`"${f.name}"`, f.type))), h('div.chips', null, chip('$area', t('Area')), chip('$length', t('Length')), chip('$perimeter', t('Perimeter')), chip('$x', t('X coordinate of the point')), chip('$y', t('Y coordinate of the point')), chip('round(, 2)', t('Round')), chip(t('\'text\''), t('String')), chip(' AND '), chip(' OR '), chip(' LIKE '), chip(' IS NULL'))) };
}

// ---------- menu chức năng ----------
const addMenu = (e) => menuFrom(e.currentTarget, [
  { label: t('From file (vector, raster, CSV…)'), icon: 'add', run: () => app.addFiles().catch(app.fail) },
  null,
  { label: t('OpenStreetMap basemap'), icon: 'raster', run: () => addXyz('OpenStreetMap', 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', 19) },
  { label: t('Esri satellite imagery'), icon: 'raster', run: () => addXyz('Esri World Imagery', 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', 19) },
  { label: t('Other XYZ basemap…'), icon: 'raster', run: () => dialog({ title: t('Add XYZ basemap'), ok: t('Add'), wide: true, fields: [{ key: 'name', label: t('Name'), value: t('XYZ basemap'), required: true }, { key: 'url', label: t('URL (with {x} {y} {z})'), required: true, placeholder: 'https://…/{z}/{x}/{y}.png' }, { key: 'zmax', label: t('Maximum zoom level'), type: 'number', value: 19, min: 0, max: 30 }], submit: (v) => op('addXyz', v).then((id) => afterAdd(id, !layers.byId.size)) }) },
  { label: 'WMS…', icon: 'raster', run: () => dialog({ title: t('Add WMS layer'), ok: t('Add'), wide: true, crsSearch, fields: [{ key: 'name', label: t('Name'), value: 'WMS', required: true }, { key: 'url', label: t('Service URL'), required: true, placeholder: 'https://…/wms' }, { key: 'layers', label: t('Layer names on the server (comma-separated)'), required: true }, { key: 'crs', label: t('CRS'), type: 'crs', value: state.crs.id }], submit: (v) => op('addWms', v).then((id) => afterAdd(id, false)) }) },
  null,
  { label: t('Create new layer…'), icon: 'newLayer', run: () => newLayer().catch(app.fail) },
  { label: t('Create layer group'), icon: 'group', run: () => op('addGroup', {}).catch(app.fail) },
]);
const addXyz = (name, url, zmax) => { const first = !layers.byId.size; op('addXyz', { name, url, zmin: 0, zmax }).then((id) => afterAdd(id, first)).catch(app.fail); };

async function newLayer() {
  const rows = [];
  const box = h('div.fields-edit');
  const addRow = (name = '', type = 'text') => {
    const r = { name: h('input', { type: 'text', value: name, placeholder: t('Field name'), spellcheck: false, 'aria-label': t('Field name') }), type: h('select', { 'aria-label': t('Type') }, TYPES.map(([v, l]) => h('option', { value: v }, l))) };
    r.type.value = type;
    const el = h('div', null, r.name, r.type, btn('close', t('Remove field'), () => { rows.splice(rows.indexOf(r), 1); el.remove(); }));
    rows.push(r);
    box.append(el);
  };
  addRow(t('name'));
  const v = await dialog({ title: t('Create new layer'), ok: t('Choose location…'), crsSearch, wide: true, fields: [
    { key: 'name', label: t('Layer name'), value: t('new_layer'), required: true },
    { key: 'geom', label: t('Geometry type'), type: 'select', value: 'polygon', options: [['polygon', t('Polygon')], ['line', t('Line')], ['point', t('Point')], ['none', t('Table without geometry')]] },
    { key: 'fields', label: t('Attribute fields'), type: 'custom', el: h('div', null, box, h('button.link', { type: 'button', onclick: () => addRow() }, t('+ Add field'))), get: () => rows.filter((r) => r.name.value.trim()).map((r) => ({ name: r.name.value.trim(), type: r.type.value })) },
    { key: 'crs', label: t('CRS'), type: 'crs', value: state.crs.id, required: true }] });
  if (!v) return;
  const path = await host('pickSave', { title: t('Save new layer'), name: v.name + '.gpkg', filters: { GeoPackage: ['gpkg'], Shapefile: ['shp'] } });
  if (!path) return;
  const id = await op('createLayer', { path, ...v });
  app.active = id;
  await op('editStart', { layer: id });
  persist();
  toast(t('Layer created with editing on; you can start drawing'));
}

async function exportLayer(n) {
  const v = await dialog({ title: t('Export layer “{0}”', n.name), ok: t('Choose location…'), crsSearch, wide: true, fields: [
    { key: 'ext', label: t('Format'), type: 'select', options: [['gpkg', 'GeoPackage (.gpkg)'], ['shp', 'Shapefile (.shp)'], ['geojson', 'GeoJSON (.geojson)'], ['csv', 'CSV (.csv)'], ['xlsx', 'Excel (.xlsx)'], ['dxf', 'AutoCAD DXF (.dxf)'], ['kml', 'Google Earth (.kml)'], ['fgb', 'FlatGeobuf (.fgb)']] },
    n.selected > 0 && { key: 'selected', label: t('Only export the {0} selected features', n.selected), type: 'check' },
    { key: 'add', label: t('Add the result to the map'), type: 'check' },
    { key: 'other', label: t('Transform to another CRS'), type: 'check' },
    { key: 'crs', label: t('CRS'), type: 'crs', value: '', show: (x) => x.other }].filter(Boolean) });
  if (!v) return;
  const path = await host('pickSave', { title: t('Export layer'), name: `${n.name}.${v.ext}`, filters: { [v.ext]: [v.ext] } });
  if (!path) return;
  busy(t('Exporting layer…'));
  try { await op('exportLayer', { layer: n.id, path, selected: !!v.selected, add: v.add, crs: v.other && v.crs ? v.crs : null }); host('done', { text: t('Layer exported'), path }); } catch (e) { app.fail(e); } finally { busy(''); }
}

const exportMenu = (e) => menuFrom(e.currentTarget, [
  ...(state.data ? [{ label: t('Save as QGIS project…'), icon: 'save', run: () => saveProject().catch(app.fail) }, null] : []),
  { label: t('Export view as image…'), icon: 'raster', run: () => exportImage().catch(app.fail) },
  { label: t('Create print layout (PDF)…'), icon: 'print', run: () => printMap().catch(app.fail) },
  ...(state.layouts.length ? [null, ...state.layouts.map((name) => ({ label: t('Export layout “{0}”…', name), icon: 'print', run: () => exportLayout(name).catch(app.fail) }))] : []),
]);
const DPI = { key: 'dpi', label: t('Resolution (dpi)'), type: 'number', min: 50, max: 600 };
async function working(text, fn) { busy(text); try { return await fn(); } finally { busy(''); } }
async function saveProject() {
  const path = await host('pickSave', { title: t('Save as QGIS project…'), name: state.path.split(/[\\/]/).pop().replace(/\.[^.]+$/, '') + '.qgz', filters: { [t('QGIS project')]: ['qgz', 'qgs'] } });
  if (path) await host('saveProject', { path });
}
async function exportImage() {
  const v = await dialog({ title: t('Export view as image'), ok: t('Choose location…'), fields: [{ ...DPI, value: 200, hint: t('A world file is included so GIS/CAD software can place the image.') }] });
  const path = v && await host('pickSave', { title: t('Export image'), name: t('map.png'), filters: { PNG: ['png'], JPEG: ['jpg'] } });
  if (path) { await working(t('Exporting image…'), () => op('exportImage', { path, dpi: v.dpi || 200 })); host('done', { text: t('Map image exported'), path }); }
}
async function printMap() {
  const used = new Set(state.layouts);
  let i = 1;
  while (used.has(t('Layout {0}', i))) i++;
  const v = await dialog({ title: t('Create print layout'), ok: t('Choose location…'), text: t('The layout is stored in the project and can be refined in QGIS.'), fields: [
    { key: 'title', label: t('Title'), value: state.title || '' }, { key: 'name', label: t('Layout name'), value: t('Layout {0}', i), required: true },
    { key: 'page', label: t('Page size'), type: 'select', options: ['A4', 'A3', 'A2', 'A1', 'A0'].map((x) => [x, x]) }, { key: 'orient', label: t('Orientation'), type: 'select', options: [['1', t('Landscape')], ['0', t('Portrait')]] },
    { key: 'scale', label: t('Scale 1: (empty = fit the view)'), type: 'number', min: 1 }, { ...DPI, value: 300 }, { key: 'legend', label: t('Include legend'), type: 'check', value: true }] });
  const path = v && await host('pickSave', { title: t('Save layout'), name: v.name + '.pdf', filters: { PDF: ['pdf'], PNG: ['png'] } });
  if (!path) return;
  await working(t('Creating layout…'), () => op('createLayout', { name: v.name, title: v.title, page: v.page, landscape: v.orient === '1', scale: v.scale || 0, legend: v.legend, dpi: v.dpi || 300, path }));
  host('done', { text: t('Layout created'), path });
}
async function exportLayout(name) {
  const path = await host('pickSave', { title: t('Export layout'), name: name + '.pdf', filters: { PDF: ['pdf'], PNG: ['png'] } });
  if (path) { await working(t('Exporting layout…'), () => op('exportLayout', { name, path })); host('done', { text: t('Layout exported'), path }); }
}

const toolMenu = async (e) => { const el = e.currentTarget; const list = (app.algs ||= await op('algorithms')); menuFrom(el, list.map((a) => ({ label: a.name, icon: 'tools', run: () => runAlg(a).catch(app.fail) }))); };
async function runAlg(a) {
  const vec = layers.layers((n) => n.type === 'vector' && n.valid);
  if (!vec.length) throw new Error(t('The project has no vector layers'));
  const opts = vec.map((n) => [n.id, n.name]);
  const cur = vec.some((n) => n.id === app.active) ? app.active : vec[0].id;
  const fields = [];
  let input;
  for (const p of a.params) {
    const f = { key: p.key, label: p.label, value: p.default };
    if (p.type === 'layer') Object.assign(f, { type: 'select', options: opts, value: p.key === 'INPUT' ? cur : (vec.find((n) => n.id !== cur) || vec[0]).id });
    else if (p.type === 'layers') Object.assign(f, { type: 'checks', options: opts, value: [] });
    else if (p.type === 'number') Object.assign(f, { type: 'number', required: true });
    else if (p.type === 'bool') f.type = 'check';
    else if (p.type === 'enum') Object.assign(f, { type: 'select', options: p.options });
    else if (p.type === 'crs') Object.assign(f, { type: 'crs', required: true, value: state.crs.id });
    else if (p.type === 'field') {
      const el = h('select');
      const fill = async (id) => { const lp = await op('layerProps', { layer: id }); el.replaceChildren(h('option', { value: '' }, t('(no field)')), ...lp.fields.map((x) => h('option', { value: x.name }, x.name))); };
      fill(cur);
      input = fill;
      Object.assign(f, { type: 'custom', el, get: () => el.value });
    }
    fields.push(f);
  }
  let last = cur;
  if (input) fields[0].show = (v) => { if (v.INPUT !== last) { last = v.INPUT; input(last); } return true; };
  if (a.params[0].key === 'INPUT') fields.push({ key: '_selected', label: t('Only use selected features of the input layer'), type: 'check', show: (v) => app.node(v.INPUT)?.selected > 0 });
  const v = await dialog({ title: a.name, ok: t('Choose location…'), crsSearch, wide: true, fields });
  if (!v) return;
  if (v._selected && !(app.node(v.INPUT)?.selected > 0)) v._selected = false;
  const path = await host('pickSave', { title: t('Save result'), name: a.id + '.gpkg', filters: { GeoPackage: ['gpkg'], Shapefile: ['shp'] } });
  if (!path) return;
  const r = await working(a.name + '…', () => op('runAlg', { alg: a.id, params: v, path, name: path.split(/[\\/]/).pop().replace(/\.\w+$/, '') }));
  toast(t('Done: {0} features', fmt(r.count)));
  app.active = r.layer;
  layers.render();
  updateToolbar();
}

// ---------- dựng giao diện ----------
let state = { crs: { valid: false, id: '' }, layouts: [] };
const hintEl = h('div.hint', { hidden: true });
const coordEl = h('span.coord', { title: t('Cursor coordinates') });
const scaleEl = h('input.scale', { type: 'text', 'aria-label': t('Scale'), title: t('Map scale; type a number and press Enter'), onkeydown: (e) => { if (e.key === 'Enter') { const s = Number(e.target.value.replace(/^1:/, '').replace(/[^\d]/g, '')); if (s) map.setScale(s); map.over.focus(); } } });
const crsEl = h('button.crsbtn', { type: 'button', title: t('Project CRS'), onclick: () => dialog({ title: t('Project CRS'), crsSearch, wide: true, fields: [{ key: 'crs', label: t('CRS'), type: 'crs', value: state.crs.id, required: true }], submit: async (v) => { const r = await op('setCrs', v); setCrs(r.crs); map.frame = null; tools.setEdit(null); tools.highlight = []; map.setExtent(r.extent, 1); } }) });
const progEl = h('span.prog');
const engineEl = h('button.crsbtn', { type: 'button', title: t('Choose the QGIS version'), onclick: () => host('selectEngine').catch(app.fail) });
const banner = h('div.banner', { hidden: true, role: 'status' });
const barEl = h('div.bar', { hidden: true });

const map = new MapView({
  op,
  onMove() {},
  onView(err) {
    if (err) app.fail(err);
    barEl.hidden = !map.rendering && !busyText;
    const s = map.view && map.currentScale();
    if (s && document.activeElement !== scaleEl) scaleEl.value = '1:' + fmt(Math.round(s));
    clearTimeout(app.pt);
    app.pt = setTimeout(persist, 300);
  },
});
const layers = new LayerPanel(app);
const tools = new Tools(map, app);
Object.assign(app, { map, tools });
const table = new AttributeTable(app);
const inspector = new Inspector(app);

const T = {};
const tool = (id, ic, title) => (T[id] = btn(ic, title, () => { try { if (EDIT_TOOLS.includes(id) && id !== 'x') app.vector(true); tools.set(id); } catch (e) { app.fail(e); } }));
const act = (id, ic, title, fn, label) => (T[id] = btn(ic, title, (e) => { try { Promise.resolve(fn(e)).catch(app.fail); } catch (x) { app.fail(x); } }, label));
const drop = (b) => { b.append(icon('down')); b.classList.add('drop'); return b; };
const group = (...k) => h('div.tgroup', null, ...k);
const bar = h('header.toolbar', { role: 'toolbar', 'aria-label': t('Tools') },
  group(drop(act('addLayer', 'add', t('Add layer'), addMenu, t('Add layer')))),
  group(tool('pan', 'pan', t('Pan map')), tool('zoomBox', 'zoomBox', t('Zoom to box (Shift+click: zoom out)')), act('full', 'full', t('Zoom full'), async () => { const e = await op('extent'); e ? map.setExtent(e) : toast(t('The project has no data yet')); }), act('zoomSel', 'zoomSel', t('Zoom to selection'), () => app.zoomSelection()), act('prev', 'prev', t('Previous view'), () => map.go(-1)), act('next', 'next', t('Next view'), () => map.go(1))),
  group(tool('identify', 'identify', t('Identify features')), tool('select', 'select', t('Select features (click or drag a box, Ctrl to add)')), act('expr', 'expr', t('Select by expression'), () => app.selectExpr()), act('clear', 'clear', t('Deselect all'), () => op('clearSelection')), act('table', 'table', t('Attribute table'), () => app.openTable())),
  group(tool('length', 'length', t('Measure distance')), tool('area', 'area', t('Measure area'))),
  group(act('edit', 'edit', t('Toggle editing of the active layer'), () => app.toggleEdit()), act('saveEdits', 'save', t('Save layer edits'), () => op('editSave', { layer: app.vector(true).id }).then(() => toast(t('Saved to the data file')))), tool('add', 'addFeature', t('Draw new feature')), tool('vertex', 'vertex', t('Edit vertices')), tool('move', 'move', t('Move selected features')), tool('split', 'split', t('Split features with a line')), act('merge', 'merge', t('Merge selected features'), () => op('merge', { layer: app.vector(true).id })), act('del', 'trash', t('Delete selected features (Delete)'), () => app.deleteSelected()), act('undo', 'undo', t('Undo (Ctrl+Z)'), () => app.undo()), act('redo', 'redo', t('Redo (Ctrl+Y)'), () => app.redo()), act('snap', 'snap', t('Snap to vertices and segments'), () => { tools.snapOn = !tools.snapOn; tools.snapPt = null; updateToolbar(); persist(); })),
  group(drop(act('tools', 'tools', t('Processing tools'), toolMenu)), drop(act('print', 'print', t('Export and print'), exportMenu)), act('qgis', 'qgis', t('Save, then open in QGIS'), () => host('openQgis'))));

function updateToolbar() {
  const n = app.node(), v = n?.type === 'vector' && n.valid, ed = v && n.editing;
  for (const id of ['pan', 'zoomBox', 'identify', 'select', 'length', 'area', ...EDIT_TOOLS]) { T[id].classList.toggle('on', tools.name === id); T[id].setAttribute('aria-pressed', String(tools.name === id)); }
  T.edit.classList.toggle('on', !!ed);
  T.edit.disabled = !v || !n.canEdit;
  for (const id of ['add', 'vertex', 'move', 'split', 'merge', 'del']) T[id].disabled = !ed || n.geom === 'none';
  T.del.disabled = !ed;
  T.split.disabled ||= n?.geom === 'point';
  T.merge.disabled ||= !(n.selected > 1);
  T.move.disabled ||= !n.selected;
  T.saveEdits.disabled = !ed || !n.modified;
  T.undo.disabled = !ed || !n.canUndo;
  T.redo.disabled = !ed || !n.canRedo;
  T.expr.disabled = T.table.disabled = T.select.disabled = !v;
  T.snap.classList.toggle('on', tools.snapOn);
  if (!ed && EDIT_TOOLS.includes(tools.name)) tools.set('pan');
  for (const id of ['addLayer', 'newLayer', 'newGroup', 'tools', 'print', 'qgis']) T[id].disabled = app.light();
  crsEl.disabled = app.light();
}

/** Vạch kéo đổi kích thước bảng. */
function splitter(cls, prop, get, set) {
  return h('div.split.' + cls, { role: 'separator', onpointerdown: (e) => {
    const el = e.currentTarget, x = e.clientX, y = e.clientY, start = get();
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (m) => set(start, m.clientX - x, m.clientY - y);
    el.onpointerup = () => { el.onpointermove = null; persist(); };
  } });
}
const size = { left: 240, right: 300, bottom: 240, hideLeft: false, ...saved.size };
const LEFT_MIN = 150;
const applySize = () => {
  left.style.width = size.left + 'px';
  left.hidden = splitLeft.hidden = size.hideLeft;
  rail.hidden = !size.hideLeft;
  inspector.el.style.width = size.right + 'px'; table.el.style.height = size.bottom + 'px'; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const left = h('aside.left', { 'aria-label': t('Layers') }, h('div.panel-head', null, h('b', null, t('Layers')), h('span.grow'), act('newLayer', 'newLayer', t('Create new layer'), () => newLayer()), act('newGroup', 'group', t('Create layer group'), () => op('addGroup', {}).catch(app.fail)), btn('collapse', t('Hide Layers panel'), () => showLeft(false))), layers.el);
/** Thu hẳn bảng Lớp vào cạnh trái, còn lại một vạch hẹp để mở ra. */
const showLeft = (on) => { size.hideLeft = !on; applySize(); persist(); (on ? layers.el : rail).focus(); };
const rail = h('button.rail', { type: 'button', hidden: true, title: t('Show Layers panel'), 'aria-label': t('Show Layers panel'), onclick: () => showLeft(true) }, icon('expand'), h('span', null, t('Layers')));
// Kéo hẹp quá nửa bề rộng tối thiểu thì thu luôn; kéo ngược lại trong cùng lần kéo sẽ mở ra.
const splitLeft = splitter('v', 'left', () => size.left, (s, dx) => { const w = s + dx; size.hideLeft = w < LEFT_MIN / 2; size.left = size.hideLeft ? s : clamp(w, LEFT_MIN, innerWidth * 0.6); applySize(); });
splitLeft.title = t('Drag to resize, double-click to hide');
splitLeft.addEventListener('dblclick', () => showLeft(false));
const splitRight = splitter('v', 'right', () => size.right, (s, dx) => { size.right = clamp(s - dx, 200, innerWidth / 2); applySize(); });
const splitBottom = splitter('hz', 'bottom', () => size.bottom, (s, _x, dy) => { size.bottom = clamp(s - dy, 100, innerHeight - 200); applySize(); });
splitRight.hidden = splitBottom.hidden = true;
map.el.append(barEl, hintEl);
const cover = h('div.cover');
document.getElementById('app').append(bar, h('main', null, rail, left, splitLeft, h('div.center', null, banner, map.el, splitBottom, table.el), splitRight, inspector.el),
  h('footer.status', null, coordEl, progEl, h('span.grow'), h('span', null, t('Scale')), scaleEl, crsEl, engineEl), cover);
applySize();

let busyText = '';
function busy(text) { busyText = text; progEl.textContent = text; barEl.hidden = !text && !map.rendering; }
function setCrs(c) { state.crs = c; map.geographic = c.geographic; crsEl.textContent = c.valid ? c.id : t('No CRS'); crsEl.title = t('Project CRS: {0}', c.name || t('none')); }

function persist() {
  if (!state.ready) return;
  vscode.setState({ view: map.view, crs: state.crs.id, active: app.active, tool: tools.name, sketch: tools.sketch, snap: tools.snapOn, size, table: table.layer || null, hideBanner: saved.hideBanner });
}

function showEngine() {
  const light = app.light();
  engineEl.textContent = light ? t('Light mode') : `QGIS ${state.version}`;
  engineEl.classList.toggle('warn', light);
  banner.hidden = !light || !!saved.hideBanner;
  if (light) banner.replaceChildren(h('span', null, t('Light mode: view only, some styles are approximate. Install QGIS for the exact map, editing and printing.')), h('button.link', { type: 'button', onclick: () => host('chooseQgis').catch(app.fail) }, t('Choose QGIS folder…')), h('button.link', { type: 'button', onclick: () => host('rescan').catch(app.fail) }, t('Search again')), btn('close', t('Close'), () => { saved.hideBanner = true; banner.hidden = true; persist(); }));
}
const canvas = new LightCanvas((m, bmp) => {
  if (m.error) app.fail(new Error(m.error));
  if (map.wanted(m)) map.show(m, bmp); else bmp.close();
  if (m.partial) return;
  const tip = m.zoomIn?.length ? t('Zoom in to see: {0}', m.zoomIn.join(', ')) : '';
  if (tip ? hintEl.hidden : canvas.tip && hintEl.textContent === canvas.tip) app.hint(tip);
  canvas.tip = tip;
}, () => map.seq);

// ---------- khởi động ----------
function showCover(...kids) { cover.replaceChildren(h('div', null, ...kids)); cover.hidden = false; }

async function load(name = 'open') {
  showCover(h('div.spin'), h('p', null, t('Opening with the QGIS engine…')));
  try {
    const s = await host(name);
    const old = state.ready ? { view: map.view, crs: state.crs.id } : saved;
    state = { ...s, ready: true };
    setCrs(s.crs);
    showEngine();
    map.background = s.background;
    layers.update(s.tree);
    if (!layers.byId.has(app.active)) app.active = layers.layers((n) => n.valid)[0]?.id || null;
    layers.render();
    cover.hidden = true;
    // Quay lại tab: giữ đúng khung nhìn, công cụ và hình đang vẽ dở.
    if (old.view && old.crs === s.crs.id) { map.view = old.view; map.changed(0); } else if (s.extent) map.setExtent(s.extent, 1); else if (s.full) map.setExtent(s.full); else map.setExtent(s.crs.geographic ? [102, 8, 110, 24] : [400000, 900000, 900000, 2600000], 1);
    tools.snapOn = saved.snap ?? true;
    tools.set(saved.tool && (!EDIT_TOOLS.includes(saved.tool) || app.node()?.editing) ? saved.tool : 'pan');
    if (saved.sketch?.length) tools.sketch = saved.sketch;
    updateToolbar();
    if (saved.table && layers.byId.has(saved.table)) table.open(saved.table);
    if (s.newerFile) toast(t('This project was last saved with QGIS {0}. Saving it here writes it in the format of QGIS {1}.', s.newerFile, s.version), 'warn');
    if (s.lost?.length) toast(t('Unsaved edits could not be restored because the data has changed: {0}', s.lost.join(', ')), 'error');
    const bad = layers.layers((n) => !n.valid).length;
    if (bad) toast(t('{0} layers have a missing data source (marked in the Layers panel)', bad), 'warn');
  } catch (e) {
    showCover(icon('warn'), h('p', null, e.message), e.code === 'NO_QGIS' && h('p.muted', null, t('This extension opens files with the QGIS installed on your computer. Install QGIS (qgis.org) or point to its folder.')),
      h('div.btns', null, h('button.primary', { type: 'button', onclick: () => load() }, t('Try again')), h('button', { type: 'button', onclick: () => host('chooseQgis').catch(app.fail) }, t('Choose QGIS folder…')), e.code === 'QGIS_BROKEN' && h('button', { type: 'button', onclick: async () => { await host('useLight'); load(); } }, t('Use light mode (view only)')), h('button', { type: 'button', onclick: () => host('log') }, t('Show log'))));
  }
}

const onEvent = {
  temporary: () => toast(t('This is a temporary map of the data file. To keep layers and styles, use “Save as QGIS project…” in the Export and print menu.')),
  geo: (m, bin) => canvas.push(m, bin),
  frame: (m, bin) => map.onFrame(m, bin),
  progress: (m) => { if (!cover.hidden) { const p = cover.querySelector('p'); if (p) p.textContent = m.text; } else if (m.text) progEl.textContent = m.text; else progEl.textContent = busyText; },
  tree(m) {
    layers.update(m.tree);
    state.layouts = m.layouts;
    setCrs(m.crs);
    if (app.active && !layers.byId.has(app.active)) { app.active = null; tools.setEdit(null); }
    if (table.layer) {
      const n = layers.byId.get(table.layer);
      if (!n) table.close(); else if (table.meta && table.meta.editing !== n.editing) table.reload();
    }
    if (inspector.mode === 'layer' && !layers.byId.has(inspector.props?.id)) inspector.close();
    // Kết quả tra cứu phải đổi giữa xem và sửa khi bật/tắt chỉnh sửa.
    if (inspector.mode === 'features' && inspector.features.some((f) => f.fid != null && layers.byId.get(f.layer)?.editing !== f.editing)) refreshFeatures();
    updateToolbar();
    map.request(30);
  },
  changed(m) {
    const n = layers.byId.get(m.layer);
    if (n?.modified && !m.modified) { // vừa lưu hoặc huỷ: ID của đối tượng mới đã đổi
      if (tools.edit?.layer === m.layer) tools.reloadEdit();
      if (inspector.mode === 'features') refreshFeatures();
      tools.highlight = [];
    }
    if (n) { Object.assign(n, { selected: m.selected, modified: m.modified, canUndo: m.canUndo, canRedo: m.canRedo }); layers.render(); }
    updateToolbar();
    map.request(20);
    if (table.layer === m.layer) m.data ? table.reload() : table.selectionChanged();
  },
  tableDone: (m) => table.done(m),
};
async function refreshFeatures() {
  const list = await Promise.all(inspector.features.filter((f) => f.fid != null && layers.byId.has(f.layer)).map((f) => op('feature', { layer: f.layer, fid: f.fid }).catch(() => null)));
  if (inspector.mode === 'features') list.some(Boolean) ? inspector.features_(list.filter(Boolean)) : inspector.close();
}

addEventListener('message', ({ data: m }) => {
  if (m.t === 'res') { const w = waiting.get(m.id); waiting.delete(m.id); if (!w) return; m.ok ? w.resolve(m.result) : w.reject(Object.assign(new Error(m.error), { code: m.code })); } else if (m.t === 'ev') onEvent[m.msg.ev]?.(m.msg, m.bin);
  else if (m.t === 'reload') load();
  else if (m.t === 'dead') showCover(icon('warn'), h('p', null, m.error), h('p.muted', null, m.restorable ? t('The latest backup will be restored.') : t('Unsaved changes may have been lost.')), h('div.btns', null, h('button.primary', { type: 'button', onclick: () => load('reopen') }, t('Reopen')), h('button', { type: 'button', onclick: () => host('log') }, t('Show log'))));
});

// Kéo file từ Explorer của VS Code vào bản đồ (giữ Shift khi thả).
addEventListener('dragover', (e) => { if (!layers.dragging) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (layers.dragging) return;
  e.preventDefault();
  const uris = (e.dataTransfer.getData('application/vnd.code.uri-list') || e.dataTransfer.getData('text/uri-list')).split(/\r?\n/).filter((u) => u.startsWith('file:'));
  const paths = uris.map((u) => { const p = decodeURIComponent(new URL(u).pathname); return /^\/[a-z]:/i.test(p) ? p.slice(1) : p; });
  if (paths.length) app.addFiles(paths).catch(app.fail);
  else if (e.dataTransfer.files.length) toast(t('Drag files from the VS Code Explorer, or use the “Add layer” button'), 'warn');
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) map.request(0); });
load();
