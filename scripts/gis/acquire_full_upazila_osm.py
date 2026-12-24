"""Acquire full-Upazila OSM buildings, trees, amenities, POIs, and barriers across all 12 unions + Paurashava.

Queries Overpass API politely using a 3x3 spatial grid spanning the official HDX Feni Sadar bbox + 1 km buffer,
saving cached tile responses under data/raw/osm/full_grid/ and merging/deduplicating into osm_full_upazila_detail.json.
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

import requests

from common import load_config, resolve_repo_path, sha256_file, utc_now_iso, write_json

USER_AGENT = "FeniSadarGISPipeline/1.0 (+https://github.com/ALVEE3/GTA-FENI-CITY)"


def fetch_tile(endpoints: list[str], bbox: tuple[float, float, float, float], label: str) -> tuple[dict, str]:
    s, w, n, e = bbox
    query = f"""
[out:json][timeout:120];
(
  way["building"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  relation["building"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  way["building:part"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  way["leisure"~"^(park|pitch|stadium|garden|playground|recreation_ground|track)$"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  way["natural"~"^(wood|scrub|grassland|wetland|tree_row|sand)$"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  node["natural"="tree"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  node["amenity"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  way["amenity"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  node["tourism"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  node["historic"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  node["railway"="station"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
  node["highway"="street_lamp"]({s:.5f},{w:.5f},{n:.5f},{e:.5f});
);
out meta geom;
"""
    last_err = None
    for attempt in range(1, 3):
        for ep in endpoints:
            try:
                print(f"  [{label}] attempt {attempt} via {ep}", flush=True)
                r = requests.post(ep, data={"data": query}, headers={"User-Agent": USER_AGENT}, timeout=120)
                if r.status_code != 200:
                    print(f"    HTTP {r.status_code}", flush=True)
                    time.sleep(2)
                    continue
                payload = r.json()
                print(f"    received {len(payload.get('elements', [])):,} elements", flush=True)
                time.sleep(1.5)
                return payload, ep
            except Exception as exc:  # noqa: BLE001
                last_err = exc
                print(f"    err: {exc}", flush=True)
                time.sleep(2)
    raise RuntimeError(f"Failed Overpass tile {label}: {last_err}")


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])

    import geopandas as gpd
    up_gdf = gpd.read_file(inter_dir / "boundary_upazila.gpkg").to_crs("EPSG:4326")
    west, south, east, north = up_gdf.total_bounds
    pad = 0.011
    west -= pad
    south -= pad
    east += pad
    north += pad

    grid_dir = raw_dir / "osm/full_grid"
    grid_dir.mkdir(parents=True, exist_ok=True)
    endpoints = cfg["sources"]["overpassEndpoints"]

    rows, cols = 3, 3
    dlat = (north - south) / rows
    dlon = (east - west) / cols
    dedup: dict[str, dict] = {}
    used_eps: set[str] = set()

    for r in range(rows):
        for c in range(cols):
            cache_file = grid_dir / f"tile_{r}_{c}.json"
            if cache_file.exists():
                data = json.loads(cache_file.read_text(encoding="utf-8"))
                print(f"  [cache] tile_{r}_{c}: {len(data.get('elements', [])):,} elements", flush=True)
            else:
                bbox = (south + r * dlat, west + c * dlon, south + (r + 1) * dlat, west + (c + 1) * dlon)
                data, ep = fetch_tile(endpoints, bbox, f"tile_{r}_{c}")
                used_eps.add(ep)
                write_json(cache_file, data, indent=None)
            for el in data.get("elements", []):
                dedup[f"{el.get('type')}/{el.get('id')}"] = el

    out_path = raw_dir / "osm/osm_full_upazila_detail.json"
    write_json(out_path, {
        "version": 0.6,
        "generator": "FeniSadarGISPipeline full-upazila 3x3 grid",
        "generatedAt": utc_now_iso(),
        "endpoints": sorted(used_eps),
        "bboxWgs84": [west, south, east, north],
        "elements": list(dedup.values()),
    }, indent=None)
    print(f"Saved {out_path} ({len(dedup):,} deduplicated elements, {out_path.stat().st_size:,} bytes, sha256={sha256_file(out_path)[:16]}...)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
