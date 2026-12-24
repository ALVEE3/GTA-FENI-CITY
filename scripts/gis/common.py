"""Shared helpers and provenance utilities for the Feni Sadar GIS pipeline."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
CONFIG_PATH = Path(__file__).resolve().parent / "config.json"


def load_config() -> dict[str, Any]:
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


def resolve_repo_path(rel_path: str) -> Path:
    return (REPO_ROOT / rel_path).resolve()


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def write_json(path: Path, data: Any, indent: int | None = 2) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=indent)


def read_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def projected_to_game(easting: float, northing: float, elev: float, origin: dict[str, float]) -> tuple[float, float, float]:
    """Convert projected metric coordinates (E, N, H) to Babylon.js world coordinates.

    Convention (1 unit = 1 metre):
      X =  E - E0  (+X East,  -X West)
      Y =  H - H0  (+Y Up)
      Z = -(N - N0) (+Z South, -Z North)
    """
    return (
        round(easting - origin["E0"], 3),
        round(elev - origin["H0"], 3),
        round(-(northing - origin["N0"]), 3),
    )


def game_to_projected(x: float, y: float, z: float, origin: dict[str, float]) -> tuple[float, float, float]:
    return (
        origin["E0"] + x,
        origin["N0"] - z,
        origin["H0"] + y,
    )


def ensure_ccw_ring(coords: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Return closed 2D ring oriented counter-clockwise (positive signed area)."""
    if len(coords) < 4:
        return coords
    pts = list(coords)
    if pts[0] != pts[-1]:
        pts.append(pts[0])
    area = 0.0
    for i in range(len(pts) - 1):
        x1, y1 = pts[i]
        x2, y2 = pts[i + 1]
        area += (x1 * y2) - (x2 * y1)
    if area < 0:
        pts.reverse()
    return pts


def ensure_cw_ring(coords: list[tuple[float, float]]) -> list[tuple[float, float]]:
    """Return closed 2D ring oriented clockwise (negative signed area, for holes)."""
    if len(coords) < 4:
        return coords
    pts = list(coords)
    if pts[0] != pts[-1]:
        pts.append(pts[0])
    area = 0.0
    for i in range(len(pts) - 1):
        x1, y1 = pts[i]
        x2, y2 = pts[i + 1]
        area += (x1 * y2) - (x2 * y1)
    if area > 0:
        pts.reverse()
    return pts
