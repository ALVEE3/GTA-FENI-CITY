"""Generate runtime world manifest, provenance summary, and quality-control report."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import Any

from common import load_config, read_json, resolve_repo_path, utc_now_iso, write_json


def main() -> int:
    cfg = load_config()
    raw_dir = resolve_repo_path(cfg["paths"]["rawDir"])
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    runtime_dir = resolve_repo_path(cfg["paths"]["runtimeDir"])
    prov_dir = runtime_dir / "provenance"
    prov_dir.mkdir(parents=True, exist_ok=True)

    receipt = read_json(raw_dir / "acquisition_receipt.json")
    val_report = read_json(inter_dir / "validation_report.json")
    reproj_summary = read_json(inter_dir / "reproject_summary.json")
    clip_summary = read_json(inter_dir / "clip_summary.json")
    origin_info = read_json(inter_dir / "terrain_origin.json")
    export_summary = read_json(inter_dir / "export_summary.json")
    lged_report = read_json(inter_dir / "lged_merge_report.json") if (inter_dir / "lged_merge_report.json").exists() else None
    open_merge_report = read_json(inter_dir / "open_layers_merge_report.json") if (inter_dir / "open_layers_merge_report.json").exists() else None
    canopy_report = read_json(inter_dir / "canopy_trees_report.json") if (inter_dir / "canopy_trees_report.json").exists() else None
    full_mode = bool(cfg.get("exportFullUpazila", False))

    manifest: dict[str, Any] = {
        "schemaVersion": "1.0.0",
        "worldVersion": "0.3.0-open-satellite-full" if open_merge_report else ("0.2.0-full-upazila" if full_mode else "0.1.0-vertical-slice"),
        "generatedAt": utc_now_iso(),
        "projectId": cfg["projectId"],
        "projectName": cfg["projectName"],
        "coverage": {
            "scope": (
                "Full Feni Sadar Upazila + 1 km buffer: DEM terrain, boundaries, OSM + LGED deduplicated roads/POIs, buildings, water, and landuse streamed in 512 m chunks."
                if full_mode
                else "Full Upazila boundary + DEM terrain index + overview vectors; high-detail buildings/roads/landuse/POIs exported for Feni Town Centre vertical slice."
            ),
            "officialAreaKm2": val_report["adminVerification"]["hdxAreaKm2"],
            "streamingBufferMeters": cfg["streamingBufferMeters"],
            "subdivisionsCount": val_report["adminVerification"]["adm4CountInsideHdxBoundary"],
            "subdivisionsNames": val_report["adminVerification"]["adm4NamesFromSource"],
        },
        "coordinateSystem": {
            "projectedCrs": cfg["targetCrs"],
            "projectedCrsName": cfg["targetCrsName"],
            "sobReferenceCrsName": cfg["sobReferenceCrsName"],
            "verticalDatum": cfg["verticalDatum"],
            "units": "meters",
            "scaleRatio": "1:1 (1 Babylon unit = 1 metre)",
            "axisConvention": cfg["axisConvention"],
            "origin": origin_info["origin"],
        },
        "spawn": origin_info["spawnVerification"],
        "terrain": {
            "indexUrl": "terrain/terrain-index.json",
            "chunkSizeMeters": cfg["chunkSizeMeters"],
            "gridSize": cfg["terrainGridSize"],
            "stats": origin_info["demStats"],
        },
        "chunks": {
            "indexUrl": "chunks/index.json",
            "chunkSizeMeters": cfg["chunkSizeMeters"],
            "verticalSliceHalfExtentMeters": cfg["verticalSlice"]["halfExtentMeters"],
            "verticalSliceTotals": export_summary["sliceTotals"],
        },
        "boundaries": {
            "upazilaUrl": "boundaries/upazila.json",
            "unionsUrl": "boundaries/unions.json",
            "bufferUrl": "boundaries/buffer.json",
            "osmCrossCheckUrl": "boundaries/osm_crosscheck.json",
        },
        "overviewUrl": "overview.json",
        "provenanceUrl": "provenance/provenance.json",
        "qcReportUrl": "provenance/qc_report.json",
        "previewImageUrl": "gis-preview.png",
        "attributionRequired": [
            "Bangladesh Bureau of Statistics (BBS) / OCHA ROAP via HDX COD-AB (CC BY-IGO)",
            "geoBoundaries BGD ADM3 & ADM4 (BBS / OCHA ROAP, CC BY 3.0 IGO)",
            "© OpenStreetMap contributors (ODbL 1.0)",
            "Overture Maps Foundation 2026-12-16.0 (CDLA-Permissive-2.0 / ODbL-1.0) incl. Google Open Buildings v3 (CC BY 4.0) & Microsoft ML Building Footprints (ODbL)",
            "Local Government Engineering Department (LGED) via HDX (legacy HR.info terms — rural roads, education & health POIs)",
            "Copernicus DEM GLO-30 — WorldDEM™ © DLR e.V. and © Airbus Defence and Space GmbH",
            "Meta & World Resources Institute (WRI) High-Resolution 1m Global Canopy Height (CC BY 4.0)",
            "ESA WorldCover 10m 2021 v200 © ESA (CC BY 4.0) & Esri / Impact Observatory 10m Annual Land Cover 2023 (CC BY 4.0)",
            "EC JRC / Google Global Surface Water v1.4 (CC BY 4.0)",
        ],
    }

    provenance = {
        "generatedAt": utc_now_iso(),
        "acquiredDatasets": receipt["acquiredDatasets"],
        "lgedMerge": lged_report,
        "openLayersMerge": open_merge_report,
        "canopyTrees": canopy_report,
        "missingManualDatasets": [
            m for m in receipt["missingManualDatasets"]
            if not (lged_report and "LGED" in m.get("dataset", ""))
        ],
    }

    qc_report = {
        "generatedAt": utc_now_iso(),
        "adminVerification": val_report["adminVerification"],
        "boundaryDiscrepancies": val_report["boundaryDiscrepancies"],
        "demInspection": val_report["demInspection"],
        "reprojectedCounts": reproj_summary["featureCounts"],
        "clippedCounts": clip_summary["layers"],
        "lgedMerge": lged_report,
        "openLayersMerge": open_merge_report,
        "canopyTrees": canopy_report,
        "exportSummary": export_summary,
        "warnings": val_report["warnings"],
        "honestyStatement": (
            "Ordinary building heights lacking OSM/Overture height tags are explicitly labeled "
            "'estimated_from_osm_levels', 'estimated_from_overture_floors', 'estimated_from_area', or 'estimated_from_class'. "
            "Google Open Buildings, Microsoft ML Building Footprints, Overture Maps roads/water/land_use, "
            "JRC Global Surface Water, Esri 2023 10m land cover, and Meta/WRI 1m canopy height peaks are deduplicated "
            "against OpenStreetMap and tagged by source. Survey of Bangladesh / NSDI vector layers remain pending manual registration."
        ),
    }

    write_json(runtime_dir / "manifest.json", manifest)
    write_json(prov_dir / "provenance.json", provenance)
    write_json(prov_dir / "qc_report.json", qc_report)
    print(f"Wrote manifest, provenance, and QC report under {runtime_dir}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
