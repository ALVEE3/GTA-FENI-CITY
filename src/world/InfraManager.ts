import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import earcut from 'earcut';
import type { TerrainManager } from './TerrainManager';
import type { BusStopFeature, RailPlatformFeature, Vec2 } from './types';

function mergeAndFreeze(meshes: Mesh[], name: string, mat: PBRMaterial | StandardMaterial, castShadow = false): Mesh | null {
  if (meshes.length === 0) return null;
  const merged = meshes.length === 1 ? meshes[0] : Mesh.MergeMeshes(meshes, true, true, undefined, false, false);
  if (!merged) return null;
  merged.name = name;
  merged.material = mat;
  merged.receiveShadows = true;
  merged.isPickable = false;
  merged.freezeWorldMatrix();
  if (castShadow) merged.metadata = { castShadow: true };
  return merged;
}

/**
 * Renders real-world verified OSM infrastructure per chunk in batched merged draw calls:
 *  - High-voltage steel lattice transmission towers (442 mapped in Feni Sadar!)
 *  - Tapered terracotta brick-kiln chimneys (30 m tall, mapped man_made=chimney nodes)
 *  - Raised railway station platforms & green/silver canopies (Feni Junction!)
 *  - Railway level-crossing concrete aprons & yellow/black barrier posts (184 mapped!)
 *  - Bus stop shelter canopies along highways
 */
export class InfraManager {
  private readonly scene: Scene;
  private readonly steelMat: PBRMaterial;
  private readonly brickMat: PBRMaterial;
  private readonly sootMat: PBRMaterial;
  private readonly platformMat: PBRMaterial;
  private readonly yellowMat: PBRMaterial;
  private readonly canopyMat: PBRMaterial;
  private readonly busBlueMat: PBRMaterial;

  constructor(scene: Scene) {
    this.scene = scene;

    this.steelMat = new PBRMaterial('infraSteelMat', scene);
    this.steelMat.albedoColor = new Color3(0.56, 0.59, 0.62);
    this.steelMat.roughness = 0.58;
    this.steelMat.metallic = 0.72;

    this.brickMat = new PBRMaterial('infraBrickMat', scene);
    this.brickMat.albedoColor = new Color3(0.62, 0.27, 0.19);
    this.brickMat.roughness = 0.9;
    this.brickMat.metallic = 0.02;

    this.sootMat = new PBRMaterial('infraSootMat', scene);
    this.sootMat.albedoColor = new Color3(0.18, 0.17, 0.17);
    this.sootMat.roughness = 0.95;
    this.sootMat.metallic = 0.0;

    this.platformMat = new PBRMaterial('infraPlatMat', scene);
    this.platformMat.albedoColor = new Color3(0.7, 0.69, 0.65);
    this.platformMat.roughness = 0.88;
    this.platformMat.metallic = 0.0;
    this.platformMat.backFaceCulling = false;

    this.yellowMat = new PBRMaterial('infraYellowMat', scene);
    this.yellowMat.albedoColor = new Color3(0.92, 0.74, 0.14);
    this.yellowMat.roughness = 0.62;
    this.yellowMat.metallic = 0.1;

    this.canopyMat = new PBRMaterial('infraCanopyMat', scene);
    this.canopyMat.albedoColor = new Color3(0.24, 0.43, 0.34);
    this.canopyMat.roughness = 0.55;
    this.canopyMat.metallic = 0.45;
    this.canopyMat.backFaceCulling = false;

    this.busBlueMat = new PBRMaterial('infraBusBlueMat', scene);
    this.busBlueMat.albedoColor = new Color3(0.16, 0.39, 0.66);
    this.busBlueMat.roughness = 0.55;
    this.busBlueMat.metallic = 0.25;
  }

