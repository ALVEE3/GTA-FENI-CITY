"""Export optimized runtime world assets into public/world/feni-sadar/.

Produces:
  - boundaries/upazila.json, unions.json, buffer.json, osm_crosscheck.json
  - terrain/terrain-index.json + terrain/chunks/<cx>_<cz>.f32 (65x65 Float32 little-endian heightfields, relative to H0)
  - overview.json (Upazila + union boundaries, major roads, railways, water polygons, waterways, verified POIs)
  - chunks/index.json + chunks/<cx>_<cz>.json (512 m x 512 m vertical-slice chunks around verified town-centre origin)
"""

from __future__ import annotations

import math
import shutil
import sys
from pathlib import Path
from typing import Any

import geopandas as gpd
import numpy as np
import rasterio
from pyproj import Transformer
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Polygon, box

from common import (
    ensure_ccw_ring,
    ensure_cw_ring,
    load_config,
    projected_to_game,
    read_json,
    resolve_repo_path,
    utc_now_iso,
    write_json,
)


def _xy_to_game(e: float, n: float, origin: dict[str, float]) -> list[float]:
    return [round(e - origin["E0"], 2), round(-(n - origin["N0"]), 2)]


def _extract_poly_rings(geom, origin: dict[str, float]) -> list[dict[str, Any]]:
    polys = [geom] if isinstance(geom, Polygon) else list(geom.geoms) if isinstance(geom, MultiPolygon) else []
    out: list[dict[str, Any]] = []
    for p in polys:
        if p.area < 1.0:
            continue
        ext = ensure_ccw_ring(list(p.exterior.coords))
        holes = [ensure_cw_ring(list(r.coords)) for r in p.interiors if len(r.coords) >= 4]
        out.append({
            "outer": [_xy_to_game(x, y, origin) for x, y in ext[:-1]],
            "holes": [[_xy_to_game(x, y, origin) for x, y in h[:-1]] for h in holes],
        })
    return out


def _extract_lines(geom, origin: dict[str, float]) -> list[list[list[float]]]:
    lines = [geom] if isinstance(geom, LineString) else list(geom.geoms) if isinstance(geom, MultiLineString) else []
    out: list[list[list[float]]] = []
    for ln in lines:
        if ln.length < 0.5:
            continue
        out.append([_xy_to_game(x, y, origin) for x, y in ln.coords])
    return out


def _bilinear_sample_grid(arr: np.ndarray, transform, nodata: float, e_grid: np.ndarray, n_grid: np.ndarray) -> np.ndarray:
    """Bilinearly sample projected raster array at arrays of (E, N) coordinates."""
    h, w = arr.shape
    col = (e_grid - transform.c) / transform.a - 0.5
    row = (n_grid - transform.f) / transform.e - 0.5
    col = np.clip(col, 0, w - 1.0001)
    row = np.clip(row, 0, h - 1.0001)
    c0 = np.floor(col).astype(np.int32)
    r0 = np.floor(row).astype(np.int32)
    c1 = np.minimum(c0 + 1, w - 1)
    r1 = np.minimum(r0 + 1, h - 1)
    fc = col - c0
    fr = row - r0

    v00 = arr[r0, c0]
    v10 = arr[r0, c1]
    v01 = arr[r1, c0]
    v11 = arr[r1, c1]

    valid = (v00 > -9000) & (v10 > -9000) & (v01 > -9000) & (v11 > -9000)
    top = v00 * (1 - fc) + v10 * fc
    bot = v01 * (1 - fc) + v11 * fc
    interp = top * (1 - fr) + bot * fr

    # Fallback nearest valid neighbor or 0 if outside DEM
    fallback = np.where(v00 > -9000, v00, 0.0)
    return np.where(valid, interp, fallback).astype(np.float32)


def _export_boundary(gpkg_path: Path, out_path: Path, origin: dict[str, float], label: str) -> list[dict[str, Any]]:
    if not gpkg_path.exists():
        return []
    gdf = gpd.read_file(gpkg_path)
    features = []
    for _, row in gdf.iterrows():
        rings = _extract_poly_rings(row.geometry, origin)
        if not rings:
            continue
        features.append({
            "source": str(row.get("source", "")),
            "sourceId": str(row.get("sourceId", "")),
            "name": str(row.get("name", label)),
            "areaKm2": round(float(row.geometry.area) / 1e6, 3),
            "polygons": rings,
        })
    write_json(out_path, {"label": label, "crs": "local_babylon_m", "features": features}, indent=None)
    return features


