"""Validate raw GIS layers, inspect schemas/CRS/spellings, and log cross-source discrepancies."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import geopandas as gpd
import rasterio
from shapely.geometry import shape
from shapely.validation import explain_validity

from common import load_config, resolve_repo_path, utc_now_iso, write_json


def _repair_and_count(gdf: gpd.GeoDataFrame, label: str) -> dict[str, Any]:
    invalid_mask = ~gdf.geometry.is_valid
    invalid_count = int(invalid_mask.sum())
    sample_reasons = []
    if invalid_count > 0:
        for geom in gdf.loc[invalid_mask, "geometry"].head(5):
            sample_reasons.append(explain_validity(geom))
    empty_count = int(gdf.geometry.is_empty.sum() + gdf.geometry.isna().sum())
    return {
        "layer": label,
        "featureCount": int(len(gdf)),
        "crs": str(gdf.crs) if gdf.crs else None,
        "geometryTypes": gdf.geometry.geom_type.value_counts().to_dict(),
        "invalidCount": invalid_count,
        "emptyOrNullCount": empty_count,
        "sampleValidityIssues": sample_reasons,
    }


def _find_hdx_adm3(raw_dir: Path) -> Path:
    extract_dir = raw_dir / "hdx_cod_ab"
    candidates = sorted(extract_dir.glob("*admin3*.geojson")) + sorted(extract_dir.glob("*adm3*.geojson"))
    if not candidates:
        candidates = sorted(extract_dir.glob("*.geojson"))
    if not candidates:
        raise FileNotFoundError(f"Missing HDX COD-AB ADM3 GeoJSON in {extract_dir}")
    return candidates[0]


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    inter_dir.mkdir(parents=True, exist_ok=True)

    report: dict[str, Any] = {
        "generatedAt": utc_now_iso(),
        "layers": [],
        "adminVerification": {},
        "boundaryDiscrepancies": {},
        "demInspection": [],
        "warnings": [],
    }

    # 1. HDX COD-AB ADM3
    hdx_path = _find_hdx_adm3(raw_dir)
    hdx = gpd.read_file(hdx_path)
    report["layers"].append(_repair_and_count(hdx, f"HDX COD-AB ADM3 ({hdx_path.name})"))

    adm3_col = next((c for c in hdx.columns if c.lower() in ("adm3_name", "adm3_en", "shape_name")), None)
    adm2_col = next((c for c in hdx.columns if c.lower() in ("adm2_name", "adm2_en")), None)
    adm3_code_col = next((c for c in hdx.columns if c.lower() in ("adm3_pcode",)), None)

    mask = hdx[adm3_col].astype(str).str.lower().str.contains("feni sadar", na=False)
    if adm2_col:
        mask = mask & hdx[adm2_col].astype(str).str.lower().str.contains("feni", na=False)
    feni_hdx = hdx[mask].copy()
    if feni_hdx.empty:
        raise RuntimeError("Feni Sadar not found in HDX COD-AB ADM3")

    if feni_hdx.crs is None:
        report["warnings"].append("HDX COD-AB ADM3 lacked explicit CRS metadata; refusing to silently relabel.")
        raise RuntimeError("HDX ADM3 missing CRS")

    feni_hdx_utm = feni_hdx.to_crs(cfg["targetCrs"])
    feni_hdx_utm["geometry"] = feni_hdx_utm.geometry.buffer(0)
    hdx_union_geom = feni_hdx_utm.geometry.union_all()
    hdx_attrs = feni_hdx.drop(columns=["geometry"]).iloc[0].to_dict()

    # 2. geoBoundaries ADM3
    gb3_path = raw_dir / "geoBoundaries-BGD-ADM3.geojson"
    gb3 = gpd.read_file(gb3_path)
    report["layers"].append(_repair_and_count(gb3, gb3_path.name))
    feni_gb3 = gb3[gb3["shapeName"].astype(str).str.lower().str.contains("feni sadar", na=False)].copy()
    gb3_utm_geom = None
    if not feni_gb3.empty:
        feni_gb3_utm = feni_gb3.to_crs(cfg["targetCrs"])
        feni_gb3_utm["geometry"] = feni_gb3_utm.geometry.buffer(0)
        gb3_utm_geom = feni_gb3_utm.geometry.union_all()

    # 3. geoBoundaries ADM4 (Unions + Paurashava)
    gb4_path = raw_dir / "geoBoundaries-BGD-ADM4.geojson"
    gb4 = gpd.read_file(gb4_path)
    report["layers"].append(_repair_and_count(gb4, gb4_path.name))
    gb4_utm = gb4.to_crs(cfg["targetCrs"])
    gb4_utm["geometry"] = gb4_utm.geometry.buffer(0)
    # Spatial selection: polygons whose representative point falls inside HDX Feni Sadar Upazila
    gb4_in_feni = gb4_utm[gb4_utm.geometry.representative_point().within(hdx_union_geom)].copy()
    gb4_names = sorted(gb4_in_feni["shapeName"].astype(str).tolist())

    # Compare against planning list
    planning_unions = cfg["adminTarget"]["planningListUnions"]
    expected_all = [cfg["adminTarget"]["expectedPaurashava"], *planning_unions]
    lower_found = {n.lower(): n for n in gb4_names}
    matches_exact = [n for n in expected_all if n.lower() in lower_found]
    missing_exact = [n for n in expected_all if n.lower() not in lower_found]
    extra_in_source = [n for n in gb4_names if n.lower() not in {e.lower() for e in expected_all}]

    report["adminVerification"] = {
        "officialHdxAdm3Columns": list(hdx.columns),
        "feniSadarHdxAttributes": {k: (str(v) if v is not None else None) for k, v in hdx_attrs.items()},
        "feniSadarPcode": str(hdx_attrs.get(adm3_code_col)) if adm3_code_col else None,
        "hdxAreaKm2": round(float(hdx_union_geom.area) / 1e6, 3),
        "adm4Source": "geoBoundaries BGD ADM4 (BBS / OCHA ROAP 2020 snapshot)",
        "adm4CountInsideHdxBoundary": int(len(gb4_in_feni)),
        "adm4NamesFromSource": gb4_names,
        "adm4SumAreaKm2": round(float(gb4_in_feni.geometry.area.sum()) / 1e6, 3),
        "planningListExactMatches": matches_exact,
        "planningListMissingOrSpellingDiff": missing_exact,
        "sourceNamesNotMatchingPlanningListExact": extra_in_source,
    }

    # 4. Nominatim / OSM boundary cross-check
    nom_path = raw_dir / "osm_nominatim_feni_sadar.json"
    nom_utm_geom = None
    if nom_path.exists():
        with nom_path.open("r", encoding="utf-8") as f:
            nom_list = json.load(f)
        if nom_list and "geojson" in nom_list[0]:
            nom_gdf = gpd.GeoDataFrame(
                [{"name": nom_list[0].get("display_name"), "osm_id": nom_list[0].get("osm_id")}],
                geometry=[shape(nom_list[0]["geojson"])],
                crs="EPSG:4326",
            ).to_crs(cfg["targetCrs"])
            nom_gdf["geometry"] = nom_gdf.geometry.buffer(0)
            nom_utm_geom = nom_gdf.geometry.union_all()

    def _iou(a, b) -> dict[str, Any]:
        inter = a.intersection(b).area
        union = a.union(b).area
        return {
            "sourceAAreaKm2": round(float(a.area) / 1e6, 3),
            "sourceBAreaKm2": round(float(b.area) / 1e6, 3),
            "intersectionKm2": round(float(inter) / 1e6, 3),
            "iou": round(float(inter / union), 5) if union > 0 else 0.0,
            "symmetricDiffKm2": round(float(a.symmetric_difference(b).area) / 1e6, 3),
        }

    if gb3_utm_geom is not None:
        report["boundaryDiscrepancies"]["hdxCodAb_vs_geoBoundariesAdm3"] = _iou(hdx_union_geom, gb3_utm_geom)
    if nom_utm_geom is not None:
        report["boundaryDiscrepancies"]["hdxCodAb_vs_osmNominatim"] = _iou(hdx_union_geom, nom_utm_geom)
    if len(gb4_in_feni) > 0:
        gb4_dissolved = gb4_in_feni.geometry.union_all()
        report["boundaryDiscrepancies"]["hdxCodAb_vs_geoBoundariesAdm4Dissolved"] = _iou(hdx_union_geom, gb4_dissolved)

    # 5. DEM Inspection
    dem_dir = raw_dir / "dem"
    if dem_dir.exists():
        for tif in sorted(dem_dir.glob("*.tif")):
            with rasterio.open(tif) as src:
                b = src.bounds
                report["demInspection"].append({
                    "file": tif.name,
                    "crs": str(src.crs),
                    "width": src.width,
                    "height": src.height,
                    "count": src.count,
                    "dtype": src.dtypes[0],
                    "nodata": src.nodata,
                    "res": list(src.res),
                    "bounds": [b.left, b.bottom, b.right, b.top],
                    "tags": dict(src.tags()),
                })
    else:
        report["warnings"].append("DEM directory data/raw/dem not present.")

    # 6. OSM JSON sanity check
    for fname in ("osm_upazila_network.json", "osm_town_centre_detail.json"):
        p = raw_dir / "osm" / fname
        if p.exists():
            with p.open("r", encoding="utf-8") as f:
                data = json.load(f)
            els = data.get("elements", [])
            type_counts: dict[str, int] = {}
            for el in els:
                t = el.get("type", "unknown")
                type_counts[t] = type_counts.get(t, 0) + 1
            report["layers"].append({
                "layer": fname,
                "elementCount": len(els),
                "elementTypes": type_counts,
                "osmTimestampBase": data.get("osm3s", {}).get("timestamp_osm_base"),
            })
        else:
            report["warnings"].append(f"Missing OSM file: {p}")

    out_path = inter_dir / "validation_report.json"
    write_json(out_path, report)
    print(f"Validation report written to {out_path}")
    print(f"  HDX Feni Sadar area: {report['adminVerification']['hdxAreaKm2']} km^2 (pcode: {report['adminVerification']['feniSadarPcode']})")
    print(f"  ADM4 subdivisions inside HDX boundary: {report['adminVerification']['adm4CountInsideHdxBoundary']}")
    print(f"  ADM4 names: {gb4_names}")
    print(f"  Discrepancies: {json.dumps(report['boundaryDiscrepancies'], indent=2)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
