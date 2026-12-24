"""Đọc/ghi kiểu hiển thị (symbology, nhãn, raster) dưới dạng JSON gọn cho giao diện."""
from l10n import tr
from qgis.core import (
    Qgis,
    QgsCategorizedSymbolRenderer,
    QgsClassificationEqualInterval,
    QgsClassificationJenks,
    QgsClassificationPrettyBreaks,
    QgsClassificationQuantile,
    QgsColorRampShader,
    QgsContrastEnhancement,
    QgsGraduatedSymbolRenderer,
    QgsMultiBandColorRenderer,
    QgsPalLayerSettings,
    QgsRasterShader,
    QgsRendererCategory,
    QgsSimpleFillSymbolLayer,
    QgsSimpleLineSymbolLayer,
    QgsSimpleMarkerSymbolLayer,
    QgsSingleBandGrayRenderer,
    QgsSingleBandPseudoColorRenderer,
    QgsSingleSymbolRenderer,
    QgsStyle,
    QgsSymbol,
    QgsTextFormat,
    QgsVariantUtils,
    QgsVectorLayerSimpleLabeling,
)
from qgis.PyQt.QtCore import Qt
from qgis.PyQt.QtGui import QColor

METHODS = {
    "quantile": QgsClassificationQuantile,
    "equal": QgsClassificationEqualInterval,
    "jenks": QgsClassificationJenks,
    "pretty": QgsClassificationPrettyBreaks,
}
PEN = {
    "solid": Qt.PenStyle.SolidLine,
    "dash": Qt.PenStyle.DashLine,
    "dot": Qt.PenStyle.DotLine,
    "dashdot": Qt.PenStyle.DashDotLine,
    "no": Qt.PenStyle.NoPen,
}
MAX_CLASSES = 1000


def pen_name(p):
    return next((k for k, v in PEN.items() if v == p), "solid")


def rgba(c):
    return [c.red(), c.green(), c.blue(), round(c.alphaF(), 3)]


def qcolor(v):
    c = QColor(int(v[0]), int(v[1]), int(v[2]))
    c.setAlphaF(float(v[3]) if len(v) > 3 else 1.0)
    return c


def to_null(v):
    return v is None or v == "" or QgsVariantUtils.isNull(v)


# ---------- ký hiệu ----------
def symbol_info(sym):
    if not sym:
        return None
    out = {"color": rgba(sym.color()), "opacity": sym.opacity(), "simple": False}
    sl = sym.symbolLayer(0) if sym.symbolLayerCount() == 1 else None
    if isinstance(sl, QgsSimpleMarkerSymbolLayer):
        out.update(simple=True, kind="marker", color=rgba(sl.fillColor()), stroke=rgba(sl.strokeColor()),
                   width=sl.strokeWidth(), pen=pen_name(sl.strokeStyle()), size=sl.size())
    elif isinstance(sl, QgsSimpleLineSymbolLayer):
        out.update(simple=True, kind="line", color=rgba(sl.color()), width=sl.width(), pen=pen_name(sl.penStyle()))
    elif isinstance(sl, QgsSimpleFillSymbolLayer):
        out.update(simple=True, kind="fill", color=rgba(sl.fillColor()), stroke=rgba(sl.strokeColor()),
                   width=sl.strokeWidth(), pen=pen_name(sl.strokeStyle()),
                   fill=sl.brushStyle() != Qt.BrushStyle.NoBrush)
    return out


