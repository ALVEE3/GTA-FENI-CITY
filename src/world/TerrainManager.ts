import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLines } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { ChunkLoader } from './ChunkLoader';
import { worldToChunk } from './GeoCoordinates';
import type { ProceduralTextures } from './ProceduralTextures';
import type { TerrainChunkMeta, TerrainIndex } from './types';
import type { WorldCoverSampler } from './WorldCoverSampler';

interface LoadedTerrainChunk {
  key: string;
  cx: number;
  cz: number;
  heights: Float32Array;
  mesh: Mesh;
  debugMesh?: Mesh;
}

/**
 * Streams 512 m x 512 m Copernicus DEM GLO-30 heightfield chunks (65 x 65 Float32 little-endian).
 * Provides continuous bilinear elevation queries for roads, buildings, water, trees, and player physics.
 */
export class TerrainManager {
  private readonly scene: Scene;
  private readonly baseUrl: string;
  private readonly index: TerrainIndex;
  private readonly metaMap = new Map<string, TerrainChunkMeta>();
  private readonly loaded = new Map<string, LoadedTerrainChunk>();
  private readonly loader: ChunkLoader<Float32Array>;
  private readonly material: PBRMaterial;
  private readonly debugMat: StandardMaterial;
  private showDebug = false;
  private readonly size: number;
  private readonly gridN: number;
  private worldCover: WorldCoverSampler | null = null;

  constructor(
    scene: Scene,
    baseUrl: string,
    index: TerrainIndex,
    worldCover: WorldCoverSampler | null = null,
    textures: ProceduralTextures | null = null
  ) {
    this.scene = scene;
    this.baseUrl = baseUrl;
    this.index = index;
    this.size = index.chunkSizeMeters;
    this.gridN = index.gridSize;
    this.worldCover = worldCover;
    this.loader = new ChunkLoader<Float32Array>(4, 96);

    for (const meta of index.chunks) {
      this.metaMap.set(meta.key, meta);
    }

    // Subtle procedural alluvial soil + grass PBR terrain texture + cracked-rock/soil bump map
    const tex = this.createGroundTexture();
    this.material = new PBRMaterial('terrainMat', scene);
    this.material.albedoTexture = tex;
    if (textures) {
      this.material.bumpTexture = textures.rockNormal;
      this.material.bumpTexture.level = 0.65;
    }
    this.material.roughness = 0.91;
    this.material.metallic = 0.0;

    this.debugMat = new StandardMaterial('terrainDebugMat', scene);
    this.debugMat.wireframe = true;
    this.debugMat.emissiveColor = new Color3(0.15, 0.95, 0.45);
    this.debugMat.disableLighting = true;
    this.debugMat.alpha = 0.55;
  }

  get loadedCount(): number {
    return this.loaded.size;
  }

  setDebugVisible(visible: boolean): void {
    this.showDebug = visible;
    for (const chunk of this.loaded.values()) {
      if (visible && !chunk.debugMesh) {
        chunk.debugMesh = this.buildDebugBorder(chunk.cx, chunk.cz, chunk.heights);
      } else if (!visible && chunk.debugMesh) {
        chunk.debugMesh.dispose();
        chunk.debugMesh = undefined;
      }
    }
  }

  hasChunk(key: string): boolean {
    return this.loaded.has(key);
  }

  cancelAllPending(): void {
    this.loader.cancelAll();
  }

