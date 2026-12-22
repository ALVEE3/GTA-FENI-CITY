import * as THREE from 'three';
import type { BuildingCollider, Vec2 } from '../map/types';

function pointInPolygon(px: number, pz: number, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1];
    const xj = poly[j][0], zj = poly[j][1];
    const intersect = zi > pz !== zj > pz && px < ((xj - xi) * (pz - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function circleIntersectsPolygon(px: number, pz: number, radius: number, poly: Vec2[]): boolean {
  if (pointInPolygon(px, pz, poly)) return true;
  const rSq = radius * radius;
  for (let i = 0; i < poly.length; i++) {
    const [ax, az] = poly[i];
    const [bx, bz] = poly[(i + 1) % poly.length];
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz;
    let t = lenSq > 1e-6 ? ((px - ax) * dx + (pz - az) * dz) / lenSq : 0;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = ax + t * dx;
    const cz = az + t * dz;
    if ((px - cx) ** 2 + (pz - cz) ** 2 < rSq) return true;
  }
  return false;
}

export type CameraMode = 'chase' | 'far' | 'top';

export class CarController {
  public group = new THREE.Group();
  public position = new THREE.Vector3();
  public heading = 0; // radians, 0 = -Z (North)
  public speed = 0; // m/s
  public cameraMode: CameraMode = 'chase';

  private keys = new Set<string>();
  private wheels: THREE.Mesh[] = [];
  private brakeLightsMat: THREE.MeshBasicMaterial;
  private headlightBeam: THREE.SpotLight;
  private headlightTarget = new THREE.Object3D();
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();

  constructor(startX: number, startZ: number) {
    this.position.set(startX, 0.16, startZ);
    this.brakeLightsMat = new THREE.MeshBasicMaterial({ color: 0x660000 });
    this.headlightBeam = new THREE.SpotLight(0xfff1c9, 0, 55, Math.PI / 5, 0.55, 1.2);
    this.buildCarMesh();
    this.group.position.copy(this.position);

    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (e.code === 'KeyC') {
        this.cameraMode =
          this.cameraMode === 'chase' ? 'far' : this.cameraMode === 'far' ? 'top' : 'chase';
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  private buildCarMesh(): void {
    // Realistic urban metallic street sedan
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0xc0392b,
      metalness: 0.62,
      roughness: 0.24,
    });
    const trimMat = new THREE.MeshStandardMaterial({
      color: 0x1e242b,
      roughness: 0.75,
      metalness: 0.2,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x16222f,
      roughness: 0.1,
      metalness: 0.85,
    });
    const headlightMat = new THREE.MeshBasicMaterial({ color: 0xfff3b0 });

    // Lower chassis
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.65, 4.4), bodyMat);
    chassis.position.y = 0.58;
    chassis.castShadow = true;
    this.group.add(chassis);

    // Cabin
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.56, 2.2), glassMat);
    cabin.position.set(0, 1.12, 0.15);
    cabin.castShadow = true;
    this.group.add(cabin);

    // Roof cap
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.08, 1.65), bodyMat);
    roof.position.set(0, 1.41, 0.22);
    this.group.add(roof);

    // Rear spoiler
    const spoiler = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.1, 0.35), trimMat);
    spoiler.position.set(0, 1.02, 2.02);
    this.group.add(spoiler);

    // Headlights (front is -Z)
    for (const sx of [-0.68, 0.68]) {
      const hl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.18, 0.1), headlightMat);
      hl.position.set(sx, 0.62, -2.21);
      this.group.add(hl);

      const tl = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.18, 0.1), this.brakeLightsMat);
      tl.position.set(sx, 0.62, 2.21);
      this.group.add(tl);
    }

    // Wheels
    const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 10);
    wheelGeo.rotateZ(Math.PI / 2);
    const wheelPositions: [number, number, number][] = [
      [-1.02, 0.36, -1.35],
      [1.02, 0.36, -1.35],
      [-1.02, 0.36, 1.35],
      [1.02, 0.36, 1.35],
    ];
    for (const [wx, wy, wz] of wheelPositions) {
      const wheel = new THREE.Mesh(wheelGeo, trimMat);
      wheel.position.set(wx, wy, wz);
      this.group.add(wheel);
      this.wheels.push(wheel);
    }

    // Forward headlight beam for night driving
    this.headlightBeam.position.set(0, 0.85, -2.0);
    this.headlightTarget.position.set(0, 0.2, -26);
    this.group.add(this.headlightBeam);
    this.group.add(this.headlightTarget);
    this.headlightBeam.target = this.headlightTarget;
  }

  public setNightMode(isNight: boolean): void {
    this.headlightBeam.intensity = isNight ? 45 : 0;
  }

  public teleport(x: number, z: number): void {
    this.position.set(x, 0.16, z);
    this.speed = 0;
    this.group.position.copy(this.position);
  }

  public update(
    dt: number,
    colliders: BuildingCollider[],
    paused: boolean,
    getElevation: (x: number, z: number) => number = () => 0
  ): void {
    if (!paused) {
      const forward = this.keys.has('KeyW') || this.keys.has('ArrowUp');
      const backward = this.keys.has('KeyS') || this.keys.has('ArrowDown');
      const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
      const right = this.keys.has('KeyD') || this.keys.has('ArrowRight');
      const drift = this.keys.has('Space');
      const nitro = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

      const maxSpeed = nitro ? 58 : 38; // ~137 km/h normal, ~208 km/h nitro
      const accel = nitro ? 36 : 22;

      if (forward) {
        this.speed = Math.min(maxSpeed, this.speed + accel * dt);
      } else if (backward) {
        this.speed = Math.max(-16, this.speed - 28 * dt);
      } else {
        // Natural rolling friction
        this.speed *= Math.pow(0.25, dt);
        if (Math.abs(this.speed) < 0.08) this.speed = 0;
      }

      if (drift) {
        this.speed *= Math.pow(0.42, dt);
      }

      this.brakeLightsMat.color.setHex(backward || drift ? 0xff2233 : 0x550011);

      const steerInput = (left ? 1 : 0) - (right ? 1 : 0);
      if (Math.abs(this.speed) > 0.3 && steerInput !== 0) {
        const dir = this.speed >= 0 ? 1 : -1;
        const turnRate = drift ? 2.75 : 1.95;
        const speedFactor = Math.min(1, Math.abs(this.speed) / 8);
        this.heading += steerInput * turnRate * speedFactor * dir * dt;
      }

      const vx = -Math.sin(this.heading) * this.speed;
      const vz = -Math.cos(this.heading) * this.speed;

      const nextX = this.position.x + vx * dt;
      const nextZ = this.position.z + vz * dt;

      // Exact polygon building collision (AABB broadphase -> exact polygon narrowphase)
      // Prevents diagonal buildings from having invisible corners sticking into roads!
      const nextY = getElevation(nextX, nextZ) + 0.16;
      const carRadius = 1.35;
      let hit = false;
      if (nextY < 2.2) {
        for (let i = 0; i < colliders.length; i++) {
          const c = colliders[i];
          if (
            nextX + carRadius > c.minX &&
            nextX - carRadius < c.maxX &&
            nextZ + carRadius > c.minZ &&
            nextZ - carRadius < c.maxZ
          ) {
            if (circleIntersectsPolygon(nextX, nextZ, carRadius, c.poly)) {
              hit = true;
              break;
            }
          }
        }
      }

      if (hit) {
        this.speed *= -0.35;
      } else {
        this.position.x = nextX;
        this.position.z = nextZ;
        this.position.y += (nextY - this.position.y) * Math.min(1, dt * 12);
      }

      // Spin wheels
      const wheelSpin = this.speed * dt * 2.5;
      for (const w of this.wheels) w.rotation.x -= wheelSpin;
    }

    this.group.position.copy(this.position);
    this.group.rotation.y = this.heading;
  }

  public updateCamera(camera: THREE.PerspectiveCamera, dt: number): void {
    const sin = Math.sin(this.heading);
    const cos = Math.cos(this.heading);

    let targetPos: THREE.Vector3;
    let lookAt: THREE.Vector3;

    if (this.cameraMode === 'chase') {
      targetPos = new THREE.Vector3(
        this.position.x + sin * 11.5,
        this.position.y + 5.2,
        this.position.z + cos * 11.5
      );
      lookAt = new THREE.Vector3(
        this.position.x - sin * 8,
        this.position.y + 1.5,
        this.position.z - cos * 8
      );
    } else if (this.cameraMode === 'far') {
      targetPos = new THREE.Vector3(
        this.position.x + sin * 22,
        this.position.y + 12,
        this.position.z + cos * 22
      );
      lookAt = new THREE.Vector3(this.position.x, this.position.y + 1.5, this.position.z);
    } else {
      targetPos = new THREE.Vector3(this.position.x, this.position.y + 75, this.position.z + 18);
      lookAt = new THREE.Vector3(this.position.x, this.position.y, this.position.z);
    }

    const lerpAmt = 1 - Math.pow(0.001, dt);
    this.camPos.lerp(targetPos, lerpAmt);
    this.camLook.lerp(lookAt, lerpAmt);

    camera.position.copy(this.camPos);
    camera.lookAt(this.camLook);
  }
}
