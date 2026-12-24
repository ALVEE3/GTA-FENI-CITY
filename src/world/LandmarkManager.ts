import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { TerrainManager } from './TerrainManager';
import type { PoiFeature } from './types';

export interface ActiveLandmark {
  id: string;
  name: string;
  category: string;
  confidence: string;
  x: number;
  y: number;
  z: number;
  marker: Mesh;
}

const DISCOVERABLE_CATS = new Set([
  'place_of_worship',
  'school',
  'college',
  'university',
  'hospital',
  'clinic',
  'townhall',
  'courthouse',
  'police',
  'fire_station',
  'marketplace',
  'bank',
  'post_office',
  'library',
  'railway_station',
  'bus_station',
  'stadium',
  'park',
  'memorial',
  'monument',
  'attraction',
  'museum',
]);

/**
 * Places subtle discoverable marker beacons strictly at verified OSM POI coordinates.
 * Never fabricates landmarks or coordinates.
 */
export class LandmarkManager {
  private readonly scene: Scene;
  private readonly undiscoveredMat: StandardMaterial;
  private readonly discoveredMat: StandardMaterial;
  private readonly active = new Map<string, ActiveLandmark>();
  private discoveredIds = new Set<string>();
  private time = 0;

  constructor(scene: Scene) {
    this.scene = scene;
    this.undiscoveredMat = new StandardMaterial('poiUndiscMat', scene);
    this.undiscoveredMat.emissiveColor = new Color3(0.98, 0.72, 0.14);
    this.undiscoveredMat.disableLighting = true;
    this.undiscoveredMat.alpha = 0.85;

    this.discoveredMat = new StandardMaterial('poiDiscMat', scene);
    this.discoveredMat.emissiveColor = new Color3(0.22, 0.86, 0.48);
    this.discoveredMat.disableLighting = true;
    this.discoveredMat.alpha = 0.65;
  }

  setDiscoveredIds(ids: Set<string>): void {
    this.discoveredIds = new Set(ids);
    for (const lm of this.active.values()) {
      lm.marker.material = this.discoveredIds.has(lm.id) ? this.discoveredMat : this.undiscoveredMat;
    }
  }

  markDiscovered(id: string): void {
    this.discoveredIds.add(id);
    const lm = this.active.get(id);
    if (lm) lm.marker.material = this.discoveredMat;
  }

  addChunkPois(chunkKey: string, pois: PoiFeature[], terrain: TerrainManager): ActiveLandmark[] {
    const added: ActiveLandmark[] = [];
    for (const p of pois) {
      if (!DISCOVERABLE_CATS.has(p.cat) || this.active.has(p.id)) continue;
      // Cap marker clutter to meaningful named public landmarks
      const groundY = terrain.sampleHeight(p.x, p.z);
      const marker = CreateCylinder(
        `poi_${chunkKey}_${p.id.replace(/[^a-zA-Z0-9_]/g, '_')}`,
        { height: 2.2, diameterTop: 0.0, diameterBottom: 0.85, tessellation: 4 },
        this.scene
      );
      marker.position.set(p.x, groundY + 3.2, p.z);
      marker.material = this.discoveredIds.has(p.id) ? this.discoveredMat : this.undiscoveredMat;
      marker.isPickable = false;
      const lm: ActiveLandmark = {
        id: p.id,
        name: p.n,
        category: p.cat,
        confidence: p.cf,
        x: p.x,
        y: groundY,
        z: p.z,
        marker,
      };
      this.active.set(p.id, lm);
      added.push(lm);
    }
    return added;
  }

  removeLandmarks(ids: string[]): void {
    for (const id of ids) {
      const lm = this.active.get(id);
      if (lm) {
        lm.marker.dispose();
        this.active.delete(id);
      }
    }
  }

  update(dt: number): void {
    this.time += dt;
    for (const lm of this.active.values()) {
      lm.marker.rotation.y = this.time * 1.3;
      lm.marker.position.y = lm.y + 3.0 + Math.sin(this.time * 2.4 + lm.x * 0.05) * 0.25;
    }
  }

  getNearestLandmark(x: number, z: number, maxDistM = 18): ActiveLandmark | null {
    let best: ActiveLandmark | null = null;
    let bestD2 = maxDistM * maxDistM;
    for (const lm of this.active.values()) {
      const d2 = (lm.x - x) ** 2 + (lm.z - z) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = lm;
      }
    }
    return best;
  }

  getAllActive(): ActiveLandmark[] {
    return Array.from(this.active.values());
  }

  dispose(): void {
    for (const lm of this.active.values()) lm.marker.dispose();
    this.active.clear();
    this.undiscoveredMat.dispose();
    this.discoveredMat.dispose();
  }
}
