# GIS Source Provenance and Quality-Control Report — Feni Sadar Upazila

**Generated:** `2026-12-24T22:09:38+00:00`  
**Target Projected CRS:** `EPSG:32646` (WGS 84 / UTM Zone 46N, metres)  
**Survey of Bangladesh Reference:** `BUTM 2010` (`+proj=tmerc +lat_0=0 +lon_0=90 +k=0.9996 +x_0=500000 +y_0=0 +datum=WGS84 +units=m +no_defs`)  
**Vertical Datum:** `EGM2008` (`EPSG:3855`, Copernicus DEM GLO-30 orthometric)

## 1. Acquired Datasets & SHA-256 Receipts

| Dataset | Provider | License | Coverage / Res | Size | SHA-256 | Confidence |
| --- | --- | --- | --- | --- | --- | --- |
| HDX COD-AB Bangladesh ADM0–ADM3 (`bgd_admin_boundaries.geojson.zip`, updated `2026-12-18`) | OCHA FISS / BBS | CC BY-IGO | National (filtered to `BGD.002.007.003` Feni Sadar) | 25,108,816 B | `3eb857e41ea4646020d018bb0d4d81d9200541acc672407230cdfa45f326c050` | High |
| geoBoundaries BGD ADM3 (`geoBoundaries-BGD-ADM3.geojson`, 2020 snapshot) | BBS / OCHA ROAP | CC BY 3.0 IGO | National ADM3 | 124,736,352 B | `6938a8a7100ffd19934f34f785c2508b1729c1484f2df61563ed166155006ef2` | High |
| geoBoundaries BGD ADM4 (`geoBoundaries-BGD-ADM4.geojson`, 2020 snapshot) | BBS / OCHA ROAP | CC BY 3.0 IGO | National ADM4 (13 subdivisions inside Feni Sadar) | 341,271,401 B | `985707373c4ffe631989483617f27af47437b798f50f31a0256e5aaafadb68b6` | Medium-High |
| OSM Nominatim Boundary (`osm_nominatim_feni_sadar.json`) | OSM contributors | ODbL 1.0 | Cross-check only | 12,315 B | `77ce06fc567c1aaea97b4f077627a74041a74a5852466d39ebeba79dc7fd2534` | Medium |
| Copernicus DEM GLO-30 (`N23_00_E091_00`) | ESA / DLR / Airbus (AWS) | Copernicus DEM Licence | 1°×1°, ~30 m (1 arc-sec) | 52,566,600 B | `e13f40856eb08755407ec9aad93d2fd6a1748a3ff8b4c3fc8b2d61a45ec26b65` | High |
| Copernicus DEM GLO-30 (`N22_00_E091_00`) | ESA / DLR / Airbus (AWS) | Copernicus DEM Licence | 1°×1°, ~30 m (1 arc-sec) | 33,057,131 B | `d638aa36b2bf8153fc55efdb91070257dcba6c1da8d0ebcef8680e343bb0cf1d` | High |
| OSM Upazila Network (Overpass API `out meta geom`) | OSM contributors | ODbL 1.0 | `[91.2932, 22.8956, 91.5256, 23.0821]` (9,747 raw) | 10,444,881 B | `685ef47fbf02ea846bfc4c124368a9c590f91cce38459e57dd0fcd34ba58f2cb` | Medium-High |
| OSM Town-Centre Detail (Overpass API `out meta geom`) | OSM contributors | ODbL 1.0 | `[91.3756, 22.9956, 91.4196, 23.0356]` (15,826 raw) | 9,521,384 B | `4a94cbe8636acd121c7f10b65ef875fd436468bbf37071f6969e37ef9c5a9689` | Medium-High |

Full machine-readable metadata is stored in `public/world/feni-sadar/provenance/provenance.json` and `qc_report.json`.

## 2. Administrative Verification & Cross-Source Discrepancies

- **Official HDX COD-AB ADM3 Record:** `Feni Sadar` (`adm3_pcode`: `BGD.002.007.003`, `adm3_srcid`: `BD20300029`, `adm2_name`: `Feni`, `adm1_name`: `Chattogram`), projected area **`214.300 km²`** (source attribute `area_sqkm`: `214.332`).
- **ADM4 Subdivisions inside HDX boundary (geoBoundaries 2020):** **13 total** (1 Paurashava + 12 Unions, sum area `214.617 km²`):
  - `Baligaon`, `Dhalia`, `Dharmapur`, `Farhadnagar`, `Fazilpur`, `Feni Paurashava`, `Kalidah`, `Kazirbag`, `Lemua`, `Matabi`, `Panchgachhiya`, `Sanua`, `Sarishadi`.
