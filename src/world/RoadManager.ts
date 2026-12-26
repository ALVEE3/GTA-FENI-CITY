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

interface GeomBuf {
  pos: number[];
  idx: number[];
  uv: number[];
}

const mkBuf = (): GeomBuf => ({ pos: [], idx: [], uv: [] });

/**
 * Generates clean, terrain-conforming 3D road geometry with:
 * - Fine 5.5 m subdivision so terrain never pokes through road decks on slopes
 * - Sloped earthen/gravel shoulders descending smoothly into terrain (no tall vertical slabs)
 * - Solid borderless asphalt junction discs (no stray sideways centerlines)
 * - Continuous sloped concrete box-girder bridge decks + sloped parapet walls (zero stair steps)
 * - Centered cylindrical bridge piers with concrete footing plinths & properly sized cap beams
 */
export class RoadManager {
  private readonly scene: Scene;
  private readonly highwayMat: PBRMaterial;
  private readonly localRoadMat: PBRMaterial;
  private readonly junctionMat: PBRMaterial;
  private readonly shoulderMat: PBRMaterial;
  private readonly unpavedMat: PBRMaterial;
  private readonly railMat: PBRMaterial;
  private readonly concreteMat: PBRMaterial;
  private readonly lampPoleMat: PBRMaterial;
  private readonly lampGlowMat: PBRMaterial;
  private readonly steelTrussMat: PBRMaterial;

  constructor(scene: Scene) {
    this.scene = scene;

    this.highwayMat = new PBRMaterial('roadHighwayMat', scene);
    this.highwayMat.albedoTexture = this.createAsphaltTexture('hwyAsphaltTex', true);
    this.highwayMat.roughness = 0.86;
    this.highwayMat.metallic = 0.04;
    this.highwayMat.backFaceCulling = false;
    this.highwayMat.zOffset = -6;

    this.localRoadMat = new PBRMaterial('roadLocalMat', scene);
    this.localRoadMat.albedoTexture = this.createAsphaltTexture('locAsphaltTex', false);
    this.localRoadMat.roughness = 0.89;
    this.localRoadMat.metallic = 0.03;
    this.localRoadMat.backFaceCulling = false;
    this.localRoadMat.zOffset = -4;

    // Solid dark asphalt sharing exact localRoadMat albedo/roughness, tucked beneath road ribbons
    this.junctionMat = new PBRMaterial('roadJunctionMat', scene);
    this.junctionMat.albedoTexture = this.localRoadMat.albedoTexture;
    this.junctionMat.roughness = 0.89;
    this.junctionMat.metallic = 0.03;
    this.junctionMat.backFaceCulling = false;
    this.junctionMat.zOffset = -3.5;

    this.shoulderMat = new PBRMaterial('roadShoulderMat', scene);
    this.shoulderMat.albedoColor = new Color3(0.49, 0.45, 0.39);
    this.shoulderMat.roughness = 0.96;
    this.shoulderMat.metallic = 0.0;
    this.shoulderMat.backFaceCulling = false;
    this.shoulderMat.zOffset = -1;

    this.unpavedMat = new PBRMaterial('roadUnpavedMat', scene);
    this.unpavedMat.albedoColor = new Color3(0.46, 0.39, 0.31);
    this.unpavedMat.roughness = 0.98;
    this.unpavedMat.metallic = 0.0;
    this.unpavedMat.backFaceCulling = false;
    this.unpavedMat.zOffset = -2;

    this.railMat = new PBRMaterial('railBallastMat', scene);
    this.railMat.albedoTexture = this.createRailTexture();
    this.railMat.roughness = 0.88;
    this.railMat.metallic = 0.28;
    this.railMat.backFaceCulling = false;
    this.railMat.zOffset = -7;

    this.concreteMat = new PBRMaterial('bridgeConcreteMat', scene);
    this.concreteMat.albedoColor = new Color3(0.76, 0.75, 0.72);
    this.concreteMat.roughness = 0.84;
    this.concreteMat.metallic = 0.0;
    this.concreteMat.backFaceCulling = false;
    this.concreteMat.twoSidedLighting = true;

    this.lampPoleMat = new PBRMaterial('flyoverLampPoleMat', scene);
    this.lampPoleMat.albedoColor = new Color3(0.45, 0.48, 0.52);
    this.lampPoleMat.roughness = 0.5;
    this.lampPoleMat.metallic = 0.75;

    this.lampGlowMat = new PBRMaterial('flyoverLampGlowMat', scene);
    this.lampGlowMat.albedoColor = new Color3(1.0, 0.96, 0.8);
    this.lampGlowMat.emissiveColor = new Color3(0.95, 0.88, 0.6);
    this.lampGlowMat.roughness = 0.25;

    this.steelTrussMat = new PBRMaterial('footbridgeSteelMat', scene);
    this.steelTrussMat.albedoColor = new Color3(0.18, 0.44, 0.68);
    this.steelTrussMat.roughness = 0.52;
    this.steelTrussMat.metallic = 0.6;
    this.steelTrussMat.backFaceCulling = false;
  }

