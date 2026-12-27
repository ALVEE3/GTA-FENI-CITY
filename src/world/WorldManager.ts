import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { BuildingManager } from './BuildingManager';
import { ChunkLoader } from './ChunkLoader';
import { worldToChunk } from './GeoCoordinates';
import { InfraManager } from './InfraManager';
import { LandmarkArchitecture } from './LandmarkArchitecture';
import { LandmarkManager } from './LandmarkManager';
import type { ProceduralTextures } from './ProceduralTextures';
import { RoadManager } from './RoadManager';
import { TerrainManager } from './TerrainManager';
import type { BuildingCollider, ChunkData, ChunkIndex, TerrainIndex, WorldManifest } from './types';
import { VegetationManager } from './VegetationManager';
import { WaterManager } from './WaterManager';
import type { WorldCoverSampler } from './WorldCoverSampler';

interface ActiveVectorChunk {
  key: string;
  cx: number;
  cz: number;
  lod: 0 | 1;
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
  readonly infra: InfraManager;
  readonly heroArchitecture: LandmarkArchitecture;
  private readonly worldCover: WorldCoverSampler | null;

  private readonly baseUrl: string;
  private readonly chunkSize: number;
  private readonly chunkIndexMap = new Map<string, string>();
  private readonly vectorLoader: ChunkLoader<ChunkData | null>;
  private readonly activeChunks = new Map<string, ActiveVectorChunk>();
  private readonly pendingKeys = new Set<string>();
  private readonly missingChunkKeys = new Set<string>();
  private readonly readyToBuild = new Map<string, { cx: number; cz: number; data: ChunkData; prio: number; lod: 0 | 1 }>();
  private generation = 0;
  private isTeleporting = false;
  private shadowGenerator: ShadowGenerator | null;
  private vegetationDensity: number;
  private activeRadiusChunks = 2;
  private nearLodRadiusChunks = 1;
  private maxTreesPerChunk = 240;
  private lastCenterKey = '';

  constructor(
    scene: Scene,
    baseUrl: string,
    manifest: WorldManifest,
    terrainIndex: TerrainIndex,
    chunkIndex: ChunkIndex,
    shadowGenerator: ShadowGenerator | null,
    vegetationDensity: number,
    worldCover: WorldCoverSampler | null = null,
    textures: ProceduralTextures,
    enableMirror = true
  ) {
    this.baseUrl = baseUrl;
    this.manifest = manifest;
    this.chunkSize = manifest.chunks.chunkSizeMeters;
    this.shadowGenerator = shadowGenerator;
    this.vegetationDensity = vegetationDensity;
    this.worldCover = worldCover;

    for (const c of chunkIndex.chunks) {
      this.chunkIndexMap.set(c.key, c.file);
    }

    this.terrain = new TerrainManager(scene, baseUrl, terrainIndex, worldCover, textures);
    this.roads = new RoadManager(scene);
    this.buildings = new BuildingManager(scene);
    this.water = new WaterManager(scene, textures, enableMirror);
    this.vegetation = new VegetationManager(scene, textures);
    this.landmarks = new LandmarkManager(scene);
    this.infra = new InfraManager(scene);
    this.heroArchitecture = new LandmarkArchitecture(scene, manifest.coordinateSystem.origin, this.chunkSize, textures);
    this.vectorLoader = new ChunkLoader<ChunkData | null>(3, 64);
  }

  setGraphicsConfig(
    shadowGenerator: ShadowGenerator | null,
    radiusChunks: number,
    vegDensity: number,
    nearLodRadius = 1,
    maxTrees = 240
  ): void {
    this.shadowGenerator = shadowGenerator;
    this.activeRadiusChunks = radiusChunks;
    this.nearLodRadiusChunks = nearLodRadius;
    this.vegetationDensity = vegDensity;
    this.maxTreesPerChunk = maxTrees;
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
   * Find a nearby open position outside any building footprint (prevents teleporting inside walls).
   */
  findSafeOpenSpot(x: number, z: number): { x: number; z: number } {
    const colliders = this.getNearbyColliders(x, z);
    const isBlocked = (px: number, pz: number): boolean => {
      for (const c of colliders) {
        if (px < c.minX - 1.2 || px > c.maxX + 1.2 || pz < c.minZ - 1.2 || pz > c.maxZ + 1.2) continue;
        // Quick point-in-polygon check via inline ray cast
        let inside = false;
        const r = c.outer;
        for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
          const xi = r[i][0];
          const zi = r[i][1];
          const xj = r[j][0];
          const zj = r[j][1];
          if (zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-12) + xi) inside = !inside;
        }
        if (inside) return true;
      }
      return false;
    };

