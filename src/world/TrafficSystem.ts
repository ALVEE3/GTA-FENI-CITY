import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { WorldManager } from './WorldManager';
import type { Vec2, WorldOverview } from './types';

interface TrafficAgent {
  root: TransformNode;
  roadIdx: number;
  segIdx: number;
  t: number;
  dir: 1 | -1;
  speed: number;
  laneOffset: number;
  kind: 'cng' | 'car' | 'bus';
}

/**
 * Player-centric ambient local traffic system spawning unmistakable Bangladeshi vehicles
 * (green CNG auto-rickshaws with black canopy/yellow trim/wheels, white two-tier sedans,
 * and red/cream intercity buses with window bands) along verified major OSM/LGED roads.
 */
export class TrafficSystem {
  private readonly roads: Array<{ pts: Vec2[]; isBridge: boolean; midX: number; midZ: number }>;
  private readonly agents: TrafficAgent[] = [];
  private readonly casterMeshes: Mesh[] = [];
  private readonly materials: PBRMaterial[] = [];
  private shadowGenerator: ShadowGenerator | null;
  private seed = 2026;
  private lastAnchorX = Infinity;
  private lastAnchorZ = Infinity;

  constructor(
    scene: Scene,
    overview: WorldOverview,
    maxVehicles = 28,
    shadowGenerator: ShadowGenerator | null = null
  ) {
    this.shadowGenerator = shadowGenerator;
    this.roads = overview.majorRoads
      .filter((r) => r.p.length >= 2)
      .map((r) => {
        const mid = r.p[Math.floor(r.p.length / 2)];
        return { pts: r.p, isBridge: r.b, midX: mid[0], midZ: mid[1] };
      });

    if (this.roads.length === 0) return;

    const mkMat = (name: string, r: number, g: number, b: number, rough = 0.45, metal = 0.25) => {
      const m = new PBRMaterial(name, scene);
      m.albedoColor = new Color3(r, g, b);
      m.roughness = rough;
      m.metallic = metal;
      this.materials.push(m);
      return m;
    };

    const cngGreen = mkMat('traf_cng', 0.08, 0.56, 0.27, 0.42, 0.25);
    const cngCanopy = mkMat('traf_canopy', 0.14, 0.16, 0.18, 0.85, 0.05);
    const yellowTrim = mkMat('traf_yellow', 0.94, 0.78, 0.16, 0.5, 0.15);
    const carWhite = mkMat('traf_car', 0.91, 0.92, 0.94, 0.28, 0.38);
    const busRed = mkMat('traf_bus', 0.78, 0.16, 0.15, 0.44, 0.2);
    const busStripe = mkMat('traf_bus_stripe', 0.95, 0.92, 0.82, 0.45, 0.15);
    const glassMat = mkMat('traf_glass', 0.1, 0.16, 0.22, 0.12, 0.65);
    const tireMat = mkMat('traf_tire', 0.1, 0.1, 0.11, 0.92, 0.05);
    const headlightMat = mkMat('traf_head', 0.98, 0.96, 0.78, 0.2, 0.1);
    const taillightMat = mkMat('traf_tail', 0.85, 0.12, 0.12, 0.25, 0.1);

    const addPart = (
      parent: TransformNode,
      name: string,
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      mat: PBRMaterial,
      castShadow = false
    ) => {
      const p = CreateBox(name, { width: w, height: h, depth: d }, scene);
      p.parent = parent;
      p.position.set(x, y, z);
      p.material = mat;
      p.isPickable = false;
      if (castShadow) {
        this.casterMeshes.push(p);
        this.shadowGenerator?.addShadowCaster(p);
      }
    };

    const addWheel = (parent: TransformNode, name: string, r: number, width: number, x: number, y: number, z: number) => {
      const wh = CreateCylinder(name, { diameter: r * 2, height: width, tessellation: 12 }, scene);
      wh.parent = parent;
      wh.rotation.z = Math.PI * 0.5;
      wh.position.set(x, y, z);
      wh.material = tireMat;
      wh.isPickable = false;
      this.casterMeshes.push(wh);
      this.shadowGenerator?.addShadowCaster(wh);
    };

    for (let i = 0; i < maxVehicles; i++) {
      const roll = this.rand();
      const kind: 'cng' | 'car' | 'bus' = roll < 0.5 ? 'cng' : roll < 0.82 ? 'car' : 'bus';
      const root = new TransformNode(`traffic_root_${i}`, scene);

      if (kind === 'cng') {
        // Classic green Bangladeshi 3-wheeler CNG auto-rickshaw with exposed wheels & A-pillars
        addPart(root, `cng_base_${i}`, 1.28, 0.5, 2.02, 0, 0.62, -0.18, cngGreen, true); // rear tub (y = 0.37..0.87)
        addPart(root, `cng_fender_${i}`, 0.42, 0.14, 0.54, 0, 0.56, 1.0, cngGreen); // front fork hood above wheel
        addPart(root, `cng_nose_${i}`, 1.02, 0.48, 0.58, 0, 0.82, 0.82, cngGreen, true); // front cowling
        addPart(root, `cng_bumper_${i}`, 1.22, 0.11, 0.1, 0, 0.48, 1.28, yellowTrim); // yellow guard bar clear of wheel
        addPart(root, `cng_seat_${i}`, 1.12, 0.24, 0.48, 0, 0.94, -0.78, cngCanopy);
        addPart(root, `cng_wind_${i}`, 1.06, 0.5, 0.06, 0, 1.28, 0.72, glassMat);
        // Front A-pillars connecting cowl to canopy roof
        addPart(root, `cng_apil_l_${i}`, 0.07, 0.66, 0.07, -0.56, 1.24, 0.72, cngCanopy);
        addPart(root, `cng_apil_r_${i}`, 0.07, 0.66, 0.07, 0.56, 1.24, 0.72, cngCanopy);
        // Rear side posts connecting rear tub to canopy roof
        addPart(root, `cng_rpil_l_${i}`, 0.08, 0.72, 0.08, -0.58, 1.22, -1.08, cngCanopy);
        addPart(root, `cng_rpil_r_${i}`, 0.08, 0.72, 0.08, 0.58, 1.22, -1.08, cngCanopy);
        addPart(root, `cng_roof_${i}`, 1.32, 0.14, 2.02, 0, 1.62, -0.14, cngCanopy, true);
        addPart(root, `cng_rear_${i}`, 1.26, 0.72, 0.12, 0, 1.22, -1.14, cngCanopy, true);
        // Compact center headlight bezel & rear taillights
        addPart(root, `cng_hl_${i}`, 0.16, 0.12, 0.06, 0, 0.78, 1.12, headlightMat);
        addPart(root, `cng_tl_l_${i}`, 0.16, 0.1, 0.05, -0.44, 0.64, -1.21, taillightMat);
        addPart(root, `cng_tl_r_${i}`, 0.16, 0.1, 0.05, 0.44, 0.64, -1.21, taillightMat);
        // All 3 wheels (r = 0.25, centered at y = 0.25 -> bottom rests at y = 0.0) clearly visible
        addWheel(root, `cng_wf_${i}`, 0.25, 0.16, 0, 0.25, 1.0);
        addWheel(root, `cng_wbl_${i}`, 0.25, 0.17, -0.66, 0.25, -0.78);
        addWheel(root, `cng_wbr_${i}`, 0.25, 0.17, 0.66, 0.25, -0.78);
      } else if (kind === 'car') {
        // Two-tier white sedan with tinted cabin & cleanly exposed wheels
        addPart(root, `car_body_${i}`, 1.82, 0.6, 4.35, 0, 0.64, 0, carWhite, true);
        addPart(root, `car_cabin_${i}`, 1.62, 0.56, 2.25, 0, 1.18, -0.18, carWhite, true);
        addPart(root, `car_glass_${i}`, 1.66, 0.4, 1.98, 0, 1.2, -0.18, glassMat);
        addPart(root, `car_hl_l_${i}`, 0.34, 0.15, 0.07, -0.62, 0.72, 2.18, headlightMat);
        addPart(root, `car_hl_r_${i}`, 0.34, 0.15, 0.07, 0.62, 0.72, 2.18, headlightMat);
        addPart(root, `car_tl_l_${i}`, 0.38, 0.15, 0.07, -0.62, 0.72, -2.18, taillightMat);
        addPart(root, `car_tl_r_${i}`, 0.38, 0.15, 0.07, 0.62, 0.72, -2.18, taillightMat);
        for (const [sx, sz] of [[-0.88, 1.32], [0.88, 1.32], [-0.88, -1.32], [0.88, -1.32]]) {
          addWheel(root, `car_w_${i}_${sx}_${sz}`, 0.32, 0.22, sx, 0.32, sz);
        }
      } else {
        // Intercity Bangladeshi bus with cream stripe, wide side window band & roof rack
        addPart(root, `bus_body_${i}`, 2.42, 2.52, 8.6, 0, 1.78, 0, busRed, true);
        addPart(root, `bus_stripe_${i}`, 2.46, 0.28, 8.64, 0, 1.4, 0, busStripe);
        addPart(root, `bus_win_${i}`, 2.48, 0.85, 7.6, 0, 2.2, 0.1, glassMat);
        addPart(root, `bus_front_${i}`, 2.28, 1.1, 0.1, 0, 2.12, 4.31, glassMat);
        addPart(root, `bus_rack_${i}`, 1.9, 0.18, 5.2, 0, 3.12, -0.6, cngCanopy);
        addPart(root, `bus_hl_l_${i}`, 0.32, 0.22, 0.08, -0.82, 0.96, 4.31, headlightMat);
        addPart(root, `bus_hl_r_${i}`, 0.32, 0.22, 0.08, 0.82, 0.96, 4.31, headlightMat);
        addPart(root, `bus_tl_l_${i}`, 0.32, 0.22, 0.08, -0.85, 0.96, -4.31, taillightMat);
        addPart(root, `bus_tl_r_${i}`, 0.32, 0.22, 0.08, 0.85, 0.96, -4.31, taillightMat);
        for (const [sx, sz] of [[-1.18, 2.6], [1.18, 2.6], [-1.18, -2.5], [1.18, -2.5]]) {
          addWheel(root, `bus_w_${i}_${sx}_${sz}`, 0.48, 0.32, sx, 0.48, sz);
        }
      }

      root.setEnabled(false);
      this.agents.push({
        root,
        roadIdx: 0,
        segIdx: 0,
        t: this.rand(),
        dir: this.rand() > 0.5 ? 1 : -1,
        speed: kind === 'bus' ? 11 + this.rand() * 4 : kind === 'cng' ? 6.8 + this.rand() * 3.2 : 9.5 + this.rand() * 5,
        laneOffset: kind === 'bus' ? 2.2 : 1.75,
        kind,
      });
    }
  }

