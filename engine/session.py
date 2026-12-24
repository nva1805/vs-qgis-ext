"""Một project QGIS đang mở. Mỗi phương thức op_* là một lệnh gọi được từ giao diện."""
import base64
import json
import math
import os
import tempfile
import time
import traceback
import urllib.parse
from array import array
from xml.etree import ElementTree

from qgis.core import (
    NULL,
    Qgis,
    QgsCoordinateReferenceSystem,
    QgsCoordinateTransform,
    QgsDistanceArea,
    QgsExpression,
    QgsExpressionContext,
    QgsExpressionContextUtils,
    QgsFeature,
    QgsFeatureRequest,
    QgsField,
    QgsFields,
    QgsGeometry,
    QgsLayerTreeGroup,
    QgsLayerTreeLayer,
    QgsMapLayer,
    QgsMapRendererCache,
    QgsMapRendererParallelJob,
    QgsMapSettings,
    QgsMapSettingsUtils,
    QgsPointXY,
    QgsProject,
    QgsProviderRegistry,
    QgsProviderSublayerDetails,
    QgsRasterLayer,
    QgsRectangle,
    QgsSnappingConfig,
    QgsSnappingUtils,
    QgsTolerance,
    QgsUnsetAttributeValue,
    QgsVariantUtils,
    QgsVectorFileWriter,
    QgsVectorFileWriterTask,
    QgsVectorLayer,
    QgsVectorLayerUtils,
    QgsWkbTypes,
    QgsApplication,
)
from qgis.PyQt.QtCore import (
    QBuffer,
    QByteArray,
    QDate,
    QDateTime,
    QIODevice,
    QMetaType,
    QObject,
    QPoint,
    QSize,
    Qt,
    QTime,
    QTimer,
)
from qgis.PyQt.QtGui import QColor

import style
from l10n import number, tr

DEFER = object()
MAX_LEGEND = 200
MAX_VERTICES = 20000
MAX_DATA_LAYERS = 30  # file có nhiều lớp hơn (CAD, GeoPackage lớn) thì thêm tiếp bằng tay
MAX_BACKUP_EDITS = 20000  # nhiều hơn thì VS Code hỏi lưu khi đóng, thay vì sao lưu chậm sau mỗi thao tác
GEOM = {
    Qgis.GeometryType.Point: "point",
    Qgis.GeometryType.Line: "line",
    Qgis.GeometryType.Polygon: "polygon",
}


class UserError(Exception):
    """Lỗi hiển thị nguyên văn cho người dùng."""


def norm(path):
    return os.path.normcase(os.path.abspath(path))


def mtime(path):
    try:
        return os.stat(path).st_mtime_ns
    except OSError:
        return None


def to_json(v):
    if v is None or v == NULL or QgsVariantUtils.isNull(v):
        return None
    if isinstance(v, QgsUnsetAttributeValue):
        return tr("(generated on save)")
    if isinstance(v, bool) or isinstance(v, (int, str)):
        return v
    if isinstance(v, float):
        return v if math.isfinite(v) else str(v)
    if isinstance(v, QDate):
        return v.toString("yyyy-MM-dd")
    if isinstance(v, QDateTime):
        return v.toString("yyyy-MM-dd HH:mm:ss")
    if isinstance(v, QTime):
        return v.toString("HH:mm:ss")
    if isinstance(v, (QByteArray, bytes)):
        return tr("(binary, {0} bytes)", len(v))
    if isinstance(v, (list, tuple)):
        return ", ".join(str(to_json(x)) for x in v)
    return str(v)


def image_bytes(img, fmt, quality):
    data = QByteArray()
    buf = QBuffer(data)
    buf.open(QIODevice.OpenModeFlag.WriteOnly)
    img.save(buf, fmt, quality)
    return bytes(data)


def ext_list(r):
    return None if r.isNull() or not r.isFinite() else [r.xMinimum(), r.yMinimum(), r.xMaximum(), r.yMaximum()]


def crs_search(q=""):
    import sqlite3

    words = [w for w in q.strip().split() if w]
    out = []
    for u in QgsApplication.coordinateReferenceSystemRegistry().userCrsList():
        if all(w.lower() in u.name.lower() for w in words):
            out.append({"id": f"USER:{u.id}", "name": u.name + tr(" (custom)")})
    sql = "select auth_name||':'||auth_id, description from tbl_srs where deprecated=0"
    args = []
    for w in words:
        sql += " and (description like ? or auth_name||':'||auth_id like ?)"
        args += [f"%{w}%"] * 2
    sql += " order by case when auth_id=? then 0 when auth_name='EPSG' then 1 else 2 end, length(auth_id), auth_id limit 60"
    db = sqlite3.connect("file:" + urllib.parse.quote(QgsApplication.srsDatabaseFilePath()) + "?mode=ro", uri=True)
    try:
        out += [{"id": a, "name": b} for a, b in db.execute(sql, args + [q.strip().split(":")[-1]])]
    finally:
        db.close()
    return out


_core_tags = None


def core_tags():
    """Các thẻ cấp một do lõi QGIS tự ghi (lấy từ một project rỗng, nên đúng với mọi phiên bản)."""
    global _core_tags
    if _core_tags is None:
        tags = {"projectlayers", "layer-tree-group", "main-annotation-layer", "Annotations", "relations", "Layouts", "mapcanvas"}
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "a.qgs")
            QgsProject().write(path)
            for _ev, el in ElementTree.iterparse(path):
                last = el
            tags.update(c.tag for c in last)
        _core_tags = tags
    return _core_tags


