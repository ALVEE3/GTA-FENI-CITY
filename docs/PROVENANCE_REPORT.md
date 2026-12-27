# GIS Source Provenance and Quality-Control Report — Feni Sadar Upazila

**World Version:** `0.3.0-open-satellite-full`  
**Generated:** `2026-12-27`  
**Target Projected CRS:** `EPSG:32646` (WGS 84 / UTM Zone 46N, metres)  
**Survey of Bangladesh Reference:** `BUTM 2010` (`+proj=tmerc +lat_0=0 +lon_0=90 +k=0.9996 +x_0=500000 +y_0=0 +datum=WGS84 +units=m +no_defs`)  
**Vertical Datum:** `EGM2008` (`EPSG:3855`, Copernicus DEM GLO-30 orthometric)

## 1. Acquired Datasets & SHA-256 Receipts

| Dataset | Provider | License | Coverage / Res | Size | SHA-256 | Confidence |
| --- | --- | --- | --- | --- | --- | --- |
| HDX COD-AB Bangladesh ADM0–ADM3 (`bgd_admin_boundaries.geojson.zip`) | OCHA FISS / BBS | CC BY-IGO | `BGD.002.007.003` Feni Sadar | 25,108,816 B | `3eb857e41ea4646020d018bb0d4d81d9200541acc672407230cdfa45f326c050` | High |
| geoBoundaries BGD ADM3 (2020 snapshot) | BBS / OCHA ROAP | CC BY 3.0 IGO | National ADM3 | 124,736,352 B | `6938a8a7100ffd19934f34f785c2508b1729c1484f2df61563ed166155006ef2` | High |
| geoBoundaries BGD ADM4 (2020 snapshot) | BBS / OCHA ROAP | CC BY 3.0 IGO | 13 subdivisions inside Feni Sadar | 341,271,401 B | `985707373c4ffe631989483617f27af47437b798f50f31a0256e5aaafadb68b6` | Medium-High |
| OSM Nominatim Boundary | OSM contributors | ODbL 1.0 | Cross-check only | 12,315 B | `77ce06fc567c1aaea97b4f077627a74041a74a5852466d39ebeba79dc7fd2534` | Medium |
| Copernicus DEM GLO-30 (`N23_00_E091_00`) | ESA / DLR / Airbus (AWS) | Copernicus DEM Licence | 1°×1°, ~30 m DSM | 52,566,600 B | `e13f40856eb08755407ec9aad93d2fd6a1748a3ff8b4c3fc8b2d61a45ec26b65` | High |
| Copernicus DEM GLO-30 (`N22_00_E091_00`) | ESA / DLR / Airbus (AWS) | Copernicus DEM Licence | 1°×1°, ~30 m DSM | 33,057,131 B | `d638aa36b2bf8153fc55efdb91070257dcba6c1da8d0ebcef8680e343bb0cf1d` | High |
| OSM Upazila Network + Town Centre + Full 3×3 Grid (`104,953` grid + `114,729` total dedup elements) | OSM contributors (Overpass API) | ODbL 1.0 | Full Upazila + 1 km buffer | 63,700,671 B (`full_grid` merged) | `c13ac1e6add16142...` | Medium-High |
| LGED Roads (`bgd_trs_roads_lged.zip`) | LGED via HDX | Legacy HR.info terms | `EPSG:4326` (national, clipped to Feni) | 104,790,069 B | `3a8c8bc97f5c59be0a6882ac331822c896e2843f7deccd26c251932a3e8cfcff` | Medium (legacy) |
| LGED Education Facilities (`bgd_poi_educationfacilities_lged.zip`) | LGED via HDX | Legacy HR.info terms | `EPSG:4326` | 4,282,754 B | `536e1a3b6c00bb388670e33305db16d55f05d43b4883a6d11b157e3f5bac8a29` | Medium (GPS survey) |
| LGED Health Facilities (`bgd_poi_healthfacilities_lged.zip`) | LGED via HDX | Legacy HR.info terms | **`BangladeshTM WGS1984` (BUTM 2010)** → `EPSG:32646` | 89,574 B | `2c54d62579344e85d567fdf12480a1f3e4eb0cbab314b01492ee8feb7dfd4b34` | Medium (legacy) |

## 2. Administrative Verification & Discrepancies

