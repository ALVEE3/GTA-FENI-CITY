import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateIcoSphere } from '@babylonjs/core/Meshes/Builders/icoSphereBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import '@babylonjs/core/Meshes/thinInstanceMesh';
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
 * GPU-instanced tropical vegetation (thin instances) using verified OSM tree nodes
 * plus deterministic seeded scatter strictly inside mapped wood/orchard/park/grass polygons.
 * Never places trees on roads, buildings, or water.
 */
export class VegetationManager {
  private readonly scene: Scene;
  private readonly trunkProto: Mesh;
  private readonly canopyProto: Mesh;
  private readonly trunkMat: PBRMaterial;
  private readonly canopyMat: PBRMaterial;

  constructor(scene: Scene) {
    this.scene = scene;

    this.trunkMat = new PBRMaterial('vegTrunkMat', scene);
    this.trunkMat.albedoColor = new Color3(0.32, 0.24, 0.16);
    this.trunkMat.roughness = 0.95;

    this.canopyMat = new PBRMaterial('vegCanopyMat', scene);
    this.canopyMat.albedoColor = new Color3(0.18, 0.42, 0.18);
    this.canopyMat.roughness = 0.88;

    this.trunkProto = CreateCylinder('treeTrunkProto', { height: 3.4, diameterTop: 0.34, diameterBottom: 0.56, tessellation: 6 }, scene);
    this.trunkProto.material = this.trunkMat;
    this.trunkProto.isVisible = false;

    this.canopyProto = CreateIcoSphere('treeCanopyProto', { radius: 2.35, subdivisions: 1 }, scene);
    this.canopyProto.material = this.canopyMat;
    this.canopyProto.isVisible = false;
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
        if (x >= c.minX - 1.2 && x <= c.maxX + 1.2 && z >= c.minZ - 1.2 && z <= c.maxZ + 1.2) {
          if (pointInPolygonWithHoles(x, z, c.outer, c.holes)) return true;
        }
      }
      return false;
    };

    // 1. Verified OSM trees (always kept)
    for (const [x, z] of osmTrees) {
      if (isNearRoad(x, z, 1.8) || isInWater(x, z) || insideAnyBuilding(x, z)) continue;
      positions.push({ x, z, scale: 0.85 + rand() * 0.5, rot: rand() * Math.PI * 2 });
    }

    // 2. Deterministic scatter inside mapped wood/orchard/park/grass polygons (marked procedural)
    const maxScatter = Math.round(90 * Math.max(0.15, Math.min(1.0, density)));
    let added = 0;
    for (const lu of landuse) {
      if (!['wood', 'forest', 'orchard', 'park', 'garden'].includes(lu.k)) continue;
      const target = lu.k === 'wood' || lu.k === 'forest' ? 18 : 10;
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
        const tries = Math.min(60, target * 4);
        let placed = 0;
        for (let t = 0; t < tries && placed < target && added < maxScatter; t++) {
          const x = minX + rand() * (maxX - minX);
          const z = minZ + rand() * (maxZ - minZ);
          if (!pointInPolygonWithHoles(x, z, poly.outer, poly.holes)) continue;
          if (isNearRoad(x, z, 2.2) || isInWater(x, z) || insideAnyBuilding(x, z)) continue;
          positions.push({ x, z, scale: 0.78 + rand() * 0.65, rot: rand() * Math.PI * 2 });
          placed++;
          added++;
        }
      }
    }

    if (positions.length === 0) return [];

    const trunks = this.trunkProto.clone(`trunks_${chunkKey}`);
    const canopies = this.canopyProto.clone(`canopies_${chunkKey}`);
    trunks.isVisible = true;
    canopies.isVisible = true;
    trunks.isPickable = false;
    canopies.isPickable = false;

    const trunkMats = new Float32Array(positions.length * 16);
    const canopyMats = new Float32Array(positions.length * 16);
    const matTmp = Matrix.Identity();
    const scaleVec = new Vector3();
    const posVec = new Vector3();
    const q = new Quaternion(0, 0, 0, 1);

    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      const groundY = terrain.sampleHeight(p.x, p.z);
      q.set(0, Math.sin(p.rot * 0.5), 0, Math.cos(p.rot * 0.5));

      scaleVec.set(p.scale, p.scale, p.scale);
      posVec.set(p.x, groundY + 1.6 * p.scale, p.z);
      Matrix.ComposeToRef(scaleVec, q, posVec, matTmp);
      matTmp.copyToArray(trunkMats, i * 16);

      scaleVec.set(p.scale * 1.15, p.scale * 0.92, p.scale * 1.15);
      posVec.set(p.x, groundY + 4.1 * p.scale, p.z);
      Matrix.ComposeToRef(scaleVec, q, posVec, matTmp);
      matTmp.copyToArray(canopyMats, i * 16);
    }

    trunks.thinInstanceSetBuffer('matrix', trunkMats, 16, true);
    canopies.thinInstanceSetBuffer('matrix', canopyMats, 16, true);
    trunks.thinInstanceRefreshBoundingInfo(true);
    canopies.thinInstanceRefreshBoundingInfo(true);
    trunks.freezeWorldMatrix();
    canopies.freezeWorldMatrix();

    return [trunks, canopies];
  }

  dispose(): void {
    this.trunkProto.dispose();
    this.canopyProto.dispose();
    this.trunkMat.dispose();
    this.canopyMat.dispose();
  }
}