def patch_symbol(sym, p):
    if "opacity" in p:
        sym.setOpacity(float(p["opacity"]))
    sl = sym.symbolLayer(0) if sym.symbolLayerCount() == 1 else None
    if isinstance(sl, QgsSimpleMarkerSymbolLayer):
        if "color" in p:
            sl.setFillColor(qcolor(p["color"]))
        if "stroke" in p:
            sl.setStrokeColor(qcolor(p["stroke"]))
        if "width" in p:
            sl.setStrokeWidth(float(p["width"]))
        if "pen" in p:
            sl.setStrokeStyle(PEN[p["pen"]])
        if "size" in p:
            sl.setSize(float(p["size"]))
    elif isinstance(sl, QgsSimpleLineSymbolLayer):
        if "color" in p:
            sl.setColor(qcolor(p["color"]))
        if "width" in p:
            sl.setWidth(float(p["width"]))
        if "pen" in p:
            sl.setPenStyle(PEN[p["pen"]])
    elif isinstance(sl, QgsSimpleFillSymbolLayer):
        if "color" in p:
            sl.setFillColor(qcolor(p["color"]))
        if "stroke" in p:
            sl.setStrokeColor(qcolor(p["stroke"]))
        if "width" in p:
            sl.setStrokeWidth(float(p["width"]))
        if "pen" in p:
            sl.setStrokeStyle(PEN[p["pen"]])
        if "fill" in p:
            if not p["fill"]:
                sl.setBrushStyle(Qt.BrushStyle.NoBrush)
            elif sl.brushStyle() == Qt.BrushStyle.NoBrush:
                sl.setBrushStyle(Qt.BrushStyle.SolidPattern)
    elif "color" in p:
        # Ký hiệu nhiều lớp: chỉ đổi màu chung, giữ nguyên cấu trúc.
        sym.setColor(qcolor(p["color"]))


def ramps():
    st = QgsStyle.defaultStyle()
    out = []
    for name in st.colorRampNames():
        r = st.colorRamp(name)
        if r:
            out.append({"name": name, "stops": [rgba(r.color(i / 7)) for i in range(8)]})
    return out


def base_symbol(layer):
    r = layer.renderer()
    if isinstance(r, QgsSingleSymbolRenderer):
        return r.symbol().clone()
    if isinstance(r, (QgsCategorizedSymbolRenderer, QgsGraduatedSymbolRenderer)) and r.sourceSymbol():
        return r.sourceSymbol().clone()
    return QgsSymbol.defaultSymbol(layer.geometryType())


# ---------- vector ----------
def vector_style(layer):
    r = layer.renderer()
    out = {"type": "other", "rendererName": r.type() if r else "", "symbol": None, "classes": [], "field": ""}
    if isinstance(r, QgsSingleSymbolRenderer):
        out.update(type="single", symbol=symbol_info(r.symbol()))
    elif isinstance(r, QgsCategorizedSymbolRenderer):
        out.update(type="categorized", field=r.classAttribute(), symbol=symbol_info(r.sourceSymbol()),
                   classes=[{"label": c.label() or tr("(other)"), "color": rgba(c.symbol().color())}
                            for c in r.categories()[:300]],
                   total=len(r.categories()))
    elif isinstance(r, QgsGraduatedSymbolRenderer):
        out.update(type="graduated", field=r.classAttribute(), symbol=symbol_info(r.sourceSymbol()),
                   classes=[{"label": c.label(), "color": rgba(c.symbol().color())} for c in r.ranges()],
                   total=len(r.ranges()))
    out["labels"] = label_info(layer)
    out["opacity"] = layer.opacity()
    out["scale"] = scale_info(layer)
    return out


def scale_info(layer):
    return {"on": layer.hasScaleBasedVisibility(), "min": layer.minimumScale(), "max": layer.maximumScale()}


def label_info(layer):
    lab = layer.labeling()
    if lab and lab.type() != "simple":
        return {"on": layer.labelsEnabled(), "complex": True}
    if not lab:
        return {"on": False, "field": "", "size": 10, "color": [30, 30, 30, 1], "buffer": 0, "bufferColor": [255, 255, 255, 1]}
    s = lab.settings()
    f = s.format()
    b = f.buffer()
    return {
        "on": layer.labelsEnabled(), "field": s.fieldName, "size": f.size(), "color": rgba(f.color()),
        "buffer": b.size() if b.enabled() else 0, "bufferColor": rgba(b.color()),
    }