class Session(QObject):
    def __init__(self, server, doc):
        super().__init__()
        self.server, self.doc = server, doc
        self.p = QgsProject()
        self.reply = self.fail = None
        self.view = None  # (extent, w, h, dpr) lần vẽ gần nhất
        self.job, self.jobs, self.exports = None, set(), set()
        self.cache = QgsMapRendererCache()
        self.tables, self.table_seq = {}, 0
        self.pending = {}  # sublayer chờ người dùng chọn
        self.legend_cache = {}
        self.path, self.stamp = "", None
        self.saved_extent, self.extra_xml = None, None
        self.snapper, self.snap_ms = None, None
        self.tasks = set()
        self.closed = False
        self.newer_file = False
        self.data = self.ready = self.told = False
        self._changed = {}
        self._tree_timer = self._timer(0, self._emit_tree)
        self._changed_timer = self._timer(30, self._emit_changed)
        self._preview = self._timer(350, self._send_preview)
        self._t0 = 0

    def _timer(self, ms, fn):
        t = QTimer(self)
        t.setSingleShot(True)
        t.setInterval(ms)
        t.timeout.connect(fn)
        return t

    def emit(self, ev, binary=b"", **data):
        if not self.closed:
            self.server.send({"ev": ev, "doc": self.doc, **data}, binary)

    def touch(self, tree=True):
        """Project đã thay đổi: báo VS Code đánh dấu chưa lưu, cập nhật cây lớp."""
        self.p.setDirty(True)
        if self.data:
            # Đang xem thẳng một file dữ liệu: bố cục chỉ là tạm, không bắt người dùng lưu.
            if self.ready and not self.told:
                self.told = True
                self.emit("temporary")
        else:
            self.emit("dirty")
        if tree:
            self._tree_timer.start()

    # ================= mở / tạo / lưu =================
    def _read(self, path):
        self.p.readProject.connect(self._on_read)
        self.p.writeProject.connect(self._on_write)
        self.p.layerLoaded.connect(lambda i, n: self.emit("progress", text=tr("Loading layer {0}/{1}", i, n)))
        if not self.p.read(path):
            raise UserError(tr("QGIS cannot read the project: ") + (self.p.error() or tr("the file is damaged or has the wrong format")))

    def open(self, path, backup=None, data=False):
        self.path, self.data = path, data
        src = backup or path
        if data and not backup:
            self._open_data(path)
        elif not backup and os.path.exists(path) and os.path.getsize(path) == 0:
            self.p.setFileName(path)
            self.p.readProject.connect(self._on_read)
            self.p.writeProject.connect(self._on_write)
            self.p.setCrs(QgsCoordinateReferenceSystem("EPSG:4326"), True)
        else:
            self._read(src)
            self.p.setFileName("" if data else path)
        self.stamp = None if data else mtime(path)
        for lyr in self.p.mapLayers().values():
            self._watch(lyr)
        self.p.layersAdded.connect(lambda ls: [self._watch(x) for x in ls])
        lost = self._restore_edits(backup + ".edits.json") if backup and os.path.exists(backup + ".edits.json") else []
        self.p.setDirty(False)
        self.ready = True
        return {**self.op_state(), "lost": lost, "newerFile": self.p.lastSaveVersion().text() if self.newer_file else ""}

    def _open_data(self, path):
        """Mở thẳng một file dữ liệu: project tạm chứa mọi lớp trong file."""
        r = self.op_addFiles([path])
        if r["choices"]:
            r = self.op_addSublayers([c["key"] for c in r["choices"][:MAX_DATA_LAYERS]])
        if not r["added"]:
            raise UserError(r["errors"][0] if r["errors"] else tr("invalid data source"))

    def create(self, path, crs, basemap=False):
        c = self._crs(crs)
        self.p.setFileName(path)
        self.p.setCrs(c, True)
        self.p.setTitle(os.path.splitext(os.path.basename(path))[0])
        if basemap:
            lyr = self._xyz_layer("OpenStreetMap", "https://tile.openstreetmap.org/{z}/{x}/{y}.png", 0, 19)
            self.p.addMapLayer(lyr)
        if not self.p.write():
            raise UserError(tr("Cannot write the file: ") + self.p.error())

    def _upgrade_properties(self, root):
        """QGIS 4 ghi thuộc tính dạng <properties name="…"> mà QGIS 3 không đọc được: hệ toạ độ,
        ellipsoid, đơn vị… bị bỏ qua và sẽ mất khi lưu. Nạp lại chúng vào project."""
        top = root.firstChildElement("properties")
        if Qgis.QGIS_VERSION_INT >= 39900 or not top.firstChildElement("properties").hasAttribute("name"):
            return
        put = {
            "int": lambda s, k, v: self.p.writeEntry(s, k, int(v)),
            "double": lambda s, k, v: self.p.writeEntryDouble(s, k, float(v)),
            "bool": lambda s, k, v: self.p.writeEntryBool(s, k, v == "true"),
            "QString": lambda s, k, v: self.p.writeEntry(s, k, v),
        }

        def walk(el, path):
            n = el.firstChildElement("properties")
            if el.hasAttribute("type"):
                scope, key, kind = path[0], "/" + "/".join(path[1:]), el.attribute("type")
                if len(path) < 2:
                    return
                if kind == "QStringList":
                    items, v = [], el.firstChildElement("value")
                    while not v.isNull():
                        items.append(v.text())
                        v = v.nextSiblingElement("value")
                    self.p.writeEntry(scope, key, items)
                elif kind in put:
                    put[kind](scope, key, el.text())
                return
            while not n.isNull():
                walk(n, [*path, n.attribute("name")])
                n = n.nextSiblingElement("properties")

        walk(top, [])
        crs = QgsCoordinateReferenceSystem()
        node = root.firstChildElement("projectCrs")
        if not node.isNull() and crs.readXml(node) and crs.isValid():
            ellipsoid = self.p.readEntry("Measure", "/Ellipsoid", "NONE")[0]
            self.p.setCrs(crs, False)
            self.p.setEllipsoid(ellipsoid)
        rgb = [self.p.readNumEntry("Gui", f"/CanvasColor{c}Part", 255)[0] for c in ("Red", "Green", "Blue")]
        self.p.setBackgroundColor(QColor(*rgb))
        self.newer_file = True

    def _on_read(self, doc):
        root = doc.documentElement()
        self._upgrade_properties(root)
        nodes = root.elementsByTagName("mapcanvas")
        for i in range(nodes.count()):
            el = nodes.at(i).toElement()
            if el.attribute("name") in ("theMapCanvas", ""):
                ms = QgsMapSettings()
                ms.readXml(el)
                self.saved_extent = ext_list(ms.extent())
                break
        # Giữ các khối do ứng dụng QGIS / plugin ghi mà lõi không biết, để trả lại khi lưu.
        self.extra_xml = doc.cloneNode(False).toDocument()
        holder = self.extra_xml.createElement("extra")
        self.extra_xml.appendChild(holder)
        n = root.firstChild()
        while not n.isNull():
            el = n.toElement()
            canvas = el.tagName() == "mapcanvas" and el.attribute("name") not in ("theMapCanvas", "")
            if n.isElement() and (canvas or el.tagName() not in core_tags()):
                holder.appendChild(self.extra_xml.importNode(n, True))
            n = n.nextSibling()

    def _on_write(self, doc):
        root = doc.documentElement()
        # Lõi còn ghi tiếp (Layouts…) sau tín hiệu này, nên không được chèn thẻ lõi ở đây.
        if self.extra_xml is not None:
            n = self.extra_xml.documentElement().firstChild()
            while not n.isNull():
                root.appendChild(doc.importNode(n, True))
                n = n.nextSibling()
        ms = None
        if self.view:
            ms = self._settings(*self.view)
        elif self.saved_extent:
            ms = self._settings(QgsRectangle(*self.saved_extent), 1000, 700, 1)
        if ms:
            el = doc.createElement("mapcanvas")
            el.setAttribute("name", "theMapCanvas")
            el.setAttribute("annotationsVisible", "1")
            ms.writeXml(el, doc)
            root.appendChild(el)

    def _editing(self):
        return [x for x in self.p.mapLayers().values() if isinstance(x, QgsVectorLayer) and x.isEditable()]

    def op_save(self, path=None, force=False):
        """Lưu project và mọi chỉnh sửa đối tượng đang mở (vẫn giữ chế độ chỉnh sửa)."""
        target = path or self.path
        if not force and norm(target) == norm(self.path) and self.stamp is not None:
            now = mtime(target)
            if now is not None and now != self.stamp:
                return {"conflict": True}
        for lyr in self._editing():
            if lyr.isModified():
                self._commit(lyr, False)
        if self.data:
            if path:  # lưu bản đồ tạm thành project; tab này vẫn là file dữ liệu
                ok = self.p.write(path)
                self.p.setFileName("")
                if not ok:
                    raise UserError(tr("Cannot write the project: ") + self.p.error())
            self._tree_timer.start()
            return {"ok": True}
        self.p.setFileName(target)
        if not self.p.write():
            self.p.setFileName(self.path)
            raise UserError(tr("Cannot write the project: ") + self.p.error())
        self.path, self.stamp = target, mtime(target)
        self._tree_timer.start()
        return {"ok": True}

    def op_backup(self, path):
        edits = self._dump_edits()
        if edits is None:
            # Vùng đệm chỉnh sửa chỉ nằm trong bộ nhớ: báo lỗi để VS Code hỏi lưu khi đóng.
            raise UserError(tr("There are unsaved feature edits"))
        name = self.p.fileName()
        try:
            if not self.p.write(path):
                raise UserError(tr("Cannot write the backup: ") + self.p.error())
        finally:
            self.p.setFileName(name)
            self.p.setDirty(True)
        side = path + ".edits.json"
        if edits:
            with open(side, "w", encoding="utf-8") as f:
                json.dump(edits, f)
        elif os.path.exists(side):
            os.remove(side)

    def _dump_edits(self):
        """Chỉnh sửa chưa lưu dưới dạng JSON; None nếu có thứ không ghi lại được một cách an toàn."""
        out = []
        for lyr in self._editing():
            if not lyr.isModified():
                continue
            b = lyr.editBuffer()
            size = len(b.addedFeatures()) + len(b.changedGeometries()) + len(b.changedAttributeValues()) + len(b.deletedFeatureIds())
            if b.deletedAttributeIds() or size > MAX_BACKUP_EDITS:
                return None
            try:
                out.append({
                    "layer": lyr.id(), "count": lyr.dataProvider().featureCount(),
                    "fields": [[f.name(), int(f.type()), f.typeName(), f.length(), f.precision()] for f in b.addedAttributes()],
                    "added": [[_wkb(f.geometry()), [_plain(v) for v in f.attributes()]] for f in b.addedFeatures().values()],
                    "geoms": [[i, _wkb(g)] for i, g in b.changedGeometries().items()],
                    "attrs": [[i, [[k, _plain(v)] for k, v in a.items()]] for i, a in b.changedAttributeValues().items()],
                    "deleted": list(b.deletedFeatureIds()),
                })
            except TypeError:
                return None
        return out

    def _restore_edits(self, side):
        """Dựng lại chỉnh sửa chưa lưu lên trên dữ liệu gốc. Trả về tên các lớp không dựng lại được."""
        with open(side, encoding="utf-8") as f:
            edits = json.load(f)
        failed = []
        for e in edits:
            lyr = self.p.mapLayer(e["layer"])
            # Số đối tượng gốc khác lúc sao lưu: ID có thể đã lệch, không áp dụng bừa.
            if not lyr or not lyr.isValid() or lyr.dataProvider().featureCount() != e["count"] or not lyr.startEditing():
                failed.append(lyr.name() if lyr else e["layer"])
                continue
            lyr.beginEditCommand(tr("Restore unsaved edits"))
            for name, t, tn, ln, pr in e["fields"]:
                lyr.addAttribute(QgsField(name, QMetaType.Type(t), tn, ln, pr))
            lyr.updateFields()
            fields = lyr.fields()

            def value(k, v):
                return None if v is None else fields.at(k).convertCompatible(v)

            for wkb, attrs in e["added"]:
                a = {k: value(k, v) for k, v in enumerate(attrs) if v is not None}
                lyr.addFeature(QgsVectorLayerUtils.createFeature(lyr, _geom(wkb), a, self._ctx(lyr)))
            for i, wkb in e["geoms"]:
                if i >= 0:
                    lyr.changeGeometry(i, _geom(wkb))
            for i, attrs in e["attrs"]:
                if i >= 0:
                    for k, v in attrs:
                        lyr.changeAttributeValue(i, k, value(k, v))
            lyr.deleteFeatures([i for i in e["deleted"] if i >= 0])
            lyr.endEditCommand()
        return failed

    def close(self):
        self.closed = True
        for t in (self._tree_timer, self._changed_timer, self._preview):
            t.stop()
        for t in list(self.tasks):
            t.cancel()
        for j in [*self.jobs, *self.exports]:
            j.cancel()
        self.jobs.clear()
        self.exports.clear()
        self.job = None
        self.tables.clear()
        for lyr in self._editing():
            lyr.rollBack()
        self.cache.clear()
        self.snapper = None
        self.p.clear()
        self.deleteLater()

    # ================= trạng thái / cây lớp =================
    def op_state(self):
        return {
            "path": self.path, "title": self.p.title(), "crs": self._crs_info(self.p.crs()),
            "extent": ext_list(self.view[0]) if self.view else self.saved_extent,
            "full": self.op_extent(), "tree": self._tree(self.p.layerTreeRoot(), ""),
            "layouts": [x.name() for x in self.p.layoutManager().printLayouts()],
            "background": self.p.backgroundColor().name(), "lastSaved": self.p.lastSaveVersion().text(),
        }

    def _emit_tree(self):
        self.emit("tree", tree=self._tree(self.p.layerTreeRoot(), ""), crs=self._crs_info(self.p.crs()),
                  layouts=[x.name() for x in self.p.layoutManager().printLayouts()])

    def _tree(self, group, path):
        out = []
        for i, n in enumerate(group.children()):
            if isinstance(n, QgsLayerTreeLayer):
                out.append(self._layer_node(n))
            elif isinstance(n, QgsLayerTreeGroup):
                p = f"{path}/{i}" if path else str(i)
                out.append({"id": "G:" + p, "kind": "group", "name": n.name(), "visible": n.itemVisibilityChecked(),
                            "expanded": n.isExpanded(), "children": self._tree(n, p)})
        return out

    def _layer_node(self, n):
        lyr = n.layer()
        out = {"id": n.layerId(), "kind": "layer", "name": n.name(), "visible": n.itemVisibilityChecked(),
               "expanded": n.isExpanded(), "valid": bool(lyr and lyr.isValid()), "type": "other"}
        if not lyr:
            return out
        if isinstance(lyr, QgsVectorLayer):
            out.update(type="vector", geom=GEOM.get(lyr.geometryType(), "none"), editing=lyr.isEditable(),
                       modified=lyr.isModified(), canUndo=lyr.undoStack().canUndo(), canRedo=lyr.undoStack().canRedo(),
                       canEdit=lyr.isValid() and lyr.supportsEditing(),
                       filter=lyr.subsetString(), selected=lyr.selectedFeatureCount(), legend=self._legend(lyr))
        elif isinstance(lyr, QgsRasterLayer):
            out.update(type="raster", provider=lyr.providerType())
        if lyr.hasScaleBasedVisibility():
            out["scale"] = [lyr.minimumScale(), lyr.maximumScale()]
        out["noCrs"] = lyr.isValid() and lyr.isSpatial() and not lyr.crs().isValid()
        return out

    def _legend(self, lyr):
        if lyr.id() in self.legend_cache:
            return self.legend_cache[lyr.id()]
        out, r = [], lyr.renderer()
        if r:
            for it in r.legendSymbolItems()[:MAX_LEGEND]:
                icon = ""
                if it.symbol():
                    img = it.symbol().asImage(QSize(18, 18))
                    icon = "data:image/png;base64," + base64.b64encode(image_bytes(img, "PNG", -1)).decode()
                key = it.ruleKey()
                out.append({"label": it.label(), "icon": icon, "key": key, "checkable": it.isCheckable(),
                            "on": r.legendSymbolItemChecked(key) if it.isCheckable() else True, "level": it.level()})
        self.legend_cache[lyr.id()] = out
        return out

    def _watch(self, lyr):
        lid = lyr.id()

        def restyled(*_):
            self.legend_cache.pop(lid, None)

        lyr.styleChanged.connect(restyled)
        lyr.rendererChanged.connect(restyled)
        if isinstance(lyr, QgsVectorLayer):
            for sig in (lyr.featureAdded, lyr.featureDeleted, lyr.geometryChanged, lyr.attributeValueChanged,
                        lyr.updatedFields, lyr.afterCommitChanges, lyr.afterRollBack):
                sig.connect(lambda *_, i=lid: self._mark(i, "data"))
            lyr.selectionChanged.connect(lambda *_, i=lid: self._mark(i, "sel"))

    def _mark(self, lid, what):
        if self.closed:
            return
        if what == "data" and self.tables:
            # Huỷ ngay lúc sửa: bảng mở sau đó không bị tín hiệu gộp đến trễ làm hỏng.
            self.tables = {k: t for k, t in self.tables.items() if t["layer"] != lid}
        self._changed.setdefault(lid, set()).add(what)
        if not self._changed_timer.isActive():
            self._changed_timer.start()

    def _emit_changed(self):
        items, self._changed = self._changed, {}
        for lid, what in items.items():
            lyr = self.p.mapLayer(lid)
            if not lyr:
                continue
            lyr.triggerRepaint()  # bỏ ảnh đệm của lớp này
            stack = lyr.undoStack()
            self.emit("changed", layer=lid, data="data" in what, selected=lyr.selectedFeatureCount(),
                      modified=lyr.isModified(), canUndo=stack.canUndo(), canRedo=stack.canRedo())

    def _node(self, nid):
        root = self.p.layerTreeRoot()
        if nid in (None, "", "G:"):
            return root
        if nid.startswith("G:"):
            n = root
            for i in nid[2:].split("/"):
                kids = n.children()
                if int(i) >= len(kids):
                    raise UserError(tr("The layer tree has changed; try again"))
                n = kids[int(i)]
            return n
        n = root.findLayer(nid)
        if not n:
            raise UserError(tr("Layer not found"))
        return n

    def _layer(self, lid, vector=False, editable=False):
        lyr = self.p.mapLayer(lid or "")
        if not lyr:
            raise UserError(tr("Select a layer in the Layers panel"))
        if vector and not isinstance(lyr, QgsVectorLayer):
            raise UserError(tr("This action only works on vector layers"))
        if editable and not lyr.isEditable():
            raise UserError(tr("Editing is not turned on for layer “{0}”", lyr.name()))
        return lyr

    def op_setVisible(self, node, on):
        self._node(node).setItemVisibilityChecked(bool(on))
        self.touch()

    def op_setExpanded(self, node, on):
        self._node(node).setExpanded(bool(on))  # trạng thái giao diện, không tính là thay đổi

    def op_rename(self, node, name):
        n = self._node(node)
        n.setName(name)
        self.touch()

    def op_addGroup(self, name=None):
        self.p.layerTreeRoot().insertGroup(0, name or tr("New group"))
        self.touch()

    def op_remove(self, node):
        n = self._node(node)
        ids = [n.layerId()] if isinstance(n, QgsLayerTreeLayer) else n.findLayerIds()
        self._stop_job()
        self.snapper = None
        self.tables = {k: t for k, t in self.tables.items() if t["layer"] not in ids}
        if isinstance(n, QgsLayerTreeGroup):
            n.parent().removeChildNode(n)
        elif not n.layer():
            n.parent().removeChildNode(n)
        for i in ids:
            self.legend_cache.pop(i, None)
        self.p.removeMapLayers([i for i in ids if self.p.mapLayer(i)])
        self.touch()

    def op_move(self, node, parent, index):
        n, dst = self._node(node), self._node(parent)
        up = dst
        while up:
            if up == n:
                raise UserError(tr("A group cannot be moved into itself"))
            up = up.parent()
        c = n.clone()
        dst.insertChildNode(int(index), c)
        n.parent().removeChildNode(n)
        self.touch()

    def op_duplicate(self, layer):
        lyr = self._layer(layer)
        c = lyr.clone()
        c.setName(lyr.name() + tr(" (copy)"))
        self.p.addMapLayer(c, False)
        n = self._node(layer)
        n.parent().insertLayer(n.parent().children().index(n) + 1, c)
        self.touch()

    def op_legendCheck(self, layer, key, on):
        lyr = self._layer(layer, True)
        lyr.renderer().checkLegendSymbolItem(key, bool(on))
        self.legend_cache.pop(layer, None)
        lyr.triggerRepaint()
        self.touch()

    # ================= thêm / tạo lớp =================
    def _insert(self, lyr, activate=True):
        if not lyr.isValid():
            raise UserError(tr("Cannot open “{0}”: ", lyr.name()) + (lyr.error().message() or tr("invalid data source")))
        first = not self.p.mapLayers()
        root = self.p.layerTreeRoot()
        self.p.addMapLayer(lyr, False)
        idx = 0
        if isinstance(lyr, QgsRasterLayer):
            # Ảnh nằm dưới vector nhưng trên các ảnh/nền đã có.
            kids = root.children()
            idx = next((i for i, n in enumerate(kids) if isinstance(n, QgsLayerTreeLayer) and isinstance(n.layer(), QgsRasterLayer)), len(kids))
        root.insertLayer(idx, lyr)
        if first and lyr.crs().isValid() and lyr.providerType() != "wms":
            self.p.setCrs(lyr.crs(), True)
        self.touch()
        return lyr.id()

    def op_addFiles(self, paths):
        """Thêm file; file có nhiều lớp con thì trả danh sách để người dùng chọn."""
        added, choices, errors = [], [], []
        for path in paths:
            name = os.path.basename(path)
            subs = QgsProviderRegistry.instance().querySublayers(path, Qgis.SublayerQueryFlag.ResolveGeometryType)
            subs = [s for s in subs if s.type() in (Qgis.LayerType.Vector, Qgis.LayerType.Raster, Qgis.LayerType.Mesh,
                                                    Qgis.LayerType.PointCloud, Qgis.LayerType.VectorTile)]
            if not subs:
                errors.append(tr("{0}: format not supported by QGIS, or the file is damaged", name))
            elif len(subs) == 1:
                try:
                    added.append(self._add_sub(subs[0], os.path.splitext(name)[0]))
                except UserError as e:
                    errors.append(str(e))
            else:
                for s in subs:
                    key = str(len(self.pending))
                    self.pending[key] = (s, os.path.splitext(name)[0])
                    geom = {"point": tr("point"), "line": tr("line"), "polygon": tr("polygon")}.get(
                        GEOM.get(QgsWkbTypes.geometryType(s.wkbType())), "") if s.type() == Qgis.LayerType.Vector else "raster"
                    n = s.featureCount()
                    choices.append({"key": key, "label": s.name() or name,
                                    "description": " · ".join(x for x in (geom, tr("{0} features", n) if n >= 0 else "") if x), "file": name})
        return {"added": added, "choices": choices, "errors": errors}

    def _add_sub(self, sub, base, multi=False):
        lyr = sub.toLayer(QgsProviderSublayerDetails.LayerOptions(self.p.transformContext()))
        if not lyr:
            raise UserError(tr("Cannot open {0}", base))
        n = sub.name()
        lyr.setName(f"{base} – {n}" if multi and n and n != base else base)
        return self._insert(lyr)

    def op_addSublayers(self, keys):
        added, errors = [], []
        for k in reversed(keys):
            try:
                added.append(self._add_sub(*self.pending[k], multi=True))
            except UserError as e:
                errors.append(str(e))
        self.pending.clear()
        return {"added": added, "errors": errors}

    def op_csvFields(self, path):
        lyr = QgsVectorLayer(self._csv_uri(path, {}), "csv", "delimitedtext")
        if not lyr.isValid():
            raise UserError(tr("Cannot read the CSV file"))
        return {"fields": [f.name() for f in lyr.fields()], "crs": self.p.crs().authid()}

    def _csv_uri(self, path, extra):
        with open(path, "rb") as f:
            head = f.readline(65536).decode("utf-8", "replace")
        delim = max((",", ";", "\t", "|"), key=head.count)
        q = {"type": "csv", "delimiter": "\\t" if delim == "\t" else delim, "detectTypes": "yes", **extra}
        if "xField" not in extra:
            q["geomType"] = "none"
        # QGIS không giải mã %3B, %7C… trong dấu phân cách nên các ký tự này phải để nguyên.
        query = "&".join(f"{k}={urllib.parse.quote(v, safe=';,|:\\')}" for k, v in q.items())
        return "file:///" + urllib.parse.quote(path.replace("\\", "/").lstrip("/"), safe="/:") + "?" + query

    def op_addCsv(self, path, x=None, y=None, crs=None):
        extra = {"xField": x, "yField": y, "crs": crs or self.p.crs().authid()} if x and y else {}
        name = os.path.splitext(os.path.basename(path))[0]
        return self._insert(QgsVectorLayer(self._csv_uri(path, extra), name, "delimitedtext"))

    def _xyz_layer(self, name, url, zmin, zmax):
        uri = f"type=xyz&url={urllib.parse.quote(url, safe='')}&zmin={int(zmin)}&zmax={int(zmax)}"
        return QgsRasterLayer(uri, name, "wms")

    def op_addXyz(self, name, url, zmin=0, zmax=19):
        return self._insert(self._xyz_layer(name, url, zmin, zmax))

    def op_addWms(self, name, url, layers, crs=None, format="image/png"):
        parts = [("contextualWMSLegend", "0"), ("crs", crs or self.p.crs().authid()), ("format", format)]
        for x in layers.split(","):
            parts += [("layers", x.strip()), ("styles", "")]
        parts.append(("url", url))
        uri = "&".join(f"{k}={urllib.parse.quote(v, safe=':/')}" for k, v in parts)
        return self._insert(QgsRasterLayer(uri, name, "wms"))

    def op_createLayer(self, path, name, geom, crs, fields):
        types = {"text": (QMetaType.Type.QString, "", 254, 0), "int": (QMetaType.Type.LongLong, "", 0, 0),
                 "real": (QMetaType.Type.Double, "", 0, 0), "date": (QMetaType.Type.QDate, "", 0, 0)}
        gpkg = path.lower().endswith(".gpkg")
        fs = QgsFields()
        for f in fields:
            t, tn, ln, pr = types[f["type"]]
            if not gpkg and f["type"] == "real":
                ln, pr = 20, 6
            elif not gpkg and f["type"] == "int":
                ln = 18
            if not fs.append(QgsField(f["name"], t, tn, ln, pr)):
                raise UserError(tr("Duplicate field name “{0}”", f['name']))
        wkb = {"point": Qgis.WkbType.Point, "line": Qgis.WkbType.MultiLineString,
               "polygon": Qgis.WkbType.MultiPolygon, "none": Qgis.WkbType.NoGeometry}[geom]
        o = QgsVectorFileWriter.SaveVectorOptions()
        o.driverName = "GPKG" if gpkg else "ESRI Shapefile"
        o.fileEncoding = "UTF-8"
        o.layerName = name
        if gpkg and os.path.exists(path):
            existing = QgsVectorLayer(f"{path}|layername={name}", name, "ogr")
            if existing.isValid():
                raise UserError(tr("The file already has a layer named “{0}”", name))
            o.actionOnExistingFile = QgsVectorFileWriter.ActionOnExistingFile.CreateOrOverwriteLayer
        w = QgsVectorFileWriter.create(path, fs, wkb, self._crs(crs), self.p.transformContext(), o)
        err = w.hasError() and w.errorMessage()
        del w  # đóng file
        if err:
            raise UserError(tr("Cannot create the layer: ") + err)
        return self._insert(QgsVectorLayer(f"{path}|layername={name}" if gpkg else path, name, "ogr"))

    # ================= bản đồ =================
    def _visible(self):
        root = self.p.layerTreeRoot()
        out = []
        for lyr in root.layerOrder():
            n = root.findLayer(lyr)
            if n and n.isVisible() and lyr.isValid():
                out.append(lyr)
        return out

    def _settings(self, extent, w, h, dpr, margin=0.0):
        ms = QgsMapSettings()
        r = QgsRectangle(extent)
        if margin:
            r = QgsRectangle(r.xMinimum() - r.width() * margin, r.yMinimum() - r.height() * margin,
                             r.xMaximum() + r.width() * margin, r.yMaximum() + r.height() * margin)
        k = 1 + 2 * margin
        ms.setOutputSize(QSize(max(1, round(w * k)), max(1, round(h * k))))
        ms.setOutputDpi(96 * dpr)
        ms.setDestinationCrs(self.p.crs())
        ms.setTransformContext(self.p.transformContext())
        ms.setPathResolver(self.p.pathResolver())
        ms.setEllipsoid(self.p.ellipsoid())
        ms.setLabelingEngineSettings(self.p.labelingEngineSettings())
        ms.setBackgroundColor(self.p.backgroundColor())
        ms.setExtent(r)
        ms.setLayers(self._visible())
        for f in (Qgis.MapSettingsFlag.Antialiasing, Qgis.MapSettingsFlag.HighQualityImageTransforms,
                  Qgis.MapSettingsFlag.DrawLabeling, Qgis.MapSettingsFlag.UseRenderingOptimization,
                  Qgis.MapSettingsFlag.DrawSelection, Qgis.MapSettingsFlag.RenderPartialOutput):
            ms.setFlag(f, True)
        ctx = QgsExpressionContext()
        ctx.appendScope(QgsExpressionContextUtils.globalScope())
        ctx.appendScope(QgsExpressionContextUtils.projectScope(self.p))
        ctx.appendScope(QgsExpressionContextUtils.mapSettingsScope(ms))
        ms.setExpressionContext(ctx)
        return ms

    def _stop_job(self):
        self._preview.stop()
        if self.job:
            self.job.cancelWithoutBlocking()
            self.job = None

    def op_render(self, extent, w, h, dpr, seq, margin=0.12):
        """Vẽ bất đồng bộ; yêu cầu mới huỷ yêu cầu cũ. Ảnh trả về qua sự kiện “frame”."""
        r = QgsRectangle(*extent)
        if r.isEmpty() or not r.isFinite():
            raise UserError(tr("Invalid map extent"))
        self._stop_job()
        self.view = (r, int(w), int(h), float(dpr))
        ms = self._settings(*self.view, margin=margin)
        self.seq, self.ms = seq, ms
        job = QgsMapRendererParallelJob(ms)
        # Đệm theo lớp giúp chọn/sửa một lớp không phải vẽ lại các lớp khác; bỏ qua nếu quá tốn RAM.
        px = ms.outputSize().width() * ms.outputSize().height() * 4
        limit = float(self.server.config.get("cacheMB") or 128) * 1048576
        if px * (len(ms.layers()) + 1) <= limit:
            job.setCache(self.cache)
        else:
            self.cache.clear()
        self.raster = any(isinstance(x, QgsRasterLayer) for x in ms.layers())
        self.jobs.add(job)
        self.job = job
        self._t0 = time.perf_counter()
        job.finished.connect(lambda j=job: self._job_done(j))
        job.start()
        self._preview.start()

    def _job_done(self, job):
        self.jobs.discard(job)
        if job is not self.job or self.closed:
            job.deleteLater()
            return
        self.job = None
        self._preview.stop()
        self._send_frame(job, False)
        for e in job.errors()[:3]:
            print("[render]", e.layerID, e.message)
        job.deleteLater()

    def _send_preview(self):
        if self.job:
            self._send_frame(self.job, True)
            self._preview.start()

    def _send_frame(self, job, partial):
        img = job.renderedImage()
        if img.isNull():
            return
        # Có ảnh nền: JPEG nhỏ hơn nhiều; chỉ có vector: PNG giữ nét.
        fmt, mime, q = ("JPG", "image/jpeg", 70 if partial else 92) if self.raster else ("PNG", "image/png", 80)
        ms = self.ms
        self.emit("frame", image_bytes(img, fmt, q), seq=self.seq, extent=ext_list(ms.visibleExtent()), partial=partial,
                  mime=mime, scale=ms.scale(), ms=round((time.perf_counter() - self._t0) * 1000))

    def op_extent(self, layer=None, selection=False):
        if selection:
            r = QgsRectangle()
            for lyr in ([self._layer(layer, True)] if layer else self._vectors()):
                if lyr.selectedFeatureCount():
                    r.combineExtentWith(self._to_map(lyr).transformBoundingBox(lyr.boundingBoxOfSelected()))
            return ext_list(r) if r.isFinite() and not r.isNull() else None
        layers = [self._layer(layer)] if layer else [x for x in self.p.mapLayers().values() if x.isValid()]
        if not layer:  # nền trực tuyến phủ toàn cầu, chỉ dùng khi không có gì khác
            local = [x for x in layers if x.providerType() != "wms"]
            shown = [x for x in local if x in self._visible()]
            layers = shown or local or layers
        r = QgsRectangle()
        for lyr in layers:
            try:
                e = lyr.extent()
                if e.isNull() or not e.isFinite():
                    continue
                t = self._to_map(lyr).transformBoundingBox(e)
                if t.isFinite():
                    r.combineExtentWith(t)
            except Exception:  # noqa: BLE001 - lớp ngoài miền của phép chiếu
                continue
        return ext_list(r)

    def _vectors(self):
        return [x for x in self._visible() if isinstance(x, QgsVectorLayer) and x.isSpatial()]

    def _to_map(self, lyr):
        return QgsCoordinateTransform(lyr.crs(), self.p.crs(), self.p)

    # ================= hệ toạ độ =================
    def _crs(self, text):
        c = QgsCoordinateReferenceSystem()
        if not c.createFromUserInput(str(text)) or not c.isValid():
            raise UserError(tr("Invalid CRS: {0}", text))
        return c

    def _crs_info(self, c):
        return {"valid": c.isValid(), "id": c.authid() or tr("(custom)") if c.isValid() else "", "name": c.description(),
                "geographic": c.isGeographic()}

    def op_crsSearch(self, q=""):
        return crs_search(q)

    def op_setCrs(self, crs):
        c = self._crs(crs)
        old, ext = self.p.crs(), None
        if self.view:
            try:
                r = QgsCoordinateTransform(old, c, self.p).transformBoundingBox(self.view[0])
                ext = ext_list(r)
            except Exception:  # noqa: BLE001
                ext = None
        self.p.setCrs(c, True)
        self.cache.clear()
        self.touch()
        return {"extent": ext or self.op_extent(), "crs": self._crs_info(c)}

    def op_setLayerCrs(self, layer, crs):
        lyr = self._layer(layer)
        lyr.setCrs(self._crs(crs))
        lyr.triggerRepaint()
        self.touch()

    # ================= chọn / tra cứu =================
    def _pick_rect(self, lyr, x, y, tol):
        r = QgsRectangle(x - tol, y - tol, x + tol, y + tol)
        return QgsCoordinateTransform(self.p.crs(), lyr.crs(), self.p).transformBoundingBox(r)

    def _paths(self, lyr, geom, tol=None):
        """Hình học trong hệ toạ độ bản đồ, đã giản hoá theo độ phân giải màn hình."""
        g = QgsGeometry(geom)
        if g.isNull():
            return []
        if g.constGet().hasCurvedSegments():
            g.convertToStraightSegment()
        g.transform(self._to_map(lyr))
        if tol and g.constGet().nCoordinates() > 200:
            s = g.simplify(tol)
            g = s if not s.isEmpty() else g
        out, t = [], g.type()
        for part in g.constParts():
            if t == Qgis.GeometryType.Point:
                out.append({"t": "p", "c": [part.x(), part.y()]})
            elif t == Qgis.GeometryType.Line:
                out.append({"t": "l", "c": _flat(part)})
            else:
                rings = [part.exteriorRing()] + [part.interiorRing(i) for i in range(part.numInteriorRings())]
                out += [{"t": "a", "c": _flat(x)} for x in rings if x]
        return out

    def _feature_info(self, lyr, f, tol=None):
        g = f.geometry()
        info = {"layer": lyr.id(), "layerName": lyr.name(), "fid": f.id(), "editing": lyr.isEditable(),
                "attrs": [{"i": i, "name": fd.name(), "alias": fd.alias(), "type": fd.typeName() or fd.displayType(), "value": to_json(f.attribute(i))}
                          for i, fd in enumerate(lyr.fields())],
                "paths": self._paths(lyr, g, tol), "derived": []}
        if not g.isNull():
            da = self._da(lyr.crs())
            if lyr.geometryType() == Qgis.GeometryType.Polygon:
                info["derived"] = [[tr("Area"), _area(da.measureArea(g))], [tr("Perimeter"), _len(da.measurePerimeter(g))]]
            elif lyr.geometryType() == Qgis.GeometryType.Line:
                info["derived"] = [[tr("Length"), _len(da.measureLength(g))]]
            else:
                p = g.vertexAt(0)
                info["derived"] = [[tr("Coordinates"), f"{p.x():.3f}, {p.y():.3f}"]]
        return info

    def op_identify(self, x, y, tol, layer=None):
        lyr = self.p.mapLayer(layer) if layer else None
        layers = [lyr] if lyr and lyr in self._visible() else self._visible()
        out = []
        for lyr in layers:
            if len(out) >= 20:
                break
            if self.view and not lyr.isInScaleRange(self.ms.scale()):
                continue
            try:
                if isinstance(lyr, QgsVectorLayer) and lyr.isSpatial():
                    rq = QgsFeatureRequest().setFilterRect(self._pick_rect(lyr, x, y, tol)).setLimit(10)
                    rq.setFlags(Qgis.FeatureRequestFlag.ExactIntersect)
                    out += [self._feature_info(lyr, f, tol / 6) for f in lyr.getFeatures(rq)]
                elif isinstance(lyr, QgsRasterLayer) and lyr.providerType() == "gdal":
                    pt = QgsCoordinateTransform(self.p.crs(), lyr.crs(), self.p).transform(QgsPointXY(x, y))
                    r = lyr.dataProvider().identify(pt, Qgis.RasterIdentifyFormat.Value)
                    if r.isValid() and any(v is not None for v in r.results().values()):
                        out.append({"layer": lyr.id(), "layerName": lyr.name(), "fid": None, "editing": False, "paths": [], "derived": [],
                                    "attrs": [{"i": b, "name": lyr.bandName(b), "alias": "", "type": "", "value": to_json(v)} for b, v in sorted(r.results().items())]})
            except Exception as e:  # noqa: BLE001
                print("[identify]", lyr.name(), e)
        return out

    def op_feature(self, layer, fid):
        lyr = self._layer(layer, True)
        f = lyr.getFeature(int(fid))
        if not f.isValid():
            raise UserError(tr("The feature no longer exists"))
        return self._feature_info(lyr, f)

    def _behavior(self, mode):
        return {"set": Qgis.SelectBehavior.SetSelection, "add": Qgis.SelectBehavior.AddToSelection,
                "remove": Qgis.SelectBehavior.RemoveFromSelection}[mode]

    def op_selectRect(self, layer, rect, mode="set", click=False):
        lyr = self._layer(layer, True)
        r = QgsCoordinateTransform(self.p.crs(), lyr.crs(), self.p).transformBoundingBox(QgsRectangle(*rect))
        rq = QgsFeatureRequest().setFilterRect(r).setNoAttributes()
        rq.setFlags(Qgis.FeatureRequestFlag.ExactIntersect | Qgis.FeatureRequestFlag.NoGeometry if not click else Qgis.FeatureRequestFlag.ExactIntersect)
        if click:
            # Lấy đối tượng gần tâm nhất; vùng thì ưu tiên vùng nhỏ nhất.
            c = QgsGeometry.fromPointXY(r.center())
            hits = sorted((f.geometry().distance(c), f.geometry().area(), f.id()) for f in lyr.getFeatures(rq))
            ids = [hits[0][2]] if hits else []
            if mode == "add" and ids and ids[0] in lyr.selectedFeatureIds():
                mode = "remove"
        else:
            ids = [f.id() for f in lyr.getFeatures(rq)]
        lyr.selectByIds(ids, self._behavior(mode))
        return {"count": lyr.selectedFeatureCount()}

    def op_selectFids(self, layer, fids, mode="set"):
        lyr = self._layer(layer, True)
        lyr.selectByIds([int(i) for i in fids], self._behavior(mode))
        return {"count": lyr.selectedFeatureCount()}

    def op_selectExpr(self, layer, expr, mode="set"):
        lyr = self._layer(layer, True)
        self._check_expr(lyr, expr)
        lyr.selectByExpression(expr, self._behavior(mode))
        return {"count": lyr.selectedFeatureCount()}

    def op_selectAll(self, layer):
        self._layer(layer, True).selectAll()

    def op_invertSelection(self, layer):
        self._layer(layer, True).invertSelection()

    def op_clearSelection(self):
        for lyr in self.p.mapLayers().values():
            if isinstance(lyr, QgsVectorLayer) and lyr.selectedFeatureCount():
                lyr.removeSelection()

    def _da(self, crs):
        da = QgsDistanceArea()
        da.setSourceCrs(crs, self.p.transformContext())
        da.setEllipsoid(self.p.ellipsoid())
        return da

    def op_measure(self, pts, area=False):
        da = self._da(self.p.crs())
        p = [QgsPointXY(*x) for x in pts]
        if area:
            return {"text": _area(da.measurePolygon(p)) if len(p) > 2 else "", "perimeter": _len(da.measureLine(p + p[:1])) if len(p) > 1 else ""}
        return {"text": _len(da.measureLine(p)) if len(p) > 1 else "", "last": _len(da.measureLine(p[-2:])) if len(p) > 1 else ""}

    def op_snap(self, x, y, px=12):
        """Bắt điểm vào đỉnh/cạnh của các lớp vector đang hiện."""
        if not self.view:
            return None
        if not self.snapper:
            self.snapper = QgsSnappingUtils()
            self.snapper.setIndexingStrategy(QgsSnappingUtils.IndexingStrategy.IndexHybrid)
            cfg = QgsSnappingConfig(self.p)
            cfg.setEnabled(True)
            cfg.setMode(Qgis.SnappingMode.AllLayers)
            cfg.setTypeFlag(Qgis.SnappingType.Vertex | Qgis.SnappingType.Segment)
            cfg.setUnits(getattr(Qgis, "MapToolUnit", QgsTolerance).Pixels)
            cfg.setTolerance(px)
            self.snapper.setConfig(cfg)
        if self.snap_ms is not self.ms:
            self.snap_ms = self.ms
            self.snapper.setMapSettings(self._settings(*self.view))
        m = self.snapper.snapToMap(QgsPointXY(x, y))
        if not m.isValid():
            return None
        return {"x": m.point().x(), "y": m.point().y(), "vertex": m.hasVertex()}

    # ================= bảng thuộc tính =================
    def _ctx(self, lyr):
        return QgsExpressionContext(QgsExpressionContextUtils.globalProjectLayerScopes(lyr))

    def _check_expr(self, lyr, text):
        e = QgsExpression(text)
        if e.hasParserError():
            raise UserError(tr("Expression syntax error: ") + e.parserErrorString().strip())
        ctx = self._ctx(lyr)
        e.setGeomCalculator(self._da(lyr.crs()))
        e.setDistanceUnits(self.p.distanceUnits())
        e.setAreaUnits(self.p.areaUnits())
        if not e.prepare(ctx):
            raise UserError(tr("Expression error: ") + e.evalErrorString())
        return e, ctx

    def op_exprPreview(self, layer, expr):
        lyr = self._layer(layer, True)
        try:
            e, ctx = self._check_expr(lyr, expr)
            f = next(lyr.getFeatures(QgsFeatureRequest().setLimit(1)), None)
            if not f:
                return {"ok": True, "value": None}
            ctx.setFeature(f)
            v = e.evaluate(ctx)
            if e.hasEvalError():
                raise UserError(e.evalErrorString())
            return {"ok": True, "value": to_json(v)}
        except UserError as err:
            return {"ok": False, "error": str(err)}

    def op_tableOpen(self, layer, filter=None, sort=None, desc=False, selected=False):
        """Chỉ giữ danh sách ID (8 byte/đối tượng); thuộc tính đọc theo từng trang khi cuộn."""
        lyr = self._layer(layer, True)
        rq = QgsFeatureRequest()
        need = []
        if filter:
            e, ctx = self._check_expr(lyr, filter)
            if e.needsGeometry() is False:
                rq.setFlags(Qgis.FeatureRequestFlag.NoGeometry)
            need += list(e.referencedColumns())
            rq.setFilterExpression(filter)
            rq.setExpressionContext(ctx)
        else:
            rq.setFlags(Qgis.FeatureRequestFlag.NoGeometry)
        if selected:
            rq.setFilterFids(lyr.selectedFeatureIds())
        if sort:
            need.append(sort)
            rq.addOrderBy(QgsExpression.quotedColumnRef(sort), not desc, False)
        if QgsFeatureRequest.ALL_ATTRIBUTES not in need:
            rq.setSubsetOfAttributes([n for n in need if lyr.fields().lookupField(n) >= 0], lyr.fields())
        for k in [k for k, t in self.tables.items() if t["layer"] == layer]:
            self.tables.pop(k)
        self.table_seq += 1
        tid = self.table_seq
        t = {"layer": layer, "ids": array("q"), "it": lyr.getFeatures(rq), "done": False, "wait": []}
        self.tables[tid] = t
        self._fill(tid)
        count = len(t["ids"]) if t["done"] else (-1 if filter else lyr.selectedFeatureCount() if selected else lyr.featureCount())
        return {"tid": tid, "count": count, "done": t["done"], "total": lyr.featureCount(), "editing": lyr.isEditable(),
                "fields": [{"name": f.name(), "alias": f.alias(), "type": f.typeName() or f.displayType(), "numeric": f.isNumeric()} for f in lyr.fields()]}

    def _fill(self, tid):
        """Gom ID theo từng nhịp 25 ms để không chặn việc vẽ bản đồ."""
        t = self.tables.get(tid)
        if not t or t["done"] or self.closed:
            return
        end, ids, it = time.perf_counter() + 0.025, t["ids"], t["it"]
        while time.perf_counter() < end:
            for _ in range(500):
                f = next(it, None)
                if f is None:
                    t["done"], t["it"] = True, None
                    break
                ids.append(f.id())
            if t["done"]:
                break
        for w in t["wait"][:]:
            if t["done"] or len(ids) >= w[0]:
                t["wait"].remove(w)
                w[1]()
        if not t["done"]:
            QTimer.singleShot(0, lambda: self._fill(tid))
        else:
            QTimer.singleShot(0, lambda: self.emit("tableDone", tid=tid, count=len(ids)))

    def op_tableRows(self, tid, start, n):
        t = self.tables.get(tid)
        if not t:
            return None  # dữ liệu đã đổi; giao diện sẽ mở lại bảng
        n = min(int(n), 500)
        reply, fail = self.reply, self.fail

        def answer():
            try:
                lyr = self.p.mapLayer(t["layer"])
                ids = list(t["ids"][start:start + n])
                rows = {}
                if ids:
                    rq = QgsFeatureRequest().setFilterFids(ids)
                    rq.setFlags(Qgis.FeatureRequestFlag.NoGeometry)
                    rows = {f.id(): [to_json(v) for v in f.attributes()] for f in lyr.getFeatures(rq)}
                sel = set(lyr.selectedFeatureIds()) if lyr.selectedFeatureCount() else ()
                reply({"start": start, "rows": [[i, i in sel, rows.get(i, [])] for i in ids]})
            except Exception as e:  # noqa: BLE001
                traceback.print_exc()
                fail(e)

        if t["done"] or len(t["ids"]) >= start + n:
            answer()
        else:
            t["wait"].append((start + n, answer))
        return DEFER

    # ================= chỉnh sửa =================
    def op_editStart(self, layer):
        lyr = self._layer(layer, True)
        if not lyr.isEditable() and not lyr.startEditing():
            raise UserError(tr("Layer “{0}” is read-only and cannot be edited", lyr.name()))
        self._tree_timer.start()

    def _drop_readers(self, lyr):
        # Trình đọc còn mở có thể khoá file SQLite khi ghi.
        for k in [k for k, t in self.tables.items() if t["layer"] == lyr.id()]:
            self.tables.pop(k)

    def _commit(self, lyr, stop):
        self._drop_readers(lyr)
        self._preview.stop()
        for j in list(self.jobs):  # chờ luồng vẽ nhả file, tránh "database is locked"
            j.cancel()
        self.job = None
        for j in list(self.exports):
            j.waitForFinished()
        if not lyr.commitChanges(stop):
            raise UserError(tr("Cannot save layer “{0}”: ", lyr.name()) + "; ".join(lyr.commitErrors()))

    def op_editSave(self, layer):
        self._commit(self._layer(layer, True, True), False)
        self._tree_timer.start()

    def op_editStop(self, layer, save):
        lyr = self._layer(layer, True, True)
        if save:
            self._commit(lyr, True)
        else:
            lyr.rollBack()
        self._tree_timer.start()

    def op_undo(self, layer):
        self._layer(layer, True, True).undoStack().undo()
        self._after_edit()

    def op_redo(self, layer):
        self._layer(layer, True, True).undoStack().redo()
        self._after_edit()

    def _after_edit(self):
        self.emit("dirty")

    def _command(self, lyr, name, fn):
        lyr.beginEditCommand(name)
        try:
            r = fn()
        except Exception:
            lyr.destroyEditCommand()
            raise
        lyr.endEditCommand()
        self._after_edit()
        return r

    def _from_map(self, lyr, pts):
        t = QgsCoordinateTransform(self.p.crs(), lyr.crs(), self.p)
        return [t.transform(QgsPointXY(*p)) for p in pts]

    def op_addFeature(self, layer, pts):
        lyr = self._layer(layer, True, True)
        p, gt = self._from_map(lyr, pts), lyr.geometryType()
        if gt == Qgis.GeometryType.Point:
            g = QgsGeometry.fromPointXY(p[0])
        elif gt == Qgis.GeometryType.Line:
            if len(p) < 2:
                raise UserError(tr("A line needs at least 2 points"))
            g = QgsGeometry.fromPolylineXY(p)
        else:
            if len(p) < 3:
                raise UserError(tr("A polygon needs at least 3 points"))
            g = QgsGeometry.fromPolygonXY([p])
        c = g.coerceToType(lyr.wkbType())
        if not c:
            raise UserError(tr("The geometry type does not match the layer"))
        g = c[0]
        f = QgsVectorLayerUtils.createFeature(lyr, g, {}, self._ctx(lyr))

        def add():
            if not lyr.addFeature(f):
                raise UserError(tr("Cannot add the feature"))

        self._command(lyr, tr("Add feature"), add)
        return {"fid": f.id(), "warn": "" if g.isGeosValid() else tr("The geometry intersects itself")}

    def op_deleteSelected(self, layer):
        lyr = self._layer(layer, True, True)
        n = lyr.selectedFeatureCount()
        if not n:
            raise UserError(tr("No features selected"))

        def go():
            if not lyr.deleteFeatures(lyr.selectedFeatureIds()):
                raise UserError(tr("Cannot delete the features"))

        self._command(lyr, tr("Delete features"), go)
        return {"count": n}

    def op_moveSelected(self, layer, frm, to):
        lyr = self._layer(layer, True, True)
        a, b = self._from_map(lyr, [frm, to])
        ids = lyr.selectedFeatureIds()
        if not ids:
            raise UserError(tr("No features selected"))
        self._command(lyr, tr("Move"), lambda: [lyr.translateFeature(i, b.x() - a.x(), b.y() - a.y()) for i in ids])

    def op_vertices(self, layer, fid):
        lyr = self._layer(layer, True, True)
        f = lyr.getFeature(int(fid))
        if not f.isValid() or not f.hasGeometry():
            raise UserError(tr("The feature no longer exists"))
        g = f.geometry()
        if g.constGet().hasCurvedSegments():
            raise UserError(tr("Editing vertices of curves is not supported here; open it in QGIS"))
        if g.constGet().nCoordinates() > MAX_VERTICES:
            raise UserError(tr("The feature has more than {0} vertices; edit it in QGIS", MAX_VERTICES))
        parts = self._paths(lyr, g)  # thứ tự đỉnh trùng với QgsGeometry.vertices()
        return {"layer": layer, "fid": f.id(), "parts": parts}

    def _vertex(self, layer, fid, name, fn):
        lyr = self._layer(layer, True, True)

        def go():
            if not fn(lyr):
                raise UserError(tr("This vertex cannot be edited"))

        self._command(lyr, name, go)
        g = lyr.getFeature(int(fid)).geometry()
        if g.isNull() or g.isEmpty():
            return None
        out = self.op_vertices(layer, fid)
        out["warn"] = "" if g.isGeosValid() else tr("The geometry intersects itself")
        return out

    def op_moveVertex(self, layer, fid, nr, x, y):
        p = self._from_map(self._layer(layer, True), [[x, y]])[0]
        return self._vertex(layer, fid, tr("Move vertex"), lambda l: l.moveVertex(p.x(), p.y(), int(fid), int(nr)))

    def op_insertVertex(self, layer, fid, before, x, y):
        p = self._from_map(self._layer(layer, True), [[x, y]])[0]
        return self._vertex(layer, fid, tr("Add vertex"), lambda l: l.insertVertex(p.x(), p.y(), int(fid), int(before)))

    def op_deleteVertex(self, layer, fid, nr):
        return self._vertex(layer, fid, tr("Delete vertex"),
                            lambda l: l.deleteVertex(int(fid), int(nr)) in (Qgis.VectorEditResult.Success, Qgis.VectorEditResult.EmptyGeometry))

    def op_split(self, layer, pts):
        lyr = self._layer(layer, True, True)
        line = self._from_map(lyr, pts)
        if len(line) < 2:
            raise UserError(tr("The split line needs at least 2 points"))

        def go():
            r = lyr.splitFeatures(line, False)
            if r != Qgis.GeometryOperationResult.Success:
                raise UserError(tr("The line does not cross any feature (when features are selected, only those are split)"))

        self._command(lyr, tr("Split features"), go)

    def op_merge(self, layer):
        lyr = self._layer(layer, True, True)
        fs = list(lyr.selectedFeatures())
        if len(fs) < 2:
            raise UserError(tr("Select at least 2 features to merge"))
        g = QgsGeometry.unaryUnion([f.geometry() for f in fs])
        c = g.coerceToType(lyr.wkbType()) if not g.isEmpty() else []
        if len(c) != 1:
            raise UserError(tr("The features do not touch and this layer cannot store multipart geometries"))
        keep = fs[0].id()  # giữ thuộc tính của đối tượng đầu

        def go():
            if not lyr.changeGeometry(keep, c[0]) or not lyr.deleteFeatures([f.id() for f in fs[1:]]):
                raise UserError(tr("Cannot merge the features"))

        self._command(lyr, tr("Merge features"), go)
        lyr.selectByIds([keep])

    def _convert(self, field, v):
        if v is None or (v == "" and field.type() != QMetaType.Type.QString):
            return None
        try:
            if isinstance(v, str) and field.isNumeric():
                v = v.strip()
                if field.type() == QMetaType.Type.Double:
                    v = float(v.replace(",", ".") if v.count(",") == 1 and "." not in v else v)
            return field.convertCompatible(v)
        except ValueError:
            raise UserError(tr("Value “{0}” is not valid for field “{1}” ({2})", v, field.name(), field.typeName())) from None

    def op_setAttr(self, layer, fid, index, value):
        lyr = self._layer(layer, True, True)
        v = self._convert(lyr.fields().at(int(index)), value)

        def go():
            if not lyr.changeAttributeValue(int(fid), int(index), v):
                raise UserError(tr("This field cannot be edited"))

        self._command(lyr, tr("Edit attribute"), go)
        return {"value": to_json(v)}

    def op_addField(self, layer, name, type, length=0, precision=0):
        lyr = self._layer(layer, True, True)
        if lyr.fields().lookupField(name) >= 0:
            raise UserError(tr("Field “{0}” already exists", name))
        t = {"text": QMetaType.Type.QString, "int": QMetaType.Type.LongLong, "real": QMetaType.Type.Double, "date": QMetaType.Type.QDate}[type]
        shp = lyr.storageType() == "ESRI Shapefile"
        if shp and len(name.encode()) > 10:
            raise UserError(tr("Shapefile field names are limited to 10 characters"))
        dl = {"text": (254, 0), "int": (18, 0), "real": (20, 6), "date": (0, 0)}[type] if shp else (0, 0)
        native = next((x.mTypeName for x in lyr.dataProvider().nativeTypes() if x.mType == t), "")

        def go():
            if not lyr.addAttribute(QgsField(name, t, native, int(length) or dl[0], int(precision) or dl[1])):
                raise UserError(tr("This layer does not allow adding fields"))

        self._command(lyr, tr("Add field"), go)
        lyr.updateFields()

    def op_deleteField(self, layer, name):
        lyr = self._layer(layer, True, True)

        def go():
            if not lyr.deleteAttribute(lyr.fields().lookupField(name)):
                raise UserError(tr("This field cannot be deleted"))

        self._command(lyr, tr("Delete field"), go)
        lyr.updateFields()

    def op_calcField(self, layer, name, expr, selected=False):
        lyr = self._layer(layer, True, True)
        idx = lyr.fields().lookupField(name)
        if idx < 0:
            raise UserError(tr("Choose the field to calculate"))
        e, ctx = self._check_expr(lyr, expr)
        field = lyr.fields().at(idx)
        rq = QgsFeatureRequest()
        rq.setExpressionContext(ctx)
        if not e.needsGeometry():
            rq.setFlags(Qgis.FeatureRequestFlag.NoGeometry)
        if selected:
            rq.setFilterFids(lyr.selectedFeatureIds())

        def go():
            n = 0
            for f in lyr.getFeatures(rq):
                ctx.setFeature(f)
                ctx.lastScope().setVariable("row_number", n + 1)
                v = e.evaluate(ctx)
                if e.hasEvalError():
                    raise UserError(tr("Error at feature {0}: {1}", f.id(), e.evalErrorString()))
                v = None if to_json(v) is None else self._convert(field, v)
                if not lyr.changeAttributeValue(f.id(), idx, v, f.attribute(idx)):
                    raise UserError(tr("This field cannot be edited"))
                n += 1
            return n

        return {"count": self._command(lyr, tr("Calculate field"), go)}

    # ================= kiểu hiển thị / thuộc tính lớp =================
    def op_ramps(self):
        return style.ramps()

    def op_layerProps(self, layer):
        lyr = self._layer(layer)
        out = {"id": layer, "name": lyr.name(), "source": lyr.publicSource(), "provider": lyr.providerType(), "valid": lyr.isValid(),
               "crs": self._crs_info(lyr.crs()), "extent": ext_list(lyr.extent()) if lyr.isValid() else None, "error": lyr.error().summary()}
        if isinstance(lyr, QgsVectorLayer):
            out.update(kind="vector", geom=GEOM.get(lyr.geometryType(), "none"), count=lyr.featureCount() if lyr.isValid() else 0, storage=lyr.storageType(),
                       filter=lyr.subsetString(), editing=lyr.isEditable(), readOnly=not lyr.supportsEditing(),
                       fields=[{"name": f.name(), "type": f.typeName() or f.displayType(), "numeric": f.isNumeric()} for f in lyr.fields()],
                       style=style.vector_style(lyr) if lyr.isSpatial() else None)
        elif isinstance(lyr, QgsRasterLayer):
            out.update(kind="raster", size=[lyr.width(), lyr.height()], style=style.raster_style(lyr) if lyr.isValid() else None)
        else:
            out.update(kind="other", style=None)
        return out

    def op_setStyle(self, layer, patch):
        lyr = self._layer(layer)
        try:
            (style.set_vector_style if isinstance(lyr, QgsVectorLayer) else style.set_raster_style)(lyr, patch)
        except ValueError as e:
            raise UserError(str(e)) from None
        self.legend_cache.pop(layer, None)
        lyr.triggerRepaint()
        lyr.emitStyleChanged()
        self.touch()
        return style.vector_style(lyr) if isinstance(lyr, QgsVectorLayer) else style.raster_style(lyr)

    def op_loadQml(self, layer, path):
        lyr = self._layer(layer)
        msg, ok = lyr.loadNamedStyle(path)
        if not ok:
            raise UserError(tr("Cannot load the style: ") + msg)
        self.legend_cache.pop(layer, None)
        lyr.triggerRepaint()
        self.touch()

    def op_saveQml(self, layer, path):
        msg, ok = self._layer(layer).saveNamedStyle(path)
        if not ok:
            raise UserError(tr("Cannot save the style: ") + msg)

    def op_setFilter(self, layer, filter):
        lyr = self._layer(layer, True)
        if lyr.isEditable():
            raise UserError(tr("Turn off editing before setting a filter"))
        if not lyr.setSubsetString(filter or ""):
            raise UserError(tr("Invalid filter. Use the SQL syntax of the data source, for example: \"NAME\" = 'A'"))
        self._drop_readers(lyr)
        lyr.triggerRepaint()
        self._mark(layer, "data")
        self.touch()
        return {"count": lyr.featureCount()}

    # ================= xuất / in =================
    def _run(self, task, on_ok, on_fail):
        """Chạy tác vụ nền; tự gỡ tham chiếu khi xong."""
        self.tasks.add(task)
        task.taskCompleted.connect(lambda: (self.tasks.discard(task), on_ok()))
        task.taskTerminated.connect(lambda: (self.tasks.discard(task), on_fail()))
        QgsApplication.taskManager().addTask(task)
        return DEFER

    def op_exportLayer(self, layer, path, selected=False, crs=None, add=False):
        lyr = self._layer(layer, True)
        ext = os.path.splitext(path)[1].lower()
        driver = {".gpkg": "GPKG", ".shp": "ESRI Shapefile", ".geojson": "GeoJSON", ".csv": "CSV", ".dxf": "DXF",
                  ".kml": "KML", ".fgb": "FlatGeobuf", ".xlsx": "XLSX", ".tab": "MapInfo File"}.get(ext)
        if not driver:
            raise UserError(tr("Unsupported format: ") + ext)
        for x in self.p.mapLayers().values():
            if norm(x.source().split("|")[0]) == norm(path):
                raise UserError(tr("This file is in use by the project; choose another name"))
        name = os.path.splitext(os.path.basename(path))[0]
        o = QgsVectorFileWriter.SaveVectorOptions()
        o.driverName, o.fileEncoding, o.layerName, o.onlySelectedFeatures = driver, "UTF-8", name, bool(selected)
        dst = self._crs(crs) if crs else QgsCoordinateReferenceSystem("EPSG:4326") if driver in ("GeoJSON", "KML") else None
        if dst and dst != lyr.crs():
            o.ct = QgsCoordinateTransform(lyr.crs(), dst, self.p)
        if driver == "DXF":
            o.skipAttributeCreation = True
        if driver == "CSV" and lyr.geometryType() == Qgis.GeometryType.Point:
            o.layerOptions = ["GEOMETRY=AS_XY"]
        reply, fail, errs = self.reply, self.fail, []
        task = QgsVectorFileWriterTask(lyr, path, o)
        task.errorOccurred.connect(lambda _c, m: errs.append(m))

        def done():
            try:
                if add:
                    self.op_addFiles([path])
                reply({"path": path})
            except Exception as e:  # noqa: BLE001
                fail(e)

        return self._run(task, done, lambda: fail(tr("Layer export failed: ") + "; ".join(errs)))

    def op_exportImage(self, path, dpi=200):
        if not self.view:
            raise UserError(tr("The map has not finished drawing"))
        r, w, h, dpr = self.view
        k = min(float(dpi) / 96, 12000 / max(w / dpr, h / dpr))
        ms = self._settings(r, w / dpr * k, h / dpr * k, k)
        ms.setFlag(Qgis.MapSettingsFlag.DrawSelection, False)
        reply, fail = self.reply, self.fail
        job = QgsMapRendererParallelJob(ms)
        self.exports.add(job)

        def done():
            self.exports.discard(job)
            if self.closed:
                return
            img = job.renderedImage()
            img.setDotsPerMeterX(int(k * 96 / 0.0254))
            img.setDotsPerMeterY(int(k * 96 / 0.0254))
            if not img.save(path, None, 95):
                return fail(tr("Cannot write the image file"))
            # File toạ độ đi kèm để mở lại ảnh đúng vị trí trong GIS/CAD.
            base, ext = os.path.splitext(path)
            with open(base + (".pgw" if ext.lower() == ".png" else ".jgw"), "w", encoding="ascii") as f:
                f.write(QgsMapSettingsUtils.worldFileContent(ms))
            reply({"path": path})

        job.finished.connect(done)
        job.start()
        return DEFER

    def _export_layout(self, layout, path, dpi):
        from qgis.core import QgsLayoutExporter

        ex = QgsLayoutExporter(layout)
        if path.lower().endswith(".pdf"):
            s = QgsLayoutExporter.PdfExportSettings()
            s.dpi = dpi
            r = ex.exportToPdf(path, s)
        else:
            s = QgsLayoutExporter.ImageExportSettings()
            s.dpi = dpi
            r = ex.exportToImage(path, s)
        if r != QgsLayoutExporter.ExportResult.Success:
            raise UserError(tr("Layout export failed: ") + (ex.errorMessage() or str(r)))
        return {"path": path}

    def op_exportLayout(self, name, path, dpi=300):
        lay = self.p.layoutManager().layoutByName(name)
        if not lay:
            raise UserError(tr("Print layout not found"))
        lay.refresh()
        return self._export_layout(lay, path, int(dpi))

    def op_createLayout(self, name, title, page="A4", landscape=True, scale=0, legend=True, path=None, dpi=300):
        """Tạo bố cục in cơ bản (lưu trong project, mở tiếp được bằng QGIS) rồi xuất."""
        from qgis.core import (
            QgsLayoutItemLabel, QgsLayoutItemLegend, QgsLayoutItemMap, QgsLayoutItemPage, QgsLayoutItemPicture,
            QgsLayoutItemScaleBar, QgsLayoutPoint, QgsLayoutSize, QgsPrintLayout, QgsTextFormat,
        )
        from qgis.PyQt.QtGui import QFont

        if not self.view:
            raise UserError(tr("The map has not finished drawing"))
        mm = self.p.layoutManager()
        if mm.layoutByName(name):
            raise UserError(tr("A print layout named “{0}” already exists", name))
        lay = QgsPrintLayout(self.p)
        lay.initializeDefaults()
        lay.setName(name)
        orient = QgsLayoutItemPage.Orientation.Landscape if landscape else QgsLayoutItemPage.Orientation.Portrait
        lay.pageCollection().page(0).setPageSize(page, orient)
        size = lay.pageCollection().page(0).pageSize()
        w, h = size.width(), size.height()

        def fmt(pt, bold=False):
            f = QFont("Arial")
            f.setBold(bold)
            t = QgsTextFormat()
            t.setFont(f)
            t.setSize(pt)
            t.setSizeUnit(Qgis.RenderUnit.Points)
            return t

        def place(item, x, y, iw, ih):
            lay.addLayoutItem(item)
            item.attemptMove(QgsLayoutPoint(x, y))
            item.attemptResize(QgsLayoutSize(iw, ih))

        top = 22 if title else 10
        m = QgsLayoutItemMap(lay)
        place(m, 10, top, w - 20, h - top - 20)
        m.setFrameEnabled(True)
        m.zoomToExtent(self.view[0])
        if scale:
            m.setScale(float(scale))
        if title:
            lb = QgsLayoutItemLabel(lay)
            lb.setText(title)
            lb.setTextFormat(fmt(18, True))
            lb.setHAlign(Qt.AlignmentFlag.AlignHCenter)
            lb.setVAlign(Qt.AlignmentFlag.AlignVCenter)
            place(lb, 10, 8, w - 20, 12)
        sb = QgsLayoutItemScaleBar(lay)
        sb.setStyle("Single Box")
        sb.setLinkedMap(m)
        sb.applyDefaultSize()
        sb.setTextFormat(fmt(9))
        place(sb, 10, h - 18, 80, 12)
        ratio = QgsLayoutItemLabel(lay)
        m.setId("Map")
        ratio.setText(tr("Scale 1:") + "[% round(map_get(item_variables('Map'), 'map_scale')) %]")
        ratio.setTextFormat(fmt(10))
        ratio.setHAlign(Qt.AlignmentFlag.AlignRight)
        place(ratio, w - 90, h - 17, 80, 8)
        for base in QgsApplication.svgPaths():
            arrow = os.path.join(base, "arrows", "NorthArrow_02.svg")
            if os.path.exists(arrow):
                pic = QgsLayoutItemPicture(lay)
                pic.setPicturePath(arrow)
                place(pic, w - 28, top + 3, 15, 15)
                break
        if legend:
            lg = QgsLayoutItemLegend(lay)
            lg.setTitle(tr("Legend"))
            lg.setLinkedMap(m)
            lg.setLegendFilterByMapEnabled(True)
            lg.setFrameEnabled(True)
            place(lg, 13, top + 3, 50, 50)
            lg.adjustBoxSize()
        mm.addLayout(lay)
        self.touch()
        return self._export_layout(lay, path, int(dpi)) if path else {"path": None}

    # ================= công cụ xử lý =================
    def op_algorithms(self):
        return [{"id": k, "name": tr(v[0]), "params": [{**p, "label": tr(p["label"]), "options": p["options"] and [[o, tr(x)] for o, x in p["options"]]}
                                                       for p in v[1]]} for k, v in ALGS.items()]

    def op_runAlg(self, alg, params, path, name):
        from qgis.core import QgsProcessingAlgRunnerTask, QgsProcessingContext, QgsProcessingFeedback, QgsProcessingFeatureSourceDefinition

        if alg not in ALGS:
            raise UserError(tr("Unsupported tool"))
        reg = QgsApplication.processingRegistry()
        if not reg.providerById("native"):
            from qgis.analysis import QgsNativeAlgorithms

            reg.addProvider(QgsNativeAlgorithms(reg))
        a = reg.algorithmById("native:" + alg)
        if not a:
            raise UserError(tr("This QGIS version does not provide the tool ") + alg)
        for x in self.p.mapLayers().values():
            if norm(x.source().split("|")[0]) == norm(path):
                raise UserError(tr("This file is in use by the project; choose another name"))
        only = params.pop("_selected", False)
        args = {}
        for spec in ALGS[alg][1]:
            v = params.get(spec["key"])
            if spec["type"] == "layer":
                self._layer(v, True)
                if only and spec["key"] == "INPUT":
                    v = QgsProcessingFeatureSourceDefinition(v, True)
            elif spec["type"] == "layers":
                if len(v or []) < 2:
                    raise UserError(tr("Select at least 2 layers"))
            elif spec["type"] == "crs":
                v = self._crs(v)
            elif spec["type"] == "number":
                v = float(v)
            elif spec["type"] == "field":
                v = [v] if v else []
            args[spec["key"]] = v
        args["OUTPUT"] = path
        ctx, fb = QgsProcessingContext(), QgsProcessingFeedback(False)
        ctx.setProject(self.p)
        ok, msg = a.checkParameterValues(args, ctx)
        if not ok:
            raise UserError(msg)
        reply, fail = self.reply, self.fail
        task = QgsProcessingAlgRunnerTask(a, args, ctx, fb)
        self.tasks.add(task)
        fb.progressChanged.connect(lambda v: self.emit("progress", text=f"{tr(ALGS[alg][0])}: {v:.0f}%"))

        def done(success, _results):
            self.tasks.discard(task)
            if self.closed:
                return
            self.emit("progress", text="")
            if not success:
                lines = [x for x in fb.textLog().strip().splitlines() if x.strip()]
                return fail(tr("The tool reported an error: ") + (lines[-1] if lines else tr("unknown cause")))
            try:
                lyr = QgsVectorLayer(path, name, "ogr")
                reply({"layer": self._insert(lyr), "count": lyr.featureCount()})
            except Exception as e:  # noqa: BLE001
                fail(e)

        # Giữ tham chiếu: ngữ cảnh phải sống đến khi tác vụ xong.
        task._keep = (ctx, fb)
        task.executed.connect(done)
        QgsApplication.taskManager().addTask(task)
        return DEFER