- **Spelling Discrepancies vs Planning List:**
  - Planning list `Chhanua` ↔ geoBoundaries/BBS `Sanua`
  - Planning list `Kalidaha` ↔ geoBoundaries/BBS `Kalidah`
  - Planning list `Motabi` ↔ geoBoundaries/BBS `Matabi`
  - Planning list `Panchgachhia` ↔ geoBoundaries/BBS `Panchgachhiya`
  - Planning list `Sharshadi` ↔ geoBoundaries/BBS `Sarishadi`
- **Geometric Discrepancy Measurements (in `EPSG:32646`):**
  - HDX COD-AB (`214.300 km²`) vs geoBoundaries ADM3 (`214.617 km²`): Intersection `205.142 km²`, **IoU `0.91674`**, symmetric diff `18.632 km²`.
  - HDX COD-AB (`214.300 km²`) vs OSM Nominatim (`226.352 km²`): Intersection `201.360 km²`, **IoU `0.84148`**, symmetric diff **`37.933 km²`**.
  - HDX COD-AB vs geoBoundaries ADM4 dissolved (`214.617 km²`): **IoU `0.91674`**, symmetric diff `18.632 km²`.

## 3. Elevation, Verified Origin & Spawn

- **Mosaicked DEM:** `dem_utm46n.tif` (`785 × 680 px`, `30.0 m` bilinear reprojection in `EPSG:32646`).
- **Inside Official Upazila (`EGM2008 DSM`):** min `1.25 m`, p5 `4.31 m`, **median `6.87 m`**, mean `7.55 m`, p95 `12.52 m`, max `26.27 m`. Confirms genuine lowland delta/coastal floodplain character (no artificial mountains).
- **Important DSM Limitation:** Copernicus GLO-30 is a Digital Surface Model; local maxima (`26.27 m`) can reflect canopy or multi-storey roof returns rather than bare ground.
- **Verified Local Origin & Spawn (`manifest.json`):**
  - `E0 = 335884.964 m`, `N0 = 2546081.274 m`, `H0 = 9.7 m EGM2008`
  - WGS84: `23.0150374°N, 91.3985574°E`
  - Snapped `116.24 m` from Trunk Road anchor to verified OSM road centerline **`Hazi Fazal Master Lane`** (`osm:way/584749545`, `residential_street`, inside official HDX Upazila = `true`).
- **CRS Sanity Check (Anchor `23.0156°N, 91.3976°E`):**
  - `EPSG:32646`: `E = 335787.513`, `N = 2546144.643`
  - `BUTM 2010`: `E = 643221.647`, `N = 2545929.733`

## 4. Processed Runtime Dataset Counts

- **Full Upazila + 1 km Buffer Terrain:** `1,257` chunks (`512 m × 512 m`, `65 × 65` Float32 `.f32`).
- **Clipped Transport & Hydro Vectors:** `4,681` roads (`3,610` in Upazila, `1,071` buffer-only; **`1,500.99 km`**, `0` missing IDs, `0` invalid geometries, `96.58%` single connected component), `32` rails, `728` water polygons, `88` waterways, `427` landuse polygons, `154` named POIs, `8` places.
- **Town-Centre Vertical Slice (`36` chunks, `6 × 6 × 512 m`):**
  - Roads: `804` chunk-clipped segments | Rails: `34` | Water polys: `88` | Waterways: `11` | Landuse: `71` | POIs: `117`
  - Buildings: **`10,897` footprints**
    - Verified OSM `height` tag: **`3`**
    - Estimated from OSM `building:levels`: **`169`**
    - Estimated from class fallback: **`10,725`**
  - OSM `natural=tree` points inside vertical slice: `0` (all 18 tagged tree points lie outside the ±1536 m slice; vegetation inside mapped park/wood/orchard polygons uses deterministic seeded instancing).
  - OSM `barrier` / `highway=street_lamp` features: `0` in retrieved Overpass extract.

## 5. Missing / Pending Datasets

1. **Survey of Bangladesh / NSDI (`https://nsdi.gov.bd/`, `https://data.sob.gov.bd/`):** Pending free portal registration / formal request. Not downloaded or approximated.
2. **LGED Rural Roads, Bridges, Culverts & Markets (`https://www.lged.gov.bd/`):** Pending acquisition for OSM vs LGED deduplication and authoritative rural road class/surface attribution.
3. **Geofabrik `bangladesh-latest.osm.pbf` (`356 MB`):** Deferred to full-Upazila expansion (Phase 4) with Osmium extraction.
