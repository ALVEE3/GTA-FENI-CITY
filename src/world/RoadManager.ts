import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import type { TerrainManager } from './TerrainManager';
import type { RailSegment, RoadSegment, Vec2 } from './types';

function distPointToSegSq(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return (px - ax) * (px - ax) + (pz - az) * (pz - az);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  const cx = ax + t * dx;
  const cz = az + t * dz;
  return (px - cx) * (px - cx) + (pz - cz) * (pz - cz);
}

/**
 * Generates terrain-conforming 3D road ribbons with variable widths (source width or class fallback),
 * shoulders, subtle vertical layering to prevent z-fighting, bridge deck elevation, and rail beds.
 */
export class RoadManager {
  private readonly scene: Scene;
  private readonly asphaltMat: PBRMaterial;
  private readonly shoulderMat: PBRMaterial;
  private readonly unpavedMat: PBRMaterial;
  private readonly railMat: PBRMaterial;

  constructor(scene: Scene) {
    this.scene = scene;

    const asphaltTex = this.createAsphaltTexture();
    this.asphaltMat = new PBRMaterial('roadAsphaltMat', scene);
    this.asphaltMat.albedoTexture = asphaltTex;
    this.asphaltMat.roughness = 0.88;
    this.asphaltMat.metallic = 0.04;
    this.asphaltMat.backFaceCulling = false;
    this.asphaltMat.zOffset = -3;

    this.shoulderMat = new PBRMaterial('roadShoulderMat', scene);
    this.shoulderMat.albedoColor = new Color3(0.55, 0.51, 0.45);
    this.shoulderMat.roughness = 0.96;
    this.shoulderMat.metallic = 0.0;
    this.shoulderMat.backFaceCulling = false;
    this.shoulderMat.zOffset = -1;

    this.unpavedMat = new PBRMaterial('roadUnpavedMat', scene);
    this.unpavedMat.albedoColor = new Color3(0.49, 0.42, 0.33);
    this.unpavedMat.roughness = 0.98;
    this.unpavedMat.metallic = 0.0;
    this.unpavedMat.backFaceCulling = false;
    this.unpavedMat.zOffset = -2;

    this.railMat = new PBRMaterial('railBallastMat', scene);
    this.railMat.albedoColor = new Color3(0.38, 0.36, 0.34);
    this.railMat.roughness = 0.92;
    this.railMat.metallic = 0.12;
    this.railMat.backFaceCulling = false;
    this.railMat.zOffset = -4;
  }

  buildChunkRoads(
    chunkKey: string,
    roads: RoadSegment[],
    rails: RailSegment[],
    terrain: TerrainManager
  ): { meshes: Mesh[]; isNearRoad: (x: number, z: number, pad?: number) => boolean; getSurfaceHeight: (x: number, z: number) => number | null } {
    const meshes: Mesh[] = [];

    const pavedPos: number[] = [];
    const pavedIdx: number[] = [];
    const pavedUv: number[] = [];

    const shoulderPos: number[] = [];
    const shoulderIdx: number[] = [];
    const shoulderUv: number[] = [];

    const unpavedPos: number[] = [];
    const unpavedIdx: number[] = [];
    const unpavedUv: number[] = [];

    const railPos: number[] = [];
    const railIdx: number[] = [];
    const railUv: number[] = [];

    const roadSegsForQuery: Array<{ a: Vec2; b: Vec2; halfW: number; bridgeY: number | null }> = [];

    for (const r of roads) {
      if (r.p.length < 2) continue;
      const isUnpaved =
        r.sf === 'unpaved' || r.sf === 'dirt' || r.sf === 'earth' || r.sf === 'ground' || r.c === 'village_track' || r.c === 'path';
      const baseLift =
        r.c === 'national_highway' || r.c === 'national_highway_link'
          ? 0.32
          : r.c === 'regional_highway' || r.c === 'zila_road'
          ? 0.27
          : r.c === 'upazila_road'
          ? 0.22
          : 0.18;
      const bridgeLift = r.br ? 0.65 + Math.max(0, r.ly) * 2.5 : 0;
      const yLift = baseLift + bridgeLift;
      const halfW = Math.max(1.2, r.w * 0.5);

      const sampled = this.subdivideLine(r.p, 14);
      this.appendRibbon(
        sampled,
        halfW,
        yLift,
        terrain,
        isUnpaved ? unpavedPos : pavedPos,
        isUnpaved ? unpavedIdx : pavedIdx,
        isUnpaved ? unpavedUv : pavedUv
      );

      // Add subtle gravel/concrete shoulder strictly underneath ALL paved road surfaces
      if (!isUnpaved && r.w >= 4.5) {
        this.appendRibbon(
          sampled,
          halfW + 0.9,
          0.11 + bridgeLift,
          terrain,
          shoulderPos,
          shoulderIdx,
          shoulderUv
        );
      }

      for (let i = 0; i < r.p.length - 1; i++) {
        roadSegsForQuery.push({
          a: r.p[i],
          b: r.p[i + 1],
          halfW,
          bridgeY: r.br ? yLift : null,
        });
      }
    }

    for (const rl of rails) {
      if (rl.p.length < 2) continue;
      const sampled = this.subdivideLine(rl.p, 14);
      this.appendRibbon(sampled, 2.2, rl.br ? 1.8 : 0.22, terrain, railPos, railIdx, railUv);
    }

    if (shoulderIdx.length > 0) meshes.push(this.finalizeMesh(`road_sh_${chunkKey}`, shoulderPos, shoulderIdx, shoulderUv, this.shoulderMat));
    if (unpavedIdx.length > 0) meshes.push(this.finalizeMesh(`road_up_${chunkKey}`, unpavedPos, unpavedIdx, unpavedUv, this.unpavedMat));
    if (pavedIdx.length > 0) meshes.push(this.finalizeMesh(`road_pv_${chunkKey}`, pavedPos, pavedIdx, pavedUv, this.asphaltMat));
    if (railIdx.length > 0) meshes.push(this.finalizeMesh(`rail_${chunkKey}`, railPos, railIdx, railUv, this.railMat));

    const isNearRoad = (x: number, z: number, pad = 2.0): boolean => {
      for (const s of roadSegsForQuery) {
        const thresh = s.halfW + pad;
        if (distPointToSegSq(x, z, s.a[0], s.a[1], s.b[0], s.b[1]) <= thresh * thresh) return true;
      }
      return false;
    };

    const getSurfaceHeight = (x: number, z: number): number | null => {
      let best: number | null = null;
      for (const s of roadSegsForQuery) {
        if (distPointToSegSq(x, z, s.a[0], s.a[1], s.b[0], s.b[1]) <= (s.halfW + 0.4) ** 2) {
          const h = terrain.sampleHeight(x, z) + (s.bridgeY ?? 0.14);
          if (best === null || h > best) best = h;
        }
      }
      return best;
    };

    return { meshes, isNearRoad, getSurfaceHeight };
  }

