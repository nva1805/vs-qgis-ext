"""Dịch chuỗi: khoá là tiếng Anh, bản dịch nằm ở l10n/<mã>.json (dùng chung với phần JavaScript)."""
import json
import os

_catalog = {}
lang = "en"


def set_language(code):
    global _catalog, lang
    _catalog, lang = {}, "en"
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "l10n", f"{code}.json")
    if code != "en" and str(code).isalpha() and os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            _catalog = json.load(f)
        lang = code


def tr(text, *args):
    out = _catalog.get(text, text)
    for i, a in enumerate(args):
        out = out.replace("{%d}" % i, str(a))
    return out


def number(v, digits):
    s = f"{v:,.{digits}f}"
    return s.translate(str.maketrans(",.", ".,")) if lang == "vi" else s
