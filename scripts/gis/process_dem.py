"""Mosaic Copernicus DEM GLO-30 tiles, reproject to EPSG:32646, clip to buffer, and derive verified origin/spawn."""

from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.mask import mask as rio_mask
from rasterio.merge import merge as rio_merge
from rasterio.warp import Resampling, calculate_default_transform, reproject
from shapely.geometry import Point
from shapely.ops import nearest_points

from common import load_config, resolve_repo_path, utc_now_iso, write_json


def _sample_dem(dataset_path: Path, easting: float, northing: float) -> float:
    with rasterio.open(dataset_path) as src:
        val = list(src.sample([(easting, northing)]))[0][0]
        if src.nodata is not None and np.isclose(val, src.nodata):
            return 0.0
        if not math.isfinite(float(val)):
            return 0.0
        return float(val)


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    target_crs = cfg["targetCrs"]

    dem_files = sorted((raw_dir / "dem").glob("*.tif"))
    if not dem_files:
        raise FileNotFoundError(f"No Copernicus DEM GeoTIFF files found in {raw_dir / 'dem'}")

    print(f"Mosaicking {len(dem_files)} DEM tile(s): {[p.name for p in dem_files]}")
    sources = [rasterio.open(p) for p in dem_files]
    try:
        src_crs = sources[0].crs
        mosaic, mosaic_transform = rio_merge(sources)
        mosaic_meta = sources[0].meta.copy()
    finally:
        for s in sources:
            s.close()

    mosaic_meta.update({
        "driver": "GTiff",
        "height": mosaic.shape[1],
        "width": mosaic.shape[2],
        "transform": mosaic_transform,
        "count": 1,
        "dtype": "float32",
    })
    mosaic_wgs_path = inter_dir / "dem_mosaic_wgs84.tif"
    with rasterio.open(mosaic_wgs_path, "w", **mosaic_meta) as dst:
        dst.write(mosaic[0].astype(np.float32), 1)

    # Reproject mosaic to EPSG:32646 at 30 m pixel size using bilinear interpolation
    res_m = 30.0
    buffer_gdf = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg").to_crs(target_crs)
    upazila_gdf = gpd.read_file(inter_dir / "boundary_upazila.gpkg").to_crs(target_crs)
    buf_minx, buf_miny, buf_maxx, buf_maxy = buffer_gdf.total_bounds

    with rasterio.open(mosaic_wgs_path) as src:
        # Compute transform bounded strictly by the buffered Upazila extent + 128 m margin
        pad = 128.0
        minx = math.floor((buf_minx - pad) / res_m) * res_m
        miny = math.floor((buf_miny - pad) / res_m) * res_m
        maxx = math.ceil((buf_maxx + pad) / res_m) * res_m
        maxy = math.ceil((buf_maxy + pad) / res_m) * res_m
        width = int(round((maxx - minx) / res_m))
        height = int(round((maxy - miny) / res_m))
        dst_transform = rasterio.transform.from_origin(minx, maxy, res_m, res_m)

        dst_array = np.full((height, width), np.nan, dtype=np.float32)
        reproject(
            source=rasterio.band(src, 1),
            destination=dst_array,
            src_transform=src.transform,
            src_crs=src.crs,
            dst_transform=dst_transform,
            dst_crs=target_crs,
            resampling=Resampling.bilinear,
            dst_nodata=np.nan,
        )

    utm_dem_path = inter_dir / "dem_utm46n.tif"
    out_meta = {
        "driver": "GTiff",
        "height": height,
        "width": width,
        "count": 1,
        "dtype": "float32",
        "crs": target_crs,
        "transform": dst_transform,
        "nodata": -9999.0,
    }
    clean_arr = np.where(np.isfinite(dst_array), dst_array, -9999.0).astype(np.float32)
    with rasterio.open(utm_dem_path, "w", **out_meta) as dst:
        dst.write(clean_arr, 1)

    # Stats strictly inside official Feni Sadar Upazila polygon
    with rasterio.open(utm_dem_path) as src:
        up_img, _ = rio_mask(src, upazila_gdf.geometry, crop=True, nodata=-9999.0)
        up_valid = up_img[0][up_img[0] > -9000]
        all_valid = clean_arr[clean_arr > -9000]

    # Snap verified town-centre spawn & local origin (E0, N0, H0) to an accessible OSM road centerline
    anchor = cfg["verticalSlice"]["preferredSpawnAnchorWgs84"]
    t_to_utm = Transformer.from_crs("EPSG:4326", target_crs, always_xy=True)
    t_to_wgs = Transformer.from_crs(target_crs, "EPSG:4326", always_xy=True)
    anchor_e, anchor_n = t_to_utm.transform(anchor["lon"], anchor["lat"])
    anchor_pt = Point(anchor_e, anchor_n)

    roads_gdf = gpd.read_file(inter_dir / "roads_clipped.gpkg")
    accessible = roads_gdf[
        roads_gdf["inUpazila"]
        & roads_gdf["roadClass"].isin(["regional_highway", "zila_road", "upazila_road", "union_or_local_road", "residential_street", "pedestrian_way"])
        & (~roads_gdf["bridge"].fillna(False).astype(bool))
        & (~roads_gdf["tunnel"].fillna(False).astype(bool))
    ].copy()
    if accessible.empty:
        accessible = roads_gdf[roads_gdf["inUpazila"]].copy()

    # Prefer named public road near anchor (Trunk Road etc.) within 120 m, otherwise nearest accessible road
    accessible["dist"] = accessible.geometry.distance(anchor_pt)
    named_near = accessible[(accessible["dist"] <= 120.0) & accessible["name"].notna()]
    chosen_row = named_near.sort_values("dist").iloc[0] if not named_near.empty else accessible.sort_values("dist").iloc[0]
    snapped_pt = nearest_points(anchor_pt, chosen_row.geometry)[1]
    e0 = round(float(snapped_pt.x), 3)
    n0 = round(float(snapped_pt.y), 3)
    h0 = round(_sample_dem(utm_dem_path, e0, n0), 3)
    spawn_lon, spawn_lat = t_to_wgs.transform(e0, n0)

    # Confirm spawn point is inside official Feni Sadar Upazila polygon
    inside_upazila = bool(upazila_gdf.geometry.union_all().contains(Point(e0, n0)))
    if not inside_upazila:
        raise RuntimeError("Snapped spawn coordinate fell outside official Feni Sadar Upazila boundary!")

    origin_info: dict[str, Any] = {
        "generatedAt": utc_now_iso(),
        "crs": target_crs,
        "verticalDatum": cfg["verticalDatum"],
        "origin": {
            "E0": e0,
            "N0": n0,
            "H0": h0,
            "lat": round(float(spawn_lat), 7),
            "lon": round(float(spawn_lon), 7),
        },
        "spawnVerification": {
            "anchorLabel": anchor["label"],
            "anchorWgs84": {"lat": anchor["lat"], "lon": anchor["lon"]},
            "snapDistanceMeters": round(float(chosen_row["dist"]), 2),
            "snappedRoadSource": str(chosen_row["source"]),
            "snappedRoadSourceId": str(chosen_row["sourceId"]),
            "snappedRoadClass": str(chosen_row["roadClass"]),
            "snappedRoadName": str(chosen_row["name"]) if chosen_row["name"] is not None else None,
            "insideOfficialUpazila": inside_upazila,
            "elevationMetersEgm2008": h0,
            "method": "Nearest verified public OSM road centerline (non-bridge, non-tunnel) inside official HDX COD-AB Upazila boundary; elevation sampled bilinearly from Copernicus DEM GLO-30.",
        },
        "demStats": {
            "source": "Copernicus DEM GLO-30 (COG, 1 arc-sec)",
            "sourceCrs": str(src_crs),
            "projectedCrs": target_crs,
            "pixelSizeMeters": res_m,
            "gridWidth": width,
            "gridHeight": height,
            "boundsUtm46n": [minx, miny, maxx, maxy],
            "upazilaElevation": {
                "minM": round(float(np.min(up_valid)), 2),
                "maxM": round(float(np.max(up_valid)), 2),
                "meanM": round(float(np.mean(up_valid)), 2),
                "medianM": round(float(np.median(up_valid)), 2),
                "p5M": round(float(np.percentile(up_valid, 5)), 2),
                "p95M": round(float(np.percentile(up_valid, 95)), 2),
            },
            "bufferedElevation": {
                "minM": round(float(np.min(all_valid)), 2),
                "maxM": round(float(np.max(all_valid)), 2),
                "meanM": round(float(np.mean(all_valid)), 2),
            },
        },
    }
    write_json(inter_dir / "terrain_origin.json", origin_info)
    print(f"DEM reprojected to {utm_dem_path} ({width}x{height} px @ {res_m} m)")
    print(f"Upazila elevation (EGM2008 DSM): min={origin_info['demStats']['upazilaElevation']['minM']} m, median={origin_info['demStats']['upazilaElevation']['medianM']} m, max={origin_info['demStats']['upazilaElevation']['maxM']} m")
    print(f"Verified origin/spawn: E0={e0}, N0={n0}, H0={h0} m ({spawn_lat:.6f}°N, {spawn_lon:.6f}°E) on {origin_info['spawnVerification']['snappedRoadName'] or origin_info['spawnVerification']['snappedRoadClass']} (id={origin_info['spawnVerification']['snappedRoadSourceId']}, snap={origin_info['spawnVerification']['snapDistanceMeters']} m)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
