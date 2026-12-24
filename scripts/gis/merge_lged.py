"""Integrate and deduplicate HDX LGED rural roads, education facilities, and health facilities (BUTM 2010 -> EPSG:32646).

Preserves source IDs, rural road classes (Upazila/Union/Village Road A/B), Pucca/Katcha surfaces,
and crest widths. Appends only LGED segments/POIs not already represented within a metric buffer of OSM.
"""

from __future__ import annotations

import math
import sys
from pathlib import Path
from typing import Any

import geopandas as gpd
from shapely.ops import unary_union

from common import load_config, resolve_repo_path, sha256_file, utc_now_iso, write_json

LGED_CLASS_MAP: dict[str, tuple[str, float, str]] = {
    "National Highway": ("national_highway", 12.0, "major"),
    "Regional Highway": ("regional_highway", 9.0, "major"),
    "Zila Road": ("zila_road", 7.2, "major"),
    "Upazila Road": ("upazila_road", 5.5, "major"),
    "Union Road": ("union_or_local_road", 4.5, "local"),
    "Village Road A": ("village_road_a", 3.6, "local"),
    "Village Road B": ("village_road_b", 3.0, "local"),
}


def _surface_from_lged(road_type: Any) -> str:
    s = str(road_type or "").strip().lower()
    if "pucca" in s or "paved" in s or "bc" in s or "rcc" in s:
        return "paved"
    return "unpaved"


