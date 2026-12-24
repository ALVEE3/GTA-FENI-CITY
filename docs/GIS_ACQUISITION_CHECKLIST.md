# GIS Data Acquisition Checklist — Feni Sadar Upazila

| # | Dataset | Provider | Official Source | Status | Format / CRS | License | Next Action |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Official ADM3 Upazila Boundary (Feni Sadar) | BBS / OCHA ROAP via HDX COD-AB | https://data.humdata.org/dataset/cod-ab-bgd | **Automated via `acquire_data.py`** | GeoJSON ZIP, EPSG:4326 | CC BY-IGO | Cross-check against Survey of Bangladesh when acquired |
| 2 | ADM3 & ADM4 Union / Paurashava Boundaries | BBS / OCHA ROAP via geoBoundaries | https://www.geoboundaries.org/ | **Automated via `acquire_data.py`** | GeoJSON, EPSG:4326 (2020 snapshot) | CC BY 3.0 IGO | Confirm union/paurashava spellings & boundaries vs SoB/BBS census |
| 3 | OSM Upazila Boundary Cross-Check | OpenStreetMap / Nominatim | https://nominatim.openstreetmap.org/ | **Automated via `acquire_data.py`** | JSON GeoJSON, EPSG:4326 | ODbL 1.0 | Used strictly for discrepancy measurement (IoU vs HDX) |
| 4 | Copernicus DEM GLO-30 (`N23_00_E091_00`, `N22_00_E091_00`) | ESA / DLR / Airbus (AWS Open Data) | https://registry.opendata.aws/copernicus-dem/ | **Automated via `acquire_data.py`** | Cloud Optimized GeoTIFF, EPSG:4326 / EGM2008 | Copernicus DEM Licence | Remember GLO-30 is DSM (includes canopy/roof bias); upgrade to bare-earth DTM if legally obtained |
| 5 | OSM Roads, Rail, Water, Landuse, Places (Upazila) | OpenStreetMap via Overpass API | https://overpass-api.de/ | **Automated via `acquire_data.py`** | JSON (`out meta geom`), EPSG:4326 | ODbL 1.0 | For Phase 4 full Upazila, switch to Geofabrik PBF + Osmium |
| 6 | OSM Town-Centre Buildings, Trees, POIs, Amenities | OpenStreetMap via Overpass API | https://overpass-api.de/ | **Automated via `acquire_data.py`** | JSON (`out meta geom`), EPSG:4326 | ODbL 1.0 | Audit roof heights locally; most footprints lack measured height |
| 7 | Survey of Bangladesh / NSDI Topographic & Official Boundaries | Survey of Bangladesh (SoB) | https://nsdi.gov.bd/ & https://data.sob.gov.bd/ | **Pending manual acquisition** | SHP/GPKG/WMS/WFS (typically BUTM 2010) | Provider-specific SoB terms | Register free account on NSDI portal (or formal request to `data.sob.gov.bd`), place exported file in `data/raw/sob/` with CRS `.prj` metadata |
| 8 | LGED Rural Roads, Bridges, Culverts, Markets, Schools | LGED Bangladesh (also mirrored on HDX) | https://www.lged.gov.bd/ & https://data.humdata.org/ | **Pending manual acquisition** | SHP/GDB (check CRS) | Verify portal terms | Download Feni district/upazila shapefile and place in `data/raw/lged/`, then enable OSM vs LGED deduplication in `reproject_layers.py` |
| 9 | Full Bangladesh OSM Extract | Geofabrik | https://download.geofabrik.de/asia/bangladesh-latest.osm.pbf | **Deferred (Phase 4)** | `.osm.pbf` (~356 MB) | ODbL 1.0 | Download & clip with `osmium extract` for complete 12-union + Paurashava coverage |
| 10 | Licensed Reference Photography / Landmark Survey | Field capture / CC-licensed Wikimedia | Project-collected or verified CC BY/SA | **Pending** | JPEG/PNG + EXIF GPS | Record per photo | Capture non-restricted street/facade photos for custom GLB landmarks |

> [!WARNING]
> Do **not** scrape or redistribute restricted satellite imagery, Google Maps tiles, or proprietary building models. Only open or explicitly licensed sources belong in `data/raw/` and `public/world/feni-sadar/`.
