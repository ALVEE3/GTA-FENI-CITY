"""Validate road network geometry, normalized classes, source IDs, and graph connectivity."""

from __future__ import annotations

import math
import sys
from collections import defaultdict
from pathlib import Path

import geopandas as gpd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gis"))
from common import load_config, read_json, resolve_repo_path, write_json  # noqa: E402


def main() -> int:
    cfg = load_config()
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    runtime_dir = resolve_repo_path(cfg["paths"]["runtimeDir"])
    roads_file = inter_dir / "roads_merged.gpkg" if (inter_dir / "roads_merged.gpkg").exists() else inter_dir / "roads_clipped.gpkg"
    roads = gpd.read_file(roads_file)

    if roads.empty:
        print("ERROR: Clipped road dataset is empty.")
        return 1

    # Check source IDs & invalid geometries
    missing_ids = int(roads["sourceId"].isna().sum() + (roads["sourceId"].astype(str) == "").sum())
    invalid_geom = int((~roads.geometry.is_valid).sum())
    zero_len = int((roads.geometry.length < 0.1).sum())

    # Build endpoint graph snapped to 0.5 m tolerance to measure connected components
    parent: dict[tuple[int, int], tuple[int, int]] = {}

    def find(a: tuple[int, int]) -> tuple[int, int]:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a: tuple[int, int], b: tuple[int, int]) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    def snap(x: float, y: float) -> tuple[int, int]:
        return (int(round(x * 2.0)), int(round(y * 2.0)))

    total_length_km = 0.0
    for geom in roads.geometry:
        if geom.geom_type == "LineString":
            lines = [geom]
        elif geom.geom_type == "MultiLineString":
            lines = list(geom.geoms)
        else:
            continue
        for ln in lines:
            total_length_km += ln.length / 1000.0
            pts = list(ln.coords)
            for i in range(len(pts) - 1):
                a = snap(pts[i][0], pts[i][1])
                b = snap(pts[i + 1][0], pts[i + 1][1])
                if a not in parent:
                    parent[a] = a
                if b not in parent:
                    parent[b] = b
                union(a, b)

    comp_sizes: dict[tuple[int, int], int] = defaultdict(int)
    for node in parent:
        comp_sizes[find(node)] += 1
    sorted_comps = sorted(comp_sizes.values(), reverse=True)
    largest_share = (sorted_comps[0] / sum(sorted_comps) * 100.0) if sorted_comps else 0.0

    report = {
        "segmentCount": int(len(roads)),
        "totalLengthKm": round(total_length_km, 2),
        "missingSourceIds": missing_ids,
        "invalidGeometries": invalid_geom,
        "tinySegmentsUnder0_1m": zero_len,
        "roadClassCounts": roads["roadClass"].value_counts().to_dict(),
        "sourceCounts": roads["source"].value_counts().to_dict() if "source" in roads.columns else {},
        "widthSourceCounts": roads["widthSource"].value_counts().to_dict(),
        "graphNodes": len(parent),
        "connectedComponents": len(sorted_comps),
        "largestComponentNodeSharePct": round(largest_share, 2),
        "note": "Disconnected small components are expected in raw OSM (private driveways/courtyards/service roads) until topological snapping & LGED merge in Phase 4.",
    }
    write_json(runtime_dir / "provenance/roads_validation.json", report)

    print("Road network validation:")
    print(f"  Segments: {report['segmentCount']:,}, total length: {report['totalLengthKm']} km")
    print(f"  Missing IDs: {missing_ids}, Invalid geoms: {invalid_geom}, Largest component: {report['largestComponentNodeSharePct']}%")
    if missing_ids > 0 or invalid_geom > 0:
        print("ERROR: Road validation failed on source IDs or invalid geometry.")
        return 1
    print("PASS: Road validation passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
