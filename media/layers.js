// Bảng Lớp: cây lớp/nhóm, bật tắt, kéo thả, chú giải.
import { t } from './l10n.js';
import { h, icon } from './ui.js';

export class LayerPanel {
  /** @param {any} app */
  constructor(app) {
    this.app = app;
    this.tree = [];
    this.el = h('div.tree', { role: 'tree', 'aria-label': t('Map layers'), tabIndex: 0, onkeydown: (e) => this.key(e) });
    this.byId = new Map();
  }

  update(tree) {
    this.tree = tree;
    this.byId.clear();
    const index = (nodes, parent) => nodes.forEach((n, i) => { n.parent = parent; n.index = i; this.byId.set(n.id, n); if (n.children) index(n.children, n.id); });
    index(tree, 'G:');
    this.render();
  }

  /** Danh sách lớp phẳng. */
  layers(filter = () => true) { return [...this.byId.values()].filter((n) => n.kind === 'layer' && filter(n)); }

  render() {
    const rows = [];
    const walk = (nodes, depth, on) => nodes.forEach((n) => {
      rows.push(this.row(n, depth, on));
      if (!n.expanded) return;
      if (n.children) walk(n.children, depth + 1, on && n.visible);
      else if (n.legend?.length > 1) for (const l of n.legend) rows.push(this.legendRow(n, l, depth + 1));
    });
    walk(this.tree, 0, true);
    this.el.replaceChildren(...rows);
    if (!rows.length) this.el.append(h('div.empty', null, h('p', null, t('This project has no layers yet.')), h('button.primary', { type: 'button', onclick: () => this.app.addFiles() }, t('Add layer from file…'))));
  }

  row(n, depth, on) {
    const { app } = this;
    const hasKids = n.children || n.legend?.length > 1;
    const single = n.legend?.length === 1 && n.legend[0].icon;
    const type = n.kind === 'group' ? 'group' : !n.valid ? 'warn' : n.type === 'raster' ? 'raster' : n.geom || 'none';
    const badges = [
      n.editing && h('span.badge' + (n.modified ? '.hot' : ''), { title: n.modified ? t('Has unsaved edits') : t('Editing is on') }, icon('edit')),
      n.filter && h('span.badge', { title: t('Filter: ') + n.filter }, icon('filter')),
      n.notes?.length > 0 && h('span.badge.hot', { title: n.notes.join('\n') }, '≈'),
      n.noCrs && h('span.badge.hot', { title: t('The layer has no CRS. Right-click to set one') }, '?'),
      n.selected > 0 && h('span.count', { title: t('Selected features') }, n.selected),
    ];
    return h('div.node' + (n.id === app.active ? '.active' : '') + (on && n.visible ? '' : '.off') + (n.kind === 'layer' && !n.valid ? '.broken' : ''), {
      role: 'treeitem', 'aria-selected': String(n.id === app.active), 'aria-expanded': hasKids ? String(n.expanded) : null, draggable: !app.light(), title: n.kind === 'layer' && !n.valid ? n.error || t('The data source of this layer cannot be opened') : n.name,
      style: { paddingLeft: 4 + depth * 14 + 'px' },
      onclick: () => app.setActive(n.id),
      ondblclick: () => (n.kind === 'layer' ? app.showProps(n.id) : this.toggle(n)),
      oncontextmenu: (e) => { e.preventDefault(); app.setActive(n.id); app.layerMenu(e.clientX, e.clientY, n); },
      ondragstart: (e) => { this.dragging = n.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/x-qgis-node', n.id); },
      ondragend: () => { this.dragging = null; this.mark(); },
      ondragover: (e) => this.over(e, n),
      ondragleave: () => this.mark(),
      ondrop: (e) => this.drop(e, n),
    },
    h('button.twist' + (n.expanded ? '.open' : ''), { type: 'button', tabIndex: -1, 'aria-label': t('Expand/collapse'), style: { visibility: hasKids ? 'visible' : 'hidden' }, onclick: (e) => { e.stopPropagation(); this.toggle(n); }, ondblclick: (e) => e.stopPropagation() }, icon('chevron')),
    h('input', { type: 'checkbox', tabIndex: -1, checked: n.visible, 'aria-label': t('Show ') + n.name, onclick: (e) => e.stopPropagation(), ondblclick: (e) => e.stopPropagation(), onchange: (e) => app.op('setVisible', { node: n.id, on: e.target.checked }).catch((x) => app.fail(x)) }),
    single ? h('img.sym', { src: n.legend[0].icon, alt: '' }) : icon(type),
    h('span.name', null, n.name), ...badges);
  }

  legendRow(n, l, depth) {
    return h('label.legend', { style: { paddingLeft: 26 + (depth + (l.level || 0)) * 14 + 'px' }, title: l.label },
      l.checkable && h('input', { type: 'checkbox', checked: l.on, onchange: (e) => this.app.op('legendCheck', { layer: n.id, key: l.key, on: e.target.checked }).catch((x) => this.app.fail(x)) }),
      l.icon && h('img.sym', { src: l.icon, alt: '' }), h('span.name', null, l.label || t('(other)')));
  }

  toggle(n) { n.expanded = !n.expanded; this.render(); this.app.op('setExpanded', { node: n.id, on: n.expanded }); }

  mark(el, cls) { this.el.querySelectorAll('.drop-in,.drop-before,.drop-after').forEach((x) => x.classList.remove('drop-in', 'drop-before', 'drop-after')); el?.classList.add(cls); }
  place(e, n) {
    const r = e.currentTarget.getBoundingClientRect();
    const k = (e.clientY - r.top) / r.height;
    if (n.kind === 'group') return k < 0.25 ? 'before' : k > 0.75 && !n.expanded ? 'after' : 'in';
    return k < 0.5 ? 'before' : 'after';
  }
  over(e, n) { if (!this.dragging || this.dragging === n.id) return; e.preventDefault(); e.stopPropagation(); this.mark(e.currentTarget, 'drop-' + this.place(e, n)); }
  drop(e, n) {
    if (!this.dragging) return;
    e.preventDefault();
    e.stopPropagation();
    const where = this.place(e, n), node = this.dragging;
    this.mark();
    this.dragging = null;
    this.app.op('move', where === 'in' ? { node, parent: n.id, index: 0 } : { node, parent: n.parent, index: n.index + (where === 'after' ? 1 : 0) }).catch((x) => this.app.fail(x));
  }

  key(e) {
    const vis = [];
    const walk = (nodes) => nodes.forEach((n) => { vis.push(n); if (n.children && n.expanded) walk(n.children); });
    walk(this.tree);
    const i = vis.findIndex((n) => n.id === this.app.active), n = vis[i];
    if (e.key === 'ArrowDown' && vis[i + 1]) this.app.setActive(vis[i + 1].id);
    else if (e.key === 'ArrowUp' && vis[i - 1]) this.app.setActive(vis[i - 1].id);
    else if (!n) return;
    else if (e.key === ' ') this.app.op('setVisible', { node: n.id, on: !n.visible });
    else if (e.key === 'F2') this.app.rename(n);
    else if (e.key === 'Delete') this.app.removeNode(n);
    else if (e.key === 'ArrowRight' && !n.expanded) this.toggle(n);
    else if (e.key === 'ArrowLeft' && n.expanded) this.toggle(n);
    else if (e.key === 'Enter' && n.kind === 'layer') this.app.showProps(n.id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
}
