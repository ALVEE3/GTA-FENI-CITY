import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateIcoSphere } from '@babylonjs/core/Meshes/Builders/icoSphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import { pointInPolygonWithHoles } from './BuildingManager';
import type { TerrainManager } from './TerrainManager';
import type { BuildingCollider, LanduseFeature, Vec2 } from './types';
import type { WorldCoverSampler } from './WorldCoverSampler';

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
 * Satellite-driven tropical Bangladesh delta vegetation per chunk (merged draw calls):
 *  - Uses exact 10 m ESA WorldCover 2021 `Tree cover` (class 10) to place dense homestead
 *    groves (mango, rain tree, banyan) & tall coconut/betel-nut palms along roads, dighis,
 *    and villages — while keeping open golden paddy fields (`class 40`) clean & authentic!
 *  - Includes verified OSM tree nodes and mapped park/wood/orchard/forest polygons.
 *  - Only 4 merged draw calls per chunk (trunk, broadleaf dark, broadleaf sunlit, palm fronds).
 */
export class VegetationManager {
  private readonly scene: Scene;
  private readonly trunkMat: PBRMaterial;
  private readonly canopyDarkMat: PBRMaterial;
  private readonly canopyLightMat: PBRMaterial;
  private readonly palmMat: PBRMaterial;

  constructor(scene: Scene) {
    this.scene = scene;

    this.trunkMat = new PBRMaterial('vegTrunkMat', scene);
    this.trunkMat.albedoColor = new Color3(0.32, 0.24, 0.16);
    this.trunkMat.roughness = 0.95;
    this.trunkMat.metallic = 0.0;

    this.canopyDarkMat = new PBRMaterial('vegCanopyDarkMat', scene);
    this.canopyDarkMat.albedoColor = new Color3(0.13, 0.34, 0.13);
    this.canopyDarkMat.roughness = 0.9;
    this.canopyDarkMat.metallic = 0.0;

    this.canopyLightMat = new PBRMaterial('vegCanopyLightMat', scene);
    this.canopyLightMat.albedoColor = new Color3(0.22, 0.45, 0.17);
    this.canopyLightMat.roughness = 0.87;
    this.canopyLightMat.metallic = 0.0;

    this.palmMat = new PBRMaterial('vegPalmMat', scene);
    this.palmMat.albedoColor = new Color3(0.25, 0.48, 0.18);
    this.palmMat.roughness = 0.82;
    this.palmMat.metallic = 0.0;
  }