- **Official HDX COD-AB ADM3:** `Feni Sadar` (`BGD.002.007.003`, `area_sqkm` `214.332`, projected `214.300 km²`).
- **geoBoundaries ADM4:** **13 subdivisions** (1 Paurashava + 12 Unions, sum `214.617 km²`): `Baligaon`, `Dhalia`, `Dharmapur`, `Farhadnagar`, `Fazilpur`, `Feni Paurashava`, `Kalidah`, `Kazirbag`, `Lemua`, `Matabi`, `Panchgachhiya`, `Sanua`, `Sarishadi`.
- **Spelling Discrepancies vs Planning List:** `Chhanua ↔ Sanua`, `Kalidaha ↔ Kalidah`, `Motabi ↔ Matabi`, `Panchgachhia ↔ Panchgachhiya`, `Sharshadi ↔ Sarishadi`.
- **Boundary IoU (`EPSG:32646`):**
  - HDX COD-AB vs geoBoundaries ADM3: IoU `0.91674` (sym. diff `18.632 km²`)
  - HDX COD-AB vs OSM Nominatim: IoU `0.84148` (sym. diff `37.933 km²`)
  - HDX COD-AB vs geoBoundaries ADM4 dissolved: IoU `0.91674` (sym. diff `18.632 km²`)

## 3. Multi-Source Open Dataset Deduplication & Full-Upazila Runtime Totals (`v0.3.0-open-satellite-full`)

- **Roads (`6,850` unique segments, `2,402.97 km`, `0` missing IDs, `0` invalid geometries, `94.74%` largest connected component):**
  - OSM retained: `4,681` segments (`1,500.99 km`)
  - LGED unique rural roads added: `+2,166` (`900.34 km`, `59` duplicates skipped, `223` dangling endpoints snapped within `28 m`)
  - Overture Maps `2026-12-16.0` (TomTom/OSM): `+3` unique segments (`0.64 km`, `8,134` duplicates skipped)
- **Buildings (`146,479` merged / `146,468` chunk-exported):**
  - OpenStreetMap: `78,969` (with `12` mosque footprints auto-promoted from verified mosque POIs)
  - Google Open Buildings v3 (via Overture, CC BY 4.0): **`+44,690`**
  - Microsoft ML Building Footprints (via Overture, ODbL 1.0): **`+22,809`** (`78,824` duplicates skipped, `1` OSM height upgraded)
  - Height sources: `4` verified, `267` from floors/levels, `146,197` estimated from class/area
- **Individual Real Trees (`237,050` exported):**
  - OpenStreetMap mapped trees: `381`
  - **Meta / WRI 1 m Global Canopy Height** (`2 m` UTM mosaic, CC BY 4.0): **`+236,669`** local-maxima crowns masked clear of buildings, roads & water (height `min 3.0 m`, `median 11.0 m`, `p95 17.0 m`, `max 32.0 m`)
- **Water Bodies (`1,260` merged polygons = `1,049.8 ha`, `1,917` chunk-clipped; `88` unique waterways = `158.0 km`):**
  - OpenStreetMap: `729` (`571.2 ha`)
  - ESA WorldCover 2021 (`80`/`90`): `+295`
  - Esri / Impact Observatory 2023 10 m (`class 1`): `+202`
  - EC JRC Global Surface Water v1.4 (`occurrence >= 50%`): `+34`
- **Land Cover & Land Use:** `446` merged polygons (`439` OSM + `7` Overture) + **`264,855` Esri 2023 10 m updated pixels** fused onto ESA WorldCover 2021 (`terrain/worldcover.png` & `map-basemap.webp`)
- **POIs (`358` total):** `241` OSM + `+109` LGED GPS-surveyed schools + `+8` LGED health facilities
- **Other Layers:** `1,257` terrain chunks (`512 m × 512 m`, `65 × 65` Float32), `1,254` vector chunks (`82.4 MB` total runtime folder), `196` rail segments, `393` power towers, `10` chimneys, `4` rail platform segments, `162` level crossings, `27` bus stops, `10` historic sites.
- **Verified Origin/Spawn:** `E0 = 335884.964`, `N0 = 2546081.274`, `H0 = 9.7 m EGM2008` (`23.0150374°N, 91.3985574°E`), snapped `116.24 m` to `Hazi Fazal Master Lane` (`osm:way/584749545`).

## 4. Pending / Manual Items

- **Survey of Bangladesh / NSDI (`https://nsdi.gov.bd/`, `https://data.sob.gov.bd/`):** Pending free portal registration / formal request.
- **LGED redistribution audit:** Verify current terms directly with LGED prior to commercial redistribution (`legacy_hrinfo`).
- **Geofabrik `bangladesh-latest.osm.pbf`:** Documented as national offline alternative; full Feni Sadar coverage was achieved cleanly via cached 3×3 Overpass grid (`104,953` elements).
