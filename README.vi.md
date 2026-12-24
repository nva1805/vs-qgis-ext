# QGIS cho VS Code

[English](README.md)

> Extension không chính thức, không do dự án QGIS làm ra hay bảo trợ.

Mở, tạo và chỉnh sửa project QGIS (`.qgz`, `.qgs`) ngay trong VS Code. Extension dùng **chính lõi QGIS cài trên máy** nên bản đồ hiển thị đúng như phần mềm QGIS, và file lưu ra do QGIS ghi.

Chạy với QGIS 3.44 và 4.2 (đã kiểm tra trên Windows). Máy không có QGIS vẫn mở được project ở **chế độ nhẹ** có sẵn (chỉ xem).

## Dùng bản QGIS nào

- Extension tìm theo thứ tự: cài đặt của bạn, biến môi trường, PATH, các thư mục quen thuộc, shortcut, danh sách phần mềm đã cài, phần mềm gắn với file `.qgz`, conda, cuối cùng là quét các ổ cứng trong máy.
- Có nhiều bản thì hỏi một lần rồi nhớ. Đổi lại bằng cách bấm vào số phiên bản ở thanh trạng thái của bản đồ, hoặc lệnh **QGIS: Choose QGIS Version…**.
- Một bản không khởi động được thì thử bản kế tiếp. Nếu máy có vẻ đã cài QGIS mà không dùng được, extension báo lỗi kèm lựa chọn, không tự ý chuyển sang chế độ nhẹ.

## Chế độ nhẹ

Chỉ xem: lớp, chú giải, kéo/phóng, tra cứu, chọn, đo, bảng thuộc tính và lọc. Đọc được GeoPackage, Shapefile, GeoJSON, DXF, GeoTIFF, VRT, PNG/JPEG có file toạ độ và nền XYZ. Lớp có dấu ≈ là hiển thị gần đúng. Ảnh lớn không có pyramid chỉ hiện khi phóng to.

## Dùng nhanh

- Mở: bấm vào file `.qgz` / `.qgs` trong Explorer.
- File dữ liệu: bấm vào `.shp`, `.gpkg`, `.tif`… để xem trên bản đồ tạm. Với định dạng dạng chữ (`.geojson`, `.kml`, `.dxf`…), chuột phải → **Open on QGIS Map**. `Ctrl+S` lưu chỉnh sửa vào chính file đó; muốn giữ bản đồ thì dùng **Lưu thành project QGIS…**.
- Tạo mới: `Ctrl+Shift+P` → **QGIS: Create New Project…**, hoặc chuột phải vào thư mục.
- Thêm dữ liệu: nút **Thêm lớp**, hoặc kéo file từ Explorer vào bản đồ (giữ `Shift` khi thả).

- Giao diện mặc định là tiếng Anh. Đổi sang tiếng Việt: Settings → `vsQgis.language` → `Tiếng Việt`, áp dụng ngay.
- Bảng Lớp: kéo mép để đổi bề rộng; bấm nút thu gọn, bấm đúp vào mép, hoặc kéo thật hẹp để thu hẳn vào trong.

## Chức năng

| Nhóm | Có gì |
|---|---|
| Lớp | Vector, raster, CSV toạ độ, nền XYZ, WMS; nhóm, kéo thả sắp xếp, bộ lọc, chú giải, tạo lớp GeoPackage/Shapefile |
| Bản đồ | Kéo, phóng, tỷ lệ, hệ toạ độ, tra cứu, chọn, đo dài/diện tích |
| Chỉnh sửa | Vẽ, sửa đỉnh, dời, cắt, gộp, xoá, bắt điểm, hoàn tác/làm lại |
| Thuộc tính | Bảng, sắp xếp, lọc, sửa ô, thêm/xoá trường, tính trường bằng biểu thức QGIS |
| Hiển thị | Một ký hiệu, phân loại, phân cấp, nhãn, raster, nạp/lưu `.qml` |
| Xuất | Lớp ra GPKG/SHP/GeoJSON/CSV/Excel/DXF/KML; ảnh kèm file toạ độ; bản in PDF |
| Xử lý | Buffer, clip, intersection, dissolve, reproject, spatial join… (18 công cụ) |

Phần nâng cao (thiết kế bản in chi tiết, 3D, ký hiệu nhiều lớp, plugin): bấm nút QGIS ở cuối thanh công cụ để mở tiếp bằng phần mềm QGIS.

## Cần biết khi lưu

- `Ctrl+S` lưu **cả project lẫn chỉnh sửa đối tượng** vào file dữ liệu gốc. Nếu bật `files.autoSave`, việc này diễn ra tự động và không hoàn tác được sau khi lưu.
- Đóng VS Code khi còn chỉnh sửa chưa lưu: lần mở sau được khôi phục (trên 20.000 thay đổi, hoặc có xoá trường, thì VS Code hỏi lưu).
- Nếu file project bị phần mềm khác thay đổi trong lúc đang mở, extension hỏi trước khi ghi đè.

## Phím tắt trên bản đồ

`Esc` huỷ / về công cụ kéo · `Enter` hoặc chuột phải: kết thúc hình · `Backspace` lùi một điểm · `Delete` xoá đỉnh/đối tượng · giữ `Space` hoặc chuột giữa để kéo · `+` `-` phóng · `Ctrl+Z` / `Ctrl+Y`

## Kiến trúc

```
Webview (media/)  ──postMessage──  Extension (src/)  ──stdio──  QGIS chạy ngầm (engine/)
canvas + bảng ảo                   điều phối, lưu, sao lưu        đọc dữ liệu, vẽ, sửa, ghi file
```

- Một tiến trình QGIS dùng chung cho mọi tab, tự tắt 60 giây sau khi đóng hết.
- Webview chỉ nhận ảnh khung nhìn (vẽ dư 12% mỗi phía để kéo không bị trống); không nạp hình học vào VS Code.
- Yêu cầu vẽ mới huỷ yêu cầu cũ. Bảng thuộc tính chỉ tải trang đang nhìn thấy.

Cài đặt: `vsQgis.engine` (auto, qgis, light), `vsQgis.language`, `vsQgis.qgisPath`, `vsQgis.renderThreads`, `vsQgis.renderCacheMB`.

## Phát triển

`F5` để chạy thử · `npm test` chạy mọi test với QGIS thật (đặt `QGIS_PATH` để chọn bản) · `npm run test:light` không cần QGIS · `npm run package` tạo file `.vsix` · thêm ngôn ngữ: tạo `l10n/<mã>.json` và thêm mã vào `vsQgis.language` trong `package.json`.

## Giấy phép

[MIT](LICENSE). Các thư viện đi kèm giữ giấy phép riêng, xem [vendor/LICENSES.txt](vendor/LICENSES.txt).