  update(dt: number, playerX: number, playerZ: number, world: WorldManager): void {
    if (this.agents.length === 0 || this.roads.length === 0) return;

    const needsReseed = Math.hypot(playerX - this.lastAnchorX, playerZ - this.lastAnchorZ) > 380;
    const nearbyRoadIndices = needsReseed ? this.findNearbyRoadIndices(playerX, playerZ, 700) : null;
    if (needsReseed) {
      this.lastAnchorX = playerX;
      this.lastAnchorZ = playerZ;
      for (const a of this.agents) {
        this.assignToNearbyRoad(a, nearbyRoadIndices!);
      }
    }

    const recycleDistSq = 560 * 560;
    for (const a of this.agents) {
      const r = this.roads[a.roadIdx];
      const p0 = r.pts[a.segIdx];
      const p1 = r.pts[a.segIdx + 1];
      const dx = p1[0] - p0[0];
      const dz = p1[1] - p0[1];
      const len = Math.hypot(dx, dz) || 1;

      a.t += (a.dir * a.speed * dt) / len;
      if (a.t > 1) {
        if (a.segIdx + 1 < r.pts.length - 1) {
          a.segIdx++;
          a.t -= 1;
        } else {
          a.t = 1;
          a.dir = -1;
        }
      } else if (a.t < 0) {
        if (a.segIdx > 0) {
          a.segIdx--;
          a.t += 1;
        } else {
          a.t = 0;
          a.dir = 1;
        }
      }

      const ux = dx / len;
      const uz = dz / len;
      // Left-hand traffic in Bangladesh
      const lx = -uz * a.dir;
      const lz = ux * a.dir;
      const wx = p0[0] + dx * a.t + lx * a.laneOffset;
      const wz = p0[1] + dz * a.t + lz * a.laneOffset;

      const distSq = (wx - playerX) ** 2 + (wz - playerZ) ** 2;
      if (distSq > recycleDistSq) {
        const list = this.findNearbyRoadIndices(playerX, playerZ, 620);
        if (list.length > 0) {
          this.assignToNearbyRoad(a, list);
        } else {
          a.root.setEnabled(false);
        }
        continue;
      }

      a.root.setEnabled(true);
      const g = world.sampleGroundHeight(wx, wz);
      a.root.position.set(wx, g.y + (r.isBridge ? 0.08 : 0.04), wz);
      a.root.rotation.y = Math.atan2(ux * a.dir, uz * a.dir);
    }
  }

