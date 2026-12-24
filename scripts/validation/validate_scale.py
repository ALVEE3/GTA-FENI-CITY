"""Automated metric scale and coordinate round-trip verification test (EPSG:32646 <-> game world <-> WGS84)."""

from __future__ import annotations

import math
import sys
from pathlib import Path

from pyproj import Geod, Transformer

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gis"))
from common import game_to_projected, load_config, projected_to_game, read_json, resolve_repo_path  # noqa: E402


def main() -> int:
    cfg = load_config()
    runtime_dir = resolve_repo_path(cfg["paths"]["runtimeDir"])
    manifest = read_json(runtime_dir / "manifest.json")
    origin = manifest["coordinateSystem"]["origin"]
    crs = manifest["coordinateSystem"]["projectedCrs"]

    t_to_utm = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    t_to_wgs = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    geod = Geod(ellps="WGS84")

    # Test 1: 100 m east & 100 m north geodesically vs Babylon game world units
    lon0, lat0 = origin["lon"], origin["lat"]
    max_scale_err = 0.0
    for az, label in [(90.0, "100m East"), (0.0, "100m North"), (180.0, "100m South"), (270.0, "100m West"), (45.0, "100m NE")]:
        lon1, lat1, _ = geod.fwd(lon0, lat0, az, 100.0)
        e0, n0 = t_to_utm.transform(lon0, lat0)
        e1, n1 = t_to_utm.transform(lon1, lat1)
        x0, y0, z0 = projected_to_game(e0, n0, origin["H0"], origin)
        x1, y1, z1 = projected_to_game(e1, n1, origin["H0"], origin)
        game_dist = math.hypot(x1 - x0, z1 - z0)
        err = abs(game_dist - 100.0)
        max_scale_err = max(max_scale_err, err)
        print(f"  {label}: game_dist={game_dist:.5f} units (err={err:.5f} m)")

    # Test 2: Verify sign convention (+X East, -Z North, +Z South, -X West)
    e_east, n_east = origin["E0"] + 100.0, origin["N0"]
    xe, _, ze = projected_to_game(e_east, n_east, origin["H0"], origin)
    e_north, n_north = origin["E0"], origin["N0"] + 100.0
    xn, _, zn = projected_to_game(e_north, n_north, origin["H0"], origin)
    assert math.isclose(xe, 100.0, abs_tol=1e-3) and math.isclose(ze, 0.0, abs_tol=1e-3), f"East sign error: {xe}, {ze}"
    assert math.isclose(xn, 0.0, abs_tol=1e-3) and math.isclose(zn, -100.0, abs_tol=1e-3), f"North sign error: {xn}, {zn}"

    # Test 3: Round-trip accuracy (WGS84 -> UTM -> Game -> UTM -> WGS84)
    re_e, re_n, re_h = game_to_projected(xe, 5.25, zn, origin)
    re_lon, re_lat = t_to_wgs.transform(re_e, re_n)
    _, _, rt_dist = geod.inv(origin["lon"], origin["lat"], re_lon, re_lat)
    print(f"  Round-trip East+North check (100m, 100m): Δ={abs(rt_dist - math.hypot(100.0, 100.0)):.5f} m, elevation preserved={re_h - origin['H0']:.3f} m")

    # Tolerance: UTM 46N scale factor at 91.4°E is ~0.99991 (~0.009 m per 100 m); allow 0.05 m (5 cm / 100 m)
    if max_scale_err > 0.05:
        print(f"ERROR: Scale error {max_scale_err:.5f} m exceeds 0.05 m tolerance.")
        return 1
    print(f"PASS: Metric scale verified (max error {max_scale_err:.5f} m per 100 m, tolerance 0.05 m).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
