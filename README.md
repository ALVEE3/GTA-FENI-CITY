# Feni Sadar — Real-World 1:1 Open-World Browser Game (Babylon.js)

A single-player, third-person open-world exploration game recreating **Feni Sadar Upazila, Feni District, Bangladesh** at a **1:1 metric scale** (`1 Babylon unit = 1 metre`), built with **Babylon.js**, **TypeScript**, **Vite**, and a reproducible Python **GIS preprocessing pipeline**.

> **Current milestone:** Phase 1–3 Foundation & **Feni Town-Centre Vertical Slice** (`v0.1.0-vertical-slice`). Full 12-union + Paurashava high-detail expansion (Geofabrik `.osm.pbf` + Osmium), Survey of Bangladesh / NSDI direct boundary integration, LGED road deduplication, custom landmark GLBs, interiors, and hardware performance benchmarks are planned in subsequent phases.

## Verified Architecture & Coordinate Convention

- **Projected CRS:** `EPSG:32646` (WGS 84 / UTM Zone 46N), metres.
- **Survey of Bangladesh Reference:** `BUTM 2010` (WGS84 datum, central meridian 90°E) documented for future SoB/NSDI layer transforms.
- **Vertical Datum:** `EGM2008` (`EPSG:3855`) from Copernicus DEM GLO-30 (`N23_00_E091_00` & `N22_00_E091_00`).
- **Axis Convention:** `X = E - E0` (`+X` East, `-X` West), `Y = H - H0` (`+Y` Up), `Z = -(N - N0)` (`+Z` South, `-Z` North).
- **Chunk Size:** `512 m × 512 m` terrain (`65 × 65` Float32 binary heightfields) and town-centre vector chunks (`6 × 6` = `3072 m × 3072 m` around verified origin).
- **Rendering:** WebGPU preferred when supported and stable, automatic WebGL 2 fallback (`?renderer=webgl` forces WebGL 2).

## Key Documentation & Outputs

- [docs/TECHNICAL_DESIGN.md](docs/TECHNICAL_DESIGN.md) — Architecture, coordinate system, rendering & collision design
- [docs/DATA_SCHEMA.md](docs/DATA_SCHEMA.md) — Runtime chunk, terrain, boundary & manifest schemas
- [docs/GIS_ACQUISITION_CHECKLIST.md](docs/GIS_ACQUISITION_CHECKLIST.md) — Dataset sources, statuses, and manual SoB/LGED instructions
- [docs/PROVENANCE_REPORT.md](docs/PROVENANCE_REPORT.md) — Recorded sources, SHA-256 receipts, discrepancies & limitations
- [LICENSES_AND_ATTRIBUTION.md](LICENSES_AND_ATTRIBUTION.md) — Required attribution & licensing terms
- `public/world/feni-sadar/gis-preview.png` — GIS pipeline verification preview image
- `public/world/feni-sadar/manifest.json` — Verified origin, spawn, CRS, terrain, and chunk manifest

## Setup & Commands

### 1. Browser App (Babylon.js + TypeScript + Vite)

```powershell
npm install
npm run dev       # Start local Vite dev server
npm test          # Run Vitest unit & data-integrity tests
npm run build     # Type-check (tsc --noEmit) and build production bundle
npm run preview   # Preview production build
```

### 2. Reproducible GIS Preprocessing Pipeline (Separate Python Environment)

Raw downloads (`data/raw/`) and intermediate GeoPackages/rasters (`data/intermediate/`) are gitignored and never bundled into the browser app.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r scripts/gis/requirements.txt
.\.venv\Scripts\python.exe scripts/gis/run_pipeline.py
```

Individual steps can also be run directly:
- `scripts/gis/acquire_data.py` (supports `--force`, `--skip-dem`, `--skip-osm`)
- `scripts/gis/validate_layers.py`
- `scripts/gis/reproject_layers.py`
- `scripts/gis/clip_layers.py`
- `scripts/gis/process_dem.py`
- `scripts/gis/export_chunks.py`
- `scripts/gis/generate_manifest.py`
- `scripts/gis/render_preview.py`
- `scripts/validation/validate_boundaries.py`
- `scripts/validation/validate_roads.py`
- `scripts/validation/validate_scale.py`

## Controls

| Key | Action |
| --- | --- |
| `WASD` / Arrow Keys | Move (camera-relative) |
| `Shift` | Sprint |
| `Space` | Jump |
| Click + Drag / Mouse | Orbit third-person camera (scroll to zoom) |
| `E` | Discover nearby verified landmark / POI |
| `M` | Toggle aligned Feni Sadar Upazila geographic map (double-click to relocate) |
| `Esc` | Pause / close overlays |

## Honest Limitations

- Survey of Bangladesh / NSDI (`nsdi.gov.bd`) and LGED rural road/bridge shapefiles are **not** yet acquired; see [docs/GIS_ACQUISITION_CHECKLIST.md](docs/GIS_ACQUISITION_CHECKLIST.md).
- Most OSM building footprints lack measured heights; fallback heights are clearly tagged `estimated_from_osm_levels` or `estimated_from_class`.
- High-detail vector chunks currently cover the Feni town-centre vertical slice (`±1536 m` around verified spawn), while terrain heightfields, boundaries, and overview roads/rail/water cover the entire Upazila + `1 km` streaming buffer.
- Performance targets (60 FPS @ 1080p) have **not** yet been benchmarked on named reference hardware.
