"""Extract individual real-world trees from Meta/WRI 1 m Global Canopy Height (cropped 2 m UTM).

Uses local-maxima crown detection (`scipy.ndimage.maximum_filter`) to locate individual trees
and village homestead canopies >= 3 m tall, excluding merged buildings, roads, and water.
Outputs data/intermediate/trees_canopy_merged.gpkg preserving verified OSM trees first.
"""

from __future__ import annotations

import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
import rasterio
from rasterio.features import rasterize
from scipy.ndimage import gaussian_filter, maximum_filter
from shapely.geometry import Point

from common import load_config, resolve_repo_path, utc_now_iso, write_json


def main() -> int:
    cfg = load_config()
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    target_crs = cfg["targetCrs"]

    chm_path = inter_dir / "canopy_height_utm46n_2m.tif"
    if not chm_path.exists():
        print("canopy_height_utm46n_2m.tif not found; skipping extract_canopy_trees.py.")
        return 0

    upazila_geom = gpd.read_file(inter_dir / "boundary_upazila.gpkg").to_crs(target_crs).geometry.union_all().buffer(0)
    buffer_geom = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg").to_crs(target_crs).geometry.union_all().buffer(0)

    print("Loading 2 m Meta/WRI canopy height raster...")
    with rasterio.open(chm_path) as src:
        chm = src.read(1).astype(np.float32)
        tf = src.transform
        res_m = abs(tf.a)
        h, w = chm.shape

    # Mild Gaussian smoothing merges noisy twin peaks inside one broad rain-tree crown
    chm_smooth = gaussian_filter(chm, sigma=0.85)
    # 7 m crown diameter -> 3.5 px radius -> 7x7 maximum filter (clean individual spacing!)
    win_px = max(3, int(round(7.5 / res_m)) | 1)
    print(f"Detecting canopy peaks (window={win_px} px ~ {win_px * res_m:.1f} m, min_h=3.0 m)...")
    local_max = (chm_smooth == maximum_filter(chm_smooth, size=win_px)) & (chm >= 3.0) & (chm <= 40.0)

    # Mask outside buffer
    buf_mask = rasterize([(buffer_geom, 1)], out_shape=(h, w), transform=tf, fill=0, dtype=np.uint8)
    local_max &= buf_mask == 1

    # Mask out buildings (merged OSM + Overture), roads (merged OSM + LGED + Overture), and water
    bldgs_path = inter_dir / "buildings_merged.gpkg"
    if not bldgs_path.exists():
        bldgs_path = inter_dir / "buildings_clipped.gpkg"
    if bldgs_path.exists():
        b_gdf = gpd.read_file(bldgs_path, columns=["geometry"])
        if not b_gdf.empty:
            print(f"  Masking {len(b_gdf):,} building footprints...")
            b_mask = rasterize(
                [(g, 1) for g in b_gdf.geometry if g is not None and not g.is_empty],
                out_shape=(h, w),
                transform=tf,
                fill=0,
                dtype=np.uint8,
            )
            local_max &= b_mask == 0

    roads_path = inter_dir / "roads_merged.gpkg"
    if roads_path.exists():
        r_gdf = gpd.read_file(roads_path, columns=["widthM", "geometry"])
        if not r_gdf.empty:
            print(f"  Masking {len(r_gdf):,} road corridors...")
            r_shapes = [
                (g.buffer(max(2.0, float(wm or 3.5) * 0.5 + 1.5)), 1)
                for g, wm in zip(r_gdf.geometry, r_gdf["widthM"])
                if g is not None and not g.is_empty
            ]
            r_mask = rasterize(r_shapes, out_shape=(h, w), transform=tf, fill=0, dtype=np.uint8)
            local_max &= r_mask == 0

    for wp in (inter_dir / "water_polys_merged.gpkg", inter_dir / "water_polys_clipped.gpkg", inter_dir / "water_worldcover_extra.gpkg"):
        if wp.exists():
            wg = gpd.read_file(wp, columns=["geometry"])
            if not wg.empty:
                w_mask = rasterize(
                    [(g.buffer(1.2), 1) for g in wg.geometry if g is not None and not g.is_empty],
                    out_shape=(h, w),
                    transform=tf,
                    fill=0,
                    dtype=np.uint8,
                )
                local_max &= w_mask == 0
            if wp.name == "water_polys_merged.gpkg":
                break

    ww_path = inter_dir / "waterways_merged.gpkg"
    if not ww_path.exists():
        ww_path = inter_dir / "waterways_clipped.gpkg"
    if ww_path.exists():
        wwg = gpd.read_file(ww_path, columns=["widthM", "geometry"])
        if not wwg.empty:
            ww_shapes = [
                (g.buffer(max(2.0, float(wm or 4.0) * 0.5 + 1.2)), 1)
                for g, wm in zip(wwg.geometry, wwg["widthM"])
                if g is not None and not g.is_empty
            ]
            ww_mask = rasterize(ww_shapes, out_shape=(h, w), transform=tf, fill=0, dtype=np.uint8)
            local_max &= ww_mask == 0

    rows_idx, cols_idx = np.nonzero(local_max)
    heights_raw = chm[rows_idx, cols_idx]
    xs = tf.c + (cols_idx + 0.5) * tf.a
    ys = tf.f + (rows_idx + 0.5) * tf.e
    print(f"  Raw canopy peaks after masks: {len(rows_idx):,}")

    # Load verified OSM trees FIRST (always kept!)
    osm_trees = gpd.read_file(inter_dir / "trees_clipped.gpkg").to_crs(target_crs)
    if osm_trees.empty:
        osm_trees = gpd.GeoDataFrame(
            {"source": [], "sourceId": [], "kind": [], "confidence": [], "heightM": [], "inUpazila": []},
            geometry=gpd.GeoSeries([], crs=target_crs),
            crs=target_crs,
        )
    else:
        # Sample real CHM height at OSM tree locations when available
        osm_h = []
        for pt in osm_trees.geometry:
            c_i = int(np.clip((pt.x - tf.c) / tf.a, 0, w - 1))
            r_i = int(np.clip((pt.y - tf.f) / tf.e, 0, h - 1))
            hv = float(chm[r_i, c_i])
            osm_h.append(round(hv, 1) if hv >= 3.0 else 9.0)
        osm_trees["heightM"] = osm_h

    # Dedupe canopy peaks within 5 m of an OSM tree
    if not osm_trees.empty and len(xs) > 0:
        from scipy.spatial import cKDTree
        ox = np.column_stack([osm_trees.geometry.x.to_numpy(), osm_trees.geometry.y.to_numpy()])
        tree_kd = cKDTree(ox)
        d, _ = tree_kd.query(np.column_stack([xs, ys]), distance_upper_bound=5.0)
        keep_mask = ~np.isfinite(d)
        xs, ys, heights_raw = xs[keep_mask], ys[keep_mask], heights_raw[keep_mask]

    # Cap per 512 m x 512 m cell to tallest 360 crowns so dense forest chunks stay silky-smooth & tiny on disk
    # (on High preset all up to 360 render; Medium/Low smoothly prioritize tallest crowns!)
    cell_size = 512.0
    cx_arr = np.floor(xs / cell_size).astype(np.int32)
    cy_arr = np.floor(ys / cell_size).astype(np.int32)
    # Sort descending by height so keeping first 360 per cell preserves dominant skyline canopies
    order = np.argsort(-heights_raw)
    max_per_cell = 360
    cell_counts: dict[tuple[int, int], int] = {}
    kept_indices: list[int] = []
    for idx in order:
        ck = (int(cx_arr[idx]), int(cy_arr[idx]))
        cnt = cell_counts.get(ck, 0)
        if cnt >= max_per_cell:
            continue
        cell_counts[ck] = cnt + 1
        kept_indices.append(int(idx))

    kept = np.array(kept_indices, dtype=np.int32)
    kx, ky, kh = xs[kept], ys[kept], np.clip(heights_raw[kept], 3.0, 32.0)

    # Vectorized point list
    chm_gdf = gpd.GeoDataFrame(
        {
            "source": "meta_wri_chm_1m",
            "sourceId": [f"chm:{i}" for i in range(len(kx))],
            "kind": "canopy_peak",
            "confidence": "satellite_chm_1m",
            "heightM": np.round(kh, 1),
            "inUpazila": True,
        },
        geometry=gpd.points_from_xy(kx, ky, crs=target_crs),
        crs=target_crs,
    )
    chm_gdf["inUpazila"] = chm_gdf.geometry.within(upazila_geom)

    merged = gpd.GeoDataFrame(
        gpd.pd.concat([osm_trees[["source", "sourceId", "kind", "confidence", "heightM", "inUpazila", "geometry"]], chm_gdf], ignore_index=True),
        crs=target_crs,
    )
    out_path = inter_dir / "trees_canopy_merged.gpkg"
    merged.to_file(out_path, driver="GPKG")

    report = {
        "generatedAt": utc_now_iso(),
        "osmTrees": int(len(osm_trees)),
        "rawCanopyPeaksAfterMasks": int(len(rows_idx)),
        "canopyPeaksExported": int(len(chm_gdf)),
        "maxPerChunkCap": max_per_cell,
        "totalTrees": int(len(merged)),
        "heightStatsM": {
            "min": round(float(kh.min()), 1) if len(kh) else 0,
            "median": round(float(np.median(kh)), 1) if len(kh) else 0,
            "p95": round(float(np.percentile(kh, 95)), 1) if len(kh) else 0,
            "max": round(float(kh.max()), 1) if len(kh) else 0,
        },
    }
    write_json(inter_dir / "canopy_trees_report.json", report)
    print(f"Canopy tree extraction complete: {len(osm_trees):,} OSM + {len(chm_gdf):,} Meta/WRI 1 m canopy peaks = {len(merged):,} real trees!")
    return 0


if __name__ == "__main__":
    sys.exit(main())
