"""Render a clean GIS verification preview PNG showing official boundaries, DEM, roads, water, and vertical slice."""

from __future__ import annotations

import sys

import geopandas as gpd
import matplotlib
import numpy as np
import rasterio
from matplotlib.patches import Patch, Rectangle
from rasterio.plot import show as rio_show

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

from common import load_config, read_json, resolve_repo_path  # noqa: E402


def main() -> int:
    cfg = load_config()
    inter_dir = resolve_repo_path(cfg["paths"]["intermediateDir"])
    runtime_dir = resolve_repo_path(cfg["paths"]["runtimeDir"])
    origin_info = read_json(inter_dir / "terrain_origin.json")
    e0 = origin_info["origin"]["E0"]
    n0 = origin_info["origin"]["N0"]
    slice_half = float(cfg["verticalSlice"]["halfExtentMeters"])

    upazila = gpd.read_file(inter_dir / "boundary_upazila.gpkg")
    unions = gpd.read_file(inter_dir / "boundary_unions.gpkg")
    buf = gpd.read_file(inter_dir / "boundary_streaming_buffer.gpkg")
    osm_chk = gpd.read_file(inter_dir / "boundary_osm_crosscheck.gpkg") if (inter_dir / "boundary_osm_crosscheck.gpkg").exists() else None
    roads_file = inter_dir / "roads_merged.gpkg" if (inter_dir / "roads_merged.gpkg").exists() else inter_dir / "roads_clipped.gpkg"
    roads = gpd.read_file(roads_file)
    rails = gpd.read_file(inter_dir / "rails_clipped.gpkg")
    water = gpd.read_file(inter_dir / "water_polys_clipped.gpkg")
    buildings = gpd.read_file(inter_dir / "buildings_clipped.gpkg")

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(16, 8), dpi=140, facecolor="#0e141b")
    fig.suptitle(
        "Feni Sadar Upazila — Full Verified GIS Pipeline (EPSG:32646 | Copernicus DEM | HDX COD-AB | geoBoundaries ADM4 | OSM + LGED)",
        color="#f0f4f8",
        fontsize=12.0,
        fontweight="bold",
        y=0.97,
    )

    # Panel 1: Full Upazila Overview
    ax1.set_facecolor("#111923")
    with rasterio.open(inter_dir / "dem_utm46n.tif") as src:
        dem = src.read(1)
        dem = np.where(dem > -9000, dem, np.nan)
        ext = [src.bounds.left, src.bounds.right, src.bounds.bottom, src.bounds.top]
        im = ax1.imshow(dem, extent=ext, cmap="terrain", vmin=0, vmax=35, alpha=0.82)
        cbar = fig.colorbar(im, ax=ax1, fraction=0.036, pad=0.02)
        cbar.set_label("Elevation (m, EGM2008 DSM)", color="#cbd5e1", fontsize=8)
        cbar.ax.tick_params(colors="#cbd5e1", labelsize=7)

    buf.boundary.plot(ax=ax1, color="#94a3b8", linestyle=":", linewidth=1.2)
    unions.boundary.plot(ax=ax1, color="#fde68a", linestyle="--", linewidth=0.75, alpha=0.85)
    if osm_chk is not None:
        osm_chk.boundary.plot(ax=ax1, color="#fb7185", linestyle="-.", linewidth=0.9, alpha=0.75)
    upazila.boundary.plot(ax=ax1, color="#38bdf8", linewidth=2.0)

    if not water.empty:
        water.plot(ax=ax1, color="#0284c7", alpha=0.75, linewidth=0)
    major = roads[roads["roadClass"].isin(["national_highway", "national_highway_link", "regional_highway", "zila_road", "upazila_road"])]
    lged_rural = roads[roads["source"] == "lged"] if "source" in roads.columns else roads.iloc[0:0]
    if not lged_rural.empty:
        lged_rural.plot(ax=ax1, color="#a78bfa", linewidth=0.35, alpha=0.6)
    if not major.empty:
        major.plot(ax=ax1, color="#f97316", linewidth=0.9, alpha=0.9)
    if not rails.empty:
        rails.plot(ax=ax1, color="#e2e8f0", linewidth=1.0, linestyle="--")

    # Town centre vertical slice rectangle
    rect = Rectangle((e0 - slice_half, n0 - slice_half), slice_half * 2, slice_half * 2, fill=False, edgecolor="#22c55e", linewidth=1.8)
    ax1.add_patch(rect)
    ax1.scatter([e0], [n0], color="#ef4444", s=45, zorder=10, edgecolors="white", linewidth=1.0)

    # Label unions
    for _, row in unions.iterrows():
        rp = row.geometry.representative_point()
        ax1.text(rp.x, rp.y, str(row["name"]), fontsize=6, color="#0f172a", ha="center", va="center",
                 bbox=dict(boxstyle="round,pad=0.14", fc="#fef3c7", ec="none", alpha=0.7))

    minx, miny, maxx, maxy = buf.total_bounds
    ax1.set_xlim(minx - 300, maxx + 300)
    ax1.set_ylim(miny - 300, maxy + 300)
    ax1.set_title("Full Feni Sadar Upazila + 1 km Buffer", color="#e2e8f0", fontsize=10.5)
    ax1.set_xlabel("Easting (m, EPSG:32646)", color="#94a3b8", fontsize=8)
    ax1.set_ylabel("Northing (m, EPSG:32646)", color="#94a3b8", fontsize=8)
    ax1.tick_params(colors="#94a3b8", labelsize=7)
    ax1.legend(
        handles=[
            Patch(facecolor="none", edgecolor="#38bdf8", linewidth=2, label="HDX COD-AB ADM3"),
            Patch(facecolor="none", edgecolor="#fde68a", linestyle="--", label="geoBoundaries ADM4"),
            Patch(facecolor="none", edgecolor="#fb7185", linestyle="-.", label="OSM Cross-Check"),
            Patch(facecolor="none", edgecolor="#94a3b8", linestyle=":", label="1 km Buffer"),
            Patch(facecolor="none", edgecolor="#a78bfa", linewidth=1.4, label="LGED Unique Rural Roads"),
            Patch(facecolor="none", edgecolor="#22c55e", linewidth=1.8, label="Town-Centre Slice (±1536 m)"),
        ],
        loc="lower left",
        fontsize=7,
        facecolor="#0f172a",
        edgecolor="#334155",
        labelcolor="#e2e8f0",
    )

    # Panel 2: Town-Centre Vertical Slice Detail
    ax2.set_facecolor("#111923")
    water.plot(ax=ax2, color="#0284c7", alpha=0.85, linewidth=0.3, edgecolor="#38bdf8") if not water.empty else None
    roads[roads["priority"] == "local"].plot(ax=ax2, color="#64748b", linewidth=0.5, alpha=0.8) if not roads.empty else None
    roads[roads["priority"] == "major"].plot(ax=ax2, color="#f97316", linewidth=1.4, alpha=0.95) if not roads.empty else None
    if not rails.empty:
        rails.plot(ax=ax2, color="#f8fafc", linewidth=1.3, linestyle="--")
    if not buildings.empty:
        buildings.plot(ax=ax2, color="#eab308", alpha=0.65, linewidth=0.1, edgecolor="#713f12")

    # Draw 512 m chunk grid
    for offset in np.arange(-slice_half, slice_half + 1, cfg["chunkSizeMeters"]):
        ax2.axvline(e0 + offset, color="#334155", linewidth=0.5, linestyle=":")
        ax2.axhline(n0 + offset, color="#334155", linewidth=0.5, linestyle=":")

    ax2.scatter([e0], [n0], color="#ef4444", s=80, zorder=10, edgecolors="white", linewidth=1.2, label="Verified Spawn / Origin")
    ax2.set_xlim(e0 - slice_half, e0 + slice_half)
    ax2.set_ylim(n0 - slice_half, n0 + slice_half)
    ax2.set_title("Feni Town-Centre Vertical Slice (6×6 × 512 m Chunks)", color="#e2e8f0", fontsize=10.5)
    ax2.set_xlabel("Easting (m, EPSG:32646)", color="#94a3b8", fontsize=8)
    ax2.set_ylabel("Northing (m, EPSG:32646)", color="#94a3b8", fontsize=8)
    ax2.tick_params(colors="#94a3b8", labelsize=7)
    ax2.legend(loc="lower left", fontsize=7.5, facecolor="#0f172a", edgecolor="#334155", labelcolor="#e2e8f0")

    plt.tight_layout(rect=[0, 0, 1, 0.94])
    out_path = runtime_dir / "gis-preview.png"
    fig.savefig(out_path, dpi=140, facecolor=fig.get_facecolor())
    plt.close(fig)
    print(f"Saved GIS preview to {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
