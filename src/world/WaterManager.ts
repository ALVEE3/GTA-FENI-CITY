import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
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

function triangulateFlatPolygon(outer: Vec2[], holes: Vec2[][]): { flat: number[]; tris: number[] } {
  const flat: number[] = [];
  const holeIdx: number[] = [];
  for (const [x, z] of outer) flat.push(x, z);
  for (const h of holes) {
    if (h.length < 3) continue;
    holeIdx.push(flat.length / 2);
    for (const [x, z] of h) flat.push(x, z);
  }
  const tris = earcut(flat, holeIdx.length > 0 ? holeIdx : undefined, 2);
  return { flat, tris };
}

/**
 * Renders verified water bodies (with realistic subtle water ripples and corner-mitered
 * sloped brick/earth embankments) and terrain-conforming green landuse polygons.
 *
 * IMPORTANT: Intentionally SKIPS opaque flat `residential`, `commercial`, and `industrial`
 * landuse slabs — in OSM those span entire town districts, so a single flat plane buries
 * lakes (like Raja Jhir Dighi), roads, vehicles, and first floors of buildings.
 */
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
    this.waterMat.albedoColor = new Color3(0.11, 0.39, 0.5);
    this.waterMat.albedoTexture = this.waterTex;
    this.waterMat.roughness = 0.44;
    this.waterMat.metallic = 0.04;
    this.waterMat.directIntensity = 0.72;
    this.waterMat.alpha = 0.94;
    this.waterMat.backFaceCulling = false;
    this.waterMat.zOffset = -2;

    this.bankMat = new PBRMaterial('waterBankMat', scene);
    this.bankMat.albedoColor = new Color3(0.42, 0.38, 0.3);
    this.bankMat.roughness = 0.97;
    this.bankMat.metallic = 0.0;
    this.bankMat.backFaceCulling = false;

    // Only genuine natural / groundcover overlays — muted tones harmonized with alluvial grass
    const palette: Record<string, Color3> = {
      farmland: new Color3(0.36, 0.47, 0.25),
      grass: new Color3(0.28, 0.42, 0.22),
      park: new Color3(0.25, 0.39, 0.21),
      pitch: new Color3(0.23, 0.43, 0.22),
      stadium: new Color3(0.25, 0.44, 0.24),
      playground: new Color3(0.33, 0.43, 0.26),
      forest: new Color3(0.2, 0.34, 0.18),
      wood: new Color3(0.21, 0.35, 0.19),
      orchard: new Color3(0.26, 0.39, 0.21),
      wetland: new Color3(0.25, 0.38, 0.31),
      sand: new Color3(0.64, 0.57, 0.44),
      education: new Color3(0.29, 0.42, 0.25),
      cemetery: new Color3(0.24, 0.36, 0.22),
      grave_yard: new Color3(0.24, 0.36, 0.22),
      recreation_ground: new Color3(0.24, 0.41, 0.22),
      village_green: new Color3(0.26, 0.43, 0.22),
      meadow: new Color3(0.32, 0.45, 0.24),
      farmyard: new Color3(0.45, 0.42, 0.31),
    };
    for (const [k, col] of Object.entries(palette)) {
      const m = new PBRMaterial(`lu_${k}`, scene);
      m.albedoColor = col;
      m.roughness = 0.96;
      m.metallic = 0.0;
      m.backFaceCulling = false;
      m.zOffset = -0.5;
      this.landuseMats.set(k, m);
    }
  }

  update(dt: number): void {
    this.time += dt;
    this.waterTex.uOffset = (this.time * 0.018) % 1;
    this.waterTex.vOffset = (this.time * 0.012) % 1;
  }

  buildChunkWaterAndLanduse(
    chunkKey: string,
    water: WaterFeature[],
    waterways: WaterwayFeature[],
    landuse: LanduseFeature[],
    terrain: TerrainManager
  ): { meshes: Mesh[]; isInWater: (x: number, z: number, pad?: number) => boolean } {
    const meshes: Mesh[] = [];
    const waterPolysForTest: Array<{ outer: Vec2[]; holes: Vec2[][] }> = [];

    const waterPos: number[] = [];
    const waterIdx: number[] = [];
    const waterUv: number[] = [];

    const bankPos: number[] = [];
    const bankIdx: number[] = [];
    const bankUv: number[] = [];

    for (const wf of water) {
      for (const ring of wf.polys) {
        if (ring.outer.length < 3) continue;
        waterPolysForTest.push(ring);

        // Conform water vertices AND subdivided interior triangles to DEM terrain
        // (eliminates grass mounds poking straight through sloped ponds like west of Raja Jhir Dighi!)
        try {
          const { flat, tris } = triangulateFlatPolygon(ring.outer, ring.holes);
          if (tris.length >= 3) {
            const subVert = (x: number, z: number): number => {
              const idx = waterPos.length / 3;
              waterPos.push(x, terrain.sampleHeight(x, z) + 0.2, z);
              waterUv.push(x * 0.04, z * 0.04);
              return idx;
            };
            const pushSubTri = (
              ax: number, az: number,
              bx: number, bz: number,
              cx: number, cz: number,
              depth: number
            ): void => {
              const maxEdge = Math.max(
                Math.hypot(bx - ax, bz - az),
                Math.hypot(cx - bx, cz - bz),
                Math.hypot(ax - cx, az - cz)
              );
              if (depth < 4 && maxEdge > 6) {
                const abx = (ax + bx) * 0.5;
                const abz = (az + bz) * 0.5;
                const bcx = (bx + cx) * 0.5;
                const bcz = (bz + cz) * 0.5;
                const cax = (cx + ax) * 0.5;
                const caz = (cz + az) * 0.5;
                pushSubTri(ax, az, abx, abz, cax, caz, depth + 1);
                pushSubTri(abx, abz, bx, bz, bcx, bcz, depth + 1);
                pushSubTri(cax, caz, bcx, bcz, cx, cz, depth + 1);
                pushSubTri(abx, abz, bcx, bcz, cax, caz, depth + 1);
                return;
              }
              waterIdx.push(subVert(ax, az), subVert(bx, bz), subVert(cx, cz));
            };
            for (let i = 0; i < tris.length; i += 3) {
              const i0 = tris[i] * 2;
              const i1 = tris[i + 1] * 2;
              const i2 = tris[i + 2] * 2;
              pushSubTri(
                flat[i0], flat[i0 + 1],
                flat[i1], flat[i1 + 1],
                flat[i2], flat[i2 + 1],
                0
              );
            }
          }
        } catch {
          // Ignore degenerate clipped sliver
        }

        // Low, natural corner-mitered earth shore apron hugging terrain flush (never a tall wall!)
        if (ring.outer.length >= 4) {
          const n = ring.outer.length;
          // Ensure outward offset direction regardless of polygon winding (CW vs CCW)
          let signedArea2 = 0;
          for (let k = 0; k < n; k++) {
            const p0 = ring.outer[k];
            const p1 = ring.outer[(k + 1) % n];
            signedArea2 += p0[0] * p1[1] - p1[0] * p0[1];
          }
          const outSign = signedArea2 < 0 ? 1 : -1;

          const base = bankPos.length / 3;
          for (let k = 0; k < n; k++) {
            const prev = ring.outer[(k - 1 + n) % n];
            const curr = ring.outer[k];
            const next = ring.outer[(k + 1) % n];
            const e1x = curr[0] - prev[0];
            const e1z = curr[1] - prev[1];
            const l1 = Math.hypot(e1x, e1z) || 1;
            const e2x = next[0] - curr[0];
            const e2z = next[1] - curr[1];
            const l2 = Math.hypot(e2x, e2z) || 1;
            let ox = ((-e1z / l1 - e2z / l2) * 0.5) * outSign;
            let oz = ((e1x / l1 + e2x / l2) * 0.5) * outSign;
            const oLen = Math.hypot(ox, oz);
            if (oLen < 0.25) {
              // Degenerate sharp hairpin corner: fall back cleanly to first edge normal (no triangular spike!)
              ox = (-e1z / l1) * outSign;
              oz = (e1x / l1) * outSign;
            } else {
              const clampedScale = Math.min(1.35, 1.0 / oLen);
              ox *= clampedScale;
              oz *= clampedScale;
            }

            const crestX = curr[0] + ox * 0.8;
            const crestZ = curr[1] + oz * 0.8;
            const outerX = curr[0] + ox * 2.2;
            const outerZ = curr[1] + oz * 2.2;
            const shoreGround = terrain.sampleHeight(curr[0], curr[1]);
            const crestGround = terrain.sampleHeight(crestX, crestZ);
            const outerGround = terrain.sampleHeight(outerX, outerZ);

            // Flush low earth bank: submerged edge -> gentle +0.11 m crest -> buried outer slope
            const innerY = shoreGround + 0.02;
            const rimY = crestGround + 0.11;
            const skirtY = outerGround - 0.16;

            bankPos.push(
              curr[0], innerY, curr[1],
              crestX, rimY, crestZ,
              outerX, skirtY, outerZ
            );
            bankUv.push(k * 0.3, 0, k * 0.3, 0.5, k * 0.3, 1);
          }
          for (let k = 0; k < n; k++) {
            const k2 = (k + 1) % n;
            const a = base + k * 3;
            const b = base + k2 * 3;
            bankIdx.push(a, a + 1, b, a + 1, b + 1, b);
            bankIdx.push(a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
          }
        }
      }
    }

    // Waterways (rivers, canals, drains)
    for (const ww of waterways) {
      if (ww.p.length < 2) continue;
      const base = waterPos.length / 3;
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
        const y = terrain.sampleHeight(cx, cz) + 0.06;
        waterPos.push(cx - nx * hw, y, cz - nz * hw, cx + nx * hw, y, cz + nz * hw);
        waterUv.push(0, i * 0.25, 1, i * 0.25);
        if (i < ww.p.length - 1) {
          const v0 = base + i * 2;
          waterIdx.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2);
        }
      }
    }

    if (waterIdx.length > 0) {
      meshes.push(this.buildMesh(`water_${chunkKey}`, waterPos, waterIdx, waterUv, this.waterMat));
    }
    if (bankIdx.length > 0) {
      meshes.push(this.buildMesh(`water_banks_${chunkKey}`, bankPos, bankIdx, bankUv, this.bankMat));
    }

    // Terrain-conforming natural/green landuse overlays (per-vertex ground sampling!)
    const luBuckets = new Map<string, { pos: number[]; idx: number[]; uv: number[] }>();
    for (const lu of landuse) {
      if (!this.landuseMats.has(lu.k)) continue;
      let bucket = luBuckets.get(lu.k);
      if (!bucket) {
        bucket = { pos: [], idx: [], uv: [] };
        luBuckets.set(lu.k, bucket);
      }
      for (const ring of lu.polys) {
        if (ring.outer.length < 3) continue;
        try {
          const { flat, tris } = triangulateFlatPolygon(ring.outer, ring.holes);
          if (tris.length < 3) continue;
          const base = bucket.pos.length / 3;
          for (let i = 0; i < flat.length / 2; i++) {
            const x = flat[i * 2];
            const z = flat[i * 2 + 1];
            const y = terrain.sampleHeight(x, z) + 0.03;
            bucket.pos.push(x, y, z);
            bucket.uv.push(x * 0.05, z * 0.05);
          }
          for (let i = 0; i < tris.length; i += 3) {
            bucket.idx.push(base + tris[i], base + tris[i + 1], base + tris[i + 2]);
          }
        } catch {
          // Ignore degenerate clipped sliver
        }
      }
    }

    for (const [k, b] of luBuckets.entries()) {
      if (b.idx.length === 0) continue;
      meshes.push(this.buildMesh(`lu_${chunkKey}_${k}`, b.pos, b.idx, b.uv, this.landuseMats.get(k)!));
    }

    const isInWater = (x: number, z: number, pad = 2.0): boolean => {
      // Check water polygons (with optional shoreline pad at sample offsets)
      const checkPts: Array<[number, number]> = pad > 0 ? [[x, z], [x + pad, z], [x - pad, z], [x, z + pad], [x, z - pad]] : [[x, z]];
      for (const [qx, qz] of checkPts) {
        for (const poly of waterPolysForTest) {
          if (pointInRing(qx, qz, poly.outer)) {
            let inHole = false;
            for (const h of poly.holes) {
              if (pointInRing(qx, qz, h)) {
                inHole = true;
                break;
              }
            }
            if (!inHole) return true;
          }
        }
      }
      // Also exclude waterways (rivers, canals, streams) so trees never grow in water channels
      for (const ww of waterways) {
        const thresh = Math.max(1.5, ww.w * 0.5) + pad;
        const threshSq = thresh * thresh;
        for (let i = 0; i < ww.p.length - 1; i++) {
          const ax = ww.p[i][0];
          const az = ww.p[i][1];
          const bx = ww.p[i + 1][0];
          const bz = ww.p[i + 1][1];
          const dx = bx - ax;
          const dz = bz - az;
          const l2 = dx * dx + dz * dz;
          const t = l2 < 1e-6 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
          if ((x - (ax + t * dx)) ** 2 + (z - (az + t * dz)) ** 2 <= threshSq) return true;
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

  private buildMesh(name: string, pos: number[], idx: number[], uv: number[], mat: PBRMaterial): Mesh {
    const normals = new Float32Array(pos.length);
    VertexData.ComputeNormals(pos, idx, normals);
    const mesh = new Mesh(name, this.scene);
    const vd = new VertexData();
    vd.positions = new Float32Array(pos);
    vd.indices = idx.length > 65535 ? new Uint32Array(idx) : idx;
    vd.normals = normals;
    vd.uvs = new Float32Array(uv);
    vd.applyToMesh(mesh, false);
    mesh.material = mat;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    return mesh;
  }

  private createWaterTexture(): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture('waterTex', { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    ctx.fillStyle = '#1b5f78';
    ctx.fillRect(0, 0, size, size);
    // Subtle organic water caustics/ripples (no cartoon cyan squiggles!)
    let seed = 5511;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 600; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const w = 8 + rand() * 24;
      const h = 2 + rand() * 4;
      ctx.fillStyle = rand() > 0.45 ? 'rgba(165, 220, 238, 0.09)' : 'rgba(12, 46, 62, 0.14)';
      ctx.fillRect(x, y, w, h);
    }
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }
}