  /**
   * Ensure terrain chunk is loaded and return its Float32 height grid.
   */
  async ensureChunk(cx: number, cz: number, priority = 0): Promise<LoadedTerrainChunk | null> {
    const key = `${cx}_${cz}`;
    const existing = this.loaded.get(key);
    if (existing) return existing;
    const meta = this.metaMap.get(key);
    if (!meta) return null;

    const heights = await this.loader.load({
      key,
      priority,
      loader: async (signal) => {
        const res = await fetch(`${this.baseUrl}${meta.file}`, { signal });
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching terrain ${meta.file}`);
        const buf = await res.arrayBuffer();
        return new Float32Array(buf);
      },
    });

    if (this.loaded.has(key)) return this.loaded.get(key)!;
    const mesh = this.buildTerrainMesh(cx, cz, heights);
    const loaded: LoadedTerrainChunk = { key, cx, cz, heights, mesh };
    if (this.showDebug) {
      loaded.debugMesh = this.buildDebugBorder(cx, cz, heights);
    }
    this.loaded.set(key, loaded);
    return loaded;
  }

  unloadOutside(centerCx: number, centerCz: number, radius: number): void {
    for (const [key, chunk] of this.loaded.entries()) {
      if (Math.abs(chunk.cx - centerCx) > radius || Math.abs(chunk.cz - centerCz) > radius) {
        chunk.mesh.dispose();
        chunk.debugMesh?.dispose();
        this.loaded.delete(key);
      }
    }
  }

  /**
   * Bilinear terrain height lookup in Babylon world coordinates (relative to H0).
   * Returns 0 if chunk is not yet loaded.
   */
  sampleHeight(x: number, z: number): number {
    const cc = worldToChunk(x, z, this.size);
    const chunk = this.loaded.get(cc.key) ?? this.makeDummyFromCache(cc.key, cc.cx, cc.cz);
    if (!chunk) return 0;

    const localX = Math.max(0, Math.min(this.size, x - cc.cx * this.size));
    const localZ = Math.max(0, Math.min(this.size, z - cc.cz * this.size));
    const fx = (localX / this.size) * (this.gridN - 1);
    const fz = (localZ / this.size) * (this.gridN - 1);
    const c0 = Math.min(this.gridN - 2, Math.floor(fx));
    const r0 = Math.min(this.gridN - 2, Math.floor(fz));
    const tx = fx - c0;
    const tz = fz - r0;

    const h = chunk.heights;
    const v00 = h[r0 * this.gridN + c0];
    const v10 = h[r0 * this.gridN + c0 + 1];
    const v01 = h[(r0 + 1) * this.gridN + c0];
    const v11 = h[(r0 + 1) * this.gridN + c0 + 1];
    const top = v00 * (1 - tx) + v10 * tx;
    const bot = v01 * (1 - tx) + v11 * tx;
    return top * (1 - tz) + bot * tz;
  }

  dispose(): void {
    this.loader.cancelAll();
    for (const c of this.loaded.values()) {
      c.mesh.dispose();
      c.debugMesh?.dispose();
    }
    this.loaded.clear();
    this.material.dispose(true, true);
    this.debugMat.dispose();
  }

  private makeDummyFromCache(key: string, cx: number, cz: number): { heights: Float32Array; cx: number; cz: number } | null {
    const cached = this.loader.getCached(key);
    return cached ? { heights: cached, cx, cz } : null;
  }

  private buildTerrainMesh(cx: number, cz: number, heights: Float32Array): Mesh {
    const n = this.gridN;
    const x0 = cx * this.size;
    const z0 = cz * this.size;
    const step = this.size / (n - 1);

    const positions = new Float32Array(n * n * 3);
    const uvs = new Float32Array(n * n * 2);
    const colors = new Float32Array(n * n * 4);
    const indices: number[] = [];

    const span = Math.max(1.0, this.index.maxY - this.index.minY);
    for (let r = 0; r < n; r++) {
      const wz = z0 + r * step;
      for (let c = 0; c < n; c++) {
        const idx = r * n + c;
        const wx = x0 + c * step;
        const wz = z0 + r * step;
        let wy = heights[idx];

        // Estimate local DEM slope magnitude for cracked-rock displacement mapping on cliffs/embankments
        const hL = heights[r * n + Math.max(0, c - 1)];
        const hR = heights[r * n + Math.min(n - 1, c + 1)];
        const hU = heights[Math.max(0, r - 1) * n + c];
        const hD = heights[Math.min(n - 1, r + 1) * n + c];
        const slope = Math.hypot((hR - hL) / (2 * step), (hD - hU) / (2 * step));
        const rockMask = Math.max(0, Math.min(1, (slope - 0.075) / 0.14));
        if (rockMask > 0.01) {
          // Deterministic multi-octave cracked-rock ridge displacement (zero impact on flat roads!)
          const ridge =
            Math.abs(Math.sin(wx * 0.083 + wz * 0.061) * Math.cos(wx * 0.047 - wz * 0.091)) * 0.65 +
            Math.abs(Math.sin(wx * 0.19 - wz * 0.15)) * 0.35;
          wy += (ridge - 0.32) * 1.45 * rockMask;
        }

        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = wy;
        positions[idx * 3 + 2] = wz;

        uvs[idx * 2] = c * 0.125;
        uvs[idx * 2 + 1] = r * 0.125;

        // Satellite-accurate ESA WorldCover 10 m biome tint blended smoothly with cracked-rock cliffs
        const t = Math.max(0, Math.min(1, (wy - this.index.minY) / span));
        let cr = 0.44 + t * 0.14;
        let cg = 0.56 + t * 0.08;
        let cb = 0.34 + t * 0.08;
        if (this.worldCover) {
          const [br, bg, bb] = this.worldCover.sampleBiomeTint(wx, wz);
          const elevShade = 0.94 + t * 0.14;
          cr = Math.min(1, br * elevShade);
          cg = Math.min(1, bg * elevShade);
          cb = Math.min(1, bb * elevShade);
        }
        if (rockMask > 0.01) {
          // Blend stratified grey-brown cracked rock + dark crevices into steep cliff faces
          const strata = 0.78 + 0.22 * Math.sin(wy * 2.1 + wx * 0.04);
          const rr = 0.47 * strata;
          const rg = 0.43 * strata;
          const rb = 0.38 * strata;
          cr = cr * (1 - rockMask) + rr * rockMask;
          cg = cg * (1 - rockMask) + rg * rockMask;
          cb = cb * (1 - rockMask) + rb * rockMask;
        }
        colors[idx * 4] = cr;
        colors[idx * 4 + 1] = cg;
        colors[idx * 4 + 2] = cb;
        colors[idx * 4 + 3] = 1.0;
      }
    }

    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const tl = r * n + c;
        const tr = tl + 1;
        const bl = tl + n;
        const br = bl + 1;
        // Front-face CCW viewed from +Y looking down in Babylon LH space
        indices.push(tl, tr, bl);
        indices.push(tr, br, bl);
      }
    }

    const normals = new Float32Array(n * n * 3);
    VertexData.ComputeNormals(positions, indices, normals);

    const mesh = new Mesh(`terrain_${cx}_${cz}`, this.scene);
    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.normals = normals;
    vd.uvs = uvs;
    vd.colors = colors;
    vd.applyToMesh(mesh, false);

    mesh.material = this.material;
    mesh.useVertexColors = true;
    mesh.receiveShadows = true;
    mesh.checkCollisions = false;
    mesh.isPickable = true;
    mesh.freezeWorldMatrix();
    mesh.metadata = { kind: 'terrain', chunkKey: `${cx}_${cz}` };
    return mesh;
  }

  private buildDebugBorder(cx: number, cz: number, heights: Float32Array): Mesh {
    const x0 = cx * this.size;
    const z0 = cz * this.size;
    const yAvg = heights[Math.floor(heights.length / 2)] + 0.35;
    const box = CreateLines(
      `terrain_dbg_${cx}_${cz}`,
      {
        points: [
          new Vector3(x0, yAvg, z0),
          new Vector3(x0 + this.size, yAvg, z0),
          new Vector3(x0 + this.size, yAvg, z0 + this.size),
          new Vector3(x0, yAvg, z0 + this.size),
          new Vector3(x0, yAvg, z0),
        ],
      },
      this.scene
    );
    box.color = new Color3(0.2, 0.95, 0.55);
    box.isPickable = false;
    return box;
  }

  private createGroundTexture(): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture('terrainTex', { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    // Neutral pale organic grain base so WorldCover satellite biome vertex colors shine accurately
    ctx.fillStyle = '#dad8ce';
    ctx.fillRect(0, 0, size, size);
    // Seamless organic multi-tone delta grass & alluvial earth variation
    let seed = 1337;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 360; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 8 + rand() * 20;
      const light = rand() > 0.48;
      ctx.fillStyle = light ? 'rgba(244, 242, 232, 0.11)' : 'rgba(130, 128, 114, 0.11)';
      // Wrap patches toroidally across all 9 tile offsets so edges NEVER show a grid seam
      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          if (x + ox + r < 0 || x + ox - r > size || y + oy + r < 0 || y + oy - r > size) continue;
          ctx.beginPath();
          ctx.arc(x + ox, y + oy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    for (let i = 0; i < 5200; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const s = 1 + rand() * 2.4;
      ctx.fillStyle = rand() > 0.5 ? 'rgba(216, 226, 186, 0.10)' : 'rgba(66, 82, 50, 0.11)';
      ctx.fillRect(x, y, s, s);
    }
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }
}