  dispose(): void {
    this.asphaltMat.dispose(true, true);
    this.shoulderMat.dispose();
    this.unpavedMat.dispose();
    this.railMat.dispose();
  }

  private subdivideLine(pts: Vec2[], maxStepM: number): Vec2[] {
    const out: Vec2[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[i + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      const steps = Math.max(1, Math.ceil(len / maxStepM));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        out.push([x0 + (x1 - x0) * t, z0 + (z1 - z0) * t]);
      }
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  private appendRibbon(
    pts: Vec2[],
    halfW: number,
    yLift: number,
    terrain: TerrainManager,
    positions: number[],
    indices: number[],
    uvs: number[]
  ): void {
    const base = positions.length / 3;
    let accum = 0;

    for (let i = 0; i < pts.length; i++) {
      const [cx, cz] = pts[i];
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      if (i > 0) accum += Math.hypot(cx - prev[0], cz - prev[1]);
      let tx = next[0] - prev[0];
      let tz = next[1] - prev[1];
      const tLen = Math.hypot(tx, tz) || 1;
      tx /= tLen;
      tz /= tLen;
      // Perpendicular normal in XZ
      const nx = -tz;
      const nz = tx;

      const lx = cx - nx * halfW;
      const lz = cz - nz * halfW;
      const rx = cx + nx * halfW;
      const rz = cz + nz * halfW;
      const cy = terrain.sampleHeight(cx, cz) + yLift;
      const ly = Math.max(cy, terrain.sampleHeight(lx, lz) + yLift * 0.75);
      const ry = Math.max(cy, terrain.sampleHeight(rx, rz) + yLift * 0.75);

      positions.push(lx, ly, lz, rx, ry, rz);
      uvs.push(0, accum / 10, 1, accum / 10);

      if (i < pts.length - 1) {
        const v0 = base + i * 2;
        const v1 = v0 + 1;
        const v2 = v0 + 2;
        const v3 = v0 + 3;
        indices.push(v0, v1, v2, v1, v3, v2);
      }
    }
  }

  private finalizeMesh(name: string, positions: number[], indices: number[], uvs: number[], mat: PBRMaterial): Mesh {
    const normals = new Float32Array(positions.length);
    VertexData.ComputeNormals(positions, indices, normals);
    const mesh = new Mesh(name, this.scene);
    const vd = new VertexData();
    vd.positions = positions;
    vd.indices = indices;
    vd.normals = normals;
    vd.uvs = uvs;
    vd.applyToMesh(mesh, false);
    mesh.material = mat;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    return mesh;
  }

  private createAsphaltTexture(): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture('asphaltTex', { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    ctx.fillStyle = '#2d3136';
    ctx.fillRect(0, 0, size, size);
    // Aggregate grain
    let seed = 4242;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 4200; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const c = Math.floor(38 + rand() * 34);
      ctx.fillStyle = `rgb(${c},${c + 2},${c + 4})`;
      ctx.fillRect(x, y, 2, 2);
    }
    // Subtle center dashed lane marking
    ctx.fillStyle = 'rgba(235, 224, 178, 0.45)';
    for (let y = 8; y < size; y += 64) {
      ctx.fillRect(size / 2 - 2, y, 4, 28);
    }
    // Edge wear lines
    ctx.fillStyle = 'rgba(210, 214, 218, 0.25)';
    ctx.fillRect(6, 0, 3, size);
    ctx.fillRect(size - 9, 0, 3, size);
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }
}
