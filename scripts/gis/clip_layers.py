"""Clip reprojected layers to official Feni Sadar Upazila boundary + configurable streaming buffer.

Every feature retains its source IDs and provenance attributes and receives an explicit
`inUpazila` boolean so the 1 km buffer zone is never presented as part of Feni Sadar Upazila.
"""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

import geopandas as gpd

from common import load_config, resolve_repo_path, utc_now_iso, write_json

LAYERS = [
    ("roads_utm.gpkg", "roads_clipped.gpkg"),
    ("rails_utm.gpkg", "rails_clipped.gpkg"),
    ("water_polys_utm.gpkg", "water_polys_clipped.gpkg"),
    ("waterways_utm.gpkg", "waterways_clipped.gpkg"),
    ("buildings_utm.gpkg", "buildings_clipped.gpkg"),
    ("landuse_utm.gpkg", "landuse_clipped.gpkg"),
    ("trees_utm.gpkg", "trees_clipped.gpkg"),
    ("barriers_utm.gpkg", "barriers_clipped.gpkg"),
    ("lamps_utm.gpkg", "lamps_clipped.gpkg"),
    ("pois_utm.gpkg", "pois_clipped.gpkg"),
    ("places_utm.gpkg", "places_clipped.gpkg"),
    ("power_towers_utm.gpkg", "power_towers_clipped.gpkg"),
    ("chimneys_utm.gpkg", "chimneys_clipped.gpkg"),
    ("rail_platforms_utm.gpkg", "rail_platforms_clipped.gpkg"),
    ("level_crossings_utm.gpkg", "level_crossings_clipped.gpkg"),
    ("bus_stops_utm.gpkg", "bus_stops_clipped.gpkg"),
    ("historic_sites_utm.gpkg", "historic_sites_clipped.gpkg"),
]


def main() -> int:
    cfg = load_config()
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    buf_m = float(cfg["streamingBufferMeters"])
    target_crs = cfg["targetCrs"]

    upazila = gpd.read_file(inter_dir / "boundary_upazila.gpkg")
    if upazila.crs.to_string() != target_crs:
        upazila = upazila.to_crs(target_crs)
    upazila_geom = upazila.geometry.union_all().buffer(0)
    buffer_geom = upazila_geom.buffer(buf_m)

    buffer_gdf = gpd.GeoDataFrame(
        [{"source": "derived_from_hdx_cod_ab", "bufferMeters": buf_m, "isBuffer": True}],
        geometry=[buffer_geom],
        crs=target_crs,
    )
    buffer_gdf.to_file(inter_dir / "boundary_streaming_buffer.gpkg", driver="GPKG")

    summary: dict[str, Any] = {
        "generatedAt": utc_now_iso(),
        "bufferMeters": buf_m,
        "upazilaAreaKm2": round(float(upazila_geom.area) / 1e6, 3),
        "bufferedAreaKm2": round(float(buffer_geom.area) / 1e6, 3),
        "layers": {},
    }

    for src_name, dst_name in LAYERS:
        src_path = inter_dir / src_name
        if not src_path.exists():
            continue
        gdf = gpd.read_file(src_path)
        if gdf.empty:
            gdf.to_file(inter_dir / dst_name, driver="GPKG")
            summary["layers"][dst_name] = {"input": 0, "kept": 0, "inUpazila": 0, "inBufferOnly": 0}
            continue

        # Spatial filter + clip
        clipped = gpd.clip(gdf, gpd.GeoSeries([buffer_geom], crs=target_crs))
        clipped = clipped[~clipped.geometry.is_empty & clipped.geometry.notna()].copy()
        # Preserve only meaningful geometry types after clipping
        if "buildings" in src_name or "water_polys" in src_name or "landuse" in src_name:
            clipped = clipped[clipped.geometry.geom_type.isin(["Polygon", "MultiPolygon"])].copy()
        elif "roads" in src_name or "rails" in src_name or "waterways" in src_name or "barriers" in src_name:
            clipped = clipped[clipped.geometry.geom_type.isin(["LineString", "MultiLineString"])].copy()

        # Tag whether feature intersects official Feni Sadar Upazila (vs buffer-only context)
        if len(clipped) > 0:
            clipped["inUpazila"] = clipped.geometry.intersects(upazila_geom)
        else:
            clipped["inUpazila"] = False

        in_up = int(clipped["inUpazila"].sum()) if len(clipped) > 0 else 0
        out_path = inter_dir / dst_name
        clipped.to_file(out_path, driver="GPKG")
        summary["layers"][dst_name] = {
            "input": int(len(gdf)),
            "kept": int(len(clipped)),
            "inUpazila": in_up,
            "inBufferOnly": int(len(clipped)) - in_up,
        }
        print(f"  {src_name} -> {dst_name}: {len(clipped):,} kept ({in_up:,} inside Upazila, {len(clipped)-in_up:,} buffer-only)")

    write_json(inter_dir / "clip_summary.json", summary)
    return 0


if __name__ == "__main__":
    sys.exit(main())
