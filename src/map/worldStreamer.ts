import * as THREE from 'three';
import { getUrbanMaterials } from './textures';
import { buildTileMesh, type BuiltTile } from './tileBuilder';
import type { BuildingCollider, MapOverview, TileData, TileIndex } from './types';

export class WorldStreamer {
  private scene: THREE.Scene;
  private tileSize: number;
  private availableTiles: Set<string>;
  private loadedTiles = new Map<string, BuiltTile>();
  private loadingTiles = new Set<string>();
  private lastCenterKey = '';
  private radius = 2; // 5x5 = 2.5km x 2.5km active streaming window around car
  private baseUrl: string;

  public activeColliders: BuildingCollider[] = [];

  constructor(scene: THREE.Scene, overview: MapOverview, tileIndex: TileIndex, baseUrl: string) {
    this.scene = scene;
    this.tileSize = tileIndex.tileSize;
    this.availableTiles = new Set(tileIndex.tiles);
    this.baseUrl = baseUrl;

    this.buildBaseWorld(overview);
  }

  private buildBaseWorld(overview: MapOverview): void {
    const mats = getUrbanMaterials();

    // Realistic textured Bengal terrain / paddy-field ground plane (24km x 24km)
    const groundGeo = new THREE.PlaneGeometry(24000, 24000);
    groundGeo.rotateX(-Math.PI / 2);
    const ground = new THREE.Mesh(groundGeo, mats.groundTerrain);
    ground.receiveShadow = true;
    ground.position.y = 0;
    this.scene.add(ground);

    // Draw Feni Sadar Upazila outer border glowing line
    if (overview.boundary.length > 0) {
      const borderMat = new THREE.LineBasicMaterial({ color: 0xff4757 });
      for (const ring of overview.boundary) {
        const pts = ring.map(([x, z]) => new THREE.Vector3(x, 1.5, z));
        const geo = new THREE.BufferGeometry().setFromPoints(pts);
        this.scene.add(new THREE.Line(geo, borderMat));
      }
    }

    // Subtle GTA landmark beacons
    const beaconGeo = new THREE.CylinderGeometry(0.35, 1.8, 30, 8, 1, true);
    const beaconMat = new THREE.MeshBasicMaterial({
      color: 0xffb142,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    for (const lm of overview.landmarks) {
      const beacon = new THREE.Mesh(beaconGeo, beaconMat);
      beacon.position.set(lm.x, 15, lm.z);
      this.scene.add(beacon);
    }
  }

  public get loadedCount(): number {
    return this.loadedTiles.size;
  }

  public update(playerX: number, playerZ: number): void {
    const cx = Math.floor(playerX / this.tileSize);
    const cz = Math.floor(playerZ / this.tileSize);
    const centerKey = `${cx}_${cz}`;
    if (centerKey === this.lastCenterKey) return;
    this.lastCenterKey = centerKey;

    const needed = new Set<string>();
    for (let dx = -this.radius; dx <= this.radius; dx++) {
      for (let dz = -this.radius; dz <= this.radius; dz++) {
        const key = `${cx + dx}_${cz + dz}`;
        if (this.availableTiles.has(key)) {
          needed.add(key);
        }
      }
    }

    // Unload distant tiles
    let changed = false;
    for (const [key, tile] of this.loadedTiles.entries()) {
      if (!needed.has(key)) {
        this.scene.remove(tile.group);
        tile.dispose();
        this.loadedTiles.delete(key);
        changed = true;
      }
    }
    if (changed) this.rebuildColliderList();

    // Load newly entered tiles
    for (const key of needed) {
      if (!this.loadedTiles.has(key) && !this.loadingTiles.has(key)) {
        void this.loadTile(key);
      }
    }
  }

  private async loadTile(key: string): Promise<void> {
    this.loadingTiles.add(key);
    try {
      const res = await fetch(`${this.baseUrl}map/tiles/${key}.json`);
      if (!res.ok) return;
      const data: TileData = await res.json();
      const built = buildTileMesh(data);
      this.scene.add(built.group);
      this.loadedTiles.set(key, built);
      this.rebuildColliderList();
    } catch {
      // Ignore transient fetch errors
    } finally {
      this.loadingTiles.delete(key);
    }
  }

  private rebuildColliderList(): void {
    const list: BuildingCollider[] = [];
    for (const tile of this.loadedTiles.values()) {
      for (const c of tile.colliders) list.push(c);
    }
    this.activeColliders = list;
  }
}
