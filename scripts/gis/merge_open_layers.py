"""Merge Overture Maps (OSM + Google Open Buildings + Microsoft ML), ESRI 2023 10m, and JRC GSW v1.4.

Produces deduplicated merged GeoPackages under data/intermediate/ while preserving OSM priority:
  - buildings_merged.gpkg   (OSM first, then non-overlapping Overture/Google/Microsoft footprints w/ heights)
  - roads_merged.gpkg       (OSM + LGED first, then unique Overture transportation segments)
  - water_polys_merged.gpkg (OSM first, then Overture water, ESA WorldCover 2021, JRC GSW >= 50%, ESRI 2023 water)
  - waterways_merged.gpkg   (OSM first, then unique Overture linear waterways)
  - landuse_merged.gpkg     (OSM first, then unique Overture land_use/land_cover natural/park/forest/farmland polygons)
Also updates terrain/worldcover.png + map-basemap.webp fusing ESRI 2023 10m updates onto ESA WorldCover 2021!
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
from shapely.geometry import LineString, MultiLineString, shape
from shapely.ops import unary_union
from shapely.prepared import prep

from common import load_config, read_json, resolve_repo_path, utc_now_iso, write_json

OVERTURE_ROAD_MAP: dict[str, tuple[str, float, str]] = {
    "motorway": ("national_highway", 14.0, "major"),
    "trunk": ("national_highway", 12.0, "major"),
    "primary": ("regional_highway", 9.0, "major"),
    "secondary": ("zila_road", 7.5, "major"),
    "tertiary": ("upazila_road", 5.8, "major"),
    "unclassified": ("union_or_local_road", 4.6, "local"),
    "residential": ("residential_street", 4.4, "local"),
    "living_street": ("residential_street", 4.0, "local"),
    "service": ("service_road", 3.4, "local"),
    "track": ("village_track", 2.8, "local"),
    "footway": ("path", 1.8, "local"),
    "path": ("path", 1.6, "local"),
    "pedestrian": ("pedestrian_way", 3.2, "local"),
    "cycleway": ("path", 2.0, "local"),
    "bridleway": ("path", 2.0, "local"),
}

CLASS_HEIGHT_DEFAULTS: dict[str, tuple[float, int]] = {
    "mosque": (8.5, 2),
    "temple": (7.0, 2),
    "school": (9.6, 3),
    "college": (12.0, 4),
    "university": (14.0, 4),
    "hospital": (13.0, 4),
    "civic": (10.5, 3),
    "commercial": (11.5, 3),
    "retail": (8.0, 2),
    "industrial": (7.5, 2),
    "warehouse": (7.0, 1),
    "shed": (3.4, 1),
    "hut": (3.2, 1),
    "house": (5.2, 1),
    "apartments": (14.5, 4),
    "residential": (6.2, 2),
}

OVERTURE_LANDUSE_MAP: dict[str, str] = {
    "park": "park",
    "forest": "forest",
    "wood": "wood",
    "orchard": "orchard",
    "farmland": "farmland",
    "agriculture": "farmland",
    "farmyard": "farmyard",
    "meadow": "meadow",
    "grass": "grass",
    "grassland": "grass",
    "pitch": "pitch",
    "stadium": "stadium",
    "playground": "playground",
    "recreation_ground": "recreation_ground",
    "cemetery": "cemetery",
    "grave_yard": "grave_yard",
    "wetland": "wetland",
    "sand": "sand",
    "village_green": "village_green",
    "education": "education",
    "school": "education",
    "college": "education",
    "university": "education",
}


def _normalize_src(ds: str) -> str:
    s = str(ds or "").lower()
    if "google" in s:
        return "google_open_buildings"
    if "microsoft" in s:
        return "microsoft_ml"
    if "osm" in s or "openstreetmap" in s:
        return "osm"
    return "overture"


def _estimate_building_height(area_m2: float, bclass: str, raw_h, raw_floors) -> tuple[float, int, str, str]:
    try:
        if raw_h is not None and math.isfinite(float(raw_h)) and 2.0 <= float(raw_h) <= 120.0:
            hv = round(float(raw_h), 2)
            return hv, max(1, int(round(hv / 3.2))), "overture_height", "high"
    except (TypeError, ValueError):
        pass
    try:
        if raw_floors is not None and math.isfinite(float(raw_floors)) and 1 <= float(raw_floors) <= 40:
            lv = int(round(float(raw_floors)))
            return round(lv * 3.2, 2), lv, "estimated_from_overture_floors", "medium"
    except (TypeError, ValueError):
        pass
    bc = str(bclass or "yes").lower()
    if bc in CLASS_HEIGHT_DEFAULTS:
        h, lv = CLASS_HEIGHT_DEFAULTS[bc]
        return h, lv, "estimated_from_class", "low"
    # Footprint-area heuristic for rural Bangladesh vs dense multi-story town plots
    if area_m2 < 45:
        return 3.4, 1, "estimated_from_area", "low"
    if area_m2 < 120:
        return 4.6, 1, "estimated_from_area", "low"
    if area_m2 < 260:
        return 6.8, 2, "estimated_from_area", "low"
    return 9.8, 3, "estimated_from_area", "low"


def merge_buildings(inter_dir: Path, raw_dir: Path, target_crs: str, upazila_geom, buffer_geom) -> dict:
    osm = gpd.read_file(inter_dir / "buildings_clipped.gpkg").to_crs(target_crs)
    ov_path = raw_dir / "overture/buildings.gpkg"
    if not ov_path.exists():
        osm.to_file(inter_dir / "buildings_merged.gpkg", driver="GPKG")
        return {"osm": len(osm), "added": 0}

    print(f"Merging Overture buildings into {len(osm):,} OSM buildings...")
    ov = gpd.read_file(ov_path).to_crs(target_crs)
    ov = gpd.clip(ov, gpd.GeoSeries([buffer_geom], crs=target_crs))
    ov = ov[ov.geometry.geom_type.isin(["Polygon", "MultiPolygon"]) & ~ov.geometry.is_empty].copy()
    ov["area_m2"] = ov.geometry.area
    ov = ov[ov["area_m2"] >= 8.0].copy()

    # Build spatial index on OSM buildings to reject any Overture footprint overlapping >= 22% with OSM
    sidx = osm.sindex
    added_rows = []
    skipped_overlap = 0
    src_counts: dict[str, int] = {}
    height_upgrades = 0

    for _, row in ov.iterrows():
        geom = row.geometry
        if not geom.is_valid:
            geom = geom.buffer(0)
        if geom.is_empty or geom.area < 8.0:
            continue
        cands = list(sidx.intersection(geom.bounds))
        overlap_ratio = 0.0
        best_osm_idx = None
        if cands:
            for ci in cands:
                og = osm.geometry.iloc[ci]
                if not og.intersects(geom):
                    continue
                inter_a = og.intersection(geom).area
                r = inter_a / min(geom.area, max(1.0, og.area))
                if r > overlap_ratio:
                    overlap_ratio = r
                    best_osm_idx = osm.index[ci]
        if overlap_ratio >= 0.22:
            # Upgrade OSM building height if OSM used class fallback & Overture has real height/floors!
            if best_osm_idx is not None and str(osm.at[best_osm_idx, "heightSource"]) == "estimated_from_class":
                oh = row.get("height")
                ofl = row.get("num_floors")
                try:
                    if oh is not None and math.isfinite(float(oh)) and 2.5 <= float(oh) <= 100.0:
                        osm.at[best_osm_idx, "heightM"] = round(float(oh), 2)
                        osm.at[best_osm_idx, "heightSource"] = "overture_height"
                        osm.at[best_osm_idx, "confidence"] = "high"
                        height_upgrades += 1
                    elif ofl is not None and math.isfinite(float(ofl)) and 1 <= float(ofl) <= 40:
                        lv = int(round(float(ofl)))
                        osm.at[best_osm_idx, "heightM"] = round(lv * 3.2, 2)
                        osm.at[best_osm_idx, "levels"] = lv
                        osm.at[best_osm_idx, "heightSource"] = "estimated_from_overture_floors"
                        osm.at[best_osm_idx, "confidence"] = "medium"
                        height_upgrades += 1
                except (TypeError, ValueError):
                    pass
            skipped_overlap += 1
            continue

        norm_src = _normalize_src(row.get("src_dataset"))
        bclass = str(row.get("bclass") or "yes")
        h_m, lv, h_src, conf = _estimate_building_height(geom.area, bclass, row.get("height"), row.get("num_floors"))
        nm = row.get("name")
        nm_str = None if nm is None or str(nm).strip().lower() in ("", "nan", "none") else str(nm).strip()
        src_counts[norm_src] = src_counts.get(norm_src, 0) + 1
        added_rows.append({
            "source": norm_src,
            "sourceId": f"{norm_src}:{row['id']}",
            "buildingClass": bclass,
            "name": nm_str,
            "nameBn": None,
            "heightM": h_m,
            "levels": lv,
            "heightSource": h_src,
            "confidence": conf,
            "roofShape": str(row.get("roof_shape")) if row.get("roof_shape") not in (None, "nan") else None,
            "isPart": False,
            "inUpazila": bool(geom.intersects(upazila_geom)),
            "geometry": geom,
        })

    if added_rows:
        add_gdf = gpd.GeoDataFrame(added_rows, crs=target_crs)
        merged = gpd.GeoDataFrame(gpd.pd.concat([osm, add_gdf], ignore_index=True), crs=target_crs)
    else:
        merged = osm

    # Ensure mosque footprints matched to verified mosque POIs keep buildingClass='mosque'
    pois_path = inter_dir / "pois_merged.gpkg"
    if pois_path.exists() and not merged.empty:
        p_gdf = gpd.read_file(pois_path).to_crs(target_crs)
        m_pois = p_gdf[
            (p_gdf["category"] == "place_of_worship")
            & p_gdf["name"].astype(str).str.lower().apply(
                lambda s: any(k in s for k in ("mosque", "masjid", "mosjid", "মসজিদ"))
            )
        ]
        if not m_pois.empty:
            msidx = merged.sindex
            promoted = 0
            for mpt in m_pois.geometry:
                cands = list(msidx.intersection(mpt.buffer(20.0).bounds))
                if not cands:
                    continue
                dists = merged.iloc[cands].geometry.distance(mpt)
                bp = int(dists.argmin())
                if float(dists.iloc[bp]) <= 20.0:
                    il = merged.index[cands[bp]]
                    if str(merged.at[il, "buildingClass"]) in ("yes", "house", "residential"):
                        merged.at[il, "buildingClass"] = "mosque"
                        promoted += 1
            if promoted:
                print(f"  Promoted {promoted} mosque building footprints matched to verified mosque POIs.")

    merged.to_file(inter_dir / "buildings_merged.gpkg", driver="GPKG")
    print(f"  Buildings merged: {len(osm):,} OSM + {len(added_rows):,} new ({src_counts}), {skipped_overlap:,} dupes skipped, {height_upgrades:,} OSM heights upgraded!")
    return {
        "osm": int(len(osm)),
        "added": int(len(added_rows)),
        "skippedOverlap": int(skipped_overlap),
        "osmHeightsUpgraded": int(height_upgrades),
        "addedBySource": src_counts,
        "total": int(len(merged)),
    }


def merge_roads(inter_dir: Path, raw_dir: Path, target_crs: str, upazila_geom, buffer_geom) -> dict:
    base_path = inter_dir / "roads_merged.gpkg"
    base = gpd.read_file(base_path).to_crs(target_crs)
    # Remove previous overture rows if re-running idempotently
    base = base[base["source"].isin(["osm", "lged"])].copy()
    ov_path = raw_dir / "overture/roads.gpkg"
    if not ov_path.exists():
        return {"base": int(len(base)), "added": 0, "total": int(len(base))}

    print(f"Merging Overture transportation into {len(base):,} OSM+LGED roads...")
    ov = gpd.read_file(ov_path).to_crs(target_crs)
    ov = ov[ov["subtype"] == "road"].copy()
    ov = gpd.clip(ov, gpd.GeoSeries([buffer_geom], crs=target_crs))
    ov = ov[ov.geometry.geom_type.isin(["LineString", "MultiLineString"]) & ~ov.geometry.is_empty].copy()

    # Fast 10 m overlap dedup using spatial index (avoids giant union intersection overhead!)
    r_sidx = base.sindex
    added_rows = []
    skipped = 0
    added_km = 0.0
    for _, row in ov.iterrows():
        g = row.geometry
        if g.length < 8.0:
            continue
        cands = list(r_sidx.intersection(g.buffer(10.0).bounds))
        if cands:
            local_buf = unary_union(base.geometry.iloc[cands].buffer(10.0))
            if local_buf.contains(g):
                skipped += 1
                continue
            if local_buf.intersects(g) and g.intersection(local_buf).length / g.length >= 0.55:
                skipped += 1
                continue
        rclass = str(row.get("rclass") or "unclassified").lower()
        norm_cls, est_w, prio = OVERTURE_ROAD_MAP.get(rclass, ("union_or_local_road", 4.2, "local"))
        nm = row.get("name")
        nm_str = None if nm is None or str(nm).strip().lower() in ("", "nan", "none") else str(nm).strip()
        added_km += g.length / 1000.0
        added_rows.append({
            "source": "overture",
            "sourceId": f"overture:road/{row['id']}",
            "osmHighway": rclass,
            "roadClass": norm_cls,
            "priority": prio,
            "name": nm_str,
            "nameBn": None,
            "ref": None,
            "widthM": est_w,
            "widthSource": "estimated_from_class",
            "surface": "paved" if norm_cls in ("national_highway", "regional_highway", "zila_road", "upazila_road", "residential_street") else "unpaved",
            "access": None,
            "oneway": None,
            "bridge": False,
            "tunnel": False,
            "layer": 0,
            "osmTimestamp": None,
            "confidence": "overture_transportation",
            "inUpazila": bool(g.intersects(upazila_geom)),
            "geometry": g,
        })

    if added_rows:
        merged = gpd.GeoDataFrame(gpd.pd.concat([base, gpd.GeoDataFrame(added_rows, crs=target_crs)], ignore_index=True), crs=target_crs)
    else:
        merged = base
    merged.to_file(inter_dir / "roads_merged.gpkg", driver="GPKG")
    print(f"  Roads merged: {len(base):,} OSM+LGED + {len(added_rows):,} Overture ({added_km:.1f} km), skipped {skipped:,} dupes!")
    return {"base": int(len(base)), "added": int(len(added_rows)), "addedKm": round(added_km, 2), "skipped": int(skipped), "total": int(len(merged))}


def merge_water_and_waterways(inter_dir: Path, raw_dir: Path, target_crs: str, upazila_geom, buffer_geom) -> dict:
    osm_wat = gpd.read_file(inter_dir / "water_polys_clipped.gpkg").to_crs(target_crs)
    if "source" not in osm_wat.columns:
        osm_wat["source"] = "osm"
    osm_ww = gpd.read_file(inter_dir / "waterways_clipped.gpkg").to_crs(target_crs)
    if "source" not in osm_ww.columns:
        osm_ww["source"] = "osm"

    # Maintain fast list of geometries + STRtree-friendly local difference checks (zero z-fighting!)
    existing_geoms = [g.buffer(1.2) for g in osm_wat.geometry if g is not None and not g.is_empty]
    from shapely.strtree import STRtree

    def _diff_against(geoms_list: list, tree: STRtree | None, g):
        if tree is None:
            return g
        hits = tree.query(g)
        if len(hits) == 0:
            return g
        near = [geoms_list[int(hi)] for hi in hits if geoms_list[int(hi)].intersects(g)]
        if not near:
            return g
        return g.difference(unary_union(near)).buffer(0)

    extra_wat_rows = []
    extra_ww_rows = []
    added_by_src: dict[str, int] = {}
    cur_tree = STRtree(existing_geoms) if existing_geoms else None

    # 1. Overture base/water (both polygons and linear waterways!)
    ov_wat_path = raw_dir / "overture/water.gpkg"
    if ov_wat_path.exists():
        ovw = gpd.read_file(ov_wat_path).to_crs(target_crs)
        ovw = gpd.clip(ovw, gpd.GeoSeries([buffer_geom], crs=target_crs))
        ovw = ovw[~ovw.geometry.is_empty].copy()
        ov_polys = ovw[ovw.geometry.geom_type.isin(["Polygon", "MultiPolygon"])]
        ov_lines = ovw[ovw.geometry.geom_type.isin(["LineString", "MultiLineString"])]

        ov_new_geoms = []
        for _, row in ov_polys.iterrows():
            g = row.geometry.buffer(0)
            if g.is_empty or g.area < 40.0:
                continue
            g = _diff_against(existing_geoms, cur_tree, g)
            if g.is_empty or g.area < 40.0 or g.geom_type not in ("Polygon", "MultiPolygon"):
                continue
            ov_new_geoms.append(g.buffer(1.0))
            added_by_src["overture_water"] = added_by_src.get("overture_water", 0) + 1
            extra_wat_rows.append({
                "source": "overture",
                "sourceId": f"overture:water/{row['id']}",
                "waterType": str(row.get("wclass") or "pond"),
                "name": str(row.get("name")) if row.get("name") not in (None, "nan") else None,
                "nameBn": None,
                "inUpazila": bool(g.intersects(upazila_geom)),
                "geometry": g,
            })
        if ov_new_geoms:
            existing_geoms.extend(ov_new_geoms)
            cur_tree = STRtree(existing_geoms)

        # Linear waterways from Overture (spatial-indexed dedup against OSM waterways)
        ww_sidx = osm_ww.sindex if len(osm_ww) else None
        for _, row in ov_lines.iterrows():
            g = row.geometry
            if g.length < 15.0:
                continue
            if ww_sidx is not None:
                cands = list(ww_sidx.intersection(g.buffer(15.0).bounds))
                if cands:
                    lb = unary_union(osm_ww.geometry.iloc[cands].buffer(15.0))
                    if lb.contains(g) or (lb.intersects(g) and g.intersection(lb).length / g.length >= 0.55):
                        continue
            wt = str(row.get("wclass") or "stream").lower()
            w_m = 22.0 if wt == "river" else 10.0 if wt == "canal" else 5.0 if wt == "stream" else 3.0
            added_by_src["overture_waterway"] = added_by_src.get("overture_waterway", 0) + 1
            extra_ww_rows.append({
                "source": "overture",
                "sourceId": f"overture:ww/{row['id']}",
                "waterwayType": wt,
                "name": str(row.get("name")) if row.get("name") not in (None, "nan") else None,
                "widthM": w_m,
                "inUpazila": bool(g.intersects(upazila_geom)),
                "geometry": g,
            })

    # 2. Existing ESA WorldCover 2021 extra water polygons
    wc_wat_path = inter_dir / "water_worldcover_extra.gpkg"
    if wc_wat_path.exists():
        wcw = gpd.read_file(wc_wat_path).to_crs(target_crs)
        wc_new = []
        for _, row in wcw.iterrows():
            g = _diff_against(existing_geoms, cur_tree, row.geometry.buffer(0))
            if g.is_empty or g.area < 200.0 or g.geom_type not in ("Polygon", "MultiPolygon"):
                continue
            wc_new.append(g.buffer(1.0))
            added_by_src["esa_worldcover_water"] = added_by_src.get("esa_worldcover_water", 0) + 1
            extra_wat_rows.append({
                "source": "esa_worldcover_2021",
                "sourceId": str(row["sourceId"]),
                "waterType": str(row["waterType"]),
                "name": None,
                "nameBn": None,
                "inUpazila": bool(g.intersects(upazila_geom)),
                "geometry": g,
            })
        if wc_new:
            existing_geoms.extend(wc_new)
            cur_tree = STRtree(existing_geoms)

    # 3. JRC Global Surface Water v1.4 (occurrence >= 50% persistent water = real rivers/beels/large ponds!)
    jrc_path = raw_dir / "jrc_gsw/jrc_occurrence_feni.tif"
    if jrc_path.exists():
        with rasterio.open(jrc_path) as src:
            occ = src.read(1)
            j_tf = src.transform
            j_crs = src.crs
        mask = ((occ >= 50) & (occ <= 100)).astype(np.uint8)
        j_rows = []
        for i, (gdict, _) in enumerate(shapes(mask, mask=(mask == 1), transform=j_tf)):
            g = gpd.GeoSeries([shape(gdict)], crs=j_crs).to_crs(target_crs).iloc[0].buffer(0)
            if g.is_empty or g.area < 400.0 or not g.intersects(buffer_geom):
                continue
            g = _diff_against(existing_geoms, cur_tree, g.intersection(buffer_geom).buffer(0))
            if g.is_empty or g.area < 350.0:
                continue
            g = g.simplify(4.0, preserve_topology=True).buffer(0)
            if g.is_empty or g.geom_type not in ("Polygon", "MultiPolygon"):
                continue
            j_rows.append(g.buffer(1.0))
            added_by_src["jrc_gsw_water"] = added_by_src.get("jrc_gsw_water", 0) + 1
            extra_wat_rows.append({
                "source": "jrc_gsw_v1_4",
                "sourceId": f"jrc:water/{i}",
                "waterType": "river" if g.area > 12000 else "pond",
                "name": None,
                "nameBn": None,
                "inUpazila": bool(g.intersects(upazila_geom)),
                "geometry": g,
            })
        if j_rows:
            existing_geoms.extend(j_rows)
            cur_tree = STRtree(existing_geoms)

    # 4. ESRI 2023 10 m Land Cover water (class == 1) for ponds/channels new since 2021
    esri_path = raw_dir / "esri_lulc/esri_2023_10m_feni.tif"
    if esri_path.exists():
        with rasterio.open(esri_path) as src:
            e_arr = src.read(1)
            e_tf = src.transform
            e_crs = src.crs
        mask = (e_arr == 1).astype(np.uint8)
        for i, (gdict, _) in enumerate(shapes(mask, mask=(mask == 1), transform=e_tf)):
            g = gpd.GeoSeries([shape(gdict)], crs=e_crs).to_crs(target_crs).iloc[0].buffer(0)
            if g.is_empty or g.area < 250.0 or not g.intersects(buffer_geom):
                continue
            g = _diff_against(existing_geoms, cur_tree, g.intersection(buffer_geom).buffer(0))
            if g.is_empty or g.area < 220.0:
                continue
            g = g.buffer(3.5, join_style=1).buffer(-3.5, join_style=1).simplify(2.5, preserve_topology=True).buffer(0)
            if g.is_empty or g.area < 220.0 or g.geom_type not in ("Polygon", "MultiPolygon"):
                continue
            added_by_src["esri_2023_water"] = added_by_src.get("esri_2023_water", 0) + 1
            extra_wat_rows.append({
                "source": "esri_lulc_2023",
                "sourceId": f"esri:water/{i}",
                "waterType": "river" if g.area > 12000 else "pond",
                "name": None,
                "nameBn": None,
                "inUpazila": bool(g.intersects(upazila_geom)),
                "geometry": g,
            })

    merged_wat = (
        gpd.GeoDataFrame(gpd.pd.concat([osm_wat, gpd.GeoDataFrame(extra_wat_rows, crs=target_crs)], ignore_index=True), crs=target_crs)
        if extra_wat_rows
        else osm_wat
    )
    merged_wat.to_file(inter_dir / "water_polys_merged.gpkg", driver="GPKG")

    merged_ww = (
        gpd.GeoDataFrame(gpd.pd.concat([osm_ww, gpd.GeoDataFrame(extra_ww_rows, crs=target_crs)], ignore_index=True), crs=target_crs)
        if extra_ww_rows
        else osm_ww
    )
    merged_ww.to_file(inter_dir / "waterways_merged.gpkg", driver="GPKG")

    print(f"  Water merged: {len(osm_wat):,} OSM + {len(extra_wat_rows):,} extra ({added_by_src}) | Waterways: {len(osm_ww):,} OSM + {len(extra_ww_rows):,} Overture")
    return {
        "waterPolysOsm": int(len(osm_wat)),
        "waterPolysTotal": int(len(merged_wat)),
        "waterAreaHa": round(float(merged_wat.geometry.area.sum() / 10000.0), 1),
        "waterwaysOsm": int(len(osm_ww)),
        "waterwaysTotal": int(len(merged_ww)),
        "waterwaysKm": round(float(merged_ww.geometry.length.sum() / 1000.0), 1),
        "addedBySource": added_by_src,
    }


def merge_landuse_and_fuse_raster(inter_dir: Path, raw_dir: Path, runtime_dir: Path, target_crs: str, upazila_geom, buffer_geom) -> dict:
    osm_lu = gpd.read_file(inter_dir / "landuse_clipped.gpkg").to_crs(target_crs)
    if "source" not in osm_lu.columns:
        osm_lu["source"] = "osm"
    extra_lu = []

    ov_lu_path = raw_dir / "overture/land_use.gpkg"
    if ov_lu_path.exists():
        ovlu = gpd.read_file(ov_lu_path).to_crs(target_crs)
        ovlu = gpd.clip(ovlu, gpd.GeoSeries([buffer_geom], crs=target_crs))
        osm_buf = prep(unary_union(osm_lu.geometry.buffer(0))) if len(osm_lu) else None
        for _, row in ovlu.iterrows():
            raw_cls = str(row.get("lclass") or row.get("subtype") or "").lower()
            mapped = OVERTURE_LANDUSE_MAP.get(raw_cls)
            if not mapped:
                continue
            g = row.geometry.buffer(0)
            if g.is_empty or g.area < 150.0 or g.geom_type not in ("Polygon", "MultiPolygon"):
                continue
            if osm_buf and osm_buf.contains(g.representative_point()):
                continue
            extra_lu.append({
                "source": "overture",
                "sourceId": f"overture:lu/{row['id']}",
                "landuseClass": mapped,
                "name": str(row.get("name")) if row.get("name") not in (None, "nan") else None,
                "inUpazila": bool(g.intersects(upazila_geom)),
                "geometry": g,
            })

    merged_lu = (
        gpd.GeoDataFrame(gpd.pd.concat([osm_lu, gpd.GeoDataFrame(extra_lu, crs=target_crs)], ignore_index=True), crs=target_crs)
        if extra_lu
        else osm_lu
    )
    merged_lu.to_file(inter_dir / "landuse_merged.gpkg", driver="GPKG")

    # Fuse ESRI 2023 10m updates onto ESA WorldCover 2021 10m runtime raster (preserving exact byte codes!)
    wc_utm = inter_dir / "worldcover_utm46n_10m.tif"
    esri_path = raw_dir / "esri_lulc/esri_2023_10m_feni.tif"
    fused_updates = 0
    if wc_utm.exists() and esri_path.exists():
        with rasterio.open(wc_utm) as wsrc:
            wc_arr = wsrc.read(1)
            tf = wsrc.transform
            w_h, w_w = wc_arr.shape
        esri_arr = np.zeros((w_h, w_w), dtype=np.uint8)
        with rasterio.open(esri_path) as esrc:
            reproject(
                source=rasterio.band(esrc, 1),
                destination=esri_arr,
                src_transform=esrc.transform,
                src_crs=esrc.crs,
                dst_transform=tf,
                dst_crs=target_crs,
                resampling=Resampling.nearest,
                dst_nodata=0,
            )
        # Apply 2023 ESRI updates where WorldCover 2021 was grassland/bare/cropland/nodata
        # ESRI: 1=Water, 2=Trees, 5=Crops, 7=Built, 11=Rangeland
        upd_water = (esri_arr == 1) & (wc_arr != 80)
        upd_built = (esri_arr == 7) & np.isin(wc_arr, [0, 30, 40, 60])
        upd_trees = (esri_arr == 2) & np.isin(wc_arr, [0, 30, 60])
        fused = wc_arr.copy()
        fused[upd_water] = 80
        fused[upd_built] = 50
        fused[upd_trees] = 10
        fused_updates = int(upd_water.sum() + upd_built.sum() + upd_trees.sum())

        terrain_dir = runtime_dir / "terrain"
        Image.fromarray(fused, mode="L").save(terrain_dir / "worldcover.png", optimize=True)
        meta = read_json(terrain_dir / "worldcover-meta.json")
        meta["source"] = "ESA WorldCover 10m 2021 v200 + Esri/IO 10m Annual Land Cover 2023 (CC BY 4.0)"
        meta["esri2023PixelsUpdated"] = fused_updates
        meta["pngBytes"] = (terrain_dir / "worldcover.png").stat().st_size
        write_json(terrain_dir / "worldcover-meta.json", meta)

        # Regenerate hillshaded map-basemap.webp from fused 2023 land cover
        class_rgb = {
            0: (0, 0, 0), 10: (28, 108, 48), 20: (102, 138, 62), 30: (126, 172, 82),
            40: (184, 174, 96), 50: (174, 162, 148), 60: (188, 172, 140),
            80: (32, 118, 184), 90: (58, 152, 142), 95: (22, 92, 68),
        }
        rgb = np.zeros((w_h, w_w, 3), dtype=np.uint8)
        for code, col in class_rgb.items():
            rgb[fused == code] = col
        dem_path = inter_dir / "dem_utm46n.tif"
        if dem_path.exists():
            dem_10m = np.zeros((w_h, w_w), dtype=np.float32)
            with rasterio.open(dem_path) as dsrc:
                reproject(
                    source=rasterio.band(dsrc, 1), destination=dem_10m,
                    src_transform=dsrc.transform, src_crs=dsrc.crs,
                    dst_transform=tf, dst_crs=target_crs,
                    resampling=Resampling.bilinear, dst_nodata=0.0,
                )
            gy, gx = np.gradient(dem_10m, 10.0)
            shade = 1.0 + np.clip((-gx * 0.7 - gy * 0.7) * 0.045, -0.22, 0.22)
            rgb = np.clip(rgb.astype(np.float32) * shade[..., None], 0, 255).astype(np.uint8)
        Image.fromarray(rgb, mode="RGB").resize((w_w // 2, w_h // 2), Image.Resampling.BILINEAR).save(
            runtime_dir / "map-basemap.webp", "WEBP", quality=78
        )
        bm_meta = read_json(runtime_dir / "map-basemap-meta.json")
        bm_meta["bytes"] = (runtime_dir / "map-basemap.webp").stat().st_size
        write_json(runtime_dir / "map-basemap-meta.json", bm_meta)

    print(f"  Landuse merged: {len(osm_lu):,} OSM + {len(extra_lu):,} Overture | ESRI 2023 raster pixels fused: {fused_updates:,}")
    return {"landuseOsm": int(len(osm_lu)), "landuseAdded": int(len(extra_lu)), "landuseTotal": int(len(merged_lu)), "esri2023PixelsUpdated": fused_updates}


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    runtime_dir = resolve_repo_path(cfg["paths"]["runtimeDir"])
    target_crs = cfg["targetCrs"]

    upazila_geom = gpd.read_file(inter_dir / "boundary_upazila.gpkg").to_crs(target_crs).geometry.union_all().buffer(0)
    buffer_geom = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg").to_crs(target_crs).geometry.union_all().buffer(0)

    report = {
        "generatedAt": utc_now_iso(),
        "buildings": merge_buildings(inter_dir, raw_dir, target_crs, upazila_geom, buffer_geom),
        "roads": merge_roads(inter_dir, raw_dir, target_crs, upazila_geom, buffer_geom),
        "water": merge_water_and_waterways(inter_dir, raw_dir, target_crs, upazila_geom, buffer_geom),
        "landuse": merge_landuse_and_fuse_raster(inter_dir, raw_dir, runtime_dir, target_crs, upazila_geom, buffer_geom),
    }
    write_json(inter_dir / "open_layers_merge_report.json", report)
    print("\nAll open vector + raster layers merged cleanly.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
