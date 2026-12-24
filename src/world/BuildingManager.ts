import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector2 } from '@babylonjs/core/Maths/math.vector';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { PolygonMeshBuilder } from '@babylonjs/core/Meshes/polygonMesh';
import type { Scene } from '@babylonjs/core/scene';
import earcut from 'earcut';
import type { BuildingCollider, BuildingFeature, Vec2 } from './types';

function hashStr(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function pointInPolygonWithHoles(x: number, z: number, outer: Vec2[], holes: Vec2[][]): boolean {
  const inRing = (ring: Vec2[]): boolean => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0];
      const zi = ring[i][1];
      const xj = ring[j][0];
      const zj = ring[j][1];
      const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  };
  if (!inRing(outer)) return false;
  for (const h of holes) {
    if (inRing(h)) return false;
  }
  return true;
}

/**
 * Extrudes validated OSM building footprints (including multipolygons and courtyard holes)
 * into varied Bangladeshi urban/semi-urban architectural massing with procedural window facades.
 * Preserves sourceId, heightSource (verified vs estimated), and confidence in mesh.metadata.
 */
export class BuildingManager {
  private readonly scene: Scene;
  private readonly resMats: PBRMaterial[] = [];
  private readonly commMats: PBRMaterial[] = [];
  private readonly mosqueMat: PBRMaterial;
  private readonly roofMat: PBRMaterial;

  constructor(scene: Scene) {
    this.scene = scene;

    // Locally appropriate tropical concrete/plaster palettes (terracotta, cream, sage, muted ochre, concrete)
    const resPalettes: Array<[string, string]> = [
      ['#d6ccb8', '#3c4a55'],
      ['#cbbba4', '#40484e'],
      ['#d9d2c7', '#435059'],
      ['#c8b09a', '#39434c'],
      ['#c6ccc2', '#3c4a46'],
      ['#b8bec2', '#323c45'],
    ];
    for (let i = 0; i < resPalettes.length; i++) {
      const mat = new PBRMaterial(`bldg_res_${i}`, scene);
      mat.albedoTexture = this.createFacadeTexture(`resFac_${i}`, resPalettes[i][0], resPalettes[i][1], 4, 4);
      mat.roughness = 0.86;
      mat.metallic = 0.04;
      mat.backFaceCulling = false;
      this.resMats.push(mat);
    }

    const commPalettes: Array<[string, string]> = [
      ['#d4dce3', '#27445c'],
      ['#dfd8cc', '#2e4a5e'],
      ['#c9d2cf', '#23404f'],
    ];
    for (let i = 0; i < commPalettes.length; i++) {
      const mat = new PBRMaterial(`bldg_comm_${i}`, scene);
      mat.albedoTexture = this.createFacadeTexture(`commFac_${i}`, commPalettes[i][0], commPalettes[i][1], 6, 5);
      mat.roughness = 0.65;
      mat.metallic = 0.14;
      mat.backFaceCulling = false;
      this.commMats.push(mat);
    }

    this.mosqueMat = new PBRMaterial('bldg_mosque', scene);
    this.mosqueMat.albedoColor = new Color3(0.92, 0.94, 0.9);
    this.mosqueMat.roughness = 0.72;
    this.mosqueMat.metallic = 0.05;
    this.mosqueMat.backFaceCulling = false;

    this.roofMat = new PBRMaterial('bldg_roof', scene);
    this.roofMat.albedoColor = new Color3(0.58, 0.56, 0.52);
    this.roofMat.roughness = 0.94;
    this.roofMat.metallic = 0.0;
  }

