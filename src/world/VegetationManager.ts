import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import type { Scene } from '@babylonjs/core/scene';
import { pointInPolygonWithHoles } from './BuildingManager';
import type { ProceduralTextures } from './ProceduralTextures';
import type { TerrainManager } from './TerrainManager';
import type { BuildingCollider, LanduseFeature, TreeEntry } from './types';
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

interface GeomBuf {
  pos: number[];
  norm: number[];
  uv: number[];
  idx: number[];
}

const mkBuf = (): GeomBuf => ({ pos: [], norm: [], uv: [], idx: [] });

/** Push a tapered branch cylinder segment aligned strictly from p0 -> p1 */
function pushBranchSegment(
  buf: GeomBuf,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
  r0: number, r1: number,
  segs: number,
  vScale = 0.6
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dz = z1 - z0;
  const len = Math.hypot(dx, dy, dz) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const uz = dz / len;

  // Orthonormal frame (side, fwd) perpendicular to branch axis u
  const refX = Math.abs(uy) < 0.9 ? 0 : 1;
  const refY = Math.abs(uy) < 0.9 ? 1 : 0;
  const refZ = 0;
  let sx = uy * refZ - uz * refY;
  let sy = uz * refX - ux * refZ;
  let sz = ux * refY - uy * refX;
  const sLen = Math.hypot(sx, sy, sz) || 1;
  sx /= sLen; sy /= sLen; sz /= sLen;
  const fx = sy * uz - sz * uy;
  const fy = sz * ux - sx * uz;
  const fz = sx * uy - sy * ux;

  const base = buf.pos.length / 3;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const nx = sx * ca + fx * sa;
    const ny = sy * ca + fy * sa;
    const nz = sz * ca + fz * sa;
    buf.pos.push(x0 + nx * r0, y0 + ny * r0, z0 + nz * r0);
    buf.norm.push(nx, ny, nz);
    buf.uv.push(i / segs, 0);
    buf.pos.push(x1 + nx * r1, y1 + ny * r1, z1 + nz * r1);
    buf.norm.push(nx, ny, nz);
    buf.uv.push(i / segs, len * vScale);
  }
  for (let i = 0; i < segs; i++) {
    const v = base + i * 2;
    buf.idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
  }
}