def _wkb(g):
    return None if g.isNull() else base64.b64encode(bytes(g.asWkb())).decode()


def _geom(text):
    g = QgsGeometry()
    if text:
        g.fromWkb(base64.b64decode(text))
    return g


def _plain(v):
    """Giá trị ghi được vào JSON mà không mất thông tin; kiểu khác thì báo TypeError."""
    if isinstance(v, QgsUnsetAttributeValue) or v is None or QgsVariantUtils.isNull(v):
        return None
    if isinstance(v, (bool, int, float, str)):
        return v
    if isinstance(v, QDateTime):
        return v.toString(Qt.DateFormat.ISODateWithMs)
    if isinstance(v, (QDate, QTime)):
        return v.toString(Qt.DateFormat.ISODate)
    raise TypeError(type(v).__name__)


def _p(key, label, type="layer", default=None, options=None):
    return {"key": key, "label": label, "type": type, "default": default, "options": options}


_IN = _p("INPUT", "Input layer")
_PRED = [["0", "intersects"], ["1", "contains"], ["2", "is disjoint from"], ["3", "equals"], ["4", "touches"], ["5", "overlaps"], ["6", "is within"], ["7", "crosses"]]
ALGS = {
    "buffer": ("Buffer", [_IN, _p("DISTANCE", "Distance (layer units)", "number", 10), _p("DISSOLVE", "Dissolve result", "bool", False)]),
    "clip": ("Clip", [_IN, _p("OVERLAY", "Clip layer")]),
    "intersection": ("Intersection", [_IN, _p("OVERLAY", "Overlay layer")]),
    "difference": ("Difference", [_IN, _p("OVERLAY", "Layer to subtract")]),
    "union": ("Union", [_IN, _p("OVERLAY", "Overlay layer")]),
    "dissolve": ("Dissolve", [_IN, _p("FIELD", "By field (empty = everything)", "field")]),
    "reprojectlayer": ("Reproject layer", [_IN, _p("TARGET_CRS", "Target CRS", "crs")]),
    "fixgeometries": ("Fix geometries", [_IN]),
    "centroids": ("Centroids", [_IN]),
    "multiparttosingleparts": ("Multipart to singleparts", [_IN]),
    "polygonstolines": ("Polygons to lines", [_IN]),
    "polygonize": ("Polygonize", [_IN]),
    "simplifygeometries": ("Simplify", [_IN, _p("TOLERANCE", "Tolerance (layer units)", "number", 1)]),
    "deleteduplicategeometries": ("Delete duplicate geometries", [_IN]),
    "deleteholes": ("Delete holes", [_IN, _p("MIN_AREA", "Only holes smaller than (0 = all)", "number", 0)]),
    "extractbylocation": ("Extract by location", [_IN, _p("PREDICATE", "Relation", "enum", "0", _PRED), _p("INTERSECT", "Compare with layer")]),
    "joinattributesbylocation": ("Join attributes by location", [_IN, _p("PREDICATE", "Relation", "enum", "0", _PRED), _p("JOIN", "Join layer")]),
    "mergevectorlayers": ("Merge vector layers", [_p("LAYERS", "Layers to merge", "layers")]),
}


def _flat(line):
    out = []
    for p in line.points():
        out += (p.x(), p.y())
    return out


def _len(m):
    return f"{number(m / 1000, 3)} km" if m >= 10000 else f"{number(m, 2)} m"


def _area(a):
    s = f"{number(a, 1)} m²"
    return s + (f" ({number(a / 1e6, 3)} km²)" if a >= 1e6 else f" ({number(a / 1e4, 4)} ha)" if a >= 1000 else "")