  setShadowGenerator(sg: ShadowGenerator | null): void {
    this.shadowGenerator = sg;
    if (!sg) return;
    for (const m of this.casterMeshes) {
      sg.addShadowCaster(m);
    }
  }

  dispose(): void {
    for (const a of this.agents) a.root.dispose();
    this.agents.length = 0;
    for (const m of this.materials) m.dispose();
  }

  private rand(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  private findNearbyRoadIndices(px: number, pz: number, radiusM: number): number[] {
    const r2 = radiusM * radiusM;
    const out: number[] = [];
    for (let i = 0; i < this.roads.length; i++) {
      const r = this.roads[i];
      if ((r.midX - px) ** 2 + (r.midZ - pz) ** 2 <= r2) {
        out.push(i);
      }
    }
    if (out.length === 0) {
      for (let i = 0; i < this.roads.length; i++) {
        const pts = this.roads[i].pts;
        if ((pts[0][0] - px) ** 2 + (pts[0][1] - pz) ** 2 <= r2 * 2) out.push(i);
      }
    }
    return out;
  }

  private assignToNearbyRoad(a: TrafficAgent, roadIndices: number[]): void {
    if (roadIndices.length === 0) {
      a.root.setEnabled(false);
      return;
    }
    const rIdx = roadIndices[Math.floor(this.rand() * roadIndices.length)];
    const r = this.roads[rIdx];
    a.roadIdx = rIdx;
    a.segIdx = Math.floor(this.rand() * Math.max(1, r.pts.length - 1));
    a.t = this.rand();
    a.dir = this.rand() > 0.5 ? 1 : -1;
  }
}
