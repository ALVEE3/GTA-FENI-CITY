import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { BuildingManager } from './BuildingManager';
import { ChunkLoader } from './ChunkLoader';
import { worldToChunk } from './GeoCoordinates';
import { LandmarkManager } from './LandmarkManager';
import { RoadManager } from './RoadManager';
import { TerrainManager } from './TerrainManager';
import type { BuildingCollider, ChunkData, ChunkIndex, TerrainIndex, WorldManifest } from './types';
import { VegetationManager } from './VegetationManager';
import { WaterManager } from './WaterManager';

interface ActiveVectorChunk {
  key: string;
  cx: number;
  cz: number;
  meshes: Mesh[];
  colliders: BuildingCollider[];
  landmarkIds: string[];
  getRoadHeight: (x: number, z: number) => number | null;
}

/**
 * Coordinates streaming of 512 m x 512 m terrain heightfields and vector detail chunks
 * around the player with movement-direction prioritization, deduplication, cancellation,
 * LRU caching, and safe GPU disposal.
 */
export class WorldManager {
  readonly manifest: WorldManifest;
  readonly terrain: TerrainManager;
  readonly roads: RoadManager;
  readonly buildings: BuildingManager;
  readonly water: WaterManager;
  readonly vegetation: VegetationManager;
  readonly landmarks: LandmarkManager;

  private readonly baseUrl: string;
  private readonly chunkSize: number;
  private readonly chunkIndexMap = new Map<string, string>();
  private readonly vectorLoader: ChunkLoader<ChunkData | null>;
  private readonly activeChunks = new Map<string, ActiveVectorChunk>();
  private readonly pendingKeys = new Set<string>();
  private readonly missingChunkKeys = new Set<string>();
  private shadowGenerator: ShadowGenerator | null;
  private vegetationDensity: number;
  private activeRadiusChunks = 2;
  private lastCenterKey = '';

  constructor(
    scene: Scene,
    baseUrl: string,
    manifest: WorldManifest,
    terrainIndex: TerrainIndex,
    chunkIndex: ChunkIndex,
    shadowGenerator: ShadowGenerator | null,
    vegetationDensity: number
  ) {
    this.baseUrl = baseUrl;
    this.manifest = manifest;
    this.chunkSize = manifest.chunks.chunkSizeMeters;
    this.shadowGenerator = shadowGenerator;
    this.vegetationDensity = vegetationDensity;

    for (const c of chunkIndex.chunks) {
      this.chunkIndexMap.set(c.key, c.file);
    }

    this.terrain = new TerrainManager(scene, baseUrl, terrainIndex);
    this.roads = new RoadManager(scene);
    this.buildings = new BuildingManager(scene);
    this.water = new WaterManager(scene);
    this.vegetation = new VegetationManager(scene);
    this.landmarks = new LandmarkManager(scene);
    this.vectorLoader = new ChunkLoader<ChunkData | null>(3, 48);
  }

  setGraphicsConfig(shadowGenerator: ShadowGenerator | null, radiusChunks: number, vegDensity: number): void {
    this.shadowGenerator = shadowGenerator;
    this.activeRadiusChunks = radiusChunks;
    this.vegetationDensity = vegDensity;
    this.lastCenterKey = '';
  }

  get loadedChunkCount(): number {
    return this.activeChunks.size;
  }

  get pendingLoadCount(): number {
    return this.vectorLoader.pendingCount;
  }

  getActiveChunkKeys(): string[] {
    return Array.from(this.activeChunks.keys());
  }

  getMissingVectorChunkCount(): number {
    return this.missingChunkKeys.size;
  }

