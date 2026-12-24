# Runtime Data Schema — `public/world/feni-sadar/`

All runtime assets use **local Babylon.js world metres** (`X = E - E0`, `Y = H - H0`, `Z = -(N - N0)`) derived offline from `EPSG:32646` (WGS 84 / UTM Zone 46N) and `EGM2008` orthometric elevation.

## 1. `manifest.json`
- `schemaVersion`: Semver string (`"1.0.0"`).
- `worldVersion`: Content version saved alongside IndexedDB save files to detect incompatibilities.
- `coordinateSystem`: `{ projectedCrs, sobReferenceCrsName, verticalDatum, units, axisConvention, origin: { E0, N0, H0, lat, lon } }`.
- `spawn`: `{ anchorLabel, anchorWgs84, snapDistanceMeters, snappedRoadSource, snappedRoadSourceId, snappedRoadClass, snappedRoadName, insideOfficialUpazila, elevationMetersEgm2008, method }`.
- `terrain`: `{ indexUrl, chunkSizeMeters, gridSize, stats }`.
- `chunks`: `{ indexUrl, chunkSizeMeters, verticalSliceHalfExtentMeters, verticalSliceTotals }`.
- `boundaries`: URLs for `upazila.json`, `unions.json`, `buffer.json`, `osm_crosscheck.json`.
- `overviewUrl`, `provenanceUrl`, `qcReportUrl`, `previewImageUrl`, `attributionRequired`.

## 2. Boundaries (`boundaries/*.json`)
```json
{
  "label": "Feni Sadar Upazila (HDX COD-AB)",
  "crs": "local_babylon_m",
  "features": [
    {
      "source": "hdx_cod_ab",
      "sourceId": "BG...",
      "name": "Feni Sadar",
      "areaKm2": 197.0,
      "polygons": [{ "outer": [[x, z], ...], "holes": [[[x, z], ...]] }]
    }
  ]
}
```
Outer rings are oriented CCW in `(E, N)` (projected) before axis inversion; holes are oriented oppositely.

## 3. Terrain Heightfields (`terrain/terrain-index.json` & `terrain/chunks/<cx>_<cz>.f32`)
- Binary format: raw IEEE 754 `Float32` little-endian array of length `gridSize * gridSize` (`65 * 65 = 4,225` floats = `16,900` bytes).
- Row-major order: `row = 0..64` runs from chunk `minZ` (North) to `maxZ` (South); `col = 0..64` runs from chunk `minX` (West) to `maxX` (East).
- Vertex value: `Y = elevation_egm2008_m - origin.H0`.

## 4. Vector Chunks (`chunks/<cx>_<cz>.json`)
Each chunk covers `[cx * 512, (cx + 1) * 512]` in X and `[cz * 512, (cz + 1) * 512]` in Z:
- `roads[]`: `{ source, id, c (normalized roadClass), hw (raw OSM highway), n (name|null), w (widthM), ws (widthSource: verified_osm_tag | estimated_from_lanes | estimated_from_class), sf (surface|null), br (bridge bool), tn (tunnel bool), ly (layer int), u (inUpazila bool), p ([[x, z], ...]) }`.
- `rails[]`: `{ id, t (railType), br (bridge bool), p }`.
- `buildings[]`: `{ source, id, bc (buildingClass), n, h (heightM), lv (levels), hs (heightSource: verified_osm_height | estimated_from_osm_levels | estimated_from_class), cf (confidence: high | medium | low), rs (roofShape|null), baseY, u (inUpazila bool), polys: [{ outer, holes }] }`.
- `water[]`: `{ id, wt (waterType), n, y (sampled surface Y), polys: [{ outer, holes }] }`.
- `waterways[]`: `{ id, wt (waterwayType), w (widthM), p }`.
- `landuse[]`: `{ id, k (landuseClass), n, polys: [{ outer, holes }] }`.
- `trees[]`: `[x, z]` (verified OSM `natural=tree` or sampled `natural=tree_row`).
- `barriers[]`: `{ id, t (wall|fence|hedge), p }`.
- `lamps[]`: `[x, z]` (OSM `highway=street_lamp`).
- `pois[]`: `{ id, cat, n, cf, x, y, z }`.

## 5. Overview (`overview.json`)
Lightweight vector layer covering the full Upazila + 1 km buffer for the aligned in-game map:
- `majorRoads[]`, `rails[]`, `water[]`, `pois[]`, `places[]`, all flagged with `inUpazila` (`u`) so buffer context is visually distinguished from Feni Sadar Upazila.

## 6. Confidence & Provenance Tags
| Value | Meaning |
| --- | --- |
| `verified_osm_height` / `verified_osm_tag` | Directly read from OSM tag on source feature |
| `estimated_from_osm_levels` / `estimated_from_lanes` | Derived deterministically from tagged level/lane count |
| `estimated_from_class` | Fallback estimate based solely on feature class — never presented as surveyed truth |
