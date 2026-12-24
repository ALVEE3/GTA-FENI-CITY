import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector2 } from '@babylonjs/core/Maths/math.vector';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { PolygonMeshBuilder } from '@babylonjs/core/Meshes/polygonMesh';
import type { Scene } from '@babylonjs/core/scene';
import earcut from 'earcut';
import type { TerrainManager } from './TerrainManager';
import type { LanduseFeature, Vec2, WaterFeature, WaterwayFeature } from './types';

function pointInRing(x: number, z: number, ring: Vec2[]): boolean {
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
}

export class WaterManager {
  private readonly scene: Scene;
  private readonly waterMat: PBRMaterial;
  private readonly bankMat: PBRMaterial;
  private readonly waterTex: DynamicTexture;
  private readonly landuseMats = new Map<string, PBRMaterial>();
  private time = 0;

  constructor(scene: Scene) {
    this.scene = scene;
    this.waterTex = this.createWaterTexture();
    this.waterMat = new PBRMaterial('waterMat', scene);
    this.waterMat.albedoColor = new Color3(0.08, 0.36, 0.48);
    this.waterMat.albedoTexture = this.waterTex;
    this.waterMat.roughness = 0.18;
    this.waterMat.metallic = 0.15;
    this.waterMat.alpha = 0.86;
    this.waterMat.backFaceCulling = false;

    // Grounded brick/earth pond embankment rim for dighis & rural pukurs
    this.bankMat = new PBRMaterial('waterBankMat', scene);
    this.bankMat.albedoColor = new Color3(0.46, 0.41, 0.34);
    this.bankMat.roughness = 0.96;
    this.bankMat.metallic = 0.0;
    this.bankMat.backFaceCulling = false;

    const palette: Record<string, Color3> = {
      farmland: new Color3(0.45, 0.56, 0.25),
      grass: new Color3(0.32, 0.52, 0.24),
      park: new Color3(0.24, 0.49, 0.24),
      pitch: new Color3(0.22, 0.53, 0.24),
      stadium: new Color3(0.25, 0.54, 0.27),
      forest: new Color3(0.18, 0.38, 0.18),
      wood: new Color3(0.19, 0.39, 0.19),
      orchard: new Color3(0.25, 0.44, 0.2),
      residential: new Color3(0.55, 0.52, 0.46),
      commercial: new Color3(0.56, 0.53, 0.5),
      industrial: new Color3(0.48, 0.47, 0.45),
      wetland: new Color3(0.28, 0.44, 0.36),
      sand: new Color3(0.72, 0.65, 0.5),
    };
    for (const [k, col] of Object.entries(palette)) {
      const m = new PBRMaterial(`lu_${k}`, scene);
      m.albedoColor = col;
      m.roughness = 0.96;
      m.metallic = 0.0;
      m.backFaceCulling = false;
      this.landuseMats.set(k, m);
    }
  }

  update(dt: number): void {
    this.time += dt;
    this.waterTex.uOffset = (this.time * 0.025) % 1;
    this.waterTex.vOffset = (this.time * 0.015) % 1;
  }

