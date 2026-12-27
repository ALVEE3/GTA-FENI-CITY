"""Orchestrate the full reproducible Feni Sadar GIS preprocessing and validation pipeline."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VALID_DIR = HERE.parent / "validation"

STEPS = [
    ("acquire_data.py", HERE / "acquire_data.py"),
    ("validate_layers.py", HERE / "validate_layers.py"),
    ("reproject_layers.py", HERE / "reproject_layers.py"),
    ("clip_layers.py", HERE / "clip_layers.py"),
    ("merge_lged.py", HERE / "merge_lged.py"),
    ("process_dem.py", HERE / "process_dem.py"),
    ("process_worldcover.py", HERE / "process_worldcover.py"),
    ("acquire_open_rasters.py", HERE / "acquire_open_rasters.py"),
    ("acquire_overture.py", HERE / "acquire_overture.py"),
    ("merge_open_layers.py", HERE / "merge_open_layers.py"),
    ("extract_canopy_trees.py", HERE / "extract_canopy_trees.py"),
    ("export_chunks.py", HERE / "export_chunks.py"),
    ("generate_manifest.py", HERE / "generate_manifest.py"),
    ("render_preview.py", HERE / "render_preview.py"),
    ("validate_boundaries.py", VALID_DIR / "validate_boundaries.py"),
    ("validate_roads.py", VALID_DIR / "validate_roads.py"),
    ("validate_scale.py", VALID_DIR / "validate_scale.py"),
]


def main() -> int:
    for label, script in STEPS:
        print(f"\n=== Running {label} ===")
        res = subprocess.run([sys.executable, str(script)], check=False)
        if res.returncode != 0:
            print(f"FAILED: {label} exited with {res.returncode}")
            return res.returncode
    print("\nAll GIS preprocessing and validation steps completed successfully.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
