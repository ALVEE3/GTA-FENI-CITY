import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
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
  private readonly concretePierMat: PBRMaterial;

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

    this.concretePierMat = new PBRMaterial('bridgePierMat', scene);
    this.concretePierMat.albedoColor = new Color3(0.68, 0.67, 0.64);
    this.concretePierMat.roughness = 0.88;
    this.concretePierMat.metallic = 0.05;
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
    const bridgeParts: Mesh[] = [];

    const roadSegsForQuery: Array<{ a: Vec2; b: Vec2; halfW: number; bridgeY: number | null }> = [];
    const nodeMap = new Map<string, { x: number; z: number; deg: number; maxHalfW: number; maxLift: number; isPaved: boolean }>();

    const touchNode = (pt: Vec2, halfW: number, lift: number, isPaved: boolean) => {
      const k = `${Math.round(pt[0] * 2)}_${Math.round(pt[1] * 2)}`;
      const cur = nodeMap.get(k);
      if (!cur) {
        nodeMap.set(k, { x: pt[0], z: pt[1], deg: 1, maxHalfW: halfW, maxLift: lift, isPaved });
      } else {
        cur.deg++;
        cur.maxHalfW = Math.max(cur.maxHalfW, halfW);
        cur.maxLift = Math.max(cur.maxLift, lift);
        cur.isPaved = cur.isPaved || isPaved;
      }
    };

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
      const bridgeLift = r.br ? 0.65 + Math.max(1, r.ly) * 4.5 : 0;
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

      // Add concrete piers + side parapet guardrails along verified OSM bridges/flyovers
      // (e.g., Mohipal 6-Lane Flyover osm:way/1110572038, Muhuri Bridge, Lemua Bridge)
      if (r.br && bridgeLift >= 2.0) {
        let accum = 0;
        for (let i = 0; i < sampled.length - 1; i++) {
          const [x0, z0] = sampled[i];
          const [x1, z1] = sampled[i + 1];
          const segLen = Math.hypot(x1 - x0, z1 - z0);
          if (segLen < 0.5) continue;
          const dx = (x1 - x0) / segLen;
          const dz = (z1 - z0) / segLen;
          const nx = -dz;
          const nz = dx;
          const deckY0 = terrain.sampleHeight(x0, z0) + yLift;
          const deckY1 = terrain.sampleHeight(x1, z1) + yLift;
          const midY = (deckY0 + deckY1) * 0.5;
          const yaw = Math.atan2(dx, dz);

          // Left & right parapet guardrails
          for (const side of [-1, 1]) {
            const rail = CreateBox(
              `br_rail_${chunkKey}_${i}_${side}`,
              { width: 0.45, height: 1.05, depth: segLen + 0.2 },
              this.scene
            );
            rail.position.set(
              (x0 + x1) * 0.5 + nx * side * (halfW + 0.15),
              midY + 0.45,
              (z0 + z1) * 0.5 + nz * side * (halfW + 0.15)
            );
            rail.rotation.y = yaw;
            rail.material = this.concretePierMat;
            rail.bakeCurrentTransformIntoVertices();
            bridgeParts.push(rail);
          }

          // Cylindrical support piers every ~28 m
          accum += segLen;
          if (accum >= 28 || i === 0) {
            accum = 0;
            const groundY = terrain.sampleHeight(x0, z0);
            const h = Math.max(1.5, deckY0 - groundY + 1.0);
            const pier = CreateCylinder(
              `br_pier_${chunkKey}_${i}`,
              { height: h, diameter: Math.min(2.2, halfW * 0.35), tessellation: 8 },
              this.scene
            );
            pier.position.set(x0, groundY + h * 0.5 - 1.0, z0);
            pier.material = this.concretePierMat;
            pier.bakeCurrentTransformIntoVertices();
            bridgeParts.push(pier);
          }
        }
      }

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

      for (let i = 0; i < r.p.length; i++) {
        if (i === 0 || i === r.p.length - 1 || r.p.length > 2) {
          touchNode(r.p[i], halfW, yLift, !isUnpaved);
        }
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

    // Smooth rounded junction discs at multi-road vertices (degree >= 3)
    for (const node of nodeMap.values()) {
      if (node.deg < 3) continue;
      this.appendJunctionDisc(
        node.x,
        node.z,
        node.maxHalfW * 1.05,
        node.maxLift - 0.008,
        terrain,
        node.isPaved ? pavedPos : unpavedPos,
        node.isPaved ? pavedIdx : unpavedIdx,
        node.isPaved ? pavedUv : unpavedUv
      );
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
    if (bridgeParts.length > 0) {
      const mergedBr =
        bridgeParts.length === 1
          ? bridgeParts[0]
          : Mesh.MergeMeshes(bridgeParts, true, true, undefined, false, false);
      if (mergedBr) {
        mergedBr.name = `bridge_struct_${chunkKey}`;
        mergedBr.material = this.concretePierMat;
        mergedBr.receiveShadows = true;
        mergedBr.isPickable = false;
        mergedBr.freezeWorldMatrix();
        meshes.push(mergedBr);
      }
    }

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
    this.concretePierMat.dispose();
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

  private appendJunctionDisc(
    cx: number,
    cz: number,
    radius: number,
    yLift: number,
    terrain: TerrainManager,
    positions: number[],
    indices: number[],
    uvs: number[]
  ): void {
    const segs = 12;
    const base = positions.length / 3;
    const cy = terrain.sampleHeight(cx, cz) + yLift;
    positions.push(cx, cy, cz);
    uvs.push(0.15, 0.5);
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const px = cx + Math.cos(a) * radius;
      const pz = cz + Math.sin(a) * radius;
      positions.push(px, Math.max(cy, terrain.sampleHeight(px, pz) + yLift * 0.9), pz);
      uvs.push(0.15, 0.5);
    }
    for (let i = 1; i <= segs; i++) {
      indices.push(base, base + i, base + i + 1);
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
