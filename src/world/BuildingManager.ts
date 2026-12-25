import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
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

interface GeomBuffer {
  pos: number[];
  norm: number[];
  uv: number[];
  idx: number[];
}

function createBuffer(): GeomBuffer {
  return { pos: [], norm: [], uv: [], idx: [] };
}

function appendWallRing(
  buf: GeomBuffer,
  ring: Vec2[],
  yBottom: number,
  yTop: number,
  bayWidthM: number,
  floorHeightM: number,
  flipNormal: boolean,
  perEdgeResetU = false
): void {
  const n = ring.length;
  if (n < 3) return;
  let uDist = 0;
  const vTop = (yTop - yBottom) / floorHeightM;

  for (let i = 0; i < n; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % n];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const edgeLen = Math.hypot(dx, dz);
    if (edgeLen < 0.05) continue;

    // In Babylon (X=East, Z=South), rings exported CCW in (E, N) invert to CW in (X, Z),
    // so outward horizontal normal is (-dz, +dx).
    let nx = -dz / edgeLen;
    let nz = dx / edgeLen;
    if (flipNormal) {
      nx = -nx;
      nz = -nz;
    }

    let u0: number;
    let u1: number;
    if (perEdgeResetU) {
      // Snap whole window bays per wall edge so windows NEVER wrap around 90° corners
      const baySize = bayWidthM / 4; // 4 bays per texture
      const bays = Math.max(1, Math.round(edgeLen / baySize));
      u0 = 0;
      u1 = bays / 4;
    } else {
      u0 = uDist / bayWidthM;
      u1 = (uDist + edgeLen) / bayWidthM;
      uDist += edgeLen;
    }

    const base = buf.pos.length / 3;
    buf.pos.push(x0, yBottom, z0, x1, yBottom, z1, x1, yTop, z1, x0, yTop, z0);
    buf.norm.push(nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
    buf.uv.push(u0, 0, u1, 0, u1, vTop, u0, vTop);
    buf.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function appendRoofCap(buf: GeomBuffer, outer: Vec2[], holes: Vec2[][], yTop: number): void {
  const flatCoords: number[] = [];
  const holeIndices: number[] = [];

  for (const [x, z] of outer) flatCoords.push(x, z);
  for (const h of holes) {
    if (h.length < 3) continue;
    holeIndices.push(flatCoords.length / 2);
    for (const [x, z] of h) flatCoords.push(x, z);
  }

  const tris = earcut(flatCoords, holeIndices.length > 0 ? holeIndices : undefined, 2);
  if (tris.length < 3) return;

  const base = buf.pos.length / 3;
  const vertCount = flatCoords.length / 2;
  for (let i = 0; i < vertCount; i++) {
    const x = flatCoords[i * 2];
    const z = flatCoords[i * 2 + 1];
    buf.pos.push(x, yTop, z);
    buf.norm.push(0, 1, 0);
    buf.uv.push(x * 0.125, z * 0.125);
  }
  for (let i = 0; i < tris.length; i += 3) {
    buf.idx.push(base + tris[i], base + tris[i + 1], base + tris[i + 2]);
  }
}

/**
 * Generates batched building geometry per chunk with:
 * - True metre-scaled facade UVs (no stretched windows across wide or narrow walls)
 * - Clean separate weathered-concrete rooftop caps (no windows on roofs)
 * - 2.5 m foundation skirts anchored into sloping DEM terrain
 * - Multipolygon & courtyard hole support via earcut
 * - One merged draw call per material bucket per chunk (plus exact BuildingCollider polygons)
 */
export class BuildingManager {
  private readonly scene: Scene;
  private readonly resMats: PBRMaterial[] = [];
  private readonly commMats: PBRMaterial[] = [];
  private readonly mosqueMat: PBRMaterial;
  private readonly roofMat: PBRMaterial;
  private readonly plinthMat: PBRMaterial;
  private readonly shedMat: PBRMaterial;

  constructor(scene: Scene) {
    this.scene = scene;

    // 4 window bays wide (12 m repeat), 4 floors tall (12.8 m repeat => 3.2 m / floor)
    const resPalettes: Array<[string, string]> = [
      ['#d6ccb8', '#33424d'],
      ['#cbbba4', '#394248'],
      ['#d9d2c7', '#3a4a54'],
      ['#c9ad96', '#333d46'],
      ['#c5ccc0', '#34443f'],
      ['#b7bec2', '#2e3841'],
    ];
    for (let i = 0; i < resPalettes.length; i++) {
      const mat = new PBRMaterial(`bldg_res_${i}`, scene);
      mat.albedoTexture = this.createFacadeTexture(`resFac_${i}`, resPalettes[i][0], resPalettes[i][1], 4, 4, false);
      mat.roughness = 0.87;
      mat.metallic = 0.03;
      mat.backFaceCulling = false;
      this.resMats.push(mat);
    }

    const commPalettes: Array<[string, string]> = [
      ['#cfd8e0', '#1f3b52'],
      ['#ddd5c8', '#274459'],
      ['#c7d1cd', '#1d3a47'],
    ];
    for (let i = 0; i < commPalettes.length; i++) {
      const mat = new PBRMaterial(`bldg_comm_${i}`, scene);
      mat.albedoTexture = this.createFacadeTexture(`commFac_${i}`, commPalettes[i][0], commPalettes[i][1], 4, 4, true);
      mat.roughness = 0.62;
      mat.metallic = 0.16;
      mat.backFaceCulling = false;
      this.commMats.push(mat);
    }

    this.mosqueMat = new PBRMaterial('bldg_mosque', scene);
    this.mosqueMat.albedoColor = new Color3(0.92, 0.94, 0.91);
    this.mosqueMat.roughness = 0.72;
    this.mosqueMat.metallic = 0.04;
    this.mosqueMat.backFaceCulling = false;

    this.shedMat = new PBRMaterial('bldg_shed', scene);
    this.shedMat.albedoColor = new Color3(0.62, 0.59, 0.55);
    this.shedMat.roughness = 0.92;
    this.shedMat.metallic = 0.15;
    this.shedMat.backFaceCulling = false;

    this.roofMat = new PBRMaterial('bldg_roof', scene);
    this.roofMat.albedoTexture = this.createRoofTexture();
    this.roofMat.roughness = 0.95;
    this.roofMat.metallic = 0.0;
    this.roofMat.backFaceCulling = false;
    this.roofMat.zOffset = -2;

    this.plinthMat = new PBRMaterial('bldg_plinth', scene);
    this.plinthMat.albedoColor = new Color3(0.49, 0.48, 0.45);
    this.plinthMat.roughness = 0.95;
    this.plinthMat.metallic = 0.0;
    this.plinthMat.backFaceCulling = false;
  }

  buildChunkBuildings(
    chunkKey: string,
    buildings: BuildingFeature[],
    shadowGenerator: ShadowGenerator | null,
    isOnMajorRoad?: (x: number, z: number) => boolean
  ): { meshes: Mesh[]; colliders: BuildingCollider[] } {
    const meshes: Mesh[] = [];
    const colliders: BuildingCollider[] = [];
    const wallBuckets = new Map<PBRMaterial, GeomBuffer>();
    const roofBuf = createBuffer();
    const plinthBuf = createBuffer();
    const domesToMerge: Mesh[] = [];

    const getBucket = (mat: PBRMaterial): GeomBuffer => {
      let b = wallBuckets.get(mat);
      if (!b) {
        b = createBuffer();
        wallBuckets.set(mat, b);
      }
      return b;
    };

    const FOUNDATION_SKIRT_M = 2.5;
    const PLINTH_HEIGHT_M = 0.38;
    const FLOOR_TILE_M = 12.8; // 4 floors per texture height (3.2 m/floor)
    const BAY_TILE_M = 14.0; // 4 window bays per texture width (3.5 m/bay)

    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const seed = hashStr(b.id);
      const isMosque = b.bc === 'mosque';
      const isShed = ['shed', 'hut', 'kiosk', 'garage', 'roof', 'ruins', 'farm_auxiliary'].includes(b.bc);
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
        : isShed
        ? this.shedMat
        : isComm
        ? this.commMats[seed % this.commMats.length]
        : this.resMats[seed % this.resMats.length];
      const wallBuf = getBucket(mat);

      for (let p = 0; p < b.polys.length; p++) {
        const ring = b.polys[p];
        if (ring.outer.length < 3) continue;

        let minX = Infinity;
        let maxX = -Infinity;
        let minZ = Infinity;
        let maxZ = -Infinity;
        let sumX = 0;
        let sumZ = 0;
        for (const [x, z] of ring.outer) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
          sumX += x;
          sumZ += z;
        }
        if (maxX - minX < 1.2 || maxZ - minZ < 1.2) continue;

        // Skip misplaced OSM footprints whose centroid sits right inside a major road corridor
        if (isOnMajorRoad) {
          const cx = sumX / ring.outer.length;
          const cz = sumZ / ring.outer.length;
          if (isOnMajorRoad(cx, cz)) continue;
        }

        // Deterministic micro height jitter breaks coplanar overlap between adjacent wings
        const roofJitter = ((seed % 11) - 5) * 0.06;
        const h = Math.max(2.6, Math.min(85, b.h + roofJitter));
        const yBottom = b.baseY - FOUNDATION_SKIRT_M;
        const yPlinthTop = b.baseY + PLINTH_HEIGHT_M;
        const yTop = b.baseY + h;

        // Plain concrete ground plinth hides foundation skirt (zero buried windows in grass)
        appendWallRing(plinthBuf, ring.outer, yBottom, yPlinthTop, BAY_TILE_M, FLOOR_TILE_M, false, false);
        for (const hole of ring.holes) {
          appendWallRing(plinthBuf, hole, yBottom, yPlinthTop, BAY_TILE_M, FLOOR_TILE_M, true, false);
        }

        // Windowed facade starts strictly above the concrete plinth with per-edge UV bay reset
        appendWallRing(wallBuf, ring.outer, yPlinthTop, yTop, BAY_TILE_M, FLOOR_TILE_M, false, true);
        for (const hole of ring.holes) {
          appendWallRing(wallBuf, hole, yPlinthTop, yTop, BAY_TILE_M, FLOOR_TILE_M, true, true);
        }

        try {
          appendRoofCap(roofBuf, ring.outer, ring.holes, yTop + 0.03);
        } catch {
          // Ignore degenerate roof sliver
        }

        if (isMosque && maxX - minX >= 6 && maxZ - minZ >= 6) {
          const domeR = Math.min(4.2, Math.min(maxX - minX, maxZ - minZ) * 0.28);
          const dome = CreateSphere(
            `mosque_dome_${chunkKey}_${i}_${p}`,
            { diameter: domeR * 2, segments: 12, slice: 0.55 },
            this.scene
          );
          dome.position.set((minX + maxX) * 0.5, yTop - 0.15, (minZ + maxZ) * 0.5);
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
          minY: yBottom,
          maxY: yTop,
        });
      }
    }

    let groupIdx = 0;
    for (const [mat, buf] of wallBuckets.entries()) {
      if (buf.idx.length === 0) continue;
      const mesh = this.buildMeshFromBuffer(`bldg_walls_${chunkKey}_${groupIdx++}`, buf, mat);
      if (shadowGenerator) {
        shadowGenerator.addShadowCaster(mesh);
      }
      meshes.push(mesh);
    }

    if (plinthBuf.idx.length > 0) {
      meshes.push(this.buildMeshFromBuffer(`bldg_plinths_${chunkKey}`, plinthBuf, this.plinthMat));
    }

    if (roofBuf.idx.length > 0) {
      meshes.push(this.buildMeshFromBuffer(`bldg_roofs_${chunkKey}`, roofBuf, this.roofMat));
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
    this.shedMat.dispose();
    this.plinthMat.dispose();
    this.roofMat.dispose(true, true);
  }

  private buildMeshFromBuffer(name: string, buf: GeomBuffer, mat: PBRMaterial): Mesh {
    const mesh = new Mesh(name, this.scene);
    const vd = new VertexData();
    vd.positions = new Float32Array(buf.pos);
    vd.normals = new Float32Array(buf.norm);
    vd.uvs = new Float32Array(buf.uv);
    vd.indices = buf.idx.length > 65535 ? new Uint32Array(buf.idx) : buf.idx;
    vd.applyToMesh(mesh, false);
    mesh.material = mat;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    return mesh;
  }

  private createFacadeTexture(
    name: string,
    wallHex: string,
    winHex: string,
    cols: number,
    rows: number,
    commercial: boolean
  ): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture(name, { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    ctx.fillStyle = wallHex;
    ctx.fillRect(0, 0, size, size);

    // Subtle plaster variation
    ctx.fillStyle = 'rgba(0,0,0,0.035)';
    for (let y = 0; y < size; y += 16) {
      ctx.fillRect(0, y, size, 2);
    }

    const cw = size / cols;
    const ch = size / rows;
    for (let r = 0; r < rows; r++) {
      // Floor slab ledge
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, r * ch, size, 3);
      for (let c = 0; c < cols; c++) {
        const wx = c * cw + cw * (commercial ? 0.12 : 0.24);
        const wy = r * ch + ch * (commercial ? 0.2 : 0.26);
        const ww = cw * (commercial ? 0.76 : 0.52);
        const wh = ch * (commercial ? 0.58 : 0.44);
        ctx.fillStyle = '#222830';
        ctx.fillRect(wx - 1.5, wy - 1.5, ww + 3, wh + 3);
        ctx.fillStyle = winHex;
        ctx.fillRect(wx, wy, ww, wh);
        // Subtle sky reflection + mullion bar
        ctx.fillStyle = 'rgba(215, 232, 248, 0.2)';
        ctx.fillRect(wx + 2, wy + 2, ww * 0.38, wh - 4);
        ctx.fillStyle = 'rgba(235,235,235,0.22)';
        ctx.fillRect(wx + ww * 0.5 - 1, wy, 2, wh);
      }
    }
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }

  private createRoofTexture(): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture('roofTex', { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    ctx.fillStyle = '#928f88';
    ctx.fillRect(0, 0, size, size);
    let seed = 9001;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 3200; i++) {
      const c = Math.floor(110 + rand() * 55);
      ctx.fillStyle = `rgba(${c},${c - 2},${c - 6},0.22)`;
      ctx.fillRect(rand() * size, rand() * size, 3 + rand() * 6, 3 + rand() * 6);
    }
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }
}