  buildChunkRoads(
    chunkKey: string,
    roads: RoadSegment[],
    rails: RailSegment[],
    terrain: TerrainManager
  ): {
    meshes: Mesh[];
    shadowMeshes: Mesh[];
    isNearRoad: (x: number, z: number, pad?: number, majorOnly?: boolean) => boolean;
    getSurfaceHeight: (x: number, z: number) => number | null;
  } {
    const meshes: Mesh[] = [];
    const shadowMeshes: Mesh[] = [];

    const hwyBuf = mkBuf();
    const localBuf = mkBuf();
    const juncBuf = mkBuf();
    const shoulderBuf = mkBuf();
    const unpavedBuf = mkBuf();
    const railBuf = mkBuf();
    const concreteBuf = mkBuf();
    const lampPoleBuf = mkBuf();
    const lampGlowBuf = mkBuf();
    const footTrussBuf = mkBuf();

    const roadSegsForQuery: Array<{
      a: Vec2;
      b: Vec2;
      halfW: number;
      yA: number;
      yB: number;
      isMajor: boolean;
      isPaved: boolean;
    }> = [];
    const nodeMap = new Map<
      string,
      {
        x: number;
        z: number;
        roads: Set<number>;
        isEndpoint: boolean;
        maxHalfW: number;
        maxLift: number;
        isPaved: boolean;
        isBridge: boolean;
      }
    >();

    const [cxStr, czStr] = chunkKey.split('_');
    const chunkMinX = Number(cxStr) * 512;
    const chunkMaxX = chunkMinX + 512;
    const chunkMinZ = Number(czStr) * 512;
    const chunkMaxZ = chunkMinZ + 512;
    const isNearChunkBorder = (pt: Vec2): boolean =>
      !Number.isFinite(chunkMinX) ||
      pt[0] - chunkMinX <= 3.8 ||
      chunkMaxX - pt[0] <= 3.8 ||
      pt[1] - chunkMinZ <= 3.8 ||
      chunkMaxZ - pt[1] <= 3.8;

    // Collect endpoints of all elevated vehicle bridges to detect free ramp ends cleanly
    const bridgeEndpoints: Array<{ idx: number; pt: Vec2 }> = [];
    roads.forEach((r, idx) => {
      if (r.br && r.w >= 4.0 && r.p.length >= 2) {
        bridgeEndpoints.push({ idx, pt: r.p[0] });
        bridgeEndpoints.push({ idx, pt: r.p[r.p.length - 1] });
      }
    });
    const isBridgeEndConnected = (selfIdx: number, pt: Vec2): boolean => {
      if (isNearChunkBorder(pt)) return true;
      for (const ep of bridgeEndpoints) {
        if (ep.idx === selfIdx) continue;
        if ((ep.pt[0] - pt[0]) ** 2 + (ep.pt[1] - pt[1]) ** 2 <= 9.0) return true;
      }
      return false;
    };

    const touchNode = (
      roadId: number,
      pt: Vec2,
      halfW: number,
      lift: number,
      isPaved: boolean,
      isBridge: boolean,
      isEndpoint: boolean
    ) => {
      const k = `${Math.round(pt[0] * 2)}_${Math.round(pt[1] * 2)}`;
      const cur = nodeMap.get(k);
      if (!cur) {
        nodeMap.set(k, {
          x: pt[0],
          z: pt[1],
          roads: new Set([roadId]),
          isEndpoint,
          maxHalfW: halfW,
          maxLift: lift,
          isPaved,
          isBridge,
        });
      } else {
        cur.roads.add(roadId);
        cur.isEndpoint = cur.isEndpoint || isEndpoint;
        cur.maxHalfW = Math.max(cur.maxHalfW, halfW);
        cur.maxLift = Math.max(cur.maxLift, lift);
        cur.isPaved = cur.isPaved || isPaved;
        cur.isBridge = cur.isBridge || isBridge;
      }
    };

    for (let rIdx = 0; rIdx < roads.length; rIdx++) {
      const r = roads[rIdx];
      if (r.p.length < 2) continue;
      // Skip legacy shifted LGED national highway duplicates (e.g. running across Muhuri River water 170 m south of N1)
      if (r.source === 'lged' && r.c === 'national_highway') continue;
      const isMajor =
        r.c === 'national_highway' ||
        r.c === 'national_highway_link' ||
        r.c === 'regional_highway' ||
        r.c === 'zila_road';
      const isUnpaved =
        r.sf === 'unpaved' || r.sf === 'dirt' || r.sf === 'earth' || r.sf === 'ground' || r.c === 'village_track' || r.c === 'path';
      const isMohipalFlyover = r.id === 'osm:way/1110572038' || r.id === 'osm:way/1110572039';
      const isPedBridge = Boolean(r.br) && (r.c === 'path' || r.c === 'pedestrian_way');
      // Only treat named highway overbridges (e.g. Lalpol Foot Over-bridge) as tall +5.3 m steel trusses;
      // unnamed rural pedestrian canal bridges (like osm:way/1501829382 near Sharshadi) stay low (+0.95 m).
      const isFootBridge = isPedBridge && Boolean(r.n && /over.?bridge/i.test(r.n));
      // Compute raw polyline length so short local canal culverts sit realistically low (+0.75 m)
      // instead of rising 5 m into the air with giant skybridge piers!
      let rawLen = 0;
      for (let i = 1; i < r.p.length; i++) {
        rawLen += Math.hypot(r.p[i][0] - r.p[i - 1][0], r.p[i][1] - r.p[i - 1][1]);
      }
      const touchesBorder = isNearChunkBorder(r.p[0]) || isNearChunkBorder(r.p[r.p.length - 1]);
      const isTallBridge =
        Boolean(r.br) &&
        !isPedBridge &&
        (isMohipalFlyover || isMajor || rawLen >= 34 || touchesBorder);
      // Unpaved tracks sit below paved asphalt so dirt paths never visually slice across highways
      const baseLift = isUnpaved ? 0.08 : isMajor ? 0.16 : 0.12;
      const bridgeLift = !r.br
        ? 0
        : isMohipalFlyover
        ? 6.4
        : isFootBridge
        ? 5.3
        : isPedBridge
        ? 0.95
        : isTallBridge
        ? Math.min(5.2, 2.8 + Math.max(0, r.ly) * 1.4)
        : 0.72;
      const fullLift = baseLift + bridgeLift;
      const halfW = isMohipalFlyover ? 5.9 : Math.max(1.25, r.w * 0.5);

      const sampled = this.subdivideLine(r.p, 5.5);
      const cumDist: number[] = [0];
      for (let i = 1; i < sampled.length; i++) {
        cumDist.push(cumDist[i - 1] + Math.hypot(sampled[i][0] - sampled[i - 1][0], sampled[i][1] - sampled[i - 1][1]));
      }
      const totalLen = cumDist[cumDist.length - 1] || 1;

      const isVehBridge = Boolean(r.br) && bridgeLift >= 2.0 && r.w >= 4.0;
      const freeStart = (isVehBridge || isFootBridge) && !isBridgeEndConnected(rIdx, r.p[0]);
      const freeEnd = (isVehBridge || isFootBridge) && !isBridgeEndConnected(rIdx, r.p[r.p.length - 1]);
      const rampLen = isFootBridge
        ? Math.min(12, totalLen * 0.25)
        : freeStart && freeEnd
        ? Math.min(72, totalLen * 0.45)
        : Math.min(75, totalLen);

      const smoothstep = (t: number) => {
        const c = Math.max(0, Math.min(1, t));
        return c * c * (3 - 2 * c);
      };
      const liftAtDist = (d: number): number => {
        if (!isVehBridge && !isFootBridge) return fullLift;
        let factor = 1.0;
        if (freeStart) factor = Math.min(factor, smoothstep(d / Math.max(1, rampLen)));
        if (freeEnd) factor = Math.min(factor, smoothstep((totalLen - d) / Math.max(1, rampLen)));
        return baseLift + bridgeLift * factor;
      };

      const lifts = cumDist.map(liftAtDist);
      // Compute ABSOLUTE world Y along bridges by spanning level between bank endpoints
      // (prevents decks from sagging/diving into deep DEM riverbeds like Muhuri Setu!)
      const startGroundY = terrain.sampleHeight(r.p[0][0], r.p[0][1]);
      const endGroundY = terrain.sampleHeight(r.p[r.p.length - 1][0], r.p[r.p.length - 1][1]);
      const spanDeckY = Math.max(startGroundY, endGroundY);
      const absYs: number[] = sampled.map((pt, idx) => {
        if (!isVehBridge && !isFootBridge) {
          return terrain.sampleHeight(pt[0], pt[1]) + lifts[idx];
        }
        const t = cumDist[idx] / totalLen;
        const groundHere = terrain.sampleHeight(pt[0], pt[1]);
        const bankLine = startGroundY + (endGroundY - startGroundY) * t;
        // Rise smoothly from exact endpoint bank ground to elevated span above water/valley
        const endBlend = smoothstep(Math.min(t, 1 - t) * 4.0);
        const baseline = bankLine * (1 - endBlend) + Math.max(bankLine, spanDeckY) * endBlend;
        return Math.max(groundHere + baseLift, baseline + lifts[idx]);
      });

      const targetBuf = isUnpaved ? unpavedBuf : isMajor ? hwyBuf : localBuf;
      this.appendRoadRibbon(sampled, halfW, lifts, terrain, targetBuf, Boolean(r.br), isVehBridge || isFootBridge ? absYs : undefined);

      if (isFootBridge) {
        this.appendFootbridgeTruss(sampled, halfW, lifts, terrain, footTrussBuf, absYs);
      } else if (r.br && bridgeLift >= 2.0) {
        // Continuous sloped concrete box-girder soffit + sloped parapet walls + centered piers w/ footings
        this.appendContinuousBridgeStructure(sampled, halfW, lifts, baseLift, terrain, concreteBuf, isMohipalFlyover, absYs);
        if (isMohipalFlyover) {
          this.appendFlyoverLamps(sampled, halfW, lifts, terrain, lampPoleBuf, lampGlowBuf, absYs);
        }
      } else if (r.br && bridgeLift > 0.3) {
        // Realistic low concrete slab culvert with short parapet curbs (zero giant piers!)
        this.appendLowCulvertCurbs(sampled, halfW, lifts, terrain, concreteBuf);
      } else if (!isUnpaved && r.w >= 4.0) {
        // Sloped earthen apron hugging the grass smoothly instead of a steep vertical slab
        this.appendSlopedShoulderApron(sampled, halfW, baseLift - 0.03, terrain, shoulderBuf);
      }

      for (let i = 0; i < r.p.length; i++) {
        touchNode(rIdx, r.p[i], halfW, fullLift, !isUnpaved, Boolean(r.br), i === 0 || i === r.p.length - 1);
      }

      // Compute original polyline heights for accurate surface & ramp collision queries
      let origDist = 0;
      const sampleAbsYAt = (d: number): number => {
        if (!isVehBridge && !isFootBridge) return 0;
        const t = Math.max(0, Math.min(1, d / totalLen));
        const bankLine = startGroundY + (endGroundY - startGroundY) * t;
        const endBlend = smoothstep(Math.min(t, 1 - t) * 4.0);
        return (bankLine * (1 - endBlend) + Math.max(bankLine, spanDeckY) * endBlend) + liftAtDist(d);
      };
      for (let i = 0; i < r.p.length - 1; i++) {
        const segLen = Math.hypot(r.p[i + 1][0] - r.p[i][0], r.p[i + 1][1] - r.p[i][1]);
        const yA = isVehBridge || isFootBridge ? Math.max(terrain.sampleHeight(r.p[i][0], r.p[i][1]) + baseLift, sampleAbsYAt(origDist)) : terrain.sampleHeight(r.p[i][0], r.p[i][1]) + fullLift;
        const yB = isVehBridge || isFootBridge ? Math.max(terrain.sampleHeight(r.p[i + 1][0], r.p[i + 1][1]) + baseLift, sampleAbsYAt(origDist + segLen)) : terrain.sampleHeight(r.p[i + 1][0], r.p[i + 1][1]) + fullLift;
        roadSegsForQuery.push({
          a: r.p[i],
          b: r.p[i + 1],
          halfW,
          yA,
          yB,
          isMajor,
          isPaved: !isUnpaved,
        });
        origDist += segLen;
      }
    }

    // Solid dark asphalt rounded junction pads at multi-road intersections (tighter radius avoids protruding wedges)
    for (const node of nodeMap.values()) {
      if (node.isBridge) continue;
      if (node.roads.size >= 3) {
        this.appendJunctionDisc(
          node.x,
          node.z,
          node.maxHalfW * 0.94,
          node.maxLift - 0.015,
          terrain,
          node.isPaved ? juncBuf : unpavedBuf
        );
      } else if (node.roads.size === 1 && node.isEndpoint && node.isPaved && !isNearChunkBorder([node.x, node.z])) {
        this.appendJunctionDisc(node.x, node.z, node.maxHalfW * 0.96, node.maxLift - 0.015, terrain, juncBuf);
      }
    }

    for (const rl of rails) {
      if (rl.p.length < 2) continue;
      const sampled = this.subdivideLine(rl.p, 6.0);
      const railLift = rl.br ? 1.8 : 0.16;
      this.appendRoadRibbon(sampled, 2.2, sampled.map(() => railLift), terrain, railBuf, Boolean(rl.br));
    }

    if (shoulderBuf.idx.length > 0) meshes.push(this.finalizeMesh(`road_sh_${chunkKey}`, shoulderBuf, this.shoulderMat));
    if (unpavedBuf.idx.length > 0) meshes.push(this.finalizeMesh(`road_up_${chunkKey}`, unpavedBuf, this.unpavedMat));
    if (localBuf.idx.length > 0) meshes.push(this.finalizeMesh(`road_loc_${chunkKey}`, localBuf, this.localRoadMat));
    if (juncBuf.idx.length > 0) meshes.push(this.finalizeMesh(`road_jnc_${chunkKey}`, juncBuf, this.junctionMat));
    if (hwyBuf.idx.length > 0) meshes.push(this.finalizeMesh(`road_hwy_${chunkKey}`, hwyBuf, this.highwayMat));
    if (railBuf.idx.length > 0) meshes.push(this.finalizeMesh(`rail_${chunkKey}`, railBuf, this.railMat));
    if (concreteBuf.idx.length > 0) {
      const bm = this.finalizeMesh(`bridge_struct_${chunkKey}`, concreteBuf, this.concreteMat);
      meshes.push(bm);
      shadowMeshes.push(bm);
    }
    if (footTrussBuf.idx.length > 0) {
      const fm = this.finalizeMesh(`footbridge_${chunkKey}`, footTrussBuf, this.steelTrussMat);
      meshes.push(fm);
      shadowMeshes.push(fm);
    }
    if (lampPoleBuf.idx.length > 0) meshes.push(this.finalizeMesh(`flyover_poles_${chunkKey}`, lampPoleBuf, this.lampPoleMat));
    if (lampGlowBuf.idx.length > 0) meshes.push(this.finalizeMesh(`flyover_glow_${chunkKey}`, lampGlowBuf, this.lampGlowMat));

    const isNearRoad = (x: number, z: number, pad = 2.0, majorOnly = false): boolean => {
      for (const s of roadSegsForQuery) {
        if (majorOnly && !s.isMajor) continue;
        if (pad < 0 && !s.isPaved) continue;
        const thresh = s.halfW + pad;
        if (thresh <= 0) continue;
        if (distPointToSegSq(x, z, s.a[0], s.a[1], s.b[0], s.b[1]) <= thresh * thresh) return true;
      }
      return false;
    };

    const getSurfaceHeight = (x: number, z: number): number | null => {
      let best: number | null = null;
      for (const s of roadSegsForQuery) {
        const dx = s.b[0] - s.a[0];
        const dz = s.b[1] - s.a[1];
        const lenSq = dx * dx + dz * dz;
        const t = lenSq < 1e-6 ? 0 : Math.max(0, Math.min(1, ((x - s.a[0]) * dx + (z - s.a[1]) * dz) / lenSq));
        const cx = s.a[0] + t * dx;
        const cz = s.a[1] + t * dz;
        if ((x - cx) ** 2 + (z - cz) ** 2 <= (s.halfW + 0.4) ** 2) {
          const h = s.yA + (s.yB - s.yA) * t;
          if (best === null || h > best) best = h;
        }
      }
      return best;
    };

    return { meshes, shadowMeshes, isNearRoad, getSurfaceHeight };
  }