  /**
   * Collect building colliders within the player's current and adjacent chunks.
   */
  getNearbyColliders(x: number, z: number): BuildingCollider[] {
    const cc = worldToChunk(x, z, this.chunkSize);
    const out: BuildingCollider[] = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const ch = this.activeChunks.get(`${cc.cx + dx}_${cc.cz + dz}`);
        if (ch) out.push(...ch.colliders);
      }
    }
    return out;
  }

  /**
   * Sample ground surface height (terrain + road deck/bridge lift where applicable).
   */
  sampleGroundHeight(x: number, z: number): { y: number; surface: 'road' | 'terrain' } {
    const tY = this.terrain.sampleHeight(x, z);
    const cc = worldToChunk(x, z, this.chunkSize);
    const ch = this.activeChunks.get(cc.key);
    if (ch) {
      const roadY = ch.getRoadHeight(x, z);
      if (roadY !== null && roadY >= tY - 0.1) {
        return { y: roadY, surface: 'road' };
      }
    }
    return { y: tY, surface: 'terrain' };
  }

  /**
   * Preload spawn chunk and immediate neighbors so the player never starts in void.
   */
  async preloadAround(x: number, z: number, onProgress?: (done: number, total: number) => void): Promise<void> {
    const cc = worldToChunk(x, z, this.chunkSize);
    const coords: Array<{ cx: number; cz: number; dist: number }> = [];
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        coords.push({ cx: cc.cx + dx, cz: cc.cz + dz, dist: Math.hypot(dx, dz) });
      }
    }
    coords.sort((a, b) => a.dist - b.dist);
    let done = 0;
    for (const c of coords) {
      await this.loadChunk(c.cx, c.cz, c.dist);
      done++;
      onProgress?.(done, coords.length);
    }
    this.lastCenterKey = cc.key;
  }

  update(playerX: number, playerZ: number, moveDirX = 0, moveDirZ = 0, dt = 0.016): void {
    this.water.update(dt);
    this.landmarks.update(dt);

    const cc = worldToChunk(playerX, playerZ, this.chunkSize);
    if (cc.key === this.lastCenterKey && this.pendingKeys.size === 0) return;
    this.lastCenterKey = cc.key;

    const r = this.activeRadiusChunks;
    const terrainR = r + 1;

    // Unload distant vector chunks safely
    for (const [key, ch] of this.activeChunks.entries()) {
      if (Math.abs(ch.cx - cc.cx) > r + 1 || Math.abs(ch.cz - cc.cz) > r + 1) {
        for (const m of ch.meshes) {
          m.dispose();
        }
        this.landmarks.removeLandmarks(ch.landmarkIds);
        this.activeChunks.delete(key);
      }
    }
    this.terrain.unloadOutside(cc.cx, cc.cz, terrainR + 1);

    // Queue surrounding terrain (wider radius) & vector chunks prioritized in movement direction
    const toLoad: Array<{ cx: number; cz: number; prio: number }> = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = cc.cx + dx;
        const cz = cc.cz + dz;
        const key = `${cx}_${cz}`;
        if (this.activeChunks.has(key) || this.pendingKeys.has(key)) continue;
        const dist = Math.hypot(dx, dz);
        const dot = moveDirX * dx + moveDirZ * dz;
        const prio = dist - Math.max(0, dot) * 0.45;
        toLoad.push({ cx, cz, prio });
      }
    }
    toLoad.sort((a, b) => a.prio - b.prio);
    for (const item of toLoad) {
      void this.loadChunk(item.cx, item.cz, item.prio);
    }

    // Horizon terrain ring
    for (let dz = -terrainR; dz <= terrainR; dz++) {
      for (let dx = -terrainR; dx <= terrainR; dx++) {
        const cx = cc.cx + dx;
        const cz = cc.cz + dz;
        if (!this.terrain.hasChunk(`${cx}_${cz}`)) {
          void this.terrain.ensureChunk(cx, cz, Math.hypot(dx, dz) + 2).catch(() => {});
        }
      }
    }
  }

  dispose(): void {
    this.vectorLoader.cancelAll();
    for (const ch of this.activeChunks.values()) {
      for (const m of ch.meshes) m.dispose();
    }
    this.activeChunks.clear();
    this.landmarks.dispose();
    this.vegetation.dispose();
    this.water.dispose();
    this.buildings.dispose();
    this.roads.dispose();
    this.terrain.dispose();
  }

  private async loadChunk(cx: number, cz: number, priority: number): Promise<void> {
    const key = `${cx}_${cz}`;
    if (this.activeChunks.has(key) || this.pendingKeys.has(key)) return;
    this.pendingKeys.add(key);

    try {
      await this.terrain.ensureChunk(cx, cz, priority);
      const file = this.chunkIndexMap.get(key);
      if (!file) {
        this.missingChunkKeys.add(key);
        return;
      }

      const data = await this.vectorLoader.load({
        key,
        priority,
        loader: async (signal) => {
          const res = await fetch(`${this.baseUrl}${file}`, { signal });
          if (res.status === 404) return null;
          if (!res.ok) throw new Error(`HTTP ${res.status} fetching chunk ${file}`);
          return (await res.json()) as ChunkData;
        },
      });
      if (!data || this.activeChunks.has(key)) return;

      const meshes: Mesh[] = [];
      const roadBuilt = this.roads.buildChunkRoads(key, data.roads, data.rails, this.terrain);
      meshes.push(...roadBuilt.meshes);

      const waterBuilt = this.water.buildChunkWaterAndLanduse(
        key,
        data.water,
        data.waterways,
        data.landuse,
        this.terrain
      );
      meshes.push(...waterBuilt.meshes);

      const bldgBuilt = this.buildings.buildChunkBuildings(key, data.buildings, this.shadowGenerator);
      meshes.push(...bldgBuilt.meshes);

      const vegMeshes = this.vegetation.buildChunkVegetation(
        key,
        data.trees,
        data.landuse,
        this.terrain,
        bldgBuilt.colliders,
        roadBuilt.isNearRoad,
        waterBuilt.isInWater,
        this.vegetationDensity
      );
      meshes.push(...vegMeshes);

      const addedLms = this.landmarks.addChunkPois(key, data.pois, this.terrain);

      this.activeChunks.set(key, {
        key,
        cx,
        cz,
        meshes,
        colliders: bldgBuilt.colliders,
        landmarkIds: addedLms.map((l) => l.id),
        getRoadHeight: roadBuilt.getSurfaceHeight,
      });
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') {
        console.warn(`[WorldManager] Recoverable error loading chunk ${key}:`, err);
      }
    } finally {
      this.pendingKeys.delete(key);
    }
  }
}
