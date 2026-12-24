"""Validate official Feni Sadar Upazila and union boundaries in runtime exports."""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gis"))
from common import load_config, read_json, resolve_repo_path  # noqa: E402


def main() -> int:
    cfg = load_config()
    runtime_dir = resolve_repo_path(cfg["paths"]["runtimeDir"])
    manifest = read_json(runtime_dir / "manifest.json")
    upazila = read_json(runtime_dir / "boundaries/upazila.json")
    unions = read_json(runtime_dir / "boundaries/unions.json")
    qc = read_json(runtime_dir / "provenance/qc_report.json")

    errors: list[str] = []
    if len(upazila.get("features", [])) < 1:
        errors.append("Missing Feni Sadar Upazila boundary feature.")
    if len(unions.get("features", [])) < 1:
        errors.append("Missing union/municipal boundary features.")
    if manifest["coordinateSystem"]["origin"]["E0"] is None or manifest["coordinateSystem"]["origin"]["N0"] is None:
        errors.append("Production origin E0/N0 cannot be null.")
    if not manifest["spawn"]["insideOfficialUpazila"]:
        errors.append("Spawn coordinate is NOT inside official Feni Sadar Upazila polygon.")

    print("Boundary validation:")
    print(f"  Upazila features: {len(upazila.get('features', []))} (area: {manifest['coverage']['officialAreaKm2']} km^2)")
    print(f"  ADM4 subdivisions: {len(unions.get('features', []))} -> {manifest['coverage']['subdivisionsNames']}")
    print(f"  Discrepancies: {json.dumps(qc['boundaryDiscrepancies'])}")
    print(f"  Spawn inside Upazila: {manifest['spawn']['insideOfficialUpazila']}")

    if errors:
        for e in errors:
            print(f"ERROR: {e}")
        return 1
    print("PASS: Boundary validation passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
