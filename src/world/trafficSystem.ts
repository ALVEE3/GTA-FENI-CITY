import * as THREE from 'three';
import type { RoadFeature, Vec2 } from '../map/types';

type VehicleKind = 'cng' | 'bus' | 'sedan';

interface TrafficAgent {
  mesh: THREE.Group;
  path: Vec2[];
  segIndex: number;
  t: number;
  dir: 1 | -1;
  speed: number;
  laneOffset: number;
}

/**
 * Spawns authentic Feni City AI traffic (green Bangladeshi CNG auto-rickshaws,
 * Star Line intercity highway buses, and local cars) driving along real OSM roads.
 */
export class TrafficSystem {
  public group = new THREE.Group();
  private agents: TrafficAgent[] = [];
  private headlightMat = new THREE.MeshBasicMaterial({ color: 0xfff3b0 });

  constructor(roads: RoadFeature[], maxVehicles = 65) {
    // Filter drivable major road polylines with enough length
    const usable = roads.filter((r) => r.p.length >= 4);
    if (usable.length === 0) return;

    const count = Math.min(maxVehicles, usable.length * 2);
    for (let i = 0; i < count; i++) {
      const road = usable[i % usable.length];
      let kind: VehicleKind;
      if (road.c === 'highway' && i % 2 === 0) kind = 'bus';
      else if (i % 3 === 0) kind = 'cng';
      else if (i % 4 === 0) kind = 'bus';
      else kind = 'sedan';

      const mesh = this.createVehicleMesh(kind, i);
      this.group.add(mesh);

      const segIndex = Math.floor((i * 7) % (road.p.length - 1));
      const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const speed =
        kind === 'bus' ? 14 + (i % 5) : kind === 'cng' ? 9 + (i % 4) : 13 + (i % 6);

      this.agents.push({
        mesh,
        path: road.p,
        segIndex,
        t: (i * 0.37) % 1,
        dir,
        speed,
        laneOffset: (road.c === 'highway' ? 3.8 : 2.3) * dir,
      });
    }
  }

  private createVehicleMesh(kind: VehicleKind, seed: number): THREE.Group {
    const g = new THREE.Group();
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1e242b, roughness: 0.8 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x1b2b3a, roughness: 0.15, metalness: 0.8 });

    if (kind === 'cng') {
      // Iconic Bangladeshi Green CNG Auto-Rickshaw
      const greenMat = new THREE.MeshStandardMaterial({ color: 0x1b8a4b, roughness: 0.45, metalness: 0.25 });
      const hoodMat = new THREE.MeshStandardMaterial({ color: 0x24282e, roughness: 0.9 });

      const body = new THREE.Mesh(new THREE.BoxGeometry(1.35, 0.85, 2.5), greenMat);
      body.position.y = 0.65;
      body.castShadow = true;
      g.add(body);

      const canopy = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.65, 1.9), hoodMat);
      canopy.position.set(0, 1.38, 0.15);
      g.add(canopy);

      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.2, 0.08), this.headlightMat);
      hl.position.set(0, 0.68, -1.27);
      g.add(hl);
    } else if (kind === 'bus') {
      // Star Line / Bangladeshi Intercity Highway Coach
      const coachColors = [0x1b5e91, 0xb83232, 0x22705a, 0xd4831f];
      const busMat = new THREE.MeshStandardMaterial({
        color: coachColors[seed % coachColors.length],
        roughness: 0.38,
        metalness: 0.3,
      });
      const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf1f3f5, roughness: 0.5 });

      const body = new THREE.Mesh(new THREE.BoxGeometry(2.55, 2.8, 10.6), busMat);
      body.position.y = 1.75;
      body.castShadow = true;
      g.add(body);

      const roof = new THREE.Mesh(new THREE.BoxGeometry(2.48, 0.25, 10.2), whiteMat);
      roof.position.y = 3.22;
      g.add(roof);

      const windows = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.95, 8.8), glassMat);
      windows.position.set(0, 2.25, -0.3);
      g.add(windows);

      for (const hx of [-0.85, 0.85]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.22, 0.1), this.headlightMat);
        hl.position.set(hx, 0.9, -5.32);
        g.add(hl);
      }
    } else {
      // Local Sedan / Pickup
      const carColors = [0xe8ecef, 0x5c6b73, 0x2c3e50, 0x8d99ae, 0xa83232];
      const carMat = new THREE.MeshStandardMaterial({
        color: carColors[seed % carColors.length],
        roughness: 0.32,
        metalness: 0.55,
      });

      const body = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.62, 4.1), carMat);
      body.position.y = 0.55;
      body.castShadow = true;
      g.add(body);

      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.52, 2.0), glassMat);
      cabin.position.set(0, 1.08, 0.15);
      g.add(cabin);

      for (const hx of [-0.6, 0.6]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.16, 0.08), this.headlightMat);
        hl.position.set(hx, 0.58, -2.06);
        g.add(hl);
      }
    }

    // Wheels silhouette
    const wheel = new THREE.Mesh(new THREE.BoxGeometry(kind === 'cng' ? 1.4 : 2.1, 0.42, 0.5), darkMat);
    wheel.position.set(0, 0.22, kind === 'bus' ? -3.2 : -1.0);
    g.add(wheel);

    return g;
  }

  public update(dt: number, getElevation: (x: number, z: number) => number): void {
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      const p0 = a.path[a.segIndex];
      const p1 = a.path[a.segIndex + 1];
      const dx = p1[0] - p0[0];
      const dz = p1[1] - p0[1];
      const segLen = Math.max(0.5, Math.hypot(dx, dz));

      a.t += (a.speed * dt * a.dir) / segLen;

      if (a.t >= 1) {
        a.t = 0;
        if (a.segIndex < a.path.length - 2) {
          a.segIndex++;
        } else {
          a.dir = -1;
          a.t = 1;
          a.laneOffset = -a.laneOffset;
        }
      } else if (a.t <= 0) {
        a.t = 1;
        if (a.segIndex > 0) {
          a.segIndex--;
        } else {
          a.dir = 1;
          a.t = 0;
          a.laneOffset = -a.laneOffset;
        }
      }

      const c0 = a.path[a.segIndex];
      const c1 = a.path[a.segIndex + 1];
      const cdx = c1[0] - c0[0];
      const cdz = c1[1] - c0[1];
      const clen = Math.max(0.5, Math.hypot(cdx, cdz));
      const nx = -cdz / clen;
      const nz = cdx / clen;

      const wx = c0[0] + cdx * a.t + nx * a.laneOffset;
      const wz = c0[1] + cdz * a.t + nz * a.laneOffset;
      const wy = getElevation(wx, wz) + 0.14;

      a.mesh.position.set(wx, wy, wz);
      const heading = Math.atan2(-(cdx * a.dir), -(cdz * a.dir));
      a.mesh.rotation.y = heading;
    }
  }
}
