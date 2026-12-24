# QGIS for VS Code

[Tiếng Việt](README.vi.md)

> Unofficial extension. It is not made or endorsed by the QGIS project. QGIS is a trademark of its respective owner.

Open, create and edit QGIS projects (`.qgz`, `.qgs`) inside VS Code. The extension runs **the QGIS engine installed on your computer**, so maps look the same as in QGIS and project files are written by QGIS itself.

Works with QGIS 3.44 and 4.2 (tested on Windows). Without QGIS, projects still open in a built-in **light mode** (view only).

## Which QGIS is used

- The extension looks in your setting, environment variables, PATH, the standard folders, shortcuts, installed apps, the `.qgz` file association and conda, and finally scans the local disks.
- With several versions installed it asks once and remembers the choice. Change it by clicking the version in the map status bar, or with **QGIS: Choose QGIS Version…**.
- If one version fails to start, the next one is tried. If QGIS seems installed but cannot be used, you get an error with choices, never a silent switch to light mode.

## Light mode

View only: layers, legend, pan/zoom, identify, select, measure, attribute table and filters. It reads GeoPackage, Shapefile, GeoJSON, DXF, GeoTIFF, VRT, PNG/JPEG with a world file, and XYZ basemaps. Layers marked ≈ are drawn approximately. Large images without pyramids only appear when zoomed in.

## Quick start

- Open: click a `.qgz` / `.qgs` file in the Explorer.
- Data files: click a `.shp`, `.gpkg`, `.tif`… to view it on a temporary map. For text formats (`.geojson`, `.kml`, `.dxf`…), right-click → **Open on QGIS Map**. `Ctrl+S` saves edits to that file; use **Save as QGIS project…** to keep the map.
- Create: `Ctrl+Shift+P` → **QGIS: Create New Project…**, or right-click a folder.
- Add data: the **Add layer** button, or drag files from the Explorer onto the map (hold `Shift` while dropping).
- Language: Settings → `vsQgis.language` (English, Tiếng Việt). Applies immediately.
- Layers panel: drag its edge to resize; use the collapse button, double-click the edge, or drag it very narrow to hide it.

## Features

| Area | What you get |
|---|---|
| Layers | Vector, raster, CSV, XYZ, WMS; groups, drag to reorder, filters, legend, new GeoPackage/Shapefile layers |
| Map | Pan, zoom, scale, CRS, identify, select, measure |
| Editing | Draw, vertices, move, split, merge, delete, snapping, undo/redo |
| Attributes | Table, sort, filter, edit, add/delete fields, field calculator with QGIS expressions |
| Styling | Single, categorized, graduated, labels, raster, load/save `.qml` |
| Export | GPKG, SHP, GeoJSON, CSV, Excel, DXF, KML; images with world file; PDF layouts |
| Processing | Buffer, clip, intersection, dissolve, reproject, spatial join… (18 tools) |

For anything beyond this (layout designer, 3D, complex symbols, plugins), the last toolbar button opens the project in QGIS.

## Saving

- `Ctrl+S` saves **the project and the feature edits** to the source data files. With `files.autoSave` on, this happens automatically and cannot be undone afterwards.
- Unsaved edits are restored after closing VS Code (with more than 20,000 changes, or deleted fields, VS Code asks to save instead).
- If another program changed the project file, you are asked before overwriting it.

## Settings

`vsQgis.engine` (auto, qgis, light), `vsQgis.language`, `vsQgis.qgisPath`, `vsQgis.renderThreads`, `vsQgis.renderCacheMB`.

## Development

`F5` to run · `npm test` runs all tests against the real QGIS (set `QGIS_PATH` to pick a version) · `npm run test:light` needs no QGIS · `npm run package` builds the `.vsix`. To add a language, create `l10n/<code>.json` and add the code to `vsQgis.language` in `package.json`.

## License

[MIT](LICENSE). Bundled libraries keep their own licenses, see [vendor/LICENSES.txt](vendor/LICENSES.txt).
