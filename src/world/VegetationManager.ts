import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateIcoSphere } from '@babylonjs/core/Meshes/Builders/icoSphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { pointInPolygonWithHoles } from './BuildingManager';
import type { TerrainManager } from './TerrainManager';
import type { BuildingCollider, LanduseFeature, Vec2 } from './types';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashKey(key: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Generates batched tropical delta vegetation per chunk (1 merged trunk mesh + 1 merged canopy mesh).
 * Uses verified OSM tree nodes, mapped park/wood/orchard polygons, and deterministic rural Bangladesh
 * scenery strictly outside roads, buildings, and water bodies.
 * Using merged geometry avoids WebGPU thin-instance quirks while keeping only 2 draw calls per chunk.
 */
export class VegetationManager {
  private readonly scene: Scene;
  private readonly trunkMat: PBRMaterial;
  private readonly canopyMat: PBRMaterial;

  constructor(scene: Scene) {
    this.scene = scene;

    this.trunkMat = new PBRMaterial('vegTrunkMat', scene);
    this.trunkMat.albedoColor = new Color3(0.32, 0.23, 0.15);
    this.trunkMat.roughness = 0.95;
    this.trunkMat.metallic = 0.0;

    this.canopyMat = new PBRMaterial('vegCanopyMat', scene);
    this.canopyMat.albedoColor = new Color3(0.16, 0.4, 0.16);
    this.canopyMat.roughness = 0.88;
    this.canopyMat.metallic = 0.0;
  }

  buildChunkVegetation(
    chunkKey: string,
    osmTrees: Vec2[],
    landuse: LanduseFeature[],
    terrain: TerrainManager,
    colliders: BuildingCollider[],
    isNearRoad: (x: number, z: number, pad?: number) => boolean,
    isInWater: (x: number, z: number) => boolean,
    density: number
  ): Mesh[] {
    const positions: Array<{ x: number; z: number; scale: number; rot: number }> = [];
    const rand = mulberry32(hashKey(chunkKey));

    const insideAnyBuilding = (x: number, z: number): boolean => {
      for (const c of colliders) {
        if (x >= c.minX - 2.2 && x <= c.maxX + 2.2 && z >= c.minZ - 2.2 && z <= c.maxZ + 2.2) {
          if (pointInPolygonWithHoles(x, z, c.outer, c.holes)) return true;
        }
      }
      return false;
    };

    // 1. Verified OSM trees
    for (const [x, z] of osmTrees) {
      if (isNearRoad(x, z, 2.0) || isInWater(x, z) || insideAnyBuilding(x, z)) continue;
      positions.push({ x, z, scale: 0.9 + rand() * 0.55, rot: rand() * Math.PI * 2 });
    }

    // 2. Deterministic scatter inside mapped wood/orchard/park/garden polygons
    const maxScatter = Math.round(90 * Math.max(0.2, Math.min(1.0, density)));
    let added = 0;
    for (const lu of landuse) {
      if (!['wood', 'forest', 'orchard', 'park', 'garden'].includes(lu.k)) continue;
      const target = lu.k === 'wood' || lu.k === 'forest' ? 22 : 12;
      for (const poly of lu.polys) {
        if (poly.outer.length < 3 || added >= maxScatter) continue;
        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const [x, z] of poly.outer) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
        const tries = Math.min(64, target * 4);
        let placed = 0;
        for (let t = 0; t < tries && placed < target && added < maxScatter; t++) {
          const x = minX + rand() * (maxX - minX);
          const z = minZ + rand() * (maxZ - minZ);
          if (!pointInPolygonWithHoles(x, z, poly.outer, poly.holes)) continue;
          if (isNearRoad(x, z, 2.8) || isInWater(x, z) || insideAnyBuilding(x, z)) continue;
          positions.push({ x, z, scale: 0.85 + rand() * 0.75, rot: rand() * Math.PI * 2 });
          placed++;
          added++;
        }
      }
    }

    // 3. Procedural rural Bangladesh delta tree cover (clearly procedural scenery):
    // Denser in rural/semi-urban chunks, modest courtyard/parkside canopy in town centre.
    const [cxStr, czStr] = chunkKey.split('_');
    const cx = Number(cxStr);
    const cz = Number(czStr);
    if (Number.isFinite(cx) && Number.isFinite(cz) && colliders.length < 480) {
      const ruralFactor = Math.max(0.22, 1.0 - colliders.length / 480);
      const ruralTarget = Math.round(48 * ruralFactor * Math.max(0.3, Math.min(1.0, density)));
      const x0 = cx * 512;
      const z0 = cz * 512;
      let placed = 0;
      for (let t = 0; t < ruralTarget * 8 && placed < ruralTarget; t++) {
        const x = x0 + 10 + rand() * 492;
        const z = z0 + 10 + rand() * 492;
        if (isNearRoad(x, z, 3.8) || isInWater(x, z) || insideAnyBuilding(x, z)) continue;
        positions.push({ x, z, scale: 0.85 + rand() * 0.9, rot: rand() * Math.PI * 2 });
        placed++;
      }
    }

    if (positions.length === 0) return [];

    const trunks: Mesh[] = [];
    const canopies: Mesh[] = [];
    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      const groundY = terrain.sampleHeight(p.x, p.z);

      const tr = CreateCylinder(
        `tr_${chunkKey}_${i}`,
        { height: 4.0 * p.scale, diameterTop: 0.36 * p.scale, diameterBottom: 0.62 * p.scale, tessellation: 6 },
        this.scene
      );
      tr.position.set(p.x, groundY + 1.8 * p.scale, p.z);
      tr.material = this.trunkMat;
      tr.bakeCurrentTransformIntoVertices();
      trunks.push(tr);

      const cn = CreateIcoSphere(
        `cn_${chunkKey}_${i}`,
        { radius: 2.75 * p.scale, subdivisions: 1 },
        this.scene
      );
      cn.scaling.set(1.18, 0.85, 1.18);
      cn.position.set(p.x, groundY + 4.8 * p.scale, p.z);
      cn.rotation.y = p.rot;
      cn.material = this.canopyMat;
      cn.bakeCurrentTransformIntoVertices();
      canopies.push(cn);
    }

    const out: Mesh[] = [];
    const mTrunk = trunks.length === 1 ? trunks[0] : Mesh.MergeMeshes(trunks, true, true, undefined, false, false);
    if (mTrunk) {
      mTrunk.name = `veg_trunks_${chunkKey}`;
      mTrunk.material = this.trunkMat;
      mTrunk.receiveShadows = true;
      mTrunk.isPickable = false;
      mTrunk.freezeWorldMatrix();
      out.push(mTrunk);
    }
    const mCanopy = canopies.length === 1 ? canopies[0] : Mesh.MergeMeshes(canopies, true, true, undefined, false, false);
    if (mCanopy) {
      mCanopy.name = `veg_canopies_${chunkKey}`;
      mCanopy.material = this.canopyMat;
      mCanopy.receiveShadows = true;
      mCanopy.isPickable = false;
      mCanopy.freezeWorldMatrix();
      out.push(mCanopy);
    }
    return out;
  }

  dispose(): void {
    this.trunkMat.dispose();
    this.canopyMat.dispose();
  }
}