def set_vector_style(layer, patch):
    if "renderer" in patch:
        _set_renderer(layer, patch["renderer"])
    if "symbol" in patch:
        r = layer.renderer()
        p = patch["symbol"]
        if isinstance(r, QgsSingleSymbolRenderer):
            patch_symbol(r.symbol(), p)
        elif isinstance(r, QgsCategorizedSymbolRenderer):
            shared = {k: v for k, v in p.items() if k != "color"}  # màu là của từng lớp phân loại
            for i, c in enumerate(r.categories()):
                s = c.symbol().clone()
                patch_symbol(s, shared)
                r.updateCategorySymbol(i, s)
            _patch_source(r, p)
        elif isinstance(r, QgsGraduatedSymbolRenderer):
            shared = {k: v for k, v in p.items() if k != "color"}
            for i, c in enumerate(r.ranges()):
                s = c.symbol().clone()
                patch_symbol(s, shared)
                r.updateRangeSymbol(i, s)
            _patch_source(r, p)
    if "classColor" in patch:
        r, i = layer.renderer(), int(patch["classColor"]["index"])
        items = r.categories() if isinstance(r, QgsCategorizedSymbolRenderer) else r.ranges()
        s = items[i].symbol().clone()
        s.setColor(qcolor(patch["classColor"]["color"]))
        (r.updateCategorySymbol if isinstance(r, QgsCategorizedSymbolRenderer) else r.updateRangeSymbol)(i, s)
    if "labels" in patch:
        _set_labels(layer, patch["labels"])
    _common(layer, patch)


def _patch_source(r, p):
    if r.sourceSymbol():
        s = r.sourceSymbol().clone()
        patch_symbol(s, p)
        r.setSourceSymbol(s)


def _common(layer, patch):
    if "opacity" in patch:
        layer.setOpacity(float(patch["opacity"]))
    if "scale" in patch:
        s = patch["scale"]
        layer.setMinimumScale(float(s.get("min") or 0))
        layer.setMaximumScale(float(s.get("max") or 0))
        layer.setScaleBasedVisibility(bool(s.get("on")))


def _set_renderer(layer, d):
    t = d["type"]
    sym = base_symbol(layer)
    if t == "single":
        return layer.setRenderer(QgsSingleSymbolRenderer(sym))
    field = d.get("field")
    idx = layer.fields().lookupField(field or "")
    if idx < 0:
        raise ValueError(tr("Choose a field to classify by"))
    ramp = QgsStyle.defaultStyle().colorRamp(d.get("ramp") or "Spectral")
    if t == "categorized":
        values = sorted(layer.uniqueValues(idx, MAX_CLASSES + 1), key=lambda v: (v is None, str(type(v)), v if isinstance(v, (int, float, str)) else str(v)))
        if len(values) > MAX_CLASSES:
            raise ValueError(tr("Field “{0}” has more than {1} distinct values, too many to categorize", field, MAX_CLASSES))
        cats = QgsCategorizedSymbolRenderer.createCategories(values, sym, layer, field)
        if not any(to_null(c.value()) for c in cats):
            cats.append(QgsRendererCategory(None, sym.clone(), ""))
        r = QgsCategorizedSymbolRenderer(field, cats)
        r.setSourceSymbol(sym.clone())
        r.updateColorRamp(ramp)
        layer.setRenderer(r)
    elif t == "graduated":
        if not layer.fields().at(idx).isNumeric():
            raise ValueError(tr("Graduated symbols need a numeric field"))
        r = QgsGraduatedSymbolRenderer(field)
        r.setSourceSymbol(sym)
        r.setClassificationMethod(METHODS[d.get("method") or "quantile"]())
        r.setSourceColorRamp(ramp)
        r.updateClasses(layer, max(2, min(50, int(d.get("classes") or 5))))
        r.updateColorRamp(ramp)
        layer.setRenderer(r)


def _set_labels(layer, d):
    lab = layer.labeling()
    if set(d) == {"on"}:
        if d["on"] and not lab:
            raise ValueError(tr("Choose a label field first"))
        return layer.setLabelsEnabled(bool(d["on"]))
    s = lab.settings() if lab and lab.type() == "simple" else QgsPalLayerSettings()
    f = s.format() if lab else QgsTextFormat()
    if "field" in d:
        s.fieldName = d["field"]
        s.isExpression = layer.fields().lookupField(d["field"]) < 0
    if "size" in d:
        f.setSize(float(d["size"]))
        f.setSizeUnit(Qgis.RenderUnit.Points)
    if "color" in d:
        f.setColor(qcolor(d["color"]))
    if "buffer" in d or "bufferColor" in d:
        b = f.buffer()
        if "buffer" in d:
            b.setEnabled(float(d["buffer"]) > 0)
            b.setSize(float(d["buffer"]))
        if "bufferColor" in d:
            b.setColor(qcolor(d["bufferColor"]))
        f.setBuffer(b)
    s.setFormat(f)
    layer.setLabeling(QgsVectorLayerSimpleLabeling(s))
    layer.setLabelsEnabled(bool(d.get("on", True)) and bool(s.fieldName))


