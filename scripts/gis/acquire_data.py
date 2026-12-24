"""Acquire authoritative open GIS datasets for Feni Sadar Upazila.

Downloads into gitignored data/raw/:
  1. HDX COD-AB Bangladesh Administrative Boundaries (ADM0-ADM3 GeoJSON ZIP)
  2. geoBoundaries Bangladesh ADM3 & ADM4 GeoJSON (BBS / OCHA ROAP, CC BY 3.0 IGO)
  3. OpenStreetMap boundary (Nominatim) for cross-check discrepancy logging
  4. Copernicus DEM GLO-30 COG GeoTIFF tiles (N23_00_E091_00 and N22_00_E091_00)
  5. OpenStreetMap vector data via Overpass API:
     - Full Upazila + 1 km buffer: major/all roads, railways, waterways, water bodies, admin/places
     - Town-centre vertical slice bbox: buildings, building parts, landuse, leisure, natural, trees,
       amenities, POIs, parking, barriers, street lamps

Survey of Bangladesh / NSDI (nsdi.gov.bd) and LGED vector shapefiles require portal registration
or manual export and are intentionally NOT fabricated; see docs/GIS_ACQUISITION_CHECKLIST.md.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import zipfile
from pathlib import Path
from typing import Any

import requests

from common import load_config, resolve_repo_path, sha256_file, utc_now_iso, write_json

USER_AGENT = "FeniSadarGISPipeline/1.0 (+https://github.com/ALVEE3/GTA-FENI-CITY)"


def download_file(url: str, dest: Path, timeout: int = 180, force: bool = False) -> dict[str, Any]:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0 and not force:
        print(f"  [cache] {dest.name} ({dest.stat().st_size:,} bytes)")
        return {
            "url": url,
            "path": str(dest),
            "bytes": dest.stat().st_size,
            "sha256": sha256_file(dest),
            "cached": True,
        }

    print(f"  [download] {url} -> {dest.name}")
    tmp = dest.with_suffix(dest.suffix + ".part")
    with requests.get(url, headers={"User-Agent": USER_AGENT}, stream=True, timeout=timeout) as r:
        r.raise_for_status()
        with tmp.open("wb") as f:
            for chunk in r.iter_content(chunk_size=1024 * 1024):
                if chunk:
                    f.write(chunk)
    tmp.replace(dest)
    size = dest.stat().st_size
    print(f"  [saved] {dest.name} ({size:,} bytes)")
    return {
        "url": url,
        "path": str(dest),
        "bytes": size,
        "sha256": sha256_file(dest),
        "cached": False,
        "downloadedAt": utc_now_iso(),
    }


def query_overpass(endpoints: list[str], query: str, label: str, timeout: int = 120) -> tuple[dict[str, Any], str]:
    last_err: Exception | None = None
    for attempt in range(1, 3):
        for ep in endpoints:
            try:
                print(f"  [Overpass] {label} (attempt {attempt}) via {ep}")
                r = requests.post(
                    ep,
                    data={"data": query},
                    headers={"User-Agent": USER_AGENT},
                    timeout=timeout,
                )
                if r.status_code != 200:
                    print(f"    HTTP {r.status_code}, trying next mirror...")
                    time.sleep(2)
                    continue
                payload = r.json()
                elements = payload.get("elements", [])
                print(f"    received {len(elements):,} elements")
                time.sleep(1.5)
                return payload, ep
            except Exception as exc:  # noqa: BLE001
                last_err = exc
                print(f"    error: {exc}")
                time.sleep(2)
    raise RuntimeError(f"All Overpass endpoints failed for {label}: {last_err}")


def fetch_hdx_cod_ab(cfg: dict[str, Any], raw_dir: Path, force: bool) -> dict[str, Any]:
    print("\n[1/5] Fetching HDX COD-AB Bangladesh metadata & GeoJSON...")
    api_url = cfg["sources"]["hdxCodAbApi"]
    r = requests.get(api_url, headers={"User-Agent": USER_AGENT}, timeout=30)
    r.raise_for_status()
    pkg = r.json()["result"]
    write_json(raw_dir / "hdx_cod_ab_metadata.json", pkg)

    geojson_res = next(
        (res for res in pkg.get("resources", []) if str(res.get("format", "")).upper() == "GEOJSON"),
        None,
    )
    if not geojson_res:
        raise RuntimeError("No GeoJSON resource found in HDX COD-AB Bangladesh package")

    zip_dest = raw_dir / "bgd_admin_boundaries.geojson.zip"
    info = download_file(geojson_res["url"], zip_dest, timeout=240, force=force)

    extract_dir = raw_dir / "hdx_cod_ab"
    extract_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_dest, "r") as zf:
        zf.extractall(extract_dir)
    extracted = sorted(p.name for p in extract_dir.iterdir() if p.is_file())
    print(f"  [extracted] {extracted}")

    return {
        "dataset": "HDX COD-AB Bangladesh Subnational Administrative Boundaries",
        "provider": pkg.get("organization", {}).get("title") or "OCHA / BBS (via HDX)",
        "sourceUrl": "https://data.humdata.org/dataset/cod-ab-bgd",
        "downloadUrl": geojson_res["url"],
        "lastModified": pkg.get("last_modified"),
        "license": pkg.get("license_title"),
        "attribution": "Bangladesh Bureau of Statistics (BBS) / OCHA Regional Office for Asia and the Pacific, via HDX COD-AB.",
        "files": extracted,
        "download": info,
        "downloadedAt": info.get("downloadedAt") or utc_now_iso(),
        "confidence": "high",
        "limitations": "ADM3 Upazila official COD boundary. Does not include ADM4 Unions as COD-AB; complemented by geoBoundaries ADM4.",
    }


def fetch_geoboundaries(cfg: dict[str, Any], raw_dir: Path, force: bool) -> list[dict[str, Any]]:
    print("\n[2/5] Fetching geoBoundaries BGD ADM3 & ADM4...")
    records: list[dict[str, Any]] = []
    for level, api_key in [("ADM3", "geoBoundariesAdm3Api"), ("ADM4", "geoBoundariesAdm4Api")]:
        api_url = cfg["sources"][api_key]
        r = requests.get(api_url, headers={"User-Agent": USER_AGENT}, timeout=30)
        r.raise_for_status()
        meta = r.json()
        write_json(raw_dir / f"geoboundaries_{level.lower()}_meta.json", meta)
        dl_url = meta["gjDownloadURL"]
        dest = raw_dir / f"geoBoundaries-BGD-{level}.geojson"
        info = download_file(dl_url, dest, timeout=240, force=force)
        records.append({
            "dataset": f"geoBoundaries Bangladesh {level} (gbOpen)",
            "provider": meta.get("boundarySource"),
            "sourceUrl": meta.get("canonicalPage") or api_url,
            "downloadUrl": dl_url,
            "boundaryYearRepresented": meta.get("boundaryYearRepresented"),
            "license": meta.get("boundaryLicense"),
            "attribution": meta.get("boundarySource"),
            "crs": "EPSG:4326 (WGS 84)",
            "download": info,
            "downloadedAt": info.get("downloadedAt") or utc_now_iso(),
            "confidence": "medium-high" if level == "ADM4" else "high",
            "limitations": (
                "ADM4 union boundaries from BBS/OCHA 2020 snapshot; check municipal/union spelling and "
                "boundary alignment against Survey of Bangladesh / NSDI when acquired."
                if level == "ADM4"
                else "Cross-check against HDX COD-AB ADM3 and Survey of Bangladesh."
            ),
        })
    return records


def fetch_nominatim_cross_check(cfg: dict[str, Any], raw_dir: Path, force: bool) -> dict[str, Any]:
    print("\n[3/5] Fetching Nominatim/OSM Feni Sadar boundary for cross-check...")
    dest = raw_dir / "osm_nominatim_feni_sadar.json"
    info = download_file(cfg["sources"]["nominatimSearchUrl"], dest, timeout=60, force=force)
    return {
        "dataset": "OpenStreetMap Feni Sadar Boundary (via Nominatim)",
        "provider": "OpenStreetMap contributors / Nominatim",
        "sourceUrl": cfg["sources"]["nominatimSearchUrl"],
        "license": "ODbL 1.0",
        "attribution": "© OpenStreetMap contributors",
        "crs": "EPSG:4326 (WGS 84)",
        "download": info,
        "downloadedAt": info.get("downloadedAt") or utc_now_iso(),
        "confidence": "medium",
        "limitations": "Community-maintained reference only; used to measure discrepancy against authoritative BBS/HDX COD-AB polygon.",
    }


def fetch_copernicus_dem(cfg: dict[str, Any], raw_dir: Path, force: bool) -> list[dict[str, Any]]:
    print("\n[4/5] Fetching Copernicus DEM GLO-30 COG GeoTIFF tiles...")
    base = cfg["sources"]["copernicusDemBaseUrl"].rstrip("/")
    dem_dir = raw_dir / "dem"
    records: list[dict[str, Any]] = []
    for tile_name in cfg["sources"]["copernicusDemTiles"]:
        url = f"{base}/{tile_name}/{tile_name}.tif"
        dest = dem_dir / f"{tile_name}.tif"
        info = download_file(url, dest, timeout=300, force=force)
        records.append({
            "dataset": f"Copernicus DEM GLO-30 ({tile_name})",
            "provider": "European Space Agency / DLR / Airbus (Registry of Open Data on AWS)",
            "sourceUrl": "https://registry.opendata.aws/copernicus-dem/",
            "downloadUrl": url,
            "license": "Copernicus DEM Licence (free, open, commercial & non-commercial with attribution)",
            "attribution": "Copernicus Digital Elevation Model (DEM), produced using Copernicus data and information funded by the European Union—WorldDEM™ © DLR e.V. and © Airbus Defence and Space GmbH.",
            "crs": "EPSG:4326 horizontal / EGM2008 (EPSG:3855) vertical",
            "resolution": "1 arc-second (~30 m nominal)",
            "download": info,
            "downloadedAt": info.get("downloadedAt") or utc_now_iso(),
            "confidence": "high",
            "limitations": "GLO-30 is a Digital Surface Model (DSM), not a bare-earth DTM; tree canopies and dense multi-storey urban blocks can raise measured elevation locally by several metres.",
        })
    return records


def compute_feni_bbox_from_hdx(raw_dir: Path) -> tuple[float, float, float, float]:
    """Read HDX ADM3 GeoJSON and return buffered WGS84 bbox (west, south, east, north) around Feni Sadar."""
    import geopandas as gpd

    extract_dir = raw_dir / "hdx_cod_ab"
    candidates = sorted(extract_dir.glob("*admin3*.geojson")) + sorted(extract_dir.glob("*adm3*.geojson"))
    if not candidates:
        candidates = sorted(extract_dir.glob("*.geojson"))
    if not candidates:
        raise FileNotFoundError(f"No ADM3 GeoJSON found in {extract_dir}")

    gdf = gpd.read_file(candidates[0])
    # Identify ADM3 column containing Feni Sadar
    adm3_col = next((c for c in gdf.columns if c.lower() in ("adm3_name", "adm3_en", "shape_name")), None)
    adm2_col = next((c for c in gdf.columns if c.lower() in ("adm2_name", "adm2_en")), None)
    if adm3_col is None:
        raise RuntimeError(f"Cannot locate ADM3 name column in {list(gdf.columns)}")
    mask = gdf[adm3_col].astype(str).str.lower().str.contains("feni sadar", na=False)
    if adm2_col:
        mask = mask & gdf[adm2_col].astype(str).str.lower().str.contains("feni", na=False)
    sub = gdf[mask]
    if sub.empty:
        raise RuntimeError("Feni Sadar Upazila not found in HDX ADM3 file")
    minx, miny, maxx, maxy = sub.total_bounds
    # ~1.3 km geographic pad (~0.012 deg) so the 1000 m metric buffer is fully covered
    pad = 0.012
    return (minx - pad, miny - pad, maxx + pad, maxy + pad)


def fetch_osm_overpass(cfg: dict[str, Any], raw_dir: Path, force: bool) -> list[dict[str, Any]]:
    print("\n[5/5] Fetching OpenStreetMap layers via Overpass API...")
    osm_dir = raw_dir / "osm"
    osm_dir.mkdir(parents=True, exist_ok=True)
    endpoints = cfg["sources"]["overpassEndpoints"]

    west, south, east, north = compute_feni_bbox_from_hdx(raw_dir)
    upazila_bbox_str = f"{south:.5f},{west:.5f},{north:.5f},{east:.5f}"

    # 1. Upazila-wide roads, railways, waterways, water bodies, POIs
    upazila_out = osm_dir / "osm_upazila_network.json"
    used_ep_1 = "cache"
    if not upazila_out.exists() or force:
        query_upazila = f"""
