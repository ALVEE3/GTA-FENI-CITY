# Technical Design Document — Feni Sadar 1:1 Open-World Browser Game

**Version:** 0.1.0 (Phase 1–3 Foundation & Town-Centre Vertical Slice)  
**Engine:** Babylon.js 9.x + TypeScript 5.8 + Vite 6  
**Target Platform:** Desktop Browsers (WebGPU preferred, WebGL 2 fallback)  
**Geographic Target:** Feni Sadar Upazila, Feni District, Bangladesh (1:1 metric scale)

---

## 1. Architecture Overview

The repository separates **offline GIS preprocessing** (`scripts/gis/`, `scripts/validation/`, Python `.venv`, gitignored `data/raw/` and `data/intermediate/`) from the **browser runtime** (`src/`, `public/world/feni-sadar/`). Raw national datasets, Python packages, and GIS binaries are never bundled into the browser build.

```mermaid
flowchart LR
  subgraph Offline["Offline GIS Pipeline (Python)"]
    A["acquire_data.py"] --> B["validate_layers.py"]
    B --> C["reproject_layers.py (EPSG:32646)"]
    C --> D["clip_layers.py (Upazila + 1 km)"]
    D --> E["process_dem.py (Copernicus GLO-30)"]
    E --> F["export_chunks.py"]
    F --> G["generate_manifest.py + render_preview.py"]
  end
  subgraph Runtime["Browser Runtime (Babylon.js + TS)"]
    H["public/world/feni-sadar/"] --> I["ChunkLoader (bounded async queue)"]
    I --> J["WorldManager (512 m chunks)"]
    J --> K["Terrain / Roads / Buildings / Water / Vegetation"]
    K --> L["Third-Person Player + Physics/Collision"]
    K --> M["Aligned In-Game Geographic Map"]
  end
  G --> H
```

## 2. Coordinate System & Scale Contract

- **Projected CRS:** `EPSG:32646` (WGS 84 / UTM Zone 46N), metres. Central meridian 93°E; Feni Sadar spans ~91.31°E–91.49°E, yielding a local UTM scale factor of ~0.99991 (< 1 cm distortion per 100 m).
- **Survey of Bangladesh Reference:** `BUTM 2010` (`+proj=tmerc +lat_0=0 +lon_0=90 +k=0.9996 +x_0=500000 +y_0=0 +datum=WGS84 +units=m +no_defs`). Future SoB/NSDI vector layers must be transformed explicitly using verified CRS definitions — never relabeled.
- **Vertical Datum:** `EGM2008` orthometric heights (`EPSG:3855`) from Copernicus DEM GLO-30.
- **Local Origin (`E0, N0, H0`):** Stored in `public/world/feni-sadar/manifest.json`, derived deterministically from the verified OSM road centerline snapped near the Feni town-centre anchor (`Trunk Road / Zero Point`) with DEM bilinear height `H0`.
- **Axis Convention (`1 Babylon unit = 1 metre`):**
  - `X = E - E0` (`+X` East, `-X` West)
  - `Y = H - H0` (`+Y` Up)
  - `Z = -(N - N0)` (`+Z` South, `-Z` North)
- **Important handedness note:** Babylon.js defaults to a left-handed coordinate system (`+X` right, `+Y` up, `+Z` forward). Looking North (`-Z`) puts East on `+X` (right) — Wait: in a left-handed system, forward `-Z` with up `+Y` puts right at `-X`, whereas forward `+Z` with up `+Y` puts right at `+X`. We use explicit world-space compass axes (`+X = East`, `-Z = North`, `+Z = South`) consistently across meshes, terrain heightfields, player movement (`sin(yaw)` / `cos(yaw)`), compass, and the 2D geographic map!

## 3. Rendering & Physics Strategy

- **Renderer (`src/engine/Renderer.ts`):** Probes `WebGPUEngine.IsSupportedAsync` first and initializes WebGPU when enabled/stable (URL flag `?renderer=webgl` forces WebGL 2 for side-by-side fallback testing). Falls back cleanly to WebGL 2 `Engine`. If neither is supported, displays a clear diagnostic error message.
- **Lighting & Quality Presets:** Low / Medium / High presets control hardware scaling, shadow map resolution (off / 1024 / 2048), fog/view radius, vegetation density, and water reflections. Avoids expensive post-processing by default on mid-range hardware.
- **Collision & Physics:** Loads Havok WASM lazily if desired in later phases (`@babylonjs/havok` is installed); for the reliable Phase 3 vertical slice with zero external CDN fetch risk, uses an analytical + polygon/capsule collision solver (terrain heightfield sampling, road/bridge surface deck clamping, 2D extruded building polygon capsule resolution with sliding response, chunk-bounded collision checks). The architecture allows plugging Havok static rigid bodies per chunk without changing player gameplay code.

## 4. World Streaming & Chunk Architecture

- **Chunk Size:** `512 m × 512 m` (configurable via `manifest.json`).
- **Terrain Chunks:** Float32 little-endian heightfields (`65 × 65` vertices = 8 m spacing) stored as compact `.f32` binary files (~16.9 KB each) covering the **entire** Feni Sadar Upazila + 1 km buffer.
- **Vector Chunks:** High-detail JSON chunks exported initially for the **Feni Town-Centre Vertical Slice** (`6 × 6` chunks = `3072 m × 3072 m` around verified origin).
- **ChunkLoader (`src/world/ChunkLoader.ts`):** Bounded concurrent async queue (default 3 in-flight requests), `AbortController` cancellation on unload, deduplicated in-flight promises, LRU cache, directional movement prioritization, and safe GPU disposal of chunk meshes/materials only when no other chunk shares the material.
- **Graceful Recovery:** Missing vector chunks outside the vertical slice load terrain smoothly and report missing vector detail gracefully without crashing.

## 5. Known Scope Boundaries (v0.1.0 Vertical Slice)

**Implemented in this vertical slice:**
- Verified HDX COD-AB official Upazila boundary + geoBoundaries ADM4 union/municipal boundaries + cross-source discrepancy logging.
- Real Copernicus DEM GLO-30 terrain (both N23E091 and N22E091 tiles mosaicked, reprojected, and clipped to Upazila + 1 km buffer).
- Real OSM roads, railways, water polygons, waterways, building footprints (with multipolygon holes), landuse, trees, barriers, lamps, and POIs with source IDs and height confidence flags.
- Third-person character controller (capsule collision, WASD camera-relative movement, Shift sprint, Space jump, idle/walk/run/jump procedural animation blending, camera wall/terrain collision avoidance, surface-aware Web Audio footsteps, E interaction, M aligned world map, Esc pause menu).
- Exploration discovery journal + IndexedDB save/load + reset confirmation.
- Graphics presets (Low/Medium/High), terrain/chunk debug overlay, and WebGPU/WebGL 2 selection.

**Not yet implemented (planned Phases 4–8):**
- Survey of Bangladesh / NSDI direct boundary download and LGED shapefile deduplication/rural road classification.
- Full-Upazila Geofabrik `.osm.pbf` Osmium ingestion for all 12 unions + Feni Paurashava outside the town-centre vertical slice.
- Reference-based custom GLB landmark models and streaming building interiors.
- Seamless junction fillet/roundabout polygon tessellation and bridge pier structural meshes.
- Full day/night dynamic sky shader, volumetric clouds, weather, and PBR texture atlas compression (KTX2/Basis).
- Reference-hardware 1080p 60 FPS benchmark measurements.
