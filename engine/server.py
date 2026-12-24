"""Tiến trình QGIS chạy ngầm: nhận lệnh qua stdin, trả kết quả qua stdout.

Khung dữ liệu hai chiều: <u32 độ dài JSON><u32 độ dài nhị phân><JSON><nhị phân>.
Một tiến trình phục vụ mọi project đang mở; mỗi project là một Session.
"""
import os
import sys

# Giành riêng stdin/stdout gốc cho giao thức TRƯỚC khi nạp QGIS: GDAL/Qt có thể in
# thẳng ra fd 1 và QgsCredentialsConsole có thể đọc fd 0, cả hai đều làm hỏng luồng.
_IN = os.dup(0)
_OUT = os.dup(1)
_null = os.open(os.devnull, os.O_RDONLY)
os.dup2(_null, 0)
os.dup2(2, 1)
if sys.platform == "win32":
    import msvcrt

    msvcrt.setmode(_IN, os.O_BINARY)
    msvcrt.setmode(_OUT, os.O_BINARY)
sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
sys.stderr.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)

import json
import struct
import threading
import traceback

# Giới hạn bộ nhớ đệm của GDAL (mặc định là 5% RAM máy).
os.environ.setdefault("GDAL_CACHEMAX", "96")
os.environ.setdefault("GDAL_VRT_ENABLE_PYTHON", "NO")
# WAL làm các lớp khác trong cùng GeoPackage lỗi "unable to open database file" và để lại
# file -wal/-shm cạnh dữ liệu.
os.environ.setdefault("OGR_SQLITE_JOURNAL", "DELETE")

from qgis.core import (
    Qgis,
    QgsApplication,
    QgsCredentialsNone,
    QgsNetworkAccessManager,
)
from qgis.PyQt.QtCore import QCoreApplication, QObject, QSettings, pyqtSignal

import l10n
from l10n import tr
from session import DEFER, Session, UserError, crs_search

# Mặc định PyQt gọi abort() khi có ngoại lệ trong slot: một lỗi nhỏ sẽ làm sập mọi project đang mở.
sys.excepthook = lambda *e: traceback.print_exception(*e)

HEAD = struct.Struct("<II")


class Server(QObject):
    incoming = pyqtSignal(object)

    def __init__(self, app, config):
        super().__init__()
        self.app = app
        self.config = config
        self.sessions = {}
        self._out = os.fdopen(_OUT, "wb", buffering=0)
        self._in = os.fdopen(_IN, "rb", buffering=1 << 16)
        self.incoming.connect(self.handle)

    # ---- vào/ra ----
    def send(self, msg, binary=b""):
        head = json.dumps(msg, ensure_ascii=False, allow_nan=False, default=str).encode("utf-8")
        data = memoryview(HEAD.pack(len(head), len(binary)) + head + bytes(binary))
        try:
            while data:
                data = data[self._out.write(data):]
        except OSError:
            os._exit(0)  # VS Code đã đóng

    def start_reader(self):
        threading.Thread(target=self._read_loop, daemon=True).start()

    def _read_loop(self):
        try:
            while True:
                head = self._in.read(HEAD.size)
                if len(head) < HEAD.size:
                    break
                n, m = HEAD.unpack(head)
                body = self._in.read(n)
                if m:
                    self._in.read(m)
                if len(body) < n:
                    break
                self.incoming.emit(json.loads(body))
        finally:
            # stdin đóng = VS Code đã tắt. Đợi lệnh đang chạy tối đa 5 giây rồi thoát hẳn,
            # không để lại tiến trình mồ côi.
            self.incoming.emit(None)
            threading.Event().wait(5)
            os._exit(0)

    # ---- xử lý lệnh ----
    def handle(self, msg):
        if msg is None:
            os._exit(0)
        rid, doc, op, args = msg.get("id"), msg.get("doc"), msg.get("op"), msg.get("args") or {}

        def reply(result=None):
            self.send({"id": rid, "ok": True, "result": result})

        def fail(err):
            self.send({"id": rid, "ok": False, "error": str(err)})

        try:
            if op == "language":
                return reply(l10n.set_language(args["code"]))
            if op == "ping":
                return reply({"version": Qgis.QGIS_VERSION})
            if op == "session.open":
                old = self.sessions.pop(doc, None)
                if old:
                    old.close()
                s = Session(self, doc)
                self.sessions[doc] = s
                try:
                    return reply(s.open(**args))
                except Exception:
                    self.sessions.pop(doc, None)
                    s.close()
                    raise
            if op == "session.create":
                s = Session(self, doc)
                try:
                    return reply(s.create(**args))
                finally:
                    s.close()
            if op == "crs.search":
                return reply(crs_search(**args))
            if op == "session.close":
                s = self.sessions.pop(doc, None)
                if s:
                    s.close()
                return reply()
            s = self.sessions.get(doc)
            if not s:
                raise UserError(tr("The project is not open"))
            fn = getattr(s, "op_" + op, None)
            if not fn:
                raise UserError(tr("Unsupported command: ") + str(op))
            s.reply, s.fail = reply, fail
            result = fn(**args)
            if result is not DEFER:
                reply(result)
        except UserError as e:
            fail(e)
        except Exception as e:  # noqa: BLE001 - lỗi một lệnh không được làm chết tiến trình
            traceback.print_exc()
            fail(f"{type(e).__name__}: {e}")


def main():
    config = json.loads(os.environ.get("VSQGIS_CONFIG") or "{}")
    l10n.set_language(config.get("lang") or "en")
    # Dùng đúng profile QGIS của người dùng để có hệ toạ độ tự định nghĩa và proxy.
    profile = config.get("profile")
    if profile:
        os.environ["QGIS_CUSTOM_CONFIG_PATH"] = profile
    app = QgsApplication([], False)
    QCoreApplication.setOrganizationName("QGIS")
    QCoreApplication.setApplicationName("QGIS4" if Qgis.QGIS_VERSION_INT >= 39900 else "QGIS3")
    QSettings.setDefaultFormat(QSettings.Format.IniFormat)
    if profile:
        QSettings.setPath(
            QSettings.Format.IniFormat,
            QSettings.Scope.UserScope,
            os.path.join(profile, "profiles", "default"),
        )
    app.initQgis()
    app.setQuitOnLastWindowClosed(False)
    app.setMaxThreads(int(config.get("threads") or min(4, max(2, (os.cpu_count() or 4) // 2))))
    creds = QgsCredentialsNone()  # không bao giờ hỏi mật khẩu trên console
    creds.setInstance(creds) if hasattr(creds, "setInstance") else None
    QgsNetworkAccessManager.instance().setupDefaultProxyAndCache()

    server = Server(app, config)

    def on_log(text, tag, level):
        if level in (Qgis.MessageLevel.Warning, Qgis.MessageLevel.Critical):
            print(f"[{tag}] {text}")

    QgsApplication.messageLog().messageReceived[str, str, Qgis.MessageLevel].connect(on_log)
    server.send({"ev": "ready", "version": Qgis.QGIS_VERSION})
    server.start_reader()
    app.exec()


main()
