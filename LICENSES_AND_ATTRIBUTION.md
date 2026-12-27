# Licenses and Attribution

This project combines open geographic datasets, open-source runtime libraries, and project code. All required attributions below must remain intact in redistributed builds and deployments.

## Geographic Datasets

| Dataset | Provider | License | Required Attribution |
| --- | --- | --- | --- |
| Bangladesh Subnational Administrative Boundaries (COD-AB, ADM0–ADM3) | Bangladesh Bureau of Statistics (BBS) / OCHA ROAP via Humanitarian Data Exchange (HDX) | Creative Commons Attribution for Intergovernmental Organisations (CC BY-IGO) | Bangladesh Bureau of Statistics (BBS) / OCHA Regional Office for Asia and the Pacific, via HDX COD-AB (https://data.humdata.org/dataset/cod-ab-bgd). |
| geoBoundaries Bangladesh ADM3 & ADM4 (gbOpen, 2020 snapshot) | geoBoundaries / BBS / OCHA ROAP | Creative Commons Attribution 3.0 Intergovernmental Organisations (CC BY 3.0 IGO) | geoBoundaries (https://www.geoboundaries.org/), source: Bangladesh Bureau of Statistics (BBS), OCHA ROAP. |
| Copernicus DEM GLO-30 (Tiles `N23_00_E091_00`, `N22_00_E091_00`) | European Space Agency (ESA) / DLR / Airbus via Registry of Open Data on AWS | Copernicus DEM Licence (free, open, commercial and non-commercial use with attribution) | Copernicus Digital Elevation Model (DEM), produced using Copernicus data and information funded by the European Union—WorldDEM™ © DLR e.V. and © Airbus Defence and Space GmbH. Accessed from Registry of Open Data on AWS (https://registry.opendata.aws/copernicus-dem/). |
| OpenStreetMap Vector Data (full Upazila roads, railways, waterways, water bodies, buildings, landuse, trees, POIs, Nominatim boundary cross-check) | OpenStreetMap contributors (via Overpass API & Nominatim) | Open Database License (ODbL 1.0) | © OpenStreetMap contributors (https://www.openstreetmap.org/copyright). Note: ODbL share-alike obligations apply if redistributing adapted OSM databases. |
| Bangladesh Roads, Education Facilities & Health Facilities (LGED via HDX) | Local Government Engineering Department (LGED), hosted by OCHA ROAP on HDX | Legacy HumanitarianResponse.info terms (`https://data.humdata.org/about/license/legacy_hrinfo`) | Local Government Engineering Department (LGED), Bangladesh, via HDX. Note: health facilities shapefile is distributed in `BangladeshTM WGS1984` (BUTM 2010) and reprojected to `EPSG:32646`; verify redistribution permissions directly with LGED prior to commercial release. |
| ESA WorldCover 10 m 2021 v200 (`N21E090`) | European Space Agency (ESA) / VITO / Brockmann Consult / CS | Creative Commons Attribution 4.0 International (CC BY 4.0) | © ESA WorldCover project 2021 / Contains modified Copernicus Sentinel data (2021) processed by ESA WorldCover consortium (https://esa-worldcover.org/). Used for 10 m land cover biome tinting, forest/tree cover placement, and filling missing water bodies/river channels. |
| Overture Maps `2026-12-16.0` (Buildings, Transportation, Water, Land Use) | Overture Maps Foundation (incorporating © OpenStreetMap, Google Open Buildings v3, Microsoft ML Building Footprints) | CDLA-Permissive-2.0 / ODbL 1.0 / CC BY 4.0 (per source) | Overture Maps Foundation (https://overturemaps.org/), © OpenStreetMap contributors (ODbL 1.0), Google Open Buildings (CC BY 4.0), Microsoft ML Building Footprints (ODbL 1.0). |
| Meta / WRI High-Resolution 1 m Global Canopy Height (`132022221`, `132022230`) | Meta & World Resources Institute (WRI) via AWS Open Data | Creative Commons Attribution 4.0 International (CC BY 4.0) | Tolan et al. (2024), Meta & World Resources Institute High-Resolution Canopy Height Maps (https://registry.opendata.aws/dataforgood-fb-forests/). Used to place individual canopy-height-scaled trees. |
| Esri / Impact Observatory 10 m Annual Land Cover 2023 (`46Q-2023`) | Esri / Impact Observatory / Microsoft Planetary Computer | Creative Commons Attribution 4.0 International (CC BY 4.0) | Impact Observatory, Microsoft, and Esri Sentinel-2 10m Land Use/Land Cover Time Series (https://planetarycomputer.microsoft.com/dataset/io-lulc-annual-v02). |
| EC JRC Global Surface Water v1.4 (1984–2021 Occurrence) | European Commission Joint Research Centre (EC JRC) / Google | Creative Commons Attribution 4.0 International (CC BY 4.0) | Pekel et al. (2016), EC JRC/Google Global Surface Water (https://global-surface-water.appspot.com/). |

## Pending / Not Yet Bundled Sources

- **Survey of Bangladesh / NSDI (`nsdi.gov.bd`, `data.sob.gov.bd`):** Pending manual registration/acquisition. Review SoB provider-specific licensing and attribution requirements before redistributing derived layers.

## Runtime & Build Software

- **Babylon.js (`@babylonjs/core`, `@babylonjs/loaders`):** Apache-2.0 License.
- **Havok Physics (`@babylonjs/havok`):** MIT / Havok Physics Free Distribution Terms (installed as optional dependency; not required for baseline vertical-slice capsule collision).
- **earcut:** ISC License.
- **proj4:** MIT License.
- **TypeScript / Vite / Vitest:** Apache-2.0 / MIT Licenses.
- **Repository Code:** See [LICENSE](LICENSE).

## Procedural & Estimated Content

- Terrain albedo grain, asphalt grain, building window facade textures, character placeholder rig, tree primitives, and Web Audio footsteps/ambient wind are procedurally generated in code (zero external copyrighted textures or audio files).
- Ordinary building heights lacking OSM `height` tags are deterministic estimates marked in runtime metadata (`heightSource`: `estimated_from_osm_levels` or `estimated_from_class`).
