"""Process ESA WorldCover 2021 (10 m satellite land cover) for Feni Sadar Upazila + 1 km buffer.

Outputs:
  1. data/intermediate/worldcover_utm46n_10m.tif (EPSG:32646, aligned with buffer bounds)
  2. data/intermediate/water_worldcover_extra.gpkg (missing permanent water / wetland polygons >= 250 m2
     that are NOT already covered by OSM water polygons — closes major river gaps in Fazilpur,
     Matabi, Farhadnagar, Kazirbag, Dharmapur, Dhalia, etc.)
  3. public/world/feni-sadar/terrain/worldcover.png + worldcover-meta.json (10 m lossless class map
     for real-time terrain biome tinting and exact satellite-accurate tree/forest placement!)
  4. public/world/feni-sadar/map-basemap.png (hillshaded satellite landcover basemap for the in-game M map)
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import geopandas as gpd
import numpy as np
from PIL import Image
import rasterio
from rasterio.features import shapes
from rasterio.warp import Resampling, reproject
from shapely.geometry import shape
from shapely.ops import unary_union

from common import load_config, read_json, resolve_repo_path, utc_now_iso, write_json

# Lossless palette RGB encoding for runtime WorldCover sampling (R=class code, G=0, B=0?
# Even simpler: distinct exact RGB per class so canvas PNG Premultiplied Alpha never alters values,
# and visually readable when inspecting worldcover.png directly!)
CLASS_RGB: dict[int, tuple[int, int, int]] = {
    0: (0, 0, 0),          # Nodata / outside
    10: (28, 108, 48),     # Tree cover / forest / village groves
    20: (102, 138, 62),    # Shrubland
    30: (126, 172, 82),    # Grassland / park / meadow
    40: (184, 174, 96),    # Cropland / paddy fields
    50: (174, 162, 148),   # Built-up / urban surface
    60: (188, 172, 140),   # Bare / sparse / river char sand
    80: (32, 118, 184),    # Permanent water
    90: (58, 152, 142),    # Herbaceous wetland
    95: (22, 92, 68),      # Mangroves
}


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    runtime_dir = resolve_repo_path(cfg["paths"]["runtimeDir"])
    target_crs = cfg["targetCrs"]

    wc_src_path = raw_dir / "worldcover/ESA_WorldCover_10m_2021_v200_N21E090_Map.tif"
    if not wc_src_path.exists():
        print(f"WorldCover GeoTIFF not found at {wc_src_path}; skipping.")
        return 0

    buffer_gdf = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg").to_crs(target_crs)
    upazila_gdf = gpd.read_file(inter_dir / "boundary_upazila.gpkg").to_crs(target_crs)
    upazila_geom = upazila_gdf.geometry.union_all().buffer(0)
    origin = read_json(inter_dir / "terrain_origin.json")["origin"]
    buf_minx, buf_miny, buf_maxx, buf_maxy = buffer_gdf.total_bounds

    res_m = 10.0
    pad = 128.0
    minx = math.floor((buf_minx - pad) / res_m) * res_m
    miny = math.floor((buf_miny - pad) / res_m) * res_m
    maxx = math.ceil((buf_maxx + pad) / res_m) * res_m
    maxy = math.ceil((buf_maxy + pad) / res_m) * res_m
    width = int(round((maxx - minx) / res_m))
    height = int(round((maxy - miny) / res_m))
    dst_transform = rasterio.transform.from_origin(minx, maxy, res_m, res_m)

    print(f"Reprojecting ESA WorldCover 2021 to {width}x{height} px @ {res_m} m ({target_crs})...")
    dst_arr = np.zeros((height, width), dtype=np.uint8)
    with rasterio.open(wc_src_path) as src:
        reproject(
            source=rasterio.band(src, 1),
            destination=dst_arr,
            src_transform=src.transform,
            src_crs=src.crs,
            dst_transform=dst_transform,
            dst_crs=target_crs,
            resampling=Resampling.nearest,
            dst_nodata=0,
        )

    wc_utm_path = inter_dir / "worldcover_utm46n_10m.tif"
    with rasterio.open(
        wc_utm_path,
        "w",
        driver="GTiff",
        height=height,
        width=width,
        count=1,
        dtype="uint8",
        crs=target_crs,
        transform=dst_transform,
        nodata=0,
        compress="lzw",
    ) as dst:
        dst.write(dst_arr, 1)

    # 2. Extract missing permanent water / wetland polygons NOT covered by OSM water
    osm_water_path = inter_dir / "water_polys_clipped.gpkg"
    osm_water = gpd.read_file(osm_water_path) if osm_water_path.exists() else gpd.GeoDataFrame(geometry=[], crs=target_crs)
    osm_wat_union = unary_union(osm_water.geometry).buffer(2.5) if len(osm_water) else None
    waterways_path = inter_dir / "waterways_clipped.gpkg"
    wway_union = unary_union(gpd.read_file(waterways_path).geometry.buffer(35.0)) if waterways_path.exists() else None
    buf_geom = buffer_gdf.geometry.union_all()

    wat_mask = ((dst_arr == 80) | (dst_arr == 90)).astype(np.uint8)
    rows = []
    idx_counter = 0
    for geom_dict, val in shapes(wat_mask, mask=(wat_mask == 1), transform=dst_transform):
        g = shape(geom_dict).buffer(0)
        if g.is_empty or g.area < 250.0 or not g.intersects(buf_geom):
            continue
        g = g.intersection(buf_geom).buffer(0)
        # Subtract existing OSM water polygons so we ONLY fill real missing gaps (zero z-fighting!)
        if osm_wat_union is not None and g.intersects(osm_wat_union):
            g = g.difference(osm_wat_union).buffer(0)
        if g.is_empty or g.area < 220.0:
            continue
        # Gently smooth 10 m pixel staircases
        smooth = g.buffer(4.0, join_style=1).buffer(-4.0, join_style=1).simplify(2.5, preserve_topology=True).buffer(0)
        if smooth.is_empty or smooth.area < 220.0:
            smooth = g.simplify(2.0, preserve_topology=True).buffer(0)
        if smooth.is_empty or smooth.geom_type not in ("Polygon", "MultiPolygon"):
            continue

        is_river = (smooth.area >= 12000.0) or (wway_union is not None and smooth.intersects(wway_union))
        idx_counter += 1
        rows.append({
            "source": "esa_worldcover_2021",
            "sourceId": f"wc:water/{idx_counter}",
            "waterType": "river" if is_river else "pond",
            "name": None,
            "nameBn": None,
            "inUpazila": bool(smooth.intersects(upazila_geom)),
            "geometry": smooth,
        })

    extra_wat_gdf = (
        gpd.GeoDataFrame(rows, crs=target_crs)
        if rows
        else gpd.GeoDataFrame({"source": [], "sourceId": [], "waterType": [], "name": [], "nameBn": [], "inUpazila": []}, geometry=gpd.GeoSeries([], crs=target_crs), crs=target_crs)
    )
    extra_wat_path = inter_dir / "water_worldcover_extra.gpkg"
    extra_wat_gdf.to_file(extra_wat_path, driver="GPKG")
    total_extra_ha = float(extra_wat_gdf.geometry.area.sum() / 10000.0) if len(extra_wat_gdf) else 0.0
    print(f"  Extracted {len(extra_wat_gdf):,} missing WorldCover water/wetland polygons ({total_extra_ha:.1f} ha) -> {extra_wat_path.name}")

    # 3. Export lossless runtime WorldCover PNG (exact class code in R channel; visual RGB via CLASS_RGB)
    terrain_dir = runtime_dir / "terrain"
    terrain_dir.mkdir(parents=True, exist_ok=True)
    # Use raw single-channel palette PNG (mode 'P' with exact class colors) or RGB.
    # For fast lossless browser reading with exact class lookup, encode R = class_code directly
    # inside a tiny 1-channel grayscale PNG (L mode) — browser canvas reads exact byte 10/20/30/40/50/60/80/90!
    Image.fromarray(dst_arr, mode="L").save(terrain_dir / "worldcover.png", optimize=True)
    wc_bytes = (terrain_dir / "worldcover.png").stat().st_size

    meta = {
        "generatedAt": utc_now_iso(),
        "source": "ESA WorldCover 10m 2021 v200 (CC BY 4.0, tile N21E090)",
        "file": "terrain/worldcover.png",
        "encoding": "grayscale_png_pixel_equals_esa_class_code",
        "classes": {
            "10": "Tree cover",
            "20": "Shrubland",
            "30": "Grassland",
            "40": "Cropland",
            "50": "Built-up",
            "60": "Bare / sparse vegetation",
            "80": "Permanent water bodies",
            "90": "Herbaceous wetland",
        },
        "width": width,
        "height": height,
        "pixelSizeMeters": res_m,
        "minGameX": round(minx - origin["E0"], 2),
        "maxGameX": round(maxx - origin["E0"], 2),
        "minGameZ": round(-(maxy - origin["N0"]), 2),
        "maxGameZ": round(-(miny - origin["N0"]), 2),
        "extraWaterPolysAdded": len(extra_wat_gdf),
        "extraWaterAreaHa": round(total_extra_ha, 2),
        "pngBytes": wc_bytes,
    }
    write_json(terrain_dir / "worldcover-meta.json", meta)
    print(f"  Exported terrain/worldcover.png ({wc_bytes / 1024:.1f} KB lossless 10 m grid!)")

    # 4. Export hillshaded satellite landcover basemap for in-game interactive WorldMap (M key)
    dem_path = inter_dir / "dem_utm46n.tif"
    rgb = np.zeros((height, width, 3), dtype=np.uint8)
    for code, col in CLASS_RGB.items():
        mask = dst_arr == code
        rgb[mask] = col

    if dem_path.exists():
        dem_10m = np.zeros((height, width), dtype=np.float32)
        with rasterio.open(dem_path) as dsrc:
            reproject(
                source=rasterio.band(dsrc, 1),
                destination=dem_10m,
                src_transform=dsrc.transform,
                src_crs=dsrc.crs,
                dst_transform=dst_transform,
                dst_crs=target_crs,
                resampling=Resampling.bilinear,
                dst_nodata=0.0,
            )
        gy, gx = np.gradient(dem_10m, res_m)
        # NW sunlight hillshade (subtle 0.80 .. 1.18 modulation)
        shade = 1.0 + np.clip((-gx * 0.7 - gy * 0.7) * 0.045, -0.22, 0.22)
        rgb = np.clip(rgb.astype(np.float32) * shade[..., None], 0, 255).astype(np.uint8)

    # Darken slightly outside buffer for crisp silhouette on map modal
    Image.fromarray(rgb, mode="RGB").resize((width // 2, height // 2), Image.Resampling.BILINEAR).save(
        runtime_dir / "map-basemap.webp", "WEBP", quality=78
    )
    bm_bytes = (runtime_dir / "map-basemap.webp").stat().st_size
    write_json(runtime_dir / "map-basemap-meta.json", {
        "file": "map-basemap.webp",
        "minGameX": meta["minGameX"],
        "maxGameX": meta["maxGameX"],
        "minGameZ": meta["minGameZ"],
        "maxGameZ": meta["maxGameZ"],
        "bytes": bm_bytes,
    })
    print(f"  Exported map-basemap.webp ({bm_bytes / 1024:.1f} KB hillshaded satellite landcover basemap!)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