/** Push a tilted crossed alpha-masked card quad (leaves, ferns, vines, palm fronds) */
function pushQuadCard(
  buf: GeomBuf,
  cx: number, cy: number, cz: number,
  rxX: number, rxY: number, rxZ: number, // half-right vector
  ryX: number, ryY: number, ryZ: number, // half-up/forward vector
  nX: number, nY: number, nZ: number
): void {
  const base = buf.pos.length / 3;
  buf.pos.push(
    cx - rxX - ryX, cy - rxY - ryY, cz - rxZ - ryZ,
    cx + rxX - ryX, cy + rxY - ryY, cz + rxZ - ryZ,
    cx + rxX + ryX, cy + rxY + ryY, cz + rxZ + ryZ,
    cx - rxX + ryX, cy - rxY + ryY, cz - rxZ + ryZ
  );
  buf.norm.push(nX, nY, nZ, nX, nY, nZ, nX, nY, nZ, nX, nY, nZ);
  buf.uv.push(0, 1, 1, 1, 1, 0, 0, 0);
  buf.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

/**
 * Generates ultra-fast merged botanical geometry per chunk:
 *  - Fractal branching trees (recursive trunk -> primary limbs -> secondary twigs w/ furrowed bark & normal map)
 *  - Alpha-masked leaf cluster cutout cards on every branch tip (no more lollipop spheres!)
 *  - Alpha-masked feathered palm frond cards on tall curved coconut/betel-nut palms
 *  - Alpha-masked hanging vines draping from large tree branches
 *  - Alpha-masked ground fern rosettes & mossy cracked-rock boulders near ponds/groves
 *  - Guided strictly by real 10 m ESA WorldCover `Tree cover` (class 10)
 */
export class VegetationManager {
  private readonly scene: Scene;
  private readonly barkMat: PBRMaterial;
  private readonly leafMat: PBRMaterial;
  private readonly palmMat: PBRMaterial;
  private readonly fernMat: PBRMaterial;
  private readonly vineMat: PBRMaterial;
  private readonly mossRockMat: PBRMaterial;

  constructor(scene: Scene, textures: ProceduralTextures) {
    this.scene = scene;

    this.barkMat = new PBRMaterial('vegBarkMat', scene);
    this.barkMat.albedoTexture = textures.barkAlbedo;
    this.barkMat.bumpTexture = textures.barkNormal;
    this.barkMat.bumpTexture.level = 0.9;
    this.barkMat.roughness = 0.95;
    this.barkMat.metallic = 0.0;

    // Alpha-masked leaf cluster cutout cards (ALPHATEST = 1, crisp shadows & zero sorting glitches!)
    this.leafMat = new PBRMaterial('vegLeafCardMat', scene);
    this.leafMat.albedoTexture = textures.leafCard;
    this.leafMat.useAlphaFromAlbedoTexture = true;
    this.leafMat.alphaCutOff = 0.38;
    this.leafMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    this.leafMat.roughness = 0.78;
    this.leafMat.metallic = 0.0;
    this.leafMat.backFaceCulling = false;
    this.leafMat.twoSidedLighting = true;

    this.palmMat = new PBRMaterial('vegPalmCardMat', scene);
    this.palmMat.albedoTexture = textures.palmCard;
    this.palmMat.useAlphaFromAlbedoTexture = true;
    this.palmMat.alphaCutOff = 0.35;
    this.palmMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    this.palmMat.roughness = 0.72;
    this.palmMat.metallic = 0.0;
    this.palmMat.backFaceCulling = false;
    this.palmMat.twoSidedLighting = true;

    this.fernMat = new PBRMaterial('vegFernCardMat', scene);
    this.fernMat.albedoTexture = textures.fernCard;
    this.fernMat.useAlphaFromAlbedoTexture = true;
    this.fernMat.alphaCutOff = 0.35;
    this.fernMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    this.fernMat.roughness = 0.76;
    this.fernMat.metallic = 0.0;
    this.fernMat.backFaceCulling = false;
    this.fernMat.twoSidedLighting = true;

    this.vineMat = new PBRMaterial('vegVineCardMat', scene);
    this.vineMat.albedoTexture = textures.vineCard;
    this.vineMat.useAlphaFromAlbedoTexture = true;
    this.vineMat.alphaCutOff = 0.35;
    this.vineMat.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    this.vineMat.roughness = 0.8;
    this.vineMat.metallic = 0.0;
    this.vineMat.backFaceCulling = false;
    this.vineMat.twoSidedLighting = true;

    this.mossRockMat = new PBRMaterial('vegMossRockMat', scene);
    this.mossRockMat.albedoTexture = textures.mossAlbedo;
    this.mossRockMat.bumpTexture = textures.rockNormal;
    this.mossRockMat.bumpTexture.level = 0.95;
    this.mossRockMat.roughness = 0.92;
    this.mossRockMat.metallic = 0.02;
  }

  buildChunkVegetation(
    chunkKey: string,
    osmTrees: TreeEntry[],
    landuse: LanduseFeature[],
    terrain: TerrainManager,
    colliders: BuildingCollider[],
    isNearRoad: (x: number, z: number, pad?: number) => boolean,
    isInWater: (x: number, z: number, pad?: number) => boolean,
    density: number,
    worldCover: WorldCoverSampler | null = null,
    lod: 0 | 1 = 0,
    maxTrees = 360
  ): Mesh[] {
    interface TreePlace {
      x: number;
      z: number;
      scale: number;
      rot: number;
      kind: 'fractal' | 'palm';
      heightM: number;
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

    const pickKind = (hM: number): TreePlace['kind'] => {
      if (hM >= 11.5) return rand() < 0.34 ? 'palm' : 'fractal';
      return rand() < 0.16 ? 'palm' : 'fractal';
    };

    // 1. Verified OSM trees + individual Meta/WRI 1 m satellite canopy peak trees ([x, z, heightM])
    const cap = Math.max(24, Math.min(maxTrees, Math.round(maxTrees * Math.max(0.25, Math.min(1.0, density)))));
    const hasDenseCanopyData = osmTrees.length >= 25;
    const sortedTrees = hasDenseCanopyData && osmTrees.length > cap
      ? [...osmTrees].sort((a, b) => (b[2] ?? 8) - (a[2] ?? 8))
      : osmTrees;

    for (const entry of sortedTrees) {
      if (positions.length >= cap) break;
      const x = entry[0];
      const z = entry[1];
      const rawH = entry.length >= 3 && typeof entry[2] === 'number' ? entry[2] : 8.5 + rand() * 3.0;
      const hM = Math.max(3.2, Math.min(28.0, rawH));
      if (isNearRoad(x, z, 2.2) || isInWater(x, z, 1.8) || insideAnyBuilding(x, z)) continue;
      // Scale relative to default ~8.5 m broadleaf / palm crown height
      const scale = Math.max(0.55, Math.min(2.1, hM / 8.5));
      positions.push({ x, z, scale, rot: rand() * Math.PI * 2, kind: pickKind(hM), heightM: hM });
    }

    // 2. Fallback scatter ONLY when a chunk lacks dense Meta/WRI 1 m canopy peaks
    if (!hasDenseCanopyData) {
      const maxPolyScatter = Math.round(64 * Math.max(0.2, Math.min(1.0, density)));
      let added = 0;
      for (const lu of landuse) {
        if (!['wood', 'forest', 'orchard', 'park', 'garden'].includes(lu.k)) continue;
        const target = lu.k === 'wood' || lu.k === 'forest' ? 18 : 10;
        for (const poly of lu.polys) {
          if (poly.outer.length < 3 || added >= maxPolyScatter) continue;
          let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
          for (const [x, z] of poly.outer) {
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
          }
          let placed = 0;
          for (let t = 0; t < Math.min(64, target * 4) && placed < target && added < maxPolyScatter; t++) {
            const x = minX + rand() * (maxX - minX);
            const z = minZ + rand() * (maxZ - minZ);
            if (!pointInPolygonWithHoles(x, z, poly.outer, poly.holes)) continue;
            if (worldCover) {
              const wc = worldCover.sampleClass(x, z);
              if (wc === 40 || wc === 80 || wc === 90) continue;
            }
            if (isNearRoad(x, z, 3.2) || isInWater(x, z, 2.8) || insideAnyBuilding(x, z)) continue;
            const sc = 0.85 + rand() * 0.7;
            positions.push({ x, z, scale: sc, rot: rand() * Math.PI * 2, kind: pickKind(sc * 8.5), heightM: sc * 8.5 });
            placed++; added++;
          }
        }
      }

      const [cxStr, czStr] = chunkKey.split('_');
      const cx = Number(cxStr);
      const cz = Number(czStr);
      if (Number.isFinite(cx) && Number.isFinite(cz)) {
        const x0 = cx * 512;
        const z0 = cz * 512;
        const dens = Math.max(0.25, Math.min(1.0, density));
        const urbanThrottle = colliders.length > 650 ? 0.5 : colliders.length > 350 ? 0.75 : 1.0;
        const target = Math.round((worldCover ? 115 : 52) * dens * urbanThrottle);
        let placed = 0;
        for (let t = 0; t < target * 7 && placed < target; t++) {
          const x = x0 + 8 + rand() * 496;
          const z = z0 + 8 + rand() * 496;
          if (worldCover) {
            const cls = worldCover.sampleClass(x, z);
            if (cls !== 10 && !(cls === 20 && rand() < 0.28)) continue;
          } else if (colliders.length >= 480) {
            break;
          }
          if (isNearRoad(x, z, 3.8) || isInWater(x, z, 3.2) || insideAnyBuilding(x, z)) continue;
          const frac = worldCover ? worldCover.sampleTreeCoverFraction(x, z) : 0.6;
          const sc = 0.78 + frac * 0.45 + rand() * 0.5;
          positions.push({ x, z, scale: sc, rot: rand() * Math.PI * 2, kind: pickKind(sc * 8.5), heightM: sc * 8.5 });
          placed++;
        }
      }
    }

    const barkBuf = mkBuf();
    const leafBuf = mkBuf();
    const palmBuf = mkBuf();
    const fernBuf = mkBuf();
    const vineBuf = mkBuf();
    const rockBuf = mkBuf();

    // Recursive fractal branch builder (branches split into smaller secondary branches + cutout leaf cards!)
    const growBranch = (
      x0: number, y0: number, z0: number,
      dx: number, dy: number, dz: number,
      len: number, radius: number, depth: number
    ) => {
      const x1 = x0 + dx * len;
      const y1 = y0 + dy * len;
      const z1 = z0 + dz * len;
      pushBranchSegment(barkBuf, x0, y0, z0, x1, y1, z1, radius, radius * 0.62, depth === 0 ? 6 : 4);

      if (depth >= 2) {
        // Branch tip: cluster of 3 crossed tilted alpha-masked leaf cards!
        const cardR = 1.65 + rand() * 0.95;
        for (let c = 0; c < 3; c++) {
          const yaw = rand() * Math.PI * 2;
          const ca = Math.cos(yaw);
          const sa = Math.sin(yaw);
          const tilt = (c === 2 ? 0.9 : 0.35) + (rand() - 0.5) * 0.3;
          const ct = Math.cos(tilt);
          const st = Math.sin(tilt);
          pushQuadCard(
            leafBuf,
            x1 + (rand() - 0.5) * 0.7, y1 + (rand() - 0.3) * 0.6, z1 + (rand() - 0.5) * 0.7,
            ca * cardR, 0, sa * cardR,
            -sa * st * cardR, ct * cardR, ca * st * cardR,
            -sa * ct, -st, ca * ct
          );
        }
        return;
      }

      // Split into 2-3 smaller child branches with golden-angle spiral distribution
      const kids = depth === 0 ? 3 + (rand() > 0.45 ? 1 : 0) : 2 + (rand() > 0.5 ? 1 : 0);
      const baseYaw = rand() * Math.PI * 2;
      for (let k = 0; k < kids; k++) {
        const yaw = baseYaw + (k / kids) * Math.PI * 2 + (rand() - 0.5) * 0.45;
        const spread = depth === 0 ? 0.58 + rand() * 0.28 : 0.68 + rand() * 0.32;
        const nx = dx * 0.42 + Math.cos(yaw) * spread;
        const ny = Math.max(0.32, dy * 0.65 + (depth === 0 ? 0.32 : 0.14) + (rand() - 0.5) * 0.2);
        const nz = dz * 0.42 + Math.sin(yaw) * spread;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        growBranch(x1, y1, z1, nx / nLen, ny / nLen, nz / nLen, len * (0.66 + rand() * 0.12), radius * 0.62, depth + 1);
      }

      // Drape hanging alpha-masked vines beneath a subset of mature primary limbs
      if (depth === 1 && rand() < 0.32) {
        const vw = 0.85 + rand() * 0.55;
        const vh = 1.65 + rand() * 1.1;
        const vx = (x0 + x1) * 0.5;
        const vy = (y0 + y1) * 0.5 - vh * 0.85;
        const vz = (z0 + z1) * 0.5;
        const ya = rand() * Math.PI;
        pushQuadCard(vineBuf, vx, vy, vz, Math.cos(ya) * vw, 0, Math.sin(ya) * vw, 0, vh, 0, -Math.sin(ya), 0, Math.cos(ya));
      }
    };

    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      const groundY = terrain.sampleHeight(p.x, p.z);

      // LOD1 (far rings): ~10x lighter single trunk + crossed alpha-cutout canopy impostor scaled to measured height!
      if (lod === 1) {
        const th = p.heightM * 0.56;
        const cr = Math.max(2.0, p.scale * 3.1);
        pushBranchSegment(barkBuf, p.x, groundY - 0.2, p.z, p.x, groundY + th, p.z, 0.28 * p.scale, 0.16 * p.scale, 4, 0.8);
        const cy = groundY + p.heightM * 0.7;
        const targetBuf = p.kind === 'palm' ? palmBuf : leafBuf;
        for (let k = 0; k < 2; k++) {
          const yaw = p.rot + k * Math.PI * 0.5;
          const ca = Math.cos(yaw);
          const sa = Math.sin(yaw);
          pushQuadCard(targetBuf, p.x, cy, p.z, ca * cr, 0, sa * cr, 0, cr * 0.92, 0, -sa, 0.35, ca);
        }
        continue;
      }

      if (p.kind === 'palm') {
        // Slightly curved slender ringed palm trunk (3 segments) + 7 feathered alpha-masked frond cards
        const h = 8.4 * p.scale;
        const leanX = Math.cos(p.rot) * 0.75 * p.scale;
        const leanZ = Math.sin(p.rot) * 0.75 * p.scale;
        pushBranchSegment(barkBuf, p.x, groundY - 0.2, p.z, p.x + leanX * 0.25, groundY + h * 0.36, p.z + leanZ * 0.25, 0.25 * p.scale, 0.19 * p.scale, 6, 1.4);
        pushBranchSegment(barkBuf, p.x + leanX * 0.25, groundY + h * 0.36, p.z + leanZ * 0.25, p.x + leanX * 0.65, groundY + h * 0.7, p.z + leanZ * 0.65, 0.19 * p.scale, 0.14 * p.scale, 5, 1.4);
        const topX = p.x + leanX;
        const topY = groundY + h;
        const topZ = p.z + leanZ;
        pushBranchSegment(barkBuf, p.x + leanX * 0.65, groundY + h * 0.7, p.z + leanZ * 0.65, topX, topY, topZ, 0.14 * p.scale, 0.11 * p.scale, 5, 1.4);

        const frondCount = 7;
        for (let f = 0; f < frondCount; f++) {
          const fa = p.rot + (f / frondCount) * Math.PI * 2 + (rand() - 0.5) * 0.2;
          const fx = Math.sin(fa);
          const fz = Math.cos(fa);
          const flen = 1.9 * p.scale;
          const fw = 1.1 * p.scale;
          const droop = f % 2 === 0 ? -0.35 : 0.22;
          pushQuadCard(
            palmBuf,
            topX + fx * flen * 0.85, topY + droop * p.scale, topZ + fz * flen * 0.85,
            fz * fw, 0, -fx * fw,
            fx * flen, droop * 0.85 * p.scale, fz * flen,
            0, 1, 0
          );
        }
      } else {
        // Recursive fractal broadleaf tree (rain tree / mango / jackfruit)
        const trunkH = (2.6 + rand() * 1.1) * p.scale;
        const leanX = (rand() - 0.5) * 0.16;
        const leanZ = (rand() - 0.5) * 0.16;
        growBranch(p.x, groundY - 0.25, p.z, leanX, 1.0, leanZ, trunkH, 0.34 * p.scale, 0);
      }

      // Ground fern rosettes & occasional mossy boulders tucked near tree bases
      if (i % 3 === 0) {
        const fx = p.x + (rand() - 0.5) * 3.2;
        const fz = p.z + (rand() - 0.5) * 3.2;
        if (!isNearRoad(fx, fz, 1.8) && !isInWater(fx, fz, 0.5)) {
          const fgy = terrain.sampleHeight(fx, fz);
          for (let fr = 0; fr < 3; fr++) {
            const a = (fr / 3) * Math.PI * 2 + rand() * 0.4;
            const s = 0.7 + rand() * 0.45;
            pushQuadCard(
              fernBuf,
              fx + Math.sin(a) * s * 0.5, fgy + s * 0.42, fz + Math.cos(a) * s * 0.5,
              Math.cos(a) * s * 0.58, 0, -Math.sin(a) * s * 0.58,
              Math.sin(a) * s * 0.65, s * 0.55, Math.cos(a) * s * 0.65,
              0, 1, 0
            );
          }
        }
      }
      if (i % 7 === 0) {
        const rx = p.x + (rand() - 0.5) * 4.5;
        const rz = p.z + (rand() - 0.5) * 4.5;
        if (!isNearRoad(rx, rz, 2.2) && !isInWater(rx, rz, 0.5)) {
          const rgy = terrain.sampleHeight(rx, rz);
          const rr = 0.45 + rand() * 0.55;
          pushBranchSegment(rockBuf, rx, rgy - 0.12, rz, rx + (rand() - 0.5) * 0.25, rgy + rr * 0.75, rz + (rand() - 0.5) * 0.25, rr * 1.15, rr * 0.72, 6, 1.0);
        }
      }
    }

    const out: Mesh[] = [];
    const emit = (buf: GeomBuf, name: string, mat: PBRMaterial, castShadow = true) => {
      if (buf.idx.length === 0) return;
      const m = new Mesh(name, this.scene);
      const vd = new VertexData();
      vd.positions = new Float32Array(buf.pos);
      vd.normals = new Float32Array(buf.norm);
      vd.uvs = new Float32Array(buf.uv);
      vd.indices = buf.idx.length > 65535 ? new Uint32Array(buf.idx) : buf.idx;
      vd.applyToMesh(m, false);
      m.material = mat;
      m.receiveShadows = true;
      m.isPickable = false;
      m.freezeWorldMatrix();
      m.metadata = { castShadow };
      out.push(m);
    };

    emit(barkBuf, `veg_bark_${chunkKey}`, this.barkMat, lod === 0);
    emit(leafBuf, `veg_leaves_${chunkKey}`, this.leafMat, lod === 0);
    emit(palmBuf, `veg_palms_${chunkKey}`, this.palmMat, lod === 0);
    emit(fernBuf, `veg_ferns_${chunkKey}`, this.fernMat, false);
    emit(vineBuf, `veg_vines_${chunkKey}`, this.vineMat, false);
    emit(rockBuf, `veg_moss_rocks_${chunkKey}`, this.mossRockMat, lod === 0);
    return out;
  }

  dispose(): void {
    this.barkMat.dispose();
    this.leafMat.dispose();
    this.palmMat.dispose();
    this.fernMat.dispose();
    this.vineMat.dispose();
    this.mossRockMat.dispose();
  }
}