  dispose(): void {
    this.junctionMat.albedoTexture = null; // shared with localRoadMat
    this.junctionMat.dispose();
    this.highwayMat.dispose(true, true);
    this.localRoadMat.dispose(true, true);
    this.shoulderMat.dispose();
    this.unpavedMat.dispose();
    this.railMat.dispose(true, true);
    this.concreteMat.dispose();
    this.lampPoleMat.dispose();
    this.lampGlowMat.dispose();
    this.steelTrussMat.dispose();
  }

  private subdivideLine(pts: Vec2[], maxStepM: number): Vec2[] {
    const out: Vec2[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[i + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.05) continue;
      const steps = Math.max(1, Math.ceil(len / maxStepM));
      for (let s = 0; s < steps; s++) {
        const t = s / steps;
        out.push([x0 + (x1 - x0) * t, z0 + (z1 - z0) * t]);
      }
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  private getMiterNormals(pts: Vec2[]): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      let tx = next[0] - prev[0];
      let tz = next[1] - prev[1];
      const tLen = Math.hypot(tx, tz) || 1;
      tx /= tLen;
      tz /= tLen;
      out.push([-tz, tx]);
    }
    return out;
  }

  private appendRoadRibbon(
    pts: Vec2[],
    halfW: number,
    yLifts: number[],
    terrain: TerrainManager,
    buf: GeomBuf,
    isBridge: boolean,
    absYs?: number[]
  ): void {
    const norms = this.getMiterNormals(pts);
    const base = buf.pos.length / 3;
    let accum = 0;

    for (let i = 0; i < pts.length; i++) {
      const [cx, cz] = pts[i];
      if (i > 0) accum += Math.hypot(cx - pts[i - 1][0], cz - pts[i - 1][1]);
      const [nx, nz] = norms[i];
      const lx = cx - nx * halfW;
      const lz = cz - nz * halfW;
      const rx = cx + nx * halfW;
      const rz = cz + nz * halfW;

      const yLift = yLifts[i];
      const cy = absYs ? absYs[i] : terrain.sampleHeight(cx, cz) + yLift;
      const ly = isBridge ? cy : Math.max(cy - 0.04, terrain.sampleHeight(lx, lz) + yLift);
      const ry = isBridge ? cy : Math.max(cy - 0.04, terrain.sampleHeight(rx, rz) + yLift);

      buf.pos.push(lx, ly, lz, rx, ry, rz);
      buf.uv.push(0, accum / 10, 1, accum / 10);

      if (i < pts.length - 1) {
        const v0 = base + i * 2;
        buf.idx.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2);
      }
    }
  }

  private appendSlopedShoulderApron(
    pts: Vec2[],
    halfW: number,
    topLift: number,
    terrain: TerrainManager,
    buf: GeomBuf
  ): void {
    const norms = this.getMiterNormals(pts);
    const outerW = halfW + 1.35;

    for (const side of [-1, 1]) {
      const base = buf.pos.length / 3;
      for (let i = 0; i < pts.length; i++) {
        const [cx, cz] = pts[i];
        const [nx, nz] = norms[i];
        const ix = cx + nx * side * (halfW - 0.1);
        const iz = cz + nz * side * (halfW - 0.1);
        const ox = cx + nx * side * outerW;
        const oz = cz + nz * side * outerW;
        const iy = Math.max(terrain.sampleHeight(cx, cz), terrain.sampleHeight(ix, iz)) + topLift;
        // Sink outer apron edge slightly below terrain so it blends with zero hovering seam
        const oy = terrain.sampleHeight(ox, oz) - 0.22;
        buf.pos.push(ix, iy, iz, ox, oy, oz);
        buf.uv.push(0, i * 0.25, 1, i * 0.25);
        if (i < pts.length - 1) {
          const v0 = base + i * 2;
          buf.idx.push(v0, v0 + 1, v0 + 2, v0 + 1, v0 + 3, v0 + 2);
        }
      }
    }
  }

  private appendBridgeQuad(
    buf: GeomBuf,
    x0: number,
    y0: number,
    z0: number,
    x1: number,
    y1: number,
    z1: number,
    x2: number,
    y2: number,
    z2: number,
    x3: number,
    y3: number,
    z3: number,
    u0: number,
    v0: number,
    u1: number,
    v1: number
  ): void {
    const base = buf.pos.length / 3;
    buf.pos.push(x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3);
    buf.uv.push(u0, v0, u1, v0, u1, v1, u0, v1);
    buf.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  private appendLowCulvertCurbs(
    pts: Vec2[],
    halfW: number,
    yLifts: number[],
    terrain: TerrainManager,
    buf: GeomBuf
  ): void {
    const norms = this.getMiterNormals(pts);
    const curbW = 0.28;
    const curbH = 0.65;
    for (const side of [-1, 1]) {
      const inOff = halfW * side;
      const outOff = (halfW + curbW) * side;
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const [nx0, nz0] = norms[i];
        const [nx1, nz1] = norms[i + 1];
        const y0b = terrain.sampleHeight(x0, z0) - 0.15;
        const y0t = terrain.sampleHeight(x0, z0) + yLifts[i] + curbH;
        const y1b = terrain.sampleHeight(x1, z1) - 0.15;
        const y1t = terrain.sampleHeight(x1, z1) + yLifts[i + 1] + curbH;
        const ix0 = x0 + nx0 * inOff;
        const iz0 = z0 + nz0 * inOff;
        const ox0 = x0 + nx0 * outOff;
        const oz0 = z0 + nz0 * outOff;
        const ix1 = x1 + nx1 * inOff;
        const iz1 = z1 + nz1 * inOff;
        const ox1 = x1 + nx1 * outOff;
        const oz1 = z1 + nz1 * outOff;
        this.appendBridgeQuad(buf, ix0, y0b, iz0, ix0, y0t, iz0, ix1, y1t, iz1, ix1, y1b, iz1, 0, i, 1, i + 1);
        this.appendBridgeQuad(buf, ix0, y0t, iz0, ox0, y0t, oz0, ox1, y1t, oz1, ix1, y1t, iz1, 0, i, 1, i + 1);
        this.appendBridgeQuad(buf, ox0, y0t, oz0, ox0, y0b, oz0, ox1, y1b, oz1, ox1, y1t, oz1, 0, i, 1, i + 1);
      }
    }
  }

  private appendFootbridgeTruss(
    pts: Vec2[],
    halfW: number,
    yLifts: number[],
    terrain: TerrainManager,
    buf: GeomBuf,
    absYs?: number[]
  ): void {
    const norms = this.getMiterNormals(pts);
    for (const side of [-1, 1]) {
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const [nx0, nz0] = norms[i];
        const [nx1, nz1] = norms[i + 1];
        const y0b = absYs ? absYs[i] : terrain.sampleHeight(x0, z0) + yLifts[i];
        const y1b = absYs ? absYs[i + 1] : terrain.sampleHeight(x1, z1) + yLifts[i + 1];
        const ox0 = x0 + nx0 * (halfW + 0.14) * side;
        const oz0 = z0 + nz0 * (halfW + 0.14) * side;
        const ox1 = x1 + nx1 * (halfW + 0.14) * side;
        const oz1 = z1 + nz1 * (halfW + 0.14) * side;
        this.appendBridgeQuad(buf, ox0, y0b, oz0, ox0, y0b + 1.5, oz0, ox1, y1b + 1.5, oz1, ox1, y1b, oz1, 0, i, 1, i + 1);
      }
    }
  }

  private appendFlyoverLamps(
    pts: Vec2[],
    halfW: number,
    yLifts: number[],
    terrain: TerrainManager,
    poleBuf: GeomBuf,
    glowBuf: GeomBuf,
    absYs?: number[]
  ): void {
    const norms = this.getMiterNormals(pts);
    let accum = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) accum += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (accum < 34) continue;
      accum = 0;
      const [cx, cz] = pts[i];
      const [nx, nz] = norms[i];
      const baseY = absYs ? absYs[i] : terrain.sampleHeight(cx, cz) + yLifts[i];
      const px = cx + nx * (halfW + 0.18);
      const pz = cz + nz * (halfW + 0.18);
      this.appendCylinder(px, pz, baseY + 0.4, baseY + 8.6, 0.11, 6, poleBuf);
      // Horizontal overhang luminaire arm + warm LED lamp head
      this.appendBoxAlongNormal(px - nx * 1.0, pz - nz * 1.0, nx, nz, 1.05, 0.08, baseY + 8.45, baseY + 8.6, poleBuf);
      this.appendBoxAlongNormal(px - nx * 1.85, pz - nz * 1.85, nx, nz, 0.36, 0.18, baseY + 8.32, baseY + 8.46, glowBuf);
    }
  }

  private appendContinuousBridgeStructure(
    pts: Vec2[],
    halfW: number,
    yLifts: number[],
    baseLift: number,
    terrain: TerrainManager,
    buf: GeomBuf,
    isViaduct = false,
    absYs?: number[]
  ): void {
    const norms = this.getMiterNormals(pts);
    const maxDeckThick = 1.05;
    const maxParapetH = 1.0;
    const parapetW = 0.42;

    // 1. Solid continuous box-girder underside & left/right fascia sides with unshared flat quads
    // Slight 0.03 m fascia drop overlap eliminates thin horizontal silhouette cracks on underside edge
    const extW = halfW + parapetW;
    for (let i = 0; i < pts.length - 1; i++) {
      const [x0, z0] = pts[i];
      const [x1, z1] = pts[i + 1];
      const [nx0, nz0] = norms[i];
      const [nx1, nz1] = norms[i + 1];
      const elev0 = Math.max(0, yLifts[i] - baseLift);
      const elev1 = Math.max(0, yLifts[i + 1] - baseLift);
      const thick0 = Math.min(maxDeckThick, 0.14 + elev0 * 0.65);
      const thick1 = Math.min(maxDeckThick, 0.14 + elev1 * 0.65);
      const dy0 = absYs ? absYs[i] : terrain.sampleHeight(x0, z0) + yLifts[i];
      const dy1 = absYs ? absYs[i + 1] : terrain.sampleHeight(x1, z1) + yLifts[i + 1];
      const by0 = dy0 - thick0;
      const by1 = dy1 - thick1;

      const l0x = x0 - nx0 * extW;
      const l0z = z0 - nz0 * extW;
      const r0x = x0 + nx0 * extW;
      const r0z = z0 + nz0 * extW;
      const l1x = x1 - nx1 * extW;
      const l1z = z1 - nz1 * extW;
      const r1x = x1 + nx1 * extW;
      const r1z = z1 + nz1 * extW;

      // Left fascia (overlapped 0.03 m downward to seal soffit edge seam)
      this.appendBridgeQuad(buf, l0x, dy0, l0z, l0x, by0 - 0.03, l0z, l1x, by1 - 0.03, l1z, l1x, dy1, l1z, 0, i, 1, i + 1);
      // Underside soffit (flat downward quad tucked slightly inside fascia bottom edge)
      this.appendBridgeQuad(buf, l0x, by0, l0z, r0x, by0, r0z, r1x, by1, r1z, l1x, by1, l1z, 0, i, 1, i + 1);
      // Right fascia
      this.appendBridgeQuad(buf, r0x, by0 - 0.03, r0z, r0x, dy0, r0z, r1x, dy1, r1z, r1x, by1 - 0.03, r1z, 0, i, 1, i + 1);
    }

    // 2. Continuous sloped parapet guardrails on left & right (ZERO stair-stepping, tapers smoothly on ramps!)
    for (const side of [-1, 1]) {
      const inOff = halfW * side;
      const outOff = (halfW + parapetW) * side;
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, z0] = pts[i];
        const [x1, z1] = pts[i + 1];
        const [nx0, nz0] = norms[i];
        const [nx1, nz1] = norms[i + 1];
        const elev0 = Math.max(0, yLifts[i] - baseLift);
        const elev1 = Math.max(0, yLifts[i + 1] - baseLift);
        const ph0 = Math.min(maxParapetH, 0.22 + elev0 * 0.45);
        const ph1 = Math.min(maxParapetH, 0.22 + elev1 * 0.45);
        const y0b = (absYs ? absYs[i] : terrain.sampleHeight(x0, z0) + yLifts[i]) - 0.05;
        const y0t = y0b + ph0;
        const y1b = (absYs ? absYs[i + 1] : terrain.sampleHeight(x1, z1) + yLifts[i + 1]) - 0.05;
        const y1t = y1b + ph1;

        const ix0 = x0 + nx0 * inOff;
        const iz0 = z0 + nz0 * inOff;
        const ox0 = x0 + nx0 * outOff;
        const oz0 = z0 + nz0 * outOff;
        const ix1 = x1 + nx1 * inOff;
        const iz1 = z1 + nz1 * inOff;
        const ox1 = x1 + nx1 * outOff;
        const oz1 = z1 + nz1 * outOff;

        // Inner face, top cap, outer face
        this.appendBridgeQuad(buf, ix0, y0b, iz0, ix0, y0t, iz0, ix1, y1t, iz1, ix1, y1b, iz1, 0, i, 1, i + 1);
        this.appendBridgeQuad(buf, ix0, y0t, iz0, ox0, y0t, oz0, ox1, y1t, oz1, ix1, y1t, iz1, 0, i, 1, i + 1);
        this.appendBridgeQuad(buf, ox0, y0t, oz0, ox0, y0b, oz0, ox1, y1b, oz1, ox1, y1t, oz1, 0, i, 1, i + 1);
      }
    }

    // 3. Centered concrete cylindrical piers + square footing plinths + tucked cap beams
    let accum = 0;
    for (let i = 0; i < pts.length; i++) {
      if (i > 0) accum += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (i !== 0 && i !== pts.length - 1 && accum < 28) continue;
      accum = 0;

      const [cx, cz] = pts[i];
      const [nx, nz] = norms[i];
      const elev = Math.max(0, yLifts[i] - baseLift);
      const deckThick = Math.min(maxDeckThick, 0.14 + elev * 0.65);
      const groundY = terrain.sampleHeight(cx, cz);
      const deckTopY = absYs ? absYs[i] : groundY + yLifts[i];
      const deckBotY = deckTopY - deckThick;
      if (deckBotY - groundY < 1.35) continue;

      const r = isViaduct ? 1.15 : Math.min(0.85, halfW * 0.2);
      this.appendCylinder(cx, cz, groundY - 0.3, deckBotY + 0.05, r, 10, buf);
      // Footing plinth anchored solidly in grass
      this.appendBoxAlongNormal(cx, cz, nx, nz, r * 1.65, r * 1.65, groundY - 0.4, groundY + 0.45, buf);
      // Cap beam tucked strictly inside deck width (never pokes outside fascia)
      this.appendBoxAlongNormal(cx, cz, nx, nz, Math.max(r * 1.3, halfW * 0.8), r * 1.15, deckBotY - (isViaduct ? 0.85 : 0.55), deckBotY + 0.06, buf);
    }
  }

  private appendCylinder(cx: number, cz: number, y0: number, y1: number, r: number, segs: number, buf: GeomBuf): void {
    const base = buf.pos.length / 3;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const px = cx + Math.cos(a) * r;
      const pz = cz + Math.sin(a) * r;
      buf.pos.push(px, y0, pz, px, y1, pz);
      buf.uv.push(i / segs, 0, i / segs, 1);
      if (i < segs) {
        const v = base + i * 2;
        buf.idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2);
      }
    }
  }

  private appendBoxAlongNormal(
    cx: number,
    cz: number,
    nx: number,
    nz: number,
    halfN: number,
    halfT: number,
    y0: number,
    y1: number,
    buf: GeomBuf
  ): void {
    const tx = nz;
    const tz = -nx;
    const corners: Array<[number, number]> = [
      [cx - nx * halfN - tx * halfT, cz - nz * halfN - tz * halfT],
      [cx + nx * halfN - tx * halfT, cz + nz * halfN - tz * halfT],
      [cx + nx * halfN + tx * halfT, cz + nz * halfN + tz * halfT],
      [cx - nx * halfN + tx * halfT, cz - nz * halfN + tz * halfT],
    ];
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i];
      const [bx, bz] = corners[(i + 1) % 4];
      this.appendBridgeQuad(buf, ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y1, az, 0, 0, 1, 1);
    }
    // Top & bottom caps as unshared flat faces
    this.appendBridgeQuad(
      buf,
      corners[0][0], y1, corners[0][1],
      corners[1][0], y1, corners[1][1],
      corners[2][0], y1, corners[2][1],
      corners[3][0], y1, corners[3][1],
      0, 0, 1, 1
    );
    this.appendBridgeQuad(
      buf,
      corners[0][0], y0, corners[0][1],
      corners[3][0], y0, corners[3][1],
      corners[2][0], y0, corners[2][1],
      corners[1][0], y0, corners[1][1],
      0, 0, 1, 1
    );
  }

  private appendJunctionDisc(cx: number, cz: number, radius: number, yLift: number, terrain: TerrainManager, buf: GeomBuf): void {
    const segs = 12;
    const base = buf.pos.length / 3;
    const cy = terrain.sampleHeight(cx, cz) + yLift;
    buf.pos.push(cx, cy, cz);
    buf.uv.push(0.5, 0.5);
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const px = cx + Math.cos(a) * radius;
      const pz = cz + Math.sin(a) * radius;
      buf.pos.push(px, Math.max(cy - 0.02, terrain.sampleHeight(px, pz) + yLift), pz);
      buf.uv.push(0.5 + Math.cos(a) * 0.5, 0.5 + Math.sin(a) * 0.5);
    }
    for (let i = 1; i <= segs; i++) {
      buf.idx.push(base, base + i, base + i + 1);
    }
  }

  private finalizeMesh(name: string, buf: GeomBuf, mat: PBRMaterial): Mesh {
    const normals = new Float32Array(buf.pos.length);
    VertexData.ComputeNormals(buf.pos, buf.idx, normals);
    const mesh = new Mesh(name, this.scene);
    const vd = new VertexData();
    vd.positions = new Float32Array(buf.pos);
    vd.indices = buf.idx.length > 65535 ? new Uint32Array(buf.idx) : buf.idx;
    vd.normals = normals;
    vd.uvs = new Float32Array(buf.uv);
    vd.applyToMesh(mesh, false);
    mesh.material = mat;
    mesh.receiveShadows = true;
    mesh.isPickable = false;
    mesh.freezeWorldMatrix();
    return mesh;
  }

  private createAsphaltTexture(name: string, dashedCenter: boolean): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture(name, { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    ctx.fillStyle = '#2c3035';
    ctx.fillRect(0, 0, size, size);
    let seed = dashedCenter ? 4242 : 3131;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 3800; i++) {
      const c = Math.floor(38 + rand() * 28);
      ctx.fillStyle = `rgb(${c},${c + 2},${c + 4})`;
      ctx.fillRect(rand() * size, rand() * size, 2, 2);
    }
    if (dashedCenter) {
      ctx.fillStyle = 'rgba(235, 224, 178, 0.52)';
      for (let y = 12; y < size; y += 64) {
        ctx.fillRect(size / 2 - 2.5, y, 5, 28);
      }
      ctx.fillStyle = 'rgba(218, 222, 226, 0.34)';
      ctx.fillRect(7, 0, 3.5, size);
      ctx.fillRect(size - 10.5, 0, 3.5, size);
    }
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }

  private createRailTexture(): DynamicTexture {
    const size = 256;
    const dt = new DynamicTexture('railTex', { width: size, height: size }, this.scene, false);
    const ctx = dt.getContext();
    // Crushed stone ballast gravel bed
    ctx.fillStyle = '#57534d';
    ctx.fillRect(0, 0, size, size);
    let seed = 8081;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 2800; i++) {
      const c = Math.floor(68 + rand() * 38);
      ctx.fillStyle = `rgb(${c},${c - 2},${c - 6})`;
      ctx.fillRect(rand() * size, rand() * size, 3, 3);
    }
    // Concrete/timber sleepers
    ctx.fillStyle = '#3f352c';
    for (let y = 0; y < size; y += 32) {
      ctx.fillRect(36, y + 6, size - 72, 10);
    }
    // Twin parallel steel rails
    ctx.fillStyle = '#9aa1a8';
    ctx.fillRect(72, 0, 10, size);
    ctx.fillRect(size - 82, 0, 10, size);
    ctx.fillStyle = '#3d4248';
    ctx.fillRect(82, 0, 3, size);
    ctx.fillRect(size - 72, 0, 3, size);
    dt.update();
    dt.wrapU = 1;
    dt.wrapV = 1;
    return dt;
  }
}