  buildChunkInfra(
    chunkKey: string,
    terrain: TerrainManager,
    powerTowers: Vec2[] = [],
    chimneys: Vec2[] = [],
    railPlatforms: RailPlatformFeature[] = [],
    levelCrossings: Vec2[] = [],
    busStops: BusStopFeature[] = []
  ): Mesh[] {
    const out: Mesh[] = [];

    // 1. High-voltage steel lattice transmission towers (4 tapered legs + 3 cross-arms)
    if (powerTowers.length > 0) {
      const parts: Mesh[] = [];
      for (let i = 0; i < powerTowers.length; i++) {
        const [x, z] = powerTowers[i];
        const gy = terrain.sampleHeight(x, z);
        const h = 23.0;
        for (const [lx, lz] of [[-2.1, -2.1], [2.1, -2.1], [2.1, 2.1], [-2.1, 2.1]]) {
          const leg = CreateCylinder(`pt_leg_${chunkKey}_${i}`, { height: h, diameterTop: 0.22, diameterBottom: 0.34, tessellation: 5 }, this.scene);
          leg.position.set(x + lx * 0.65, gy + h * 0.5 - 0.3, z + lz * 0.65);
          leg.rotation.z = lx > 0 ? 0.08 : -0.08;
          leg.rotation.x = lz > 0 ? -0.08 : 0.08;
          leg.material = this.steelMat;
          leg.bakeCurrentTransformIntoVertices();
          parts.push(leg);
        }
        // Horizontal bracing rings & 3 insulator cross-arms
        for (const rh of [5.5, 11.0, 16.5]) {
          const w = 4.6 - rh * 0.14;
          const ring = CreateBox(`pt_ring_${chunkKey}_${i}_${rh}`, { width: w, height: 0.28, depth: w }, this.scene);
          ring.position.set(x, gy + rh, z);
          ring.material = this.steelMat;
          ring.bakeCurrentTransformIntoVertices();
          parts.push(ring);
        }
        for (const [ah, aw] of [[15.0, 9.2], [18.8, 7.6], [21.8, 5.4]]) {
          const arm = CreateBox(`pt_arm_${chunkKey}_${i}_${ah}`, { width: aw, height: 0.36, depth: 0.55 }, this.scene);
          arm.position.set(x, gy + ah, z);
          arm.material = this.steelMat;
          arm.bakeCurrentTransformIntoVertices();
          parts.push(arm);
        }
      }
      const m = mergeAndFreeze(parts, `infra_ptowers_${chunkKey}`, this.steelMat);
      if (m) out.push(m);
    }

    // 2. Real brick-kiln chimneys (30 m tapered terracotta smokestack + dark soot top crown)
    if (chimneys.length > 0) {
      const brickParts: Mesh[] = [];
      const sootParts: Mesh[] = [];
      for (let i = 0; i < chimneys.length; i++) {
        const [x, z] = chimneys[i];
        const gy = terrain.sampleHeight(x, z);
        const plinth = CreateCylinder(`ch_pl_${chunkKey}_${i}`, { height: 4.0, diameterTop: 3.8, diameterBottom: 4.8, tessellation: 10 }, this.scene);
        plinth.position.set(x, gy + 1.5, z);
        plinth.material = this.brickMat;
        plinth.bakeCurrentTransformIntoVertices();
        brickParts.push(plinth);

        const stack = CreateCylinder(`ch_st_${chunkKey}_${i}`, { height: 26.5, diameterTop: 1.45, diameterBottom: 3.3, tessellation: 12 }, this.scene);
        stack.position.set(x, gy + 16.5, z);
        stack.material = this.brickMat;
        stack.bakeCurrentTransformIntoVertices();
        brickParts.push(stack);

        const crown = CreateCylinder(`ch_cr_${chunkKey}_${i}`, { height: 2.2, diameterTop: 1.68, diameterBottom: 1.5, tessellation: 12 }, this.scene);
        crown.position.set(x, gy + 30.2, z);
        crown.material = this.sootMat;
        crown.bakeCurrentTransformIntoVertices();
        sootParts.push(crown);
      }
      const mb = mergeAndFreeze(brickParts, `infra_chimneys_${chunkKey}`, this.brickMat, true);
      if (mb) out.push(mb);
      const ms = mergeAndFreeze(sootParts, `infra_chimney_soot_${chunkKey}`, this.sootMat);
      if (ms) out.push(ms);
    }

    // 3. Raised railway platforms + corrugated station canopies (Feni Junction!)
    if (railPlatforms.length > 0) {
      const platParts: Mesh[] = [];
      const canopyParts: Mesh[] = [];
      const poleParts: Mesh[] = [];
      for (let i = 0; i < railPlatforms.length; i++) {
        const rp = railPlatforms[i];
        if (rp.type === 'line' && rp.p && rp.p.length >= 2) {
          for (let j = 0; j < rp.p.length - 1; j++) {
            const [x0, z0] = rp.p[j];
            const [x1, z1] = rp.p[j + 1];
            const len = Math.hypot(x1 - x0, z1 - z0);
            if (len < 2) continue;
            const mx = (x0 + x1) * 0.5;
            const mz = (z0 + z1) * 0.5;
            const ang = Math.atan2(x1 - x0, z1 - z0);
            const gy = terrain.sampleHeight(mx, mz);

            const slab = CreateBox(`rplat_${chunkKey}_${i}_${j}`, { width: 5.4, height: 1.35, depth: len + 1.0 }, this.scene);
            slab.position.set(mx, gy + 0.55, mz);
            slab.rotation.y = ang;
            slab.material = this.platformMat;
            slab.bakeCurrentTransformIntoVertices();
            platParts.push(slab);

            // Overhead corrugated green canopy spanning central 65% of each long platform segment
            if (len >= 18) {
              const shedLen = len * 0.65;
              const roof = CreateBox(`rcan_${chunkKey}_${i}_${j}`, { width: 5.8, height: 0.22, depth: shedLen }, this.scene);
              roof.position.set(mx, gy + 4.35, mz);
              roof.rotation.y = ang;
              roof.material = this.canopyMat;
              roof.bakeCurrentTransformIntoVertices();
              canopyParts.push(roof);

              const numPosts = Math.max(2, Math.floor(shedLen / 12) + 1);
              for (let k = 0; k < numPosts; k++) {
                const t = numPosts === 1 ? 0 : k / (numPosts - 1) - 0.5;
                const px = mx + Math.sin(ang) * t * (shedLen - 2);
                const pz = mz + Math.cos(ang) * t * (shedLen - 2);
                const post = CreateCylinder(`rpole_${chunkKey}_${i}_${j}_${k}`, { height: 3.3, diameter: 0.26, tessellation: 8 }, this.scene);
                post.position.set(px, gy + 2.75, pz);
                post.material = this.steelMat;
                post.bakeCurrentTransformIntoVertices();
                poleParts.push(post);
              }
            }
          }
        } else if (rp.type === 'poly' && rp.outer && rp.outer.length >= 3) {
          const flat: number[] = [];
          for (const [x, z] of rp.outer) flat.push(x, z);
          const tris = earcut(flat, undefined, 2);
          if (tris.length >= 3) {
            const pos: number[] = [];
            const uv: number[] = [];
            const idx: number[] = [];
            for (let k = 0; k < rp.outer.length; k++) {
              const [x, z] = rp.outer[k];
              pos.push(x, terrain.sampleHeight(x, z) + 1.15, z);
              uv.push(x * 0.1, z * 0.1);
            }
            for (const ti of tris) idx.push(ti);
            const norm = new Float32Array(pos.length);
            VertexData.ComputeNormals(pos, idx, norm);
            const m = new Mesh(`rplat_poly_${chunkKey}_${i}`, this.scene);
            const vd = new VertexData();
            vd.positions = new Float32Array(pos);
            vd.indices = idx;
            vd.normals = norm;
            vd.uvs = new Float32Array(uv);
            vd.applyToMesh(m, false);
            m.material = this.platformMat;
            m.bakeCurrentTransformIntoVertices();
            platParts.push(m);
          }
        }
      }
      const mp = mergeAndFreeze(platParts, `infra_rplat_${chunkKey}`, this.platformMat);
      if (mp) out.push(mp);
      const mc = mergeAndFreeze(canopyParts, `infra_rcanopy_${chunkKey}`, this.canopyMat, true);
      if (mc) out.push(mc);
      const ml = mergeAndFreeze(poleParts, `infra_rpole_${chunkKey}`, this.steelMat);
      if (ml) out.push(ml);
    }

    // 4. Railway level-crossing posts & caution crossbars
    if (levelCrossings.length > 0) {
      const yParts: Mesh[] = [];
      const bParts: Mesh[] = [];
      for (let i = 0; i < levelCrossings.length; i++) {
        const [x, z] = levelCrossings[i];
        const gy = terrain.sampleHeight(x, z);
        for (const ox of [-2.8, 2.8]) {
          const post = CreateCylinder(`lc_p_${chunkKey}_${i}_${ox}`, { height: 2.3, diameter: 0.2, tessellation: 6 }, this.scene);
          post.position.set(x + ox, gy + 1.15, z);
          post.material = this.yellowMat;
          post.bakeCurrentTransformIntoVertices();
          yParts.push(post);
        }
        const bar = CreateBox(`lc_b_${chunkKey}_${i}`, { width: 5.8, height: 0.14, depth: 0.12 }, this.scene);
        bar.position.set(x, gy + 1.85, z);
        bar.material = this.sootMat;
        bar.bakeCurrentTransformIntoVertices();
        bParts.push(bar);
      }
      const my = mergeAndFreeze(yParts, `infra_lc_y_${chunkKey}`, this.yellowMat);
      if (my) out.push(my);
      const mb = mergeAndFreeze(bParts, `infra_lc_b_${chunkKey}`, this.sootMat);
      if (mb) out.push(mb);
    }

    // 5. Real mapped bus stop shelters
    if (busStops.length > 0) {
      const shelterParts: Mesh[] = [];
      const postParts: Mesh[] = [];
      for (let i = 0; i < busStops.length; i++) {
        const bs = busStops[i];
        const [x, z] = bs.p;
        const gy = terrain.sampleHeight(x, z);
        const roofW = bs.k === 'bus_station' ? 9.5 : 4.2;
        const roofD = bs.k === 'bus_station' ? 4.4 : 2.1;
        const roof = CreateBox(`bs_r_${chunkKey}_${i}`, { width: roofW, height: 0.22, depth: roofD }, this.scene);
        roof.position.set(x, gy + 3.05, z);
        roof.material = this.busBlueMat;
        roof.bakeCurrentTransformIntoVertices();
        shelterParts.push(roof);

        for (const ox of [-roofW * 0.42, roofW * 0.42]) {
          const p = CreateCylinder(`bs_p_${chunkKey}_${i}_${ox}`, { height: 3.1, diameter: 0.18, tessellation: 6 }, this.scene);
          p.position.set(x + ox, gy + 1.5, z);
          p.material = this.steelMat;
          p.bakeCurrentTransformIntoVertices();
          postParts.push(p);
        }
      }
      const ms = mergeAndFreeze(shelterParts, `infra_bs_roof_${chunkKey}`, this.busBlueMat, true);
      if (ms) out.push(ms);
      const mp = mergeAndFreeze(postParts, `infra_bs_post_${chunkKey}`, this.steelMat);
      if (mp) out.push(mp);
    }

    return out;
  }

  dispose(): void {
    this.steelMat.dispose();
    this.brickMat.dispose();
    this.sootMat.dispose();
    this.platformMat.dispose();
    this.yellowMat.dispose();
    this.canopyMat.dispose();
    this.busBlueMat.dispose();
  }
}
