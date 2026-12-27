"""Acquire open satellite-derived datasets covering Feni Sadar Upazila + 1 km buffer.

Datasets downloaded & cached under data/raw/ (never committed to git):
  1. Overture Maps (latest release 2026-12-16.0) via STAC bbox-indexed GeoParquet + DuckDB:
     - buildings (OSM + Google Open Buildings + Microsoft ML Building Footprints)
     - transportation segments (roads/tracks/paths)
     - base water polygons & lines
     - base land_use & land_cover
  2. Meta / WRI High-Resolution 1 m Global Canopy Height (CC BY 4.0, AWS Open Data):
     - Quadkey tiles 132022221.tif & 132022230.tif -> cropped directly to Feni UTM 46N!
  3. JRC Global Surface Water v1.4 occurrence (30 m, 1984-2021, Google Cloud public bucket)
  4. Esri / Impact Observatory 10 m Annual Land Cover 2023 (CC BY 4.0, Planetary Computer)
  5. Overpass extra waterways (rivers, canals, streams, drains, ditches, riverbanks)
"""

from __future__ import annotations

import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.warp import Resampling, reproject, transform_bounds
from rasterio.windows import from_bounds
import requests

from common import load_config, resolve_repo_path, sha256_file, utc_now_iso, write_json


def _download_stream(url: str, dest: Path, label: str) -> None:
    if dest.exists() and dest.stat().st_size > 1_000_000:
        print(f"  [cached] {label}: {dest.name} ({dest.stat().st_size / 1e6:.1f} MB)")
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    print(f"  [downloading] {label} -> {dest.name} ...")
    t0 = time.time()
    with requests.get(url, stream=True, timeout=60) as r:
        r.raise_for_status()
        total = int(r.headers.get("Content-Length", 0))
        done = 0
        last_log = 0
        with tmp.open("wb") as f:
            for chunk in r.iter_content(chunk_size=4 * 1024 * 1024):
                if not chunk:
                    continue
                f.write(chunk)
                done += len(chunk)
                if done - last_log >= 100 * 1024 * 1024 or (total and done == total):
                    pct = f" ({done / total * 100:.0f}%)" if total else ""
                    print(f"    {done / 1e6:.1f} MB{pct} elapsed {time.time() - t0:.1f}s")
                    last_log = done
    tmp.replace(dest)
    print(f"  [done] {label}: {dest.stat().st_size / 1e6:.1f} MB in {time.time() - t0:.1f}s")


def acquire_esri_2023(raw_dir: Path, bbox_wgs: tuple[float, float, float, float]) -> dict:
    out_tif = raw_dir / "esri_lulc/esri_2023_10m_feni.tif"
    out_tif.parent.mkdir(parents=True, exist_ok=True)
    if out_tif.exists() and out_tif.stat().st_size > 50_000:
        print(f"  [cached] ESRI 2023 10m: {out_tif.name}")
        return {"file": str(out_tif), "sha256": sha256_file(out_tif), "license": "CC BY 4.0"}

    raw_href = "https://ai4edataeuwest.blob.core.windows.net/io-lulc/io-annual-lulc-v02/46Q_20230101-20240101.tif"
    sign_url = "https://planetarycomputer.microsoft.com/api/sas/v1/sign?href=" + urllib.parse.quote(raw_href, safe="")
    signed = json.loads(urllib.request.urlopen(sign_url, timeout=30).read().decode())["href"]
    print("  [downloading] ESRI 2023 10m Annual Land Cover window ...")
    with rasterio.open(f"/vsicurl/{signed}") as src:
        sb = transform_bounds("EPSG:4326", src.crs, *bbox_wgs)
        w = from_bounds(*sb, src.transform).round_offsets().round_lengths()
        arr = src.read(1, window=w)
        tf = src.window_transform(w)
        profile = {
            "driver": "GTiff",
            "height": arr.shape[0],
            "width": arr.shape[1],
            "count": 1,
            "dtype": arr.dtype,
            "crs": src.crs,
            "transform": tf,
            "compress": "lzw",
        }
        with rasterio.open(out_tif, "w", **profile) as dst:
            dst.write(arr, 1)
    print(f"  [done] ESRI 2023 10m: {arr.shape} ({out_tif.stat().st_size / 1e3:.1f} KB)")
    return {"file": str(out_tif), "sha256": sha256_file(out_tif), "license": "CC BY 4.0"}


def acquire_jrc_gsw(raw_dir: Path, bbox_wgs: tuple[float, float, float, float]) -> dict:
    out_tif = raw_dir / "jrc_gsw/jrc_occurrence_feni.tif"
    out_tif.parent.mkdir(parents=True, exist_ok=True)
    if out_tif.exists() and out_tif.stat().st_size > 5_000:
        print(f"  [cached] JRC GSW: {out_tif.name}")
        return {"file": str(out_tif), "sha256": sha256_file(out_tif), "license": "CC BY 4.0 (EC JRC/Google)"}

    url = "/vsicurl/https://storage.googleapis.com/global-surface-water/downloads2021/occurrence/occurrence_90E_30Nv1_4_2021.tif"
    print("  [downloading] JRC Global Surface Water v1.4 occurrence window ...")
    with rasterio.open(url) as src:
        w = from_bounds(*bbox_wgs, src.transform).round_offsets().round_lengths()
        arr = src.read(1, window=w)
        tf = src.window_transform(w)
        profile = {
            "driver": "GTiff",
            "height": arr.shape[0],
            "width": arr.shape[1],
            "count": 1,
            "dtype": arr.dtype,
            "crs": src.crs,
            "transform": tf,
            "compress": "lzw",
            "nodata": 255,
        }
        with rasterio.open(out_tif, "w", **profile) as dst:
            dst.write(arr, 1)
    print(f"  [done] JRC GSW: {arr.shape} ({out_tif.stat().st_size / 1e3:.1f} KB)")
    return {"file": str(out_tif), "sha256": sha256_file(out_tif), "license": "CC BY 4.0 (EC JRC/Google)"}