def _width_from_lged(val: Any, default_w: float) -> tuple[float, str]:
    try:
        w = float(val)
        if math.isfinite(w) and 1.2 <= w <= 30.0:
            return round(w, 2), "verified_lged_crestwidth"
    except (TypeError, ValueError):
        pass
    return default_w, "estimated_from_class"


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    target_crs = cfg["targetCrs"]

    lged_roads_shp = raw_dir / "lged/roads/bgd_trs_roads_lged.shp"
    lged_edu_shp = raw_dir / "lged/education/bgd_poi_educationfacilities_lged.shp"
    lged_health_shp = raw_dir / "lged/health/bgd_poi_healthfacilities_lged.shp"

    if not lged_roads_shp.exists():
        print("LGED roads shapefile not present; skipping merge_lged.py.")
        return 0

    upazila = gpd.read_file(inter_dir / "boundary_upazila.gpkg").to_crs(target_crs)
    upazila_geom = upazila.geometry.union_all().buffer(0)
    buffer_geom = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg").to_crs(target_crs).geometry.union_all()
    buf_gs = gpd.GeoSeries([buffer_geom], crs=target_crs)

    osm_roads = gpd.read_file(inter_dir / "roads_clipped.gpkg").to_crs(target_crs)
    # Remove any prior LGED rows if re-running idempotently
    osm_only_roads = osm_roads[osm_roads["source"] == "osm"].copy()

    # Read LGED roads strictly in Feni WGS84 bbox, verify CRS, reproject to EPSG:32646, clip to buffer
    lged_wgs = gpd.read_file(lged_roads_shp, bbox=(91.28, 22.88, 91.54, 23.10))
    if lged_wgs.crs is None:
        raise RuntimeError("LGED roads shapefile lacks CRS metadata (.prj)")
    lged_utm = lged_wgs.to_crs(target_crs)
    lged_clipped = gpd.clip(lged_utm, buf_gs)
    lged_clipped = lged_clipped[lged_clipped.geometry.geom_type.isin(["LineString", "MultiLineString"])].copy()

    # Build 12 m buffer around OSM roads for metric overlap deduplication
    print(f"Deduplicating {len(lged_clipped):,} LGED roads against {len(osm_only_roads):,} OSM roads (12 m tolerance)...")
    osm_buf_union = unary_union(osm_only_roads.geometry.buffer(12.0))

    # Build endpoint KD-tree/index of OSM vertices for clean topological snapping (25 m max snap)
    import numpy as np
    from shapely.geometry import LineString, MultiLineString

    osm_pts: list[tuple[float, float]] = []
    for g in osm_only_roads.geometry:
        lines = [g] if isinstance(g, LineString) else list(g.geoms) if isinstance(g, MultiLineString) else []
        for ln in lines:
            c = list(ln.coords)
            if len(c) >= 2:
                osm_pts.append((c[0][0], c[0][1]))
                osm_pts.append((c[-1][0], c[-1][1]))
    osm_xy = np.array(osm_pts, dtype=np.float64) if osm_pts else np.zeros((0, 2))
    snapped_endpoints = 0

    def _snap_endpoint(pt: tuple[float, float], max_d: float = 28.0) -> tuple[float, float]:
        nonlocal snapped_endpoints
        if len(osm_xy) == 0:
            return pt
        dx = osm_xy[:, 0] - pt[0]
        dy = osm_xy[:, 1] - pt[1]
        d2 = dx * dx + dy * dy
        idx_min = int(np.argmin(d2))
        if d2[idx_min] <= max_d * max_d and d2[idx_min] > 0.01:
            snapped_endpoints += 1
            return (float(osm_xy[idx_min, 0]), float(osm_xy[idx_min, 1]))
        return pt

    def _snap_geom(geom):
        if isinstance(geom, LineString):
            coords = list(geom.coords)
            if len(coords) >= 2:
                coords[0] = _snap_endpoint((coords[0][0], coords[0][1]))
                coords[-1] = _snap_endpoint((coords[-1][0], coords[-1][1]))
                return LineString(coords)
        elif isinstance(geom, MultiLineString):
            parts = []
            for ln in geom.geoms:
                c = list(ln.coords)
                if len(c) >= 2:
                    c[0] = _snap_endpoint((c[0][0], c[0][1]))
                    c[-1] = _snap_endpoint((c[-1][0], c[-1][1]))
                    parts.append(LineString(c))
            if parts:
                return MultiLineString(parts) if len(parts) > 1 else parts[0]
        return geom

    added_rows: list[dict[str, Any]] = []
    dup_count = 0
    dup_len_km = 0.0
    added_len_km = 0.0
    from shapely.prepared import prep
    prep_buf = prep(osm_buf_union)

    for idx, row in lged_clipped.iterrows():
        geom = row.geometry
        total_len = geom.length
        if total_len < 5.0:
            continue
        if prep_buf.contains(geom):
            dup_count += 1
            dup_len_km += total_len / 1000.0
            continue
        # Measure fractional overlap if it intersects
        if prep_buf.intersects(geom):
            inter_len = geom.intersection(osm_buf_union).length
            if inter_len / total_len >= 0.60:
                dup_count += 1
                dup_len_km += total_len / 1000.0
                continue

        snapped = _snap_geom(geom)
        if snapped.is_valid and not snapped.is_empty and snapped.length >= 1.0:
            geom = snapped

        ftype = str(row.get("FType") or "Village Road B")
        norm_cls, est_w, prio = LGED_CLASS_MAP.get(ftype, ("village_road_b", 3.0, "local"))
        width_m, width_src = _width_from_lged(row.get("CRESTWIDTH"), est_w)
        rname = row.get("RoadName")
        name_str = None if rname is None or str(rname).strip().lower() in ("", "nan", "none") else str(rname).strip()
        lged_id = str(row.get("LGEDcode") or idx)
        added_len_km += total_len / 1000.0
        added_rows.append({
            "source": "lged",
            "sourceId": f"lged:road/{lged_id}_{idx}",
            "osmHighway": ftype,
            "roadClass": norm_cls,
            "priority": prio,
            "name": name_str,
            "nameBn": None,
            "ref": lged_id,
            "widthM": width_m,
            "widthSource": width_src,
            "surface": _surface_from_lged(row.get("RoadType")),
            "access": None,
            "oneway": None,
            "bridge": False,
            "tunnel": False,
            "layer": 0,
            "osmTimestamp": None,
            "confidence": "lged_legacy_shapefile",
            "inUpazila": bool(geom.intersects(upazila_geom)),
            "geometry": geom,
        })

    if added_rows:
        lged_new_gdf = gpd.GeoDataFrame(added_rows, crs=target_crs)
        merged_roads = gpd.pd.concat([osm_only_roads, lged_new_gdf], ignore_index=True)
        merged_roads = gpd.GeoDataFrame(merged_roads, crs=target_crs)
    else:
        merged_roads = osm_only_roads
    merged_roads.to_file(inter_dir / "roads_merged.gpkg", driver="GPKG")

    # Education & Health POIs (explicitly transforming Health from BUTM 2010 -> EPSG:32646!)
    pois_existing = gpd.read_file(inter_dir / "pois_clipped.gpkg").to_crs(target_crs)
    osm_only_pois = pois_existing[pois_existing["source"] == "osm"].copy()
    osm_poi_buf = prep(unary_union(osm_only_pois.geometry.buffer(35.0))) if len(osm_only_pois) else None

    new_pois: list[dict[str, Any]] = []
    edu_added = 0
    edu_skipped = 0
    if lged_edu_shp.exists():
        edu = gpd.read_file(lged_edu_shp, bbox=(91.28, 22.88, 91.54, 23.10)).to_crs(target_crs)
        edu = edu[edu.geometry.within(buffer_geom)]
        for _, row in edu.iterrows():
            nm = str(row.get("SCH_NAME") or "").strip()
            if not nm or nm.lower() == "nan":
                continue
            if osm_poi_buf and osm_poi_buf.contains(row.geometry):
                edu_skipped += 1
                continue
            edu_added += 1
            new_pois.append({
                "source": "lged",
                "sourceId": f"lged:edu/{row.get('SCH_CODE') or row.get('GPS_ID')}",
                "category": "school",
                "name": nm.title(),
                "nameBn": None,
                "osmTimestamp": str(row.get("DATE") or "")[:10] or None,
                "confidence": "lged_gps_survey",
                "inUpazila": bool(row.geometry.within(upazila_geom)),
                "geometry": row.geometry,
            })

    health_added = 0
    health_skipped = 0
    health_source_crs = None
    if lged_health_shp.exists():
        health_raw = gpd.read_file(lged_health_shp)
        health_source_crs = health_raw.crs.name if health_raw.crs else "unknown"
        if health_raw.crs is None:
            raise RuntimeError("LGED health shapefile lacks CRS metadata (.prj)")
        health = health_raw.to_crs(target_crs)
        health = health[health.geometry.within(buffer_geom)]
        for idx, row in health.iterrows():
            nm = str(row.get("FType") or "Health Facility").strip()
            if osm_poi_buf and osm_poi_buf.contains(row.geometry):
                health_skipped += 1
                continue
            health_added += 1
            new_pois.append({
                "source": "lged",
                "sourceId": f"lged:health/{idx}",
                "category": "hospital" if "hospital" in nm.lower() else "clinic",
                "name": nm,
                "nameBn": None,
                "osmTimestamp": None,
                "confidence": "lged_butm2010_reprojected",
                "inUpazila": bool(row.geometry.within(upazila_geom)),
                "geometry": row.geometry,
            })

    if new_pois:
        merged_pois = gpd.GeoDataFrame(
            gpd.pd.concat([osm_only_pois, gpd.GeoDataFrame(new_pois, crs=target_crs)], ignore_index=True),
            crs=target_crs,
        )
    else:
        merged_pois = osm_only_pois
    merged_pois.to_file(inter_dir / "pois_merged.gpkg", driver="GPKG")

    report = {
        "generatedAt": utc_now_iso(),
        "lgedSource": "HDX / LGED Bangladesh (legacy HR.info terms — see LICENSES_AND_ATTRIBUTION.md)",
        "roads": {
            "osmInputCount": int(len(osm_only_roads)),
            "lgedClippedCount": int(len(lged_clipped)),
            "lgedDuplicatesSkipped": int(dup_count),
            "lgedDuplicateLengthKm": round(dup_len_km, 2),
            "lgedUniqueAdded": int(len(added_rows)),
            "lgedUniqueAddedLengthKm": round(added_len_km, 2),
            "lgedEndpointsSnappedToOsm": int(snapped_endpoints),
            "mergedTotalRoads": int(len(merged_roads)),
            "dedupBufferMeters": 12.0,
            "overlapThresholdRatio": 0.60,
            "sha256": sha256_file(raw_dir / "lged/bgd_trs_roads_lged.zip"),
        },
        "educationPois": {
            "added": edu_added,
            "duplicatesSkipped": edu_skipped,
            "sha256": sha256_file(raw_dir / "lged/bgd_poi_educationfacilities_lged.zip"),
        },
        "healthPois": {
            "sourceCrs": health_source_crs,
            "added": health_added,
            "duplicatesSkipped": health_skipped,
            "sha256": sha256_file(raw_dir / "lged/bgd_poi_healthfacilities_lged.zip"),
        },
    }
    write_json(inter_dir / "lged_merge_report.json", report)
    print(f"LGED Merge Complete: +{len(added_rows):,} unique rural roads ({added_len_km:.1f} km), skipped {dup_count:,} duplicates; +{edu_added} schools, +{health_added} health POIs (from {health_source_crs}).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