# ---------- raster ----------
def raster_style(layer):
    r = layer.renderer()
    out = {"type": "other", "rendererName": r.type() if r else "", "opacity": layer.opacity(), "scale": scale_info(layer),
           "bands": [layer.bandName(i) for i in range(1, layer.bandCount() + 1)],
           "remote": layer.providerType() != "gdal",
           "brightness": 0, "contrast": 0, "saturation": 0}
    if layer.brightnessFilter():
        out.update(brightness=layer.brightnessFilter().brightness(), contrast=layer.brightnessFilter().contrast())
    if layer.hueSaturationFilter():
        out["saturation"] = layer.hueSaturationFilter().saturation()
    if isinstance(r, QgsMultiBandColorRenderer):
        out.update(type="rgb", rgb=[r.redBand(), r.greenBand(), r.blueBand()])
    elif isinstance(r, QgsSingleBandGrayRenderer):
        e = r.contrastEnhancement()
        band = r.inputBand() if hasattr(r, "inputBand") else r.grayBand()
        out.update(type="gray", band=band, min=e.minimumValue() if e else None, max=e.maximumValue() if e else None)
    elif isinstance(r, QgsSingleBandPseudoColorRenderer):
        out.update(type="pseudo", band=r.inputBand() if hasattr(r, "inputBand") else r.band(),
                   min=r.classificationMin(), max=r.classificationMax())
    for k in ("min", "max"):
        v = out.get(k)
        if v is not None and v != v:
            out[k] = None
    return out


def set_raster_style(layer, patch):
    f = layer.brightnessFilter()
    if f and "brightness" in patch:
        f.setBrightness(int(patch["brightness"]))
    if f and "contrast" in patch:
        f.setContrast(int(patch["contrast"]))
    if layer.hueSaturationFilter() and "saturation" in patch:
        layer.hueSaturationFilter().setSaturation(int(patch["saturation"]))
    if "renderer" in patch:
        d, dp = patch["renderer"], layer.dataProvider()
        t = d["type"]
        keep = layer.opacity()
        if t == "rgb":
            b = [int(x) for x in d["rgb"]]
            r = QgsMultiBandColorRenderer(dp, *b)
            layer.setRenderer(r)
            if dp.dataType(1) != Qgis.DataType.Byte:
                layer.setContrastEnhancement(QgsContrastEnhancement.ContrastEnhancementAlgorithm.StretchToMinimumMaximum,
                                             Qgis.RasterRangeLimit.CumulativeCut)
        else:
            band = int(d.get("band") or 1)
            lo, hi = d.get("min"), d.get("max")
            if lo is None or hi is None:
                st = dp.bandStatistics(band, Qgis.RasterBandStatistic.Min | Qgis.RasterBandStatistic.Max, layer.extent(), 250000)
                lo = st.minimumValue if lo is None else lo
                hi = st.maximumValue if hi is None else hi
            lo, hi = float(lo), float(hi)
            if t == "gray":
                r = QgsSingleBandGrayRenderer(dp, band)
                e = QgsContrastEnhancement(dp.dataType(band))
                e.setContrastEnhancementAlgorithm(QgsContrastEnhancement.ContrastEnhancementAlgorithm.StretchToMinimumMaximum)
                e.setMinimumValue(lo)
                e.setMaximumValue(hi)
                r.setContrastEnhancement(e)
            else:
                ramp = QgsStyle.defaultStyle().colorRamp(d.get("ramp") or "Viridis")
                fn = QgsColorRampShader(lo, hi, ramp, Qgis.ShaderInterpolationMethod.Linear, Qgis.ShaderClassificationMethod.Continuous)
                fn.classifyColorRamp()
                sh = QgsRasterShader(lo, hi)
                sh.setRasterShaderFunction(fn)
                r = QgsSingleBandPseudoColorRenderer(dp, band, sh)
                r.setClassificationMin(lo)
                r.setClassificationMax(hi)
            layer.setRenderer(r)
        layer.setOpacity(keep)
    _common(layer, patch)