[out:json][timeout:120];
(
  way["highway"]({upazila_bbox_str});
  way["railway"~"^(rail|narrow_gauge|light_rail|station|platform)$"]({upazila_bbox_str});
  way["natural"="water"]({upazila_bbox_str});
  relation["natural"="water"]({upazila_bbox_str});
  way["water"]({upazila_bbox_str});
  way["landuse"~"^(reservoir|pond|basin|farmland|residential|commercial|industrial|forest|orchard|grass|meadow|wetland)$"]({upazila_bbox_str});
  way["waterway"~"^(river|canal|stream|drain|ditch|riverbank)$"]({upazila_bbox_str});
  relation["waterway"="riverbank"]({upazila_bbox_str});
  node["place"~"^(city|town|village|hamlet|suburb|neighbourhood|quarter)$"]({upazila_bbox_str});
);
out meta geom;
"""
        data, used_ep_1 = query_overpass(endpoints, query_upazila, f"Upazila network ({upazila_bbox_str})")
        write_json(upazila_out, data, indent=None)
    else:
        print(f"  [cache] {upazila_out.name} ({upazila_out.stat().st_size:,} bytes)")

    # 2. High-detail town-centre vertical slice (±2.2 km around anchor to safely cover ±1536 m slice)
    anchor = cfg["verticalSlice"]["preferredSpawnAnchorWgs84"]
    dlat = 0.020
    dlon = 0.022
    core_bbox_str = f"{anchor['lat']-dlat:.5f},{anchor['lon']-dlon:.5f},{anchor['lat']+dlat:.5f},{anchor['lon']+dlon:.5f}"

    core_out = osm_dir / "osm_town_centre_detail.json"
    used_ep_2 = "cache"
    if not core_out.exists() or force:
        query_core = f"""