  buildChunkWaterAndLanduse(
    chunkKey: string,
    water: WaterFeature[],
    waterways: WaterwayFeature[],
    landuse: LanduseFeature[],
    terrain: TerrainManager
  ): { meshes: Mesh[]; isInWater: (x: number, z: number) => boolean } {
    const meshes: Mesh[] = [];
    const waterPolysForTest: Array<{ outer: Vec2[]; holes: Vec2[][] }> = [];
    const bankPos: number[] = [];
    const bankIdx: number[] = [];
    const bankUv: number[] = [];

    for (let i = 0; i < water.length; i++) {
      const wf = water[i];
      for (let p = 0; p < wf.polys.length; p++) {
        const ring = wf.polys[p];
        if (ring.outer.length < 3) continue;
        waterPolysForTest.push(ring);
        try {
          const outerDirect = ring.outer.map(([x, z]) => new Vector2(x, z));
          const b2 = new PolygonMeshBuilder(`water_${chunkKey}_${i}_${p}`, outerDirect, this.scene, earcut);
          for (const h of ring.holes) {
            if (h.length >= 3) b2.addHole(h.map(([x, z]) => new Vector2(x, z)));
          }
          const m2 = b2.build(false, 0);
          m2.position.y = wf.y + 0.08;
          m2.material = this.waterMat;
          m2.receiveShadows = true;
          m2.isPickable = false;
          m2.freezeWorldMatrix();
          meshes.push(m2);

          // Add low sloped embankment rim around ponds/dighis (especially Raja Jhir Dighi & Bijoy Singh Dighi)
          if (ring.outer.length >= 4) {
            const base = bankPos.length / 3;
            const n = ring.outer.length;
            const rimY = wf.y + 0.55;
            const botY = wf.y - 0.15;
            for (let k = 0; k < n; k++) {
              const [cx, cz] = ring.outer[k];
              const [nxPt, nzPt] = ring.outer[(k + 1) % n];
              const edx = nxPt - cx;
              const edz = nzPt - cz;
              const len = Math.hypot(edx, edz) || 1;
              // Outward normal for Babylon XZ ring
              const ox = -edz / len;
              const oz = edx / len;
              bankPos.push(cx, botY, cz, cx + ox * 1.4, rimY, cz + oz * 1.4);
              bankUv.push(k * 0.25, 0, k * 0.25, 1);
            }
            for (let k = 0; k < n; k++) {
              const k2 = (k + 1) % n;
              const a = base + k * 2;
              const b = a + 1;
              const c = base + k2 * 2;
              const d = c + 1;
              bankIdx.push(a, b, c, b, d, c);
            }
          }
        } catch {
          // Skip degenerate clipped sliver polygons safely
        }
      }
    }

    // Waterways (rivers, canals, drains)
    if (waterways.length > 0) {
      const pos: number[] = [];
      const idx: number[] = [];
      const uvs: number[] = [];
      for (const ww of waterways) {
        if (ww.p.length < 2) continue;
        const base = pos.length / 3;
        const hw = Math.max(0.9, ww.w * 0.5);
        for (let i = 0; i < ww.p.length; i++) {
          const [cx, cz] = ww.p[i];
          const prev = ww.p[Math.max(0, i - 1)];
          const next = ww.p[Math.min(ww.p.length - 1, i + 1)];
          let tx = next[0] - prev[0];
          let tz = next[1] - prev[1];
          const len = Math.hypot(tx, tz) || 1;
          tx /= len;
          tz /= len;
          const nx = -tz;
          const nz = tx;
          const y = terrain.sampleHeight(cx, cz) + 0.05;
          pos.push(cx - nx * hw, y, cz - nz * hw, cx + nx * hw, y, cz + nz * hw);
          uvs.push(0, i * 0.2, 1, i * 0.2);
          if (i < ww.p.length - 1) {
            const v0 = base + i * 2;
            idx.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2);
          }
        }
      }
      if (idx.length > 0) {
        const normals = new Float32Array(pos.length);
        VertexData.ComputeNormals(pos, idx, normals);
        const wm = new Mesh(`waterways_${chunkKey}`, this.scene);
        const vd = new VertexData();
        vd.positions = pos;
        vd.indices = idx;
        vd.normals = normals;
        vd.uvs = uvs;
        vd.applyToMesh(wm, false);
        wm.material = this.waterMat;
        wm.isPickable = false;
        wm.freezeWorldMatrix();
        meshes.push(wm);
      }
    }

    // Subtle landuse overlays (parks, pitches, farmland, wood, residential blocks)
    for (let i = 0; i < landuse.length; i++) {
      const lu = landuse[i];
      const mat = this.landuseMats.get(lu.k);
      if (!mat) continue;
      for (let p = 0; p < lu.polys.length; p++) {
        const ring = lu.polys[p];
        if (ring.outer.length < 3) continue;
        try {
          const outer = ring.outer.map(([x, z]) => new Vector2(x, z));
          const builder = new PolygonMeshBuilder(`lu_${chunkKey}_${i}_${p}`, outer, this.scene, earcut);
          for (const h of ring.holes) {
            if (h.length >= 3) builder.addHole(h.map(([x, z]) => new Vector2(x, z)));
          }
          const m = builder.build(false, 0);
          const samplePt = ring.outer[0];
          m.position.y = terrain.sampleHeight(samplePt[0], samplePt[1]) + 0.04;
          m.material = mat;
          m.receiveShadows = true;
          m.isPickable = false;
          m.freezeWorldMatrix();
          meshes.push(m);
        } catch {
          // Ignore degenerate clipped sliver
        }
      }
    }

    if (bankIdx.length > 0) {
      const normals = new Float32Array(bankPos.length);
      VertexData.ComputeNormals(bankPos, bankIdx, normals);
      const bm = new Mesh(`water_banks_${chunkKey}`, this.scene);
      const vd = new VertexData();
      vd.positions = bankPos;
      vd.indices = bankIdx;
      vd.normals = normals;
      vd.uvs = bankUv;
      vd.applyToMesh(bm, false);
      bm.material = this.bankMat;
      bm.receiveShadows = true;
      bm.isPickable = false;
      bm.freezeWorldMatrix();
      meshes.push(bm);
    }

    const isInWater = (x: number, z: number): boolean => {
      for (const poly of waterPolysForTest) {
        if (pointInRing(x, z, poly.outer)) {
          let inHole = false;
          for (const h of poly.holes) {
            if (pointInRing(x, z, h)) {
              inHole = true;
              break;
            }
          }
          if (!inHole) return true;
        }
      }
      return false;
    };

    return { meshes, isInWater };
  }

  dispose(): void {
    this.waterMat.dispose(true, true);
    this.bankMat.dispose();
    for (const m of this.landuseMats.values()) m.dispose();
  }

  private createWaterTexture(): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture('waterTex', { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    ctx.fillStyle = '#1c6f8a';
    ctx.fillRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(180,235,250,0.22)';
    ctx.lineWidth = 2;
    for (let y = 0; y < size; y += 22) {
      ctx.beginPath();
      for (let x = 0; x <= size; x += 16) {
        const wy = y + Math.sin((x / size) * Math.PI * 4 + y * 0.1) * 5;
        if (x === 0) ctx.moveTo(x, wy);
        else ctx.lineTo(x, wy);
      }
      ctx.stroke();
    }
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }
}
