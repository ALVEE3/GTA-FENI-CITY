"""Acquire Overture Maps (release 2026-12-16.0) vector layers for Feni Sadar + 1 km buffer.

Uses Overture's STAC collections.parquet index to read ONLY the exact S3 GeoParquet shards
intersecting Feni Sadar's bounding box (10 shards total instead of 800+).

Exports cached GeoPackages under data/raw/overture/:
  - buildings.gpkg (OSM + Google Open Buildings + Microsoft ML Building Footprints)
  - roads.gpkg     (transportation segments)
  - water.gpkg     (base water polygons & linear waterways)
  - land_use.gpkg  (base land_use polygons)
  - land_cover.gpkg (base land_cover polygons)
"""

from __future__ import annotations

import json
import sys
import time
import urllib.request
from pathlib import Path

import duckdb
import geopandas as gpd
import shapely

from common import load_config, resolve_repo_path, sha256_file, utc_now_iso, write_json

OVERTURE_RELEASE = "2026-12-16.0"


def _fetch_collection_to_gpkg(
    con: duckdb.DuckDBPyConnection,
    urls: list[str],
    select_sql: str,
    bbox: tuple[float, float, float, float],
    out_gpkg: Path,
    label: str,
) -> dict:
    xmin, ymin, xmax, ymax = bbox
    t0 = time.time()
    url_list = "[" + ",".join(f"'{u}'" for u in urls) + "]"
    query = f"""
        SELECT {select_sql}, ST_AsWKB(geometry) AS wkb
        FROM read_parquet({url_list})
        WHERE bbox.xmin <= {xmax} AND bbox.xmax >= {xmin}
          AND bbox.ymin <= {ymax} AND bbox.ymax >= {ymin}
    """
    print(f"  [querying] Overture {label} from {len(urls)} shard(s)...")
    tbl = con.execute(query).to_arrow_table()
    df = tbl.to_pandas()
    if len(df) == 0:
        print(f"  [empty] {label}: 0 features")
        return {"count": 0, "file": str(out_gpkg)}
    geoms = shapely.from_wkb(df["wkb"].tolist())
    df = df.drop(columns=["wkb"])
    gdf = gpd.GeoDataFrame(df, geometry=geoms, crs="EPSG:4326")
    gdf = gdf[gdf.geometry.notna() & ~gdf.geometry.is_empty].copy()
    out_gpkg.parent.mkdir(parents=True, exist_ok=True)
    gdf.to_file(out_gpkg, driver="GPKG")
    dt = time.time() - t0
    print(f"  [done] {label}: {len(gdf):,} features in {dt:.1f}s -> {out_gpkg.name} ({out_gpkg.stat().st_size / 1e6:.1f} MB)")
    return {
        "count": int(len(gdf)),
        "file": str(out_gpkg),
        "bytes": int(out_gpkg.stat().st_size),
        "sha256": sha256_file(out_gpkg),
        "elapsedSec": round(dt, 1),
    }


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    out_dir = raw_dir / "overture"
    out_dir.mkdir(parents=True, exist_ok=True)

    buf_wgs = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg").to_crs("EPSG:4326")
    bx = buf_wgs.total_bounds
    bbox = (float(bx[0]) - 0.008, float(bx[1]) - 0.008, float(bx[2]) + 0.008, float(bx[3]) + 0.008)

    cat_url = f"https://stac.overturemaps.org/{OVERTURE_RELEASE}/catalog.json"
    cat = json.loads(urllib.request.urlopen(cat_url, timeout=20).read().decode())
    idx_href = next(l["href"] for l in cat["links"] if l.get("rel") == "index")

    con = duckdb.connect()
    con.execute("LOAD spatial; LOAD httpfs; SET s3_region='us-west-2'; SET http_timeout=120000;")

    xmin, ymin, xmax, ymax = bbox
    rows = con.execute(f"""
        SELECT collection, assets.aws.href AS href
        FROM read_parquet('{idx_href}')
        WHERE collection IN ('building','segment','water','land_use','land_cover')
          AND bbox.xmin <= {xmax} AND bbox.xmax >= {xmin}
          AND bbox.ymin <= {ymax} AND bbox.ymax >= {ymin}
    """).fetchall()
    by_col: dict[str, list[str]] = {}
    for col, href in rows:
        by_col.setdefault(col, []).append(href)

    print(f"=== Acquiring Overture Maps {OVERTURE_RELEASE} for bbox {bbox} ===")
    receipt: dict = {
        "generatedAt": utc_now_iso(),
        "release": OVERTURE_RELEASE,
        "license": "CDLA-Permissive-2.0 / ODbL-1.0 / CC BY 4.0 (per source dataset)",
        "bboxWgs84": bbox,
        "collections": {},
    }

    specs = [
        (
            "building",
            "buildings.gpkg",
            """id,
               COALESCE(sources[1].dataset, 'overture') AS src_dataset,
               COALESCE(subtype, 'unknown') AS subtype,
               COALESCE(class, 'yes') AS bclass,
               height,
               num_floors,
               roof_shape,
               names.primary AS name""",
        ),
        (
            "segment",
            "roads.gpkg",
            """id,
               COALESCE(sources[1].dataset, 'overture') AS src_dataset,
               COALESCE(subtype, 'road') AS subtype,
               COALESCE(class, 'unclassified') AS rclass,
               names.primary AS name""",
        ),
        (
            "water",
            "water.gpkg",
            """id,
               COALESCE(sources[1].dataset, 'overture') AS src_dataset,
               COALESCE(subtype, 'water') AS subtype,
               COALESCE(class, 'water') AS wclass,
               names.primary AS name""",
        ),
        (
            "land_use",
            "land_use.gpkg",
            """id,
               COALESCE(sources[1].dataset, 'overture') AS src_dataset,
               COALESCE(subtype, 'land_use') AS subtype,
               COALESCE(class, 'unknown') AS lclass,
               names.primary AS name""",
        ),
        (
            "land_cover",
            "land_cover.gpkg",
            """id,
               COALESCE(sources[1].dataset, 'overture') AS src_dataset,
               COALESCE(subtype, 'land_cover') AS subtype""",
        ),
    ]

    for col, fname, sql in specs:
        urls = by_col.get(col, [])
        if not urls:
            print(f"  [skip] no shards for {col}")
            continue
        out_p = out_dir / fname
        if out_p.exists() and out_p.stat().st_size > 10_000:
            gdf_chk = gpd.read_file(out_p, columns=["id"])
            print(f"  [cached] {col}: {len(gdf_chk):,} features in {fname}")
            receipt["collections"][col] = {"count": int(len(gdf_chk)), "file": str(out_p), "sha256": sha256_file(out_p)}
            continue
        receipt["collections"][col] = _fetch_collection_to_gpkg(con, urls, sql, bbox, out_p, col)

    # Also print building source breakdown so provenance stays crystal clear!
    bp = out_dir / "buildings.gpkg"
    if bp.exists():
        b_src = gpd.read_file(bp, columns=["src_dataset"])
        print("\nOverture buildings source breakdown:")
        bd = b_src["src_dataset"].value_counts().to_dict()
        print(" ", bd)
        receipt["buildingsSourceBreakdown"] = {str(k): int(v) for k, v in bd.items()}

    write_json(out_dir / "overture_receipt.json", receipt)
    return 0


if __name__ == "__main__":
    sys.exit(main())