    if (!isBlocked(x, z)) return { x, z };
    for (let rad = 4; rad <= 52; rad += 4) {
      for (let a = 0; a < 12; a++) {
        const ang = (a / 12) * Math.PI * 2;
        const cx = x + Math.cos(ang) * rad;
        const cz = z + Math.sin(ang) * rad;
        if (!isBlocked(cx, cz)) return { x: cx, z: cz };
      }
    }
    return { x, z };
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
   * Flush all loaded chunks and pending queues cleanly before loading around a distant teleport target.
   * Prevents chunk pileups (30+ chunks) and WebGPU visibility stalls across back-to-back long teleports.
   */
  async clearAndReloadAround(x: number, z: number): Promise<void> {
    this.generation++;
    this.isTeleporting = true;
    try {
      this.vectorLoader.cancelAll();
      this.terrain.cancelAllPending();
      this.readyToBuild.clear();
      this.pendingKeys.clear();
      for (const ch of this.activeChunks.values()) {
        for (const m of ch.meshes) m.dispose();
        this.water.unloadChunk(ch.key);
        this.landmarks.removeLandmarks(ch.landmarkIds);
      }
      this.activeChunks.clear();
      const cc = worldToChunk(x, z, this.chunkSize);
      this.terrain.unloadOutside(cc.cx, cc.cz, 1);
      this.lastCenterKey = cc.key;
      await this.preloadAround(x, z);
    } finally {
      this.isTeleporting = false;
    }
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
      const lod: 0 | 1 = Math.max(Math.abs(c.cx - cc.cx), Math.abs(c.cz - cc.cz)) <= this.nearLodRadiusChunks ? 0 : 1;
      await this.loadChunk(c.cx, c.cz, c.dist, true, lod);
      done++;
      onProgress?.(done, coords.length);
    }
    this.lastCenterKey = cc.key;
  }

  update(
    playerX: number,
    playerZ: number,
    moveDirX = 0,
    moveDirZ = 0,
    dt = 0.016,
    skyDome?: AbstractMesh | null
  ): void {
    this.water.update(dt, playerX, playerZ, skyDome);
    this.landmarks.update(dt);
    if (this.isTeleporting) return;

    // Amortize GPU mesh construction: build at most 1 queued chunk per frame
    // to prevent chunk-crossing frame-time spikes while sprinting.
    if (this.readyToBuild.size > 0) {
      let bestKey: string | null = null;
      let bestPrio = Infinity;
      for (const [k, item] of this.readyToBuild.entries()) {
        const dist = Math.hypot((item.cx + 0.5) * this.chunkSize - playerX, (item.cz + 0.5) * this.chunkSize - playerZ);
        if (dist < bestPrio) {
          bestPrio = dist;
          bestKey = k;
        }
      }
      if (bestKey) {
        const item = this.readyToBuild.get(bestKey)!;
        this.readyToBuild.delete(bestKey);
        this.commitChunkBuild(bestKey, item.cx, item.cz, item.data, item.lod);
      }
    }

    const cc = worldToChunk(playerX, playerZ, this.chunkSize);
    if (cc.key === this.lastCenterKey && this.pendingKeys.size === 0 && this.readyToBuild.size === 0) return;
    this.lastCenterKey = cc.key;

    const r = this.activeRadiusChunks;
    const terrainR = r + 1;

    // Discard queued builds that are already out of range
    for (const [k, item] of this.readyToBuild.entries()) {
      if (Math.abs(item.cx - cc.cx) > r || Math.abs(item.cz - cc.cz) > r) {
        this.readyToBuild.delete(k);
      }
    }

    // Unload distant vector chunks strictly beyond active radius & queue LOD transitions for cached chunks
    for (const [key, ch] of this.activeChunks.entries()) {
      const cDist = Math.max(Math.abs(ch.cx - cc.cx), Math.abs(ch.cz - cc.cz));
      if (cDist > r) {
        for (const m of ch.meshes) {
          m.dispose();
        }
        this.water.unloadChunk(key);
        this.landmarks.removeLandmarks(ch.landmarkIds);
        this.activeChunks.delete(key);
      } else {
        const desiredLod: 0 | 1 = cDist <= this.nearLodRadiusChunks ? 0 : 1;
        if (ch.lod !== desiredLod && !this.readyToBuild.has(key)) {
          const cached = this.vectorLoader.getCached(key);
          if (cached) {
            this.readyToBuild.set(key, { cx: ch.cx, cz: ch.cz, data: cached, prio: cDist, lod: desiredLod });
          }
        }
      }
    }
    this.terrain.unloadOutside(cc.cx, cc.cz, terrainR);

    // Queue surrounding terrain (wider radius) & vector chunks prioritized in movement direction
    const toLoad: Array<{ cx: number; cz: number; prio: number; lod: 0 | 1 }> = [];
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        const cx = cc.cx + dx;
        const cz = cc.cz + dz;
        const key = `${cx}_${cz}`;
        if (this.activeChunks.has(key) || this.pendingKeys.has(key) || this.readyToBuild.has(key)) continue;
        const dist = Math.hypot(dx, dz);
        const dot = moveDirX * dx + moveDirZ * dz;
        const prio = dist - Math.max(0, dot) * 0.45;
        const lod: 0 | 1 = Math.max(Math.abs(dx), Math.abs(dz)) <= this.nearLodRadiusChunks ? 0 : 1;
        toLoad.push({ cx, cz, prio, lod });
      }
    }
    toLoad.sort((a, b) => a.prio - b.prio);
    for (const item of toLoad) {
      void this.loadChunk(item.cx, item.cz, item.prio, false, item.lod);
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
    this.readyToBuild.clear();
    for (const ch of this.activeChunks.values()) {
      for (const m of ch.meshes) m.dispose();
    }
    this.activeChunks.clear();
    this.landmarks.dispose();
    this.heroArchitecture.dispose();
    this.infra.dispose();
    this.vegetation.dispose();
    this.water.dispose();
    this.buildings.dispose();
    this.roads.dispose();
    this.terrain.dispose();
  }

  private async loadChunk(cx: number, cz: number, priority: number, immediate = true, lod: 0 | 1 = 0): Promise<void> {
    const key = `${cx}_${cz}`;
    if (this.activeChunks.has(key) || this.pendingKeys.has(key) || this.readyToBuild.has(key)) return;
    const gen = this.generation;
    this.pendingKeys.add(key);

    try {
      await this.terrain.ensureChunk(cx, cz, priority);
      if (gen !== this.generation) return;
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
      if (gen !== this.generation || !data || this.activeChunks.has(key)) return;

      if (immediate) {
        this.commitChunkBuild(key, cx, cz, data, lod);
      } else {
        this.readyToBuild.set(key, { cx, cz, data, prio: priority, lod });
      }
    } catch (err) {
      if ((err as DOMException)?.name !== 'AbortError') {
        console.warn(`[WorldManager] Recoverable error loading chunk ${key}:`, err);
      }
    } finally {
      if (gen === this.generation) {
        this.pendingKeys.delete(key);
      }
    }
  }

  private commitChunkBuild(key: string, cx: number, cz: number, data: ChunkData, lod: 0 | 1 = 0): void {
    const existing = this.activeChunks.get(key);
    if (existing) {
      if (existing.lod === lod) return;
      for (const m of existing.meshes) m.dispose();
      this.water.unloadChunk(key);
      this.landmarks.removeLandmarks(existing.landmarkIds);
      this.activeChunks.delete(key);
    }
    const meshes: Mesh[] = [];
    const roadBuilt = this.roads.buildChunkRoads(key, data.roads, data.rails, this.terrain);
    meshes.push(...roadBuilt.meshes);
    if (this.shadowGenerator) {
      for (const sm of roadBuilt.shadowMeshes) {
        this.shadowGenerator.addShadowCaster(sm);
      }
    }

    const waterBuilt = this.water.buildChunkWaterAndLanduse(
      key,
      data.water,
      data.waterways,
      data.landuse,
      this.terrain
    );
    meshes.push(...waterBuilt.meshes);

    const bldgBuilt = this.buildings.buildChunkBuildings(
      key,
      data.buildings,
      lod === 0 ? this.shadowGenerator : null,
      (x, z) => roadBuilt.isNearRoad(x, z, -0.35, false),
      lod
    );
    meshes.push(...bldgBuilt.meshes);

    const vegMeshes = this.vegetation.buildChunkVegetation(
      key,
      data.trees,
      data.landuse,
      this.terrain,
      bldgBuilt.colliders,
      roadBuilt.isNearRoad,
      waterBuilt.isInWater,
      this.vegetationDensity,
      this.worldCover,
      lod,
      this.maxTreesPerChunk
    );
    if (this.shadowGenerator && lod === 0) {
      for (const vm of vegMeshes) {
        if (vm.metadata?.castShadow !== false) {
          this.shadowGenerator.addShadowCaster(vm);
        }
      }
    }
    meshes.push(...vegMeshes);

    const infraMeshes = this.infra.buildChunkInfra(
      key,
      this.terrain,
      data.powerTowers,
      data.chimneys,
      data.railPlatforms,
      data.levelCrossings,
      data.busStops
    );
    if (this.shadowGenerator) {
      for (const im of infraMeshes) {
        if (im.metadata?.castShadow) this.shadowGenerator.addShadowCaster(im);
      }
    }
    meshes.push(...infraMeshes);

    const heroMeshes = this.heroArchitecture.buildForChunk(key, this.terrain, this.shadowGenerator);
    meshes.push(...heroMeshes);

    const addedLms = this.landmarks.addChunkPois(key, data.pois, this.terrain);

    this.activeChunks.set(key, {
      key,
      cx,
      cz,
      lod,
      meshes,
      colliders: bldgBuilt.colliders,
      landmarkIds: addedLms.map((l) => l.id),
      getRoadHeight: roadBuilt.getSurfaceHeight,
    });
  }
}