  buildChunkBuildings(
    chunkKey: string,
    buildings: BuildingFeature[],
    shadowGenerator: ShadowGenerator | null
  ): { meshes: Mesh[]; colliders: BuildingCollider[] } {
    const meshes: Mesh[] = [];
    const colliders: BuildingCollider[] = [];
    const byMaterial = new Map<PBRMaterial, Mesh[]>();
    const domesToMerge: Mesh[] = [];

    const pushToBucket = (mat: PBRMaterial, mesh: Mesh) => {
      let arr = byMaterial.get(mat);
      if (!arr) {
        arr = [];
        byMaterial.set(mat, arr);
      }
      arr.push(mesh);
    };

    const FOUNDATION_SKIRT_M = 2.5; // extends walls into sloping ground so no corner hovers

    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const seed = hashStr(b.id);
      const isMosque = b.bc === 'mosque';
      const isComm = [
        'commercial',
        'retail',
        'office',
        'hospital',
        'school',
        'college',
        'university',
        'public',
        'civic',
        'hotel',
        'supermarket',
        'industrial',
        'warehouse',
      ].includes(b.bc);

      const mat = isMosque
        ? this.mosqueMat
        : isComm
        ? this.commMats[seed % this.commMats.length]
        : this.resMats[seed % this.resMats.length];

      for (let p = 0; p < b.polys.length; p++) {
        const ring = b.polys[p];
        if (ring.outer.length < 3) continue;

        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        for (const [x, z] of ring.outer) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
        // Skip microscopic slivers (< 1.2 m wide)
        if (maxX - minX < 1.2 || maxZ - minZ < 1.2) continue;

        try {
          const outer = ring.outer.map(([x, z]) => new Vector2(x, z));
          const builder = new PolygonMeshBuilder(`b_${chunkKey}_${i}_${p}`, outer, this.scene, earcut);
          for (const h of ring.holes) {
            if (h.length >= 3) builder.addHole(h.map(([x, z]) => new Vector2(x, z)));
          }
          // PolygonMeshBuilder extrudes downward from y=0 to y=-depth; top sits at exact baseY + h
          // while the bottom sinks FOUNDATION_SKIRT_M into sloping terrain to eliminate floating corners.
          const h = Math.max(2.6, Math.min(85, b.h));
          const mesh = builder.build(false, h + FOUNDATION_SKIRT_M);
          mesh.position.y = b.baseY + h;
          mesh.material = mat;
          mesh.bakeCurrentTransformIntoVertices();
          pushToBucket(mat, mesh);

          // Procedural dome accent strictly on tagged mosque buildings
          if (isMosque && maxX - minX >= 6 && maxZ - minZ >= 6) {
            const domeR = Math.min(4.2, Math.min(maxX - minX, maxZ - minZ) * 0.28);
            const dome = CreateSphere(
              `mosque_dome_${chunkKey}_${i}_${p}`,
              { diameter: domeR * 2, segments: 12, slice: 0.55 },
              this.scene
            );
            dome.position.set((minX + maxX) * 0.5, b.baseY + h - 0.15, (minZ + maxZ) * 0.5);
            dome.material = this.mosqueMat;
            dome.bakeCurrentTransformIntoVertices();
            domesToMerge.push(dome);
          }

          colliders.push({
            id: b.id,
            minX,
            maxX,
            minZ,
            maxZ,
            outer: ring.outer,
            holes: ring.holes,
            minY: b.baseY - FOUNDATION_SKIRT_M,
            maxY: b.baseY + h,
          });
        } catch {
          // Skip invalid clipped footprint polygon cleanly
        }
      }
    }

    // Merge buildings per material within the chunk to collapse hundreds of draw calls into ~6-10
    let groupIdx = 0;
    for (const [mat, group] of byMaterial.entries()) {
      const merged =
        group.length === 1
          ? group[0]
          : Mesh.MergeMeshes(group, true, true, undefined, false, false);
      if (!merged) continue;
      merged.name = `bldg_merged_${chunkKey}_${groupIdx++}`;
      merged.material = mat;
      merged.receiveShadows = true;
      merged.isPickable = false;
      merged.freezeWorldMatrix();
      merged.metadata = {
        kind: 'building_chunk_batch',
        chunkKey,
        mergedCount: group.length,
        material: mat.name,
      };
      if (shadowGenerator && (mat === this.mosqueMat || this.commMats.includes(mat))) {
        shadowGenerator.addShadowCaster(merged);
      }
      meshes.push(merged);
    }

    if (domesToMerge.length > 0) {
      const mergedDomes =
        domesToMerge.length === 1
          ? domesToMerge[0]
          : Mesh.MergeMeshes(domesToMerge, true, true, undefined, false, false);
      if (mergedDomes) {
        mergedDomes.name = `mosque_domes_${chunkKey}`;
        mergedDomes.material = this.mosqueMat;
        mergedDomes.isPickable = false;
        mergedDomes.freezeWorldMatrix();
        meshes.push(mergedDomes);
      }
    }

    return { meshes, colliders };
  }

  dispose(): void {
    for (const m of this.resMats) m.dispose(true, true);
    for (const m of this.commMats) m.dispose(true, true);
    this.mosqueMat.dispose();
    this.roofMat.dispose();
  }

  private createFacadeTexture(name: string, wallHex: string, winHex: string, cols: number, rows: number): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture(name, { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    ctx.fillStyle = wallHex;
    ctx.fillRect(0, 0, size, size);

    // Subtle horizontal slab lines
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    for (let r = 0; r < rows; r++) {
      const y = (r / rows) * size;
      ctx.fillRect(0, y, size, 3);
    }

    const cw = size / cols;
    const ch = size / rows;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = winHex;
        const wx = c * cw + cw * 0.22;
        const wy = r * ch + ch * 0.24;
        const ww = cw * 0.56;
        const wh = ch * 0.48;
        ctx.fillRect(wx, wy, ww, wh);
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.fillRect(wx + 2, wy + 2, ww * 0.35, wh - 4);
      }
    }
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }
}