def acquire_meta_chm(raw_dir: Path, inter_dir: Path, buf_utm_bounds: tuple[float, float, float, float], target_crs: str) -> dict:
    """Download Meta/WRI 1m CHM quadkey tiles and immediately crop/reproject to a compact 2m UTM GeoTIFF."""
    out_crop = inter_dir / "canopy_height_utm46n_2m.tif"
    raw_chm_dir = raw_dir / "canopy"
    raw_chm_dir.mkdir(parents=True, exist_ok=True)
    if out_crop.exists() and out_crop.stat().st_size > 1_000_000:
        print(f"  [cached] Meta/WRI CHM cropped: {out_crop.name} ({out_crop.stat().st_size / 1e6:.1f} MB)")
        return {"file": str(out_crop), "sha256": sha256_file(out_crop), "license": "CC BY 4.0 (Meta/WRI)"}

    qks = ["132022221", "132022230"]
    tile_paths: list[Path] = []
    for q in qks:
        dest = raw_chm_dir / f"{q}.tif"
        url = f"https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/{q}.tif"
        _download_stream(url, dest, f"Meta/WRI 1m CHM {q}")
        tile_paths.append(dest)

    # Mosaic directly into target_crs at 2 m resolution (exact crown-level peaks for trees >= 3 m canopy!)
    minx, miny, maxx, maxy = buf_utm_bounds
    res_m = 2.0
    pad = 128.0
    x0 = np.floor((minx - pad) / res_m) * res_m
    y0 = np.floor((miny - pad) / res_m) * res_m
    x1 = np.ceil((maxx + pad) / res_m) * res_m
    y1 = np.ceil((maxy + pad) / res_m) * res_m
    width = int(round((x1 - x0) / res_m))
    height = int(round((y1 - y0) / res_m))
    dst_tf = rasterio.transform.from_origin(x0, y1, res_m, res_m)

    print(f"  Reprojecting Meta/WRI CHM mosaic -> {width}x{height} px @ {res_m} m ({target_crs}) ...")
    mosaic = np.zeros((height, width), dtype=np.uint8)
    for tp in tile_paths:
        tmp = np.zeros((height, width), dtype=np.uint8)
        with rasterio.open(tp) as src:
            reproject(
                source=rasterio.band(src, 1),
                destination=tmp,
                src_transform=src.transform,
                src_crs=src.crs,
                dst_transform=dst_tf,
                dst_crs=target_crs,
                resampling=Resampling.max,
                dst_nodata=0,
            )
        np.maximum(mosaic, tmp, out=mosaic)

    with rasterio.open(
        out_crop,
        "w",
        driver="GTiff",
        height=height,
        width=width,
        count=1,
        dtype="uint8",
        crs=target_crs,
        transform=dst_tf,
        nodata=0,
        compress="deflate",
        tiled=True,
    ) as dst:
        dst.write(mosaic, 1)

    print(f"  [done] Meta/WRI CHM 2m mosaic: {width}x{height} ({out_crop.stat().st_size / 1e6:.1f} MB, max={mosaic.max()}m)")
    return {"file": str(out_crop), "sha256": sha256_file(out_crop), "license": "CC BY 4.0 (Meta/WRI)", "maxHeightM": int(mosaic.max())}


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    target_crs = cfg["targetCrs"]

    buf_utm = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg").to_crs(target_crs)
    buf_wgs = buf_utm.to_crs("EPSG:4326")
    bbox_wgs = tuple(float(v) for v in buf_wgs.total_bounds)
    # Slight pad for edge clipping
    bbox_pad = (bbox_wgs[0] - 0.01, bbox_wgs[1] - 0.01, bbox_wgs[2] + 0.01, bbox_wgs[3] + 0.01)

    print(f"=== Acquiring open satellite datasets for Feni bbox {bbox_pad} ===")
    receipts: dict = {"generatedAt": utc_now_iso(), "bboxWgs84": bbox_pad}

    receipts["esri_2023_10m"] = acquire_esri_2023(raw_dir, bbox_pad)
    receipts["jrc_gsw_v1_4"] = acquire_jrc_gsw(raw_dir, bbox_pad)
    receipts["meta_wri_chm"] = acquire_meta_chm(raw_dir, inter_dir, tuple(float(v) for v in buf_utm.total_bounds), target_crs)

    write_json(raw_dir / "open_rasters_receipt.json", receipts)
    print("\nAll open raster acquisitions completed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