  buildChunkVegetation(
    chunkKey: string,
    osmTrees: Vec2[],
    landuse: LanduseFeature[],
    terrain: TerrainManager,
    colliders: BuildingCollider[],
    isNearRoad: (x: number, z: number, pad?: number) => boolean,
    isInWater: (x: number, z: number, pad?: number) => boolean,
    density: number,
    worldCover: WorldCoverSampler | null = null
  ): Mesh[] {
    interface TreePlace {
      x: number;
      z: number;
      scale: number;
      rot: number;
      kind: 'broad_dark' | 'broad_light' | 'palm';
    }
    const positions: TreePlace[] = [];
    const rand = mulberry32(hashKey(chunkKey));

    const insideAnyBuilding = (x: number, z: number): boolean => {
      for (const c of colliders) {
        if (x >= c.minX - 2.2 && x <= c.maxX + 2.2 && z >= c.minZ - 2.2 && z <= c.maxZ + 2.2) {
          if (pointInPolygonWithHoles(x, z, c.outer, c.holes)) return true;
        }
      }
      return false;
    };

    const pickKind = (): TreePlace['kind'] => {
      const r = rand();
      return r < 0.24 ? 'palm' : r < 0.64 ? 'broad_dark' : 'broad_light';
    };

    // 1. Verified OSM trees
    for (const [x, z] of osmTrees) {
      if (isNearRoad(x, z, 2.6) || isInWater(x, z, 2.5) || insideAnyBuilding(x, z)) continue;
      positions.push({ x, z, scale: 0.9 + rand() * 0.55, rot: rand() * Math.PI * 2, kind: pickKind() });
    }

    // 2. Mapped park/wood/orchard/garden polygons (skip oversized border-crossing junk polygons)
    const maxPolyScatter = Math.round(70 * Math.max(0.2, Math.min(1.0, density)));
    let added = 0;
    for (const lu of landuse) {
      if (!['wood', 'forest', 'orchard', 'park', 'garden'].includes(lu.k)) continue;
      const target = lu.k === 'wood' || lu.k === 'forest' ? 18 : 10;
      for (const poly of lu.polys) {
        if (poly.outer.length < 3 || added >= maxPolyScatter) continue;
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
        for (let t = 0; t < tries && placed < target && added < maxPolyScatter; t++) {
          const x = minX + rand() * (maxX - minX);
          const z = minZ + rand() * (maxZ - minZ);
          if (!pointInPolygonWithHoles(x, z, poly.outer, poly.holes)) continue;
          if (worldCover) {
            const wc = worldCover.sampleClass(x, z);
            if (wc === 40 || wc === 80 || wc === 90) continue; // keep real paddy fields & water clear
          }
          if (isNearRoad(x, z, 3.2) || isInWater(x, z, 2.8) || insideAnyBuilding(x, z)) continue;
          positions.push({ x, z, scale: 0.85 + rand() * 0.75, rot: rand() * Math.PI * 2, kind: pickKind() });
          placed++;
          added++;
        }
      }
    }

    // 3. Satellite-guided ESA WorldCover 10 m homestead forest groves & canopy belts!
    // Spawns densely ONLY inside real WorldCover `Tree cover` (class 10) cells —
    // zero random trees in open golden paddy fields (class 40) or river chars (60)!
    const [cxStr, czStr] = chunkKey.split('_');
    const cx = Number(cxStr);
    const cz = Number(czStr);
    if (Number.isFinite(cx) && Number.isFinite(cz)) {
      const x0 = cx * 512;
      const z0 = cz * 512;
      const dens = Math.max(0.25, Math.min(1.0, density));
      if (worldCover) {
        const urbanThrottle = colliders.length > 650 ? 0.55 : colliders.length > 350 ? 0.8 : 1.0;
        const target = Math.round(135 * dens * urbanThrottle);
        let placed = 0;
        for (let t = 0; t < target * 7 && placed < target; t++) {
          const x = x0 + 8 + rand() * 496;
          const z = z0 + 8 + rand() * 496;
          const cls = worldCover.sampleClass(x, z);
          // Accept real tree cover (10), occasionally shrub (20)
          if (cls !== 10 && !(cls === 20 && rand() < 0.28)) continue;
          if (isNearRoad(x, z, 3.8) || isInWater(x, z, 3.2) || insideAnyBuilding(x, z)) continue;
          const frac = worldCover.sampleTreeCoverFraction(x, z);
          const sc = 0.78 + frac * 0.5 + rand() * 0.55;
          positions.push({ x, z, scale: sc, rot: rand() * Math.PI * 2, kind: pickKind() });
          placed++;
        }
      } else if (colliders.length < 480) {
        const ruralFactor = Math.max(0.22, 1.0 - colliders.length / 480);
        const ruralTarget = Math.round(52 * ruralFactor * dens);
        let placed = 0;
        for (let t = 0; t < ruralTarget * 8 && placed < ruralTarget; t++) {
          const x = x0 + 10 + rand() * 492;
          const z = z0 + 10 + rand() * 492;
          if (isNearRoad(x, z, 3.8) || isInWater(x, z) || insideAnyBuilding(x, z)) continue;
          positions.push({ x, z, scale: 0.85 + rand() * 0.9, rot: rand() * Math.PI * 2, kind: pickKind() });
          placed++;
        }
      }
    }

    if (positions.length === 0) return [];

    const trunks: Mesh[] = [];
    const darkCanopies: Mesh[] = [];
    const lightCanopies: Mesh[] = [];
    const palmFronds: Mesh[] = [];

    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      const groundY = terrain.sampleHeight(p.x, p.z);

      if (p.kind === 'palm') {
        // Iconic tall slender Bangladesh coconut / betel-nut palm
        const h = 8.4 * p.scale;
        const tr = CreateCylinder(
          `ptr_${chunkKey}_${i}`,
          { height: h, diameterTop: 0.2 * p.scale, diameterBottom: 0.42 * p.scale, tessellation: 5 },
          this.scene
        );
        tr.position.set(p.x, groundY + h * 0.48, p.z);
        tr.rotation.z = (rand() - 0.5) * 0.14;
        tr.material = this.trunkMat;
        tr.bakeCurrentTransformIntoVertices();
        trunks.push(tr);

        const topX = p.x - Math.sin(tr.rotation.z) * h * 0.5;
        const topY = groundY + h * 0.94;
        // 5 drooping frond blades fanning out cleanly from crown
        for (let f = 0; f < 5; f++) {
          const fa = p.rot + (f / 5) * Math.PI * 2;
          const flen = 3.1 * p.scale;
          const frond = CreateBox(
            `pfr_${chunkKey}_${i}_${f}`,
            { width: 0.72 * p.scale, height: 0.14, depth: flen },
            this.scene
          );
          frond.rotation.x = 0.34;
          frond.rotation.y = fa;
          frond.position.set(
            topX + Math.sin(fa) * flen * 0.44,
            topY - 0.3 * p.scale,
            p.z + Math.cos(fa) * flen * 0.44
          );
          frond.material = this.palmMat;
          frond.bakeCurrentTransformIntoVertices();
          palmFronds.push(frond);
        }
      } else {
        // Lush tropical rain-tree / mango / jackfruit canopy
        const tr = CreateCylinder(
          `tr_${chunkKey}_${i}`,
          { height: 4.1 * p.scale, diameterTop: 0.36 * p.scale, diameterBottom: 0.64 * p.scale, tessellation: 6 },
          this.scene
        );
        tr.position.set(p.x, groundY + 1.8 * p.scale, p.z);
        tr.material = this.trunkMat;
        tr.bakeCurrentTransformIntoVertices();
        trunks.push(tr);

        const cn = CreateIcoSphere(
          `cn_${chunkKey}_${i}`,
          { radius: 2.95 * p.scale, subdivisions: 1 },
          this.scene
        );
        cn.scaling.set(1.26, 0.78, 1.18);
        cn.position.set(p.x, groundY + 4.9 * p.scale, p.z);
        cn.rotation.y = p.rot;
        const mat = p.kind === 'broad_dark' ? this.canopyDarkMat : this.canopyLightMat;
        cn.material = mat;
        cn.bakeCurrentTransformIntoVertices();
        if (p.kind === 'broad_dark') darkCanopies.push(cn);
        else lightCanopies.push(cn);
      }
    }

    const out: Mesh[] = [];
    const mergeGroup = (arr: Mesh[], name: string, mat: PBRMaterial) => {
      if (arr.length === 0) return;
      const m = arr.length === 1 ? arr[0] : Mesh.MergeMeshes(arr, true, true, undefined, false, false);
      if (!m) return;
      m.name = name;
      m.material = mat;
      m.receiveShadows = true;
      m.isPickable = false;
      m.freezeWorldMatrix();
      out.push(m);
    };
    mergeGroup(trunks, `veg_trunks_${chunkKey}`, this.trunkMat);
    mergeGroup(darkCanopies, `veg_canopy_dark_${chunkKey}`, this.canopyDarkMat);
    mergeGroup(lightCanopies, `veg_canopy_light_${chunkKey}`, this.canopyLightMat);
    mergeGroup(palmFronds, `veg_palms_${chunkKey}`, this.palmMat);
    return out;
  }

  dispose(): void {
    this.trunkMat.dispose();
    this.canopyDarkMat.dispose();
    this.canopyLightMat.dispose();
    this.palmMat.dispose();
  }
}