[out:json][timeout:120];
(
  way["building"]({core_bbox_str});
  relation["building"]({core_bbox_str});
  way["building:part"]({core_bbox_str});
  way["leisure"~"^(park|pitch|stadium|garden|playground|recreation_ground|track)$"]({core_bbox_str});
  way["natural"~"^(wood|scrub|grassland|wetland|tree_row|sand)$"]({core_bbox_str});
  node["natural"="tree"]({core_bbox_str});
  node["amenity"]({core_bbox_str});
  way["amenity"]({core_bbox_str});
  node["tourism"]({core_bbox_str});
  way["tourism"]({core_bbox_str});
  node["historic"]({core_bbox_str});
  way["historic"]({core_bbox_str});
  node["shop"]({core_bbox_str});
  node["office"]({core_bbox_str});
  node["public_transport"]({core_bbox_str});
  node["railway"="station"]({core_bbox_str});
  way["barrier"~"^(wall|fence|hedge)$"]({core_bbox_str});
  node["highway"="street_lamp"]({core_bbox_str});
  node["highway"="crossing"]({core_bbox_str});
);
out meta geom;
"""
        data, used_ep_2 = query_overpass(endpoints, query_core, f"Town-centre detail ({core_bbox_str})")
        write_json(core_out, data, indent=None)
    else:
        print(f"  [cache] {core_out.name} ({core_out.stat().st_size:,} bytes)")

    return [
        {
            "dataset": "OpenStreetMap Upazila Transport, Water, Landuse & Places (Overpass API)",
            "provider": "OpenStreetMap contributors",
            "sourceUrl": used_ep_1 if used_ep_1 != "cache" else endpoints[0],
            "license": "ODbL 1.0",
            "attribution": "© OpenStreetMap contributors (https://www.openstreetmap.org/copyright)",
            "bboxWgs84": [west, south, east, north],
            "crs": "EPSG:4326 (WGS 84)",
            "file": str(upazila_out),
            "bytes": upazila_out.stat().st_size,
            "sha256": sha256_file(upazila_out),
            "downloadedAt": utc_now_iso(),
            "confidence": "medium-high",
            "limitations": "Community-mapped completeness varies between town centre and rural unions; not yet cross-verified with LGED shapefile. Production full-Upazila build should ingest Geofabrik bangladesh-latest.osm.pbf via Osmium.",
        },
        {
            "dataset": "OpenStreetMap Feni Town-Centre Buildings, Amenities, Trees & POIs (Overpass API)",
            "provider": "OpenStreetMap contributors",
            "sourceUrl": used_ep_2 if used_ep_2 != "cache" else endpoints[0],
            "license": "ODbL 1.0",
            "attribution": "© OpenStreetMap contributors (https://www.openstreetmap.org/copyright)",
            "bboxWgs84": [anchor["lon"] - dlon, anchor["lat"] - dlat, anchor["lon"] + dlon, anchor["lat"] + dlat],
            "crs": "EPSG:4326 (WGS 84)",
            "file": str(core_out),
            "bytes": core_out.stat().st_size,
            "sha256": sha256_file(core_out),
            "downloadedAt": utc_now_iso(),
            "confidence": "medium-high",
            "limitations": "Covers the Feni town-centre vertical slice; most footprints lack surveyed roof heights and require marked estimation.",
        },
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description="Acquire open GIS datasets for Feni Sadar Upazila.")
    parser.add_argument("--force", action="store_true", help="Re-download files even if cached locally.")
    parser.add_argument("--skip-dem", action="store_true", help="Skip Copernicus DEM downloads.")
    parser.add_argument("--skip-osm", action="store_true", help="Skip Overpass API downloads.")
    args = parser.parse_args()

    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    raw_dir.mkdir(parents=True, exist_ok=True)

    records: list[dict[str, Any]] = []
    records.append(fetch_hdx_cod_ab(cfg, raw_dir, args.force))
    records.extend(fetch_geoboundaries(cfg, raw_dir, args.force))
    records.append(fetch_nominatim_cross_check(cfg, raw_dir, args.force))
    if not args.skip_dem:
        records.extend(fetch_copernicus_dem(cfg, raw_dir, args.force))
    if not args.skip_osm:
        records.extend(fetch_osm_overpass(cfg, raw_dir, args.force))

    receipt = {
        "generatedAt": utc_now_iso(),
        "projectId": cfg["projectId"],
        "acquiredDatasets": records,
        "missingManualDatasets": [
            {
                "dataset": "Survey of Bangladesh / NSDI Official Administrative Boundaries & Topographic Layers",
                "portalUrl": "https://nsdi.gov.bd/",
                "reason": "Requires free portal registration / formal data request via data.sob.gov.bd.",
                "status": "pending_manual_acquisition",
            },
            {
                "dataset": "LGED Rural Road, Bridge, Culvert & Market GIS Shapefiles",
                "portalUrl": "https://www.lged.gov.bd/ / https://data.humdata.org/",
                "reason": "Not yet fetched/verified for Feni Sadar; required for OSM vs LGED deduplication and rural road classification.",
                "status": "pending_manual_acquisition",
            },
            {
                "dataset": "Geofabrik Bangladesh Full OSM Extract (bangladesh-latest.osm.pbf)",
                "portalUrl": cfg["sources"]["geofabrikBangladeshUrl"],
                "reason": "Deferred for Phase 1 town-centre vertical slice (356 MB PBF); Overpass API used for vertical slice and Upazila network.",
                "status": "deferred_to_full_upazila_phase",
            },
        ],
    }
    write_json(raw_dir / "acquisition_receipt.json", receipt)
    print(f"\nAcquisition receipt written to {raw_dir / 'acquisition_receipt.json'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