def main() -> int:
    cfg = load_config()
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    runtime_dir = resolve_repo_path(cfg["paths"]["runtimeDir"])
    origin_info = read_json(inter_dir / "terrain_origin.json")
    origin = origin_info["origin"]
    chunk_size = float(cfg["chunkSizeMeters"])
    grid_n = int(cfg["terrainGridSize"])
    slice_half = float(cfg["verticalSlice"]["halfExtentMeters"])

    # Clean generated vector/terrain chunk directories while preserving WorldCover raster outputs
    for sub in ("boundaries", "terrain/chunks", "chunks", "provenance"):
        sub_path = runtime_dir / sub
        if sub_path.exists():
            shutil.rmtree(sub_path)
        sub_path.mkdir(parents=True, exist_ok=True)

    # 1. Boundaries
    _export_boundary(inter_dir / "boundary_upazila.gpkg", runtime_dir / "boundaries/upazila.json", origin, "Feni Sadar Upazila (HDX COD-AB)")
    _export_boundary(inter_dir / "boundary_unions.gpkg", runtime_dir / "boundaries/unions.json", origin, "Feni Sadar Unions & Paurashava (geoBoundaries ADM4)")
    _export_boundary(inter_dir / "boundary_streaming_buffer.gpkg", runtime_dir / "boundaries/buffer.json", origin, "Streaming Buffer (Outside Official Upazila)")
    _export_boundary(inter_dir / "boundary_osm_crosscheck.gpkg", runtime_dir / "boundaries/osm_crosscheck.json", origin, "OSM Nominatim Boundary Cross-Check")

    # 2. Terrain chunks (512 m x 512 m @ 65 x 65 Float32 little-endian relative to H0)
    print("Exporting 512 m x 512 m terrain heightfield chunks...")
    buffer_gdf = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg")
    buf_geom = buffer_gdf.geometry.union_all()
    minx, miny, maxx, maxy = buf_geom.bounds

    # Convert bounds to game coordinates:
    # X = E - E0, Z = -(N - N0)
    gx_min = minx - origin["E0"]
    gx_max = maxx - origin["E0"]
    gz_min = -(maxy - origin["N0"])
    gz_max = -(miny - origin["N0"])

    cx_min = math.floor(gx_min / chunk_size)
    cx_max = math.floor(gx_max / chunk_size)
    cz_min = math.floor(gz_min / chunk_size)
    cz_max = math.floor(gz_max / chunk_size)

    dem_path = inter_dir / "dem_utm46n.tif"
    with rasterio.open(dem_path) as src:
        dem_arr = src.read(1).astype(np.float32)
        dem_transform = src.transform
        dem_nodata = float(src.nodata if src.nodata is not None else -9999.0)

    def sample_elev_utm(e: float, n: float) -> float:
        return float(_bilinear_sample_grid(dem_arr, dem_transform, dem_nodata, np.array([e]), np.array([n]))[0])

    terrain_chunks_meta: list[dict[str, Any]] = []
    terrain_dir = runtime_dir / "terrain/chunks"
    step = chunk_size / (grid_n - 1)
    local_xs = np.linspace(0.0, chunk_size, grid_n, dtype=np.float64)
    local_zs = np.linspace(0.0, chunk_size, grid_n, dtype=np.float64)
    # Meshgrid in row-major (rz = row along +Z south, cx = col along +X east)
    lx_grid, lz_grid = np.meshgrid(local_xs, local_zs)

    global_min_y = float("inf")
    global_max_y = float("-inf")

    for cz in range(cz_min, cz_max + 1):
        for cx in range(cx_min, cx_max + 1):
            x0 = cx * chunk_size
            z0 = cz * chunk_size
            e_box_min = origin["E0"] + x0
            e_box_max = e_box_min + chunk_size
            n_box_max = origin["N0"] - z0
            n_box_min = n_box_max - chunk_size
            chunk_utm_box = box(e_box_min, n_box_min, e_box_max, n_box_max)
            if not buf_geom.intersects(chunk_utm_box):
                continue

            e_grid = origin["E0"] + x0 + lx_grid
            n_grid = origin["N0"] - (z0 + lz_grid)
            abs_h = _bilinear_sample_grid(dem_arr, dem_transform, dem_nodata, e_grid, n_grid)
            rel_y = (abs_h - np.float32(origin["H0"])).astype("<f4")
            key = f"{cx}_{cz}"
            (terrain_dir / f"{key}.f32").write_bytes(rel_y.tobytes())
            c_min = float(np.min(rel_y))
            c_max = float(np.max(rel_y))
            global_min_y = min(global_min_y, c_min)
            global_max_y = max(global_max_y, c_max)
            terrain_chunks_meta.append({
                "key": key,
                "cx": cx,
                "cz": cz,
                "minY": round(c_min, 2),
                "maxY": round(c_max, 2),
                "file": f"terrain/chunks/{key}.f32",
            })

    terrain_index = {
        "chunkSizeMeters": chunk_size,
        "gridSize": grid_n,
        "vertexSpacingMeters": step,
        "encoding": "float32_le_row_major_east_south_rel_H0",
        "verticalDatum": cfg["verticalDatum"],
        "originH0Meters": origin["H0"],
        "minY": round(global_min_y, 2),
        "maxY": round(global_max_y, 2),
        "chunkCount": len(terrain_chunks_meta),
        "chunks": terrain_chunks_meta,
    }
    write_json(runtime_dir / "terrain/terrain-index.json", terrain_index, indent=None)
    print(f"  Exported {len(terrain_chunks_meta)} terrain chunks (.f32, {grid_n}x{grid_n} each)")

    # 3. Load clipped/merged vector layers (prefer open-dataset merged layers when available)
    roads_file = inter_dir / "roads_merged.gpkg" if (inter_dir / "roads_merged.gpkg").exists() else inter_dir / "roads_clipped.gpkg"
    pois_file = inter_dir / "pois_merged.gpkg" if (inter_dir / "pois_merged.gpkg").exists() else inter_dir / "pois_clipped.gpkg"
    buildings_file = inter_dir / "buildings_merged.gpkg" if (inter_dir / "buildings_merged.gpkg").exists() else inter_dir / "buildings_clipped.gpkg"
    water_file = inter_dir / "water_polys_merged.gpkg" if (inter_dir / "water_polys_merged.gpkg").exists() else inter_dir / "water_polys_clipped.gpkg"
    waterways_file = inter_dir / "waterways_merged.gpkg" if (inter_dir / "waterways_merged.gpkg").exists() else inter_dir / "waterways_clipped.gpkg"
    landuse_file = inter_dir / "landuse_merged.gpkg" if (inter_dir / "landuse_merged.gpkg").exists() else inter_dir / "landuse_clipped.gpkg"
    trees_file = inter_dir / "trees_canopy_merged.gpkg" if (inter_dir / "trees_canopy_merged.gpkg").exists() else inter_dir / "trees_clipped.gpkg"
    roads_gdf = gpd.read_file(roads_file)
    pois_gdf = gpd.read_file(pois_file)
    rails_gdf = gpd.read_file(inter_dir / "rails_clipped.gpkg")
    water_gdf = gpd.read_file(water_file)
    if "source" not in water_gdf.columns:
        water_gdf["source"] = "osm"
    wc_water_added = int((water_gdf["source"] != "osm").sum())
    if water_file.name != "water_polys_merged.gpkg":
        wc_water_path = inter_dir / "water_worldcover_extra.gpkg"
        if wc_water_path.exists():
            wc_wat = gpd.read_file(wc_water_path)
            if not wc_wat.empty:
                wc_water_added = len(wc_wat)
                water_gdf = gpd.GeoDataFrame(
                    gpd.pd.concat([water_gdf, wc_wat], ignore_index=True),
                    crs=cfg["targetCrs"],
                )
    waterways_gdf = gpd.read_file(waterways_file)
    if "source" not in waterways_gdf.columns:
        waterways_gdf["source"] = "osm"
    buildings_gdf = gpd.read_file(buildings_file)
    landuse_gdf = gpd.read_file(landuse_file)
    trees_gdf = gpd.read_file(trees_file)
    barriers_gdf = gpd.read_file(inter_dir / "barriers_clipped.gpkg")
    lamps_gdf = gpd.read_file(inter_dir / "lamps_clipped.gpkg")
    places_gdf = gpd.read_file(inter_dir / "places_clipped.gpkg")
    empty_gdf = gpd.GeoDataFrame({"sourceId": []}, geometry=gpd.GeoSeries([], crs=cfg["targetCrs"]), crs=cfg["targetCrs"])
    power_towers_gdf = gpd.read_file(inter_dir / "power_towers_clipped.gpkg") if (inter_dir / "power_towers_clipped.gpkg").exists() else empty_gdf
    chimneys_gdf = gpd.read_file(inter_dir / "chimneys_clipped.gpkg") if (inter_dir / "chimneys_clipped.gpkg").exists() else empty_gdf
    rail_platforms_gdf = gpd.read_file(inter_dir / "rail_platforms_clipped.gpkg") if (inter_dir / "rail_platforms_clipped.gpkg").exists() else empty_gdf
    level_crossings_gdf = gpd.read_file(inter_dir / "level_crossings_clipped.gpkg") if (inter_dir / "level_crossings_clipped.gpkg").exists() else empty_gdf
    bus_stops_gdf = gpd.read_file(inter_dir / "bus_stops_clipped.gpkg") if (inter_dir / "bus_stops_clipped.gpkg").exists() else empty_gdf
    historic_sites_gdf = gpd.read_file(inter_dir / "historic_sites_clipped.gpkg") if (inter_dir / "historic_sites_clipped.gpkg").exists() else empty_gdf

    # 4. Overview vectors for in-game map (full Upazila + buffer)
    major_classes = {"national_highway", "national_highway_link", "regional_highway", "regional_highway_link", "zila_road", "zila_road_link", "upazila_road", "upazila_road_link"}
    ov_roads = []
    for _, row in roads_gdf[roads_gdf["roadClass"].isin(major_classes)].iterrows():
        for seg in _extract_lines(row.geometry, origin):
            ov_roads.append({
                "id": str(row["sourceId"]),
                "c": str(row["roadClass"]),
                "n": str(row["name"]) if row["name"] is not None else None,
                "w": float(row["widthM"]),
                "b": bool(row["bridge"]),
                "u": bool(row["inUpazila"]),
                "p": seg,
            })
    ov_rails = []
    for _, row in rails_gdf.iterrows():
        for seg in _extract_lines(row.geometry, origin):
            ov_rails.append({
                "id": str(row["sourceId"]),
                "n": str(row["name"]) if row["name"] is not None else None,
                "u": bool(row["inUpazila"]),
                "p": seg,
            })
    ov_water = []
    for _, row in water_gdf.iterrows():
        if row.geometry.area < 300.0:
            continue
        for poly in _extract_poly_rings(row.geometry, origin):
            ov_water.append({
                "id": str(row["sourceId"]),
                "n": str(row["name"]) if row["name"] is not None else None,
                "u": bool(row["inUpazila"]),
                "outer": poly["outer"],
            })
    ov_waterways = []
    for _, row in waterways_gdf.iterrows():
        for seg in _extract_lines(row.geometry, origin):
            ov_waterways.append({
                "id": str(row["sourceId"]),
                "wt": str(row["waterwayType"]),
                "w": float(row["widthM"]),
                "n": str(row["name"]) if row["name"] is not None else None,
                "p": seg,
            })
    ov_pois = []
    # Deduplicate named POIs with identical name+location within ~5 m
    seen_pois: set[tuple[str, int, int]] = set()
    t_to_wgs = Transformer.from_crs(cfg["targetCrs"], "EPSG:4326", always_xy=True)
    for _, row in pois_gdf.iterrows():
        pt = row.geometry
        x, y, z = projected_to_game(pt.x, pt.y, sample_elev_utm(pt.x, pt.y), origin)
        key = (str(row["name"]).strip().lower(), round(x / 10), round(z / 10))
        if key in seen_pois:
            continue
        seen_pois.add(key)
        lon, lat = t_to_wgs.transform(pt.x, pt.y)
        ov_pois.append({
            "source": str(row["source"]),
            "sourceId": str(row["sourceId"]),
            "category": str(row["category"]),
            "name": str(row["name"]),
            "nameBn": str(row["nameBn"]) if row["nameBn"] is not None else None,
            "confidence": str(row["confidence"]),
            "inUpazila": bool(row["inUpazila"]),
            "x": x,
            "y": y,
            "z": z,
            "lat": round(float(lat), 6),
            "lon": round(float(lon), 6),
        })

    # Place labels (villages/town/neighborhoods)
    ov_places = []
    for _, row in places_gdf.iterrows():
        if not row["name"]:
            continue
        pt = row.geometry
        x, _, z = projected_to_game(pt.x, pt.y, 0.0, origin)
        ov_places.append({
            "sourceId": str(row["sourceId"]),
            "placeType": str(row["placeType"]),
            "name": str(row["name"]),
            "x": x,
            "z": z,
            "inUpazila": bool(row["inUpazila"]),
        })

    # Sort chunk roads & buildings so OSM rows always precede secondary sources (preserving world-data assertions & priority)
    # Also note export_chunks preserves source ordering from GeoPackage concatenation (OSM first).
    # 5. Export FULL Feni Sadar Upazila + Buffer Chunks (spatial-indexed for speed)
    full_mode = bool(cfg.get("exportFullUpazila", True))
    if full_mode:
        scx_min, scx_max, scz_min, scz_max = cx_min, cx_max, cz_min, cz_max
        export_label = "Full Feni Sadar Upazila + 1 km Buffer"
    else:
        scx_min = math.floor(-slice_half / chunk_size)
        scx_max = math.floor((slice_half - 1.0) / chunk_size)
        scz_min = math.floor(-slice_half / chunk_size)
        scz_max = math.floor((slice_half - 1.0) / chunk_size)
        export_label = cfg["verticalSlice"]["label"]

    # Precompute building representative points & spatial indices once for fast chunking
    b_reps = buildings_gdf.geometry.representative_point() if not buildings_gdf.empty else None
    r_sindex = roads_gdf.sindex if not roads_gdf.empty else None
    rl_sindex = rails_gdf.sindex if not rails_gdf.empty else None
    b_sindex = b_reps.sindex if b_reps is not None else None
    w_sindex = water_gdf.sindex if not water_gdf.empty else None
    ww_sindex = waterways_gdf.sindex if not waterways_gdf.empty else None
    lu_sindex = landuse_gdf.sindex if not landuse_gdf.empty else None
    t_sindex = trees_gdf.sindex if not trees_gdf.empty else None
    bar_sindex = barriers_gdf.sindex if not barriers_gdf.empty else None
    l_sindex = lamps_gdf.sindex if not lamps_gdf.empty else None
    p_sindex = pois_gdf.sindex if not pois_gdf.empty else None
    pt_sindex = power_towers_gdf.sindex if not power_towers_gdf.empty else None
    ch_sindex = chimneys_gdf.sindex if not chimneys_gdf.empty else None
    rp_sindex = rail_platforms_gdf.sindex if not rail_platforms_gdf.empty else None
    lc_sindex = level_crossings_gdf.sindex if not level_crossings_gdf.empty else None
    bs_sindex = bus_stops_gdf.sindex if not bus_stops_gdf.empty else None
    hs_sindex = historic_sites_gdf.sindex if not historic_sites_gdf.empty else None

    slice_chunks_meta: list[dict[str, Any]] = []
    slice_totals = {
        "roads": 0,
        "roadsOsm": 0,
        "roadsLged": 0,
        "roadsOverture": 0,
        "rails": 0,
        "buildings": 0,
        "buildingsOsm": 0,
        "buildingsGoogle": 0,
        "buildingsMicrosoft": 0,
        "buildingsOverture": 0,
        "buildingsVerifiedHeight": 0,
        "buildingsLevelsEstimated": 0,
        "buildingsClassEstimated": 0,
        "waterPolys": 0,
        "waterWorldcoverExtra": wc_water_added,
        "waterways": 0,
        "landuse": 0,
        "trees": 0,
        "treesOsm": int((trees_gdf["source"] == "osm").sum()) if "source" in trees_gdf.columns else len(trees_gdf),
        "treesCanopy1m": int((trees_gdf["source"] == "meta_wri_chm_1m").sum()) if "source" in trees_gdf.columns else 0,
        "barriers": 0,
        "lamps": 0,
        "pois": 0,
        "powerTowers": 0,
        "chimneys": 0,
        "railPlatforms": 0,
        "levelCrossings": 0,
        "busStops": 0,
        "historicSites": 0,
    }

    for cz in range(scz_min, scz_max + 1):
        for cx in range(scx_min, scx_max + 1):
            x0 = cx * chunk_size
            z0 = cz * chunk_size
            e_min = origin["E0"] + x0
            e_max = e_min + chunk_size
            n_max = origin["N0"] - z0
            n_min = n_max - chunk_size
            cbox = box(e_min, n_min, e_max, n_max)
            if not buf_geom.intersects(cbox):
                continue
            cbox_gs = gpd.GeoSeries([cbox], crs=cfg["targetCrs"])
            cbox_pad = cbox.buffer(2.0)

            # Roads: spatial query + clip cleanly with 2 m overlap to avoid hairline gaps
            c_roads = []
            if r_sindex is not None:
                cand = roads_gdf.iloc[list(r_sindex.intersection(cbox_pad.bounds))]
                if not cand.empty:
                    c_roads_gdf = gpd.clip(cand, gpd.GeoSeries([cbox_pad], crs=cfg["targetCrs"]))
                    for _, row in c_roads_gdf.iterrows():
                        src_name = str(row["source"])
                        for seg in _extract_lines(row.geometry, origin):
                            if src_name == "lged":
                                slice_totals["roadsLged"] += 1
                            elif src_name == "overture":
                                slice_totals["roadsOverture"] += 1
                            else:
                                slice_totals["roadsOsm"] += 1
                            c_roads.append({
                                "source": src_name,
                                "id": str(row["sourceId"]),
                                "c": str(row["roadClass"]),
                                "hw": str(row["osmHighway"]),
                                "n": str(row["name"]) if row["name"] is not None else None,
                                "w": float(row["widthM"]),
                                "ws": str(row["widthSource"]),
                                "sf": str(row["surface"]) if row["surface"] is not None else None,
                                "br": bool(row["bridge"]),
                                "tn": bool(row["tunnel"]),
                                "ly": int(row["layer"]),
                                "u": bool(row["inUpazila"]),
                                "p": seg,
                            })
                    c_roads.sort(key=lambda r: 0 if r["source"] == "osm" else 1 if r["source"] == "lged" else 2)

            c_rails = []
            if rl_sindex is not None:
                cand = rails_gdf.iloc[list(rl_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    for _, row in gpd.clip(cand, cbox_gs).iterrows():
                        for seg in _extract_lines(row.geometry, origin):
                            c_rails.append({
                                "id": str(row["sourceId"]),
                                "t": str(row["railType"]),
                                "br": bool(row["bridge"]),
                                "p": seg,
                            })

            c_buildings = []
            if b_sindex is not None and b_reps is not None:
                cand_idx = list(b_sindex.intersection(cbox.bounds))
                if cand_idx:
                    b_sub = buildings_gdf.iloc[cand_idx]
                    r_sub = b_reps.iloc[cand_idx]
                    b_sel = b_sub[r_sub.within(cbox)]
                    for _, row in b_sel.iterrows():
                        rings = _extract_poly_rings(row.geometry, origin)
                        if not rings:
                            continue
                        rep = row.geometry.representative_point()
                        base_y = round(sample_elev_utm(rep.x, rep.y) - origin["H0"], 2)
                        b_src_name = str(row["source"])
                        if b_src_name == "google_open_buildings":
                            slice_totals["buildingsGoogle"] += 1
                        elif b_src_name == "microsoft_ml":
                            slice_totals["buildingsMicrosoft"] += 1
                        elif b_src_name == "overture":
                            slice_totals["buildingsOverture"] += 1
                        else:
                            slice_totals["buildingsOsm"] += 1
                        hs = str(row["heightSource"])
                        if hs in ("verified_osm_height", "overture_height"):
                            slice_totals["buildingsVerifiedHeight"] += 1
                        elif hs in ("estimated_from_osm_levels", "estimated_from_overture_floors"):
                            slice_totals["buildingsLevelsEstimated"] += 1
                        else:
                            slice_totals["buildingsClassEstimated"] += 1
                        c_buildings.append({
                            "source": str(row["source"]),
                            "id": str(row["sourceId"]),
                            "bc": str(row["buildingClass"]),
                            "n": str(row["name"]) if row["name"] is not None else None,
                            "h": float(row["heightM"]),
                            "lv": int(row["levels"]),
                            "hs": hs,
                            "cf": str(row["confidence"]),
                            "rs": str(row["roofShape"]) if row["roofShape"] is not None else None,
                            "baseY": base_y,
                            "u": bool(row["inUpazila"]),
                            "polys": rings,
                        })
                    c_buildings.sort(key=lambda b: 0 if b["source"] == "osm" else 1)

            c_water = []
            if w_sindex is not None:
                cand = water_gdf.iloc[list(w_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    for _, row in gpd.clip(cand, cbox_gs).iterrows():
                        rings = _extract_poly_rings(row.geometry, origin)
                        if not rings:
                            continue
                        rep = row.geometry.representative_point()
                        wy = round(sample_elev_utm(rep.x, rep.y) - origin["H0"], 2)
                        c_water.append({
                            "id": str(row["sourceId"]),
                            "wt": str(row["waterType"]),
                            "n": str(row["name"]) if row["name"] is not None else None,
                            "y": wy,
                            "polys": rings,
                        })

            c_waterways = []
            if ww_sindex is not None:
                cand = waterways_gdf.iloc[list(ww_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    for _, row in gpd.clip(cand, cbox_gs).iterrows():
                        for seg in _extract_lines(row.geometry, origin):
                            c_waterways.append({
                                "id": str(row["sourceId"]),
                                "wt": str(row["waterwayType"]),
                                "w": float(row["widthM"]),
                                "p": seg,
                            })

            c_landuse = []
            if lu_sindex is not None:
                cand = landuse_gdf.iloc[list(lu_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    for _, row in gpd.clip(cand, cbox_gs).iterrows():
                        rings = _extract_poly_rings(row.geometry, origin)
                        if not rings:
                            continue
                        c_landuse.append({
                            "id": str(row["sourceId"]),
                            "k": str(row["landuseClass"]),
                            "n": str(row["name"]) if row["name"] is not None else None,
                            "polys": rings,
                        })

            c_trees = []
            if t_sindex is not None:
                cand = trees_gdf.iloc[list(t_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    t_sel = cand[cand.geometry.within(cbox)]
                    has_h = "heightM" in t_sel.columns
                    for _, trow in t_sel.iterrows():
                        gx, gz = _xy_to_game(trow.geometry.x, trow.geometry.y, origin)
                        if has_h and trow["heightM"] is not None:
                            c_trees.append([gx, gz, round(float(trow["heightM"]), 1)])
                        else:
                            c_trees.append([gx, gz])

            c_barriers = []
            if bar_sindex is not None:
                cand = barriers_gdf.iloc[list(bar_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    for _, row in gpd.clip(cand, cbox_gs).iterrows():
                        for seg in _extract_lines(row.geometry, origin):
                            c_barriers.append({"id": str(row["sourceId"]), "t": str(row["barrierType"]), "p": seg})

            c_lamps = []
            if l_sindex is not None:
                cand = lamps_gdf.iloc[list(l_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    c_lamps = [_xy_to_game(pt.x, pt.y, origin) for pt in cand[cand.geometry.within(cbox)].geometry]

            c_pois = []
            if p_sindex is not None:
                cand = pois_gdf.iloc[list(p_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    p_sel = cand[cand.geometry.within(cbox)]
                    seen_c_poi: set[tuple[str, int, int]] = set()
                    for _, row in p_sel.iterrows():
                        pt = row.geometry
                        x, y, z = projected_to_game(pt.x, pt.y, sample_elev_utm(pt.x, pt.y), origin)
                        k = (str(row["name"]).strip().lower(), round(x / 5), round(z / 5))
                        if k in seen_c_poi:
                            continue
                        seen_c_poi.add(k)
                        c_pois.append({
                            "id": str(row["sourceId"]),
                            "cat": str(row["category"]),
                            "n": str(row["name"]),
                            "cf": str(row["confidence"]),
                            "x": x,
                            "y": y,
                            "z": z,
                        })

            c_power_towers = []
            if pt_sindex is not None:
                cand = power_towers_gdf.iloc[list(pt_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    c_power_towers = [_xy_to_game(pt.x, pt.y, origin) for pt in cand[cand.geometry.within(cbox)].geometry]

            c_chimneys = []
            if ch_sindex is not None:
                cand = chimneys_gdf.iloc[list(ch_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    c_chimneys = [_xy_to_game(pt.x, pt.y, origin) for pt in cand[cand.geometry.within(cbox)].geometry]

            c_rail_platforms = []
            if rp_sindex is not None:
                cand = rail_platforms_gdf.iloc[list(rp_sindex.intersection(cbox_pad.bounds))]
                if not cand.empty:
                    for _, row in gpd.clip(cand, gpd.GeoSeries([cbox_pad], crs=cfg["targetCrs"])).iterrows():
                        g = row.geometry
                        if g.geom_type in ("Polygon", "MultiPolygon"):
                            for pr in _extract_poly_rings(g, origin):
                                c_rail_platforms.append({"id": str(row["sourceId"]), "type": "poly", "outer": pr["outer"]})
                        else:
                            for seg in _extract_lines(g, origin):
                                c_rail_platforms.append({"id": str(row["sourceId"]), "type": "line", "p": seg})

            c_level_crossings = []
            if lc_sindex is not None:
                cand = level_crossings_gdf.iloc[list(lc_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    c_level_crossings = [_xy_to_game(pt.x, pt.y, origin) for pt in cand[cand.geometry.within(cbox)].geometry]

            c_bus_stops = []
            if bs_sindex is not None:
                cand = bus_stops_gdf.iloc[list(bs_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    for _, row in cand[cand.geometry.within(cbox)].iterrows():
                        pt = row.geometry
                        pos2 = _xy_to_game(pt.x, pt.y, origin)
                        c_bus_stops.append({"p": pos2, "n": str(row["name"]) if row.get("name") is not None else None, "k": str(row.get("kind", "bus_stop"))})

            c_historic = []
            if hs_sindex is not None:
                cand = historic_sites_gdf.iloc[list(hs_sindex.intersection(cbox.bounds))]
                if not cand.empty:
                    for _, row in cand[cand.geometry.within(cbox)].iterrows():
                        pt = row.geometry
                        pos2 = _xy_to_game(pt.x, pt.y, origin)
                        c_historic.append({"p": pos2, "k": str(row.get("kind", "historic")), "n": str(row["name"]) if row.get("name") is not None else None})

            if not (c_roads or c_rails or c_buildings or c_water or c_waterways or c_landuse or c_trees or c_barriers or c_lamps or c_pois or c_power_towers or c_chimneys or c_rail_platforms or c_level_crossings or c_bus_stops or c_historic):
                continue

            key = f"{cx}_{cz}"
            chunk_payload = {
                "key": key,
                "cx": cx,
                "cz": cz,
                "chunkSizeMeters": chunk_size,
                "boundsGame": {"minX": x0, "maxX": x0 + chunk_size, "minZ": z0, "maxZ": z0 + chunk_size},
                "roads": c_roads,
                "rails": c_rails,
                "buildings": c_buildings,
                "water": c_water,
                "waterways": c_waterways,
                "landuse": c_landuse,
                "trees": c_trees,
                "barriers": c_barriers,
                "lamps": c_lamps,
                "pois": c_pois,
                "powerTowers": c_power_towers,
                "chimneys": c_chimneys,
                "railPlatforms": c_rail_platforms,
                "levelCrossings": c_level_crossings,
                "busStops": c_bus_stops,
                "historicSites": c_historic,
            }
            write_json(runtime_dir / f"chunks/{key}.json", chunk_payload, indent=None)

            slice_totals["roads"] += len(c_roads)
            slice_totals["rails"] += len(c_rails)
            slice_totals["buildings"] += len(c_buildings)
            slice_totals["waterPolys"] += len(c_water)
            slice_totals["waterways"] += len(c_waterways)
            slice_totals["landuse"] += len(c_landuse)
            slice_totals["trees"] += len(c_trees)
            slice_totals["barriers"] += len(c_barriers)
            slice_totals["lamps"] += len(c_lamps)
            slice_totals["pois"] += len(c_pois)
            slice_totals["powerTowers"] += len(c_power_towers)
            slice_totals["chimneys"] += len(c_chimneys)
            slice_totals["railPlatforms"] += len(c_rail_platforms)
            slice_totals["levelCrossings"] += len(c_level_crossings)
            slice_totals["busStops"] += len(c_bus_stops)
            slice_totals["historicSites"] += len(c_historic)

            slice_chunks_meta.append({
                "key": key,
                "cx": cx,
                "cz": cz,
                "file": f"chunks/{key}.json",
                "counts": {
                    "roads": len(c_roads),
                    "buildings": len(c_buildings),
                    "water": len(c_water),
                    "landuse": len(c_landuse),
                    "pois": len(c_pois),
                },
            })

    chunk_index = {
        "chunkSizeMeters": chunk_size,
        "sliceLabel": export_label,
        "sliceHalfExtentMeters": slice_half,
        "fullUpazilaExport": full_mode,
        "chunkCount": len(slice_chunks_meta),
        "totals": slice_totals,
        "chunks": slice_chunks_meta,
    }
    write_json(runtime_dir / "chunks/index.json", chunk_index, indent=None)

    overview = {
        "generatedAt": utc_now_iso(),
        "crs": cfg["targetCrs"],
        "verticalDatum": cfg["verticalDatum"],
        "origin": origin,
        "majorRoads": ov_roads,
        "rails": ov_rails,
        "water": ov_water,
        "waterways": ov_waterways,
        "pois": ov_pois,
        "places": ov_places,
    }
    write_json(runtime_dir / "overview.json", overview, indent=None)

    write_json(inter_dir / "export_summary.json", {
        "generatedAt": utc_now_iso(),
        "terrainChunks": len(terrain_chunks_meta),
        "verticalSliceChunks": len(slice_chunks_meta),
        "sliceTotals": slice_totals,
        "overviewCounts": {
            "majorRoads": len(ov_roads),
            "rails": len(ov_rails),
            "water": len(ov_water),
            "waterways": len(ov_waterways),
            "pois": len(ov_pois),
            "places": len(ov_places),
        },
    })
    print(f"  Exported {len(slice_chunks_meta)} vertical-slice chunks -> {slice_totals}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
