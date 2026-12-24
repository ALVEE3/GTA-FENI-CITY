import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import { pointInPolygonWithHoles } from '../world/BuildingManager';
import type { WorldManager } from '../world/WorldManager';

/**
 * Smooth third-person follow camera supporting pointer-lock mouse orbit,
 * sensitivity/inversion settings, adjustable distance & FOV, and collision
 * pullback against terrain and building polygons.
 */
export class PlayerCamera {
  readonly camera: FreeCamera;
  yaw = 0; // radians; 0 faces North (-Z)
  pitch = 0.32;
  distance = 6.2;
  sensitivity = 0.0024;
  invertY = false;

  private readonly currentPos = new Vector3();
  private readonly targetLook = new Vector3();
  private pointerLocked = false;
  private isDragging = false;
  private lastX = 0;
  private lastY = 0;

  constructor(scene: Scene, private readonly canvas: HTMLCanvasElement) {
    this.camera = new FreeCamera('thirdPersonCam', new Vector3(0, 5, 8), scene);
    this.camera.fov = (62 * Math.PI) / 180;
    this.camera.minZ = 0.25;
    this.camera.maxZ = 3400;

    canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    canvas.addEventListener('wheel', this.onWheel, { passive: true });
  }

  getForwardXZ(): { x: number; z: number } {
    // yaw=0 => forward is North (-Z); yaw=+pi/2 => East (+X)
    return { x: Math.sin(this.yaw), z: -Math.cos(this.yaw) };
  }

  getRightXZ(): { x: number; z: number } {
    return { x: Math.cos(this.yaw), z: Math.sin(this.yaw) };
  }

  setFovDegrees(deg: number): void {
    this.camera.fov = (Math.max(45, Math.min(95, deg)) * Math.PI) / 180;
  }

  snapToTarget(playerPos: Vector3): void {
    this.currentPos.set(0, 0, 0);
    this.targetLook.set(playerPos.x, playerPos.y + 1.58, playerPos.z);
  }

  requestLock(): void {
    if (this.canvas.requestPointerLock) {
      this.canvas.requestPointerLock();
    }
  }

  releaseLock(): void {
    if (document.pointerLockElement && document.exitPointerLock) {
      document.exitPointerLock();
    }
  }

  update(dt: number, playerPos: Vector3, world: WorldManager): void {
    const pivotY = playerPos.y + 1.58;
    const horiz = Math.cos(this.pitch) * this.distance;
    const vert = Math.sin(this.pitch) * this.distance;

    const fwd = this.getForwardXZ();
    const desiredX = playerPos.x - fwd.x * horiz;
    const desiredZ = playerPos.z - fwd.z * horiz;
    const desiredY = pivotY + vert;

    // Pull camera forward if ray segment intersects a building or dips under terrain
    const colliders = world.getNearbyColliders(playerPos.x, playerPos.z);
    let safeFrac = 1.0;
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      const f = i / steps;
      const sx = playerPos.x + (desiredX - playerPos.x) * f;
      const sz = playerPos.z + (desiredZ - playerPos.z) * f;
      const sy = pivotY + (desiredY - pivotY) * f;

      let hit = false;
      for (const c of colliders) {
        if (sy > c.maxY + 0.25 || sy < c.minY - 0.5) continue;
        if (sx >= c.minX && sx <= c.maxX && sz >= c.minZ && sz <= c.maxZ) {
          if (pointInPolygonWithHoles(sx, sz, c.outer, c.holes)) {
            hit = true;
            break;
          }
        }
      }
      if (hit) {
        safeFrac = Math.max(0.22, (i - 1) / steps);
        break;
      }
    }

    const camX = playerPos.x + (desiredX - playerPos.x) * safeFrac;
    const camZ = playerPos.z + (desiredZ - playerPos.z) * safeFrac;
    const groundAtCam = world.terrain.sampleHeight(camX, camZ) + 0.45;
    const camY = Math.max(groundAtCam, pivotY + (desiredY - pivotY) * safeFrac);

    const alpha = Math.min(1, dt * 12);
    if (this.currentPos.lengthSquared() < 0.001) {
      this.currentPos.set(camX, camY, camZ);
    } else {
      this.currentPos.x += (camX - this.currentPos.x) * alpha;
      this.currentPos.y += (camY - this.currentPos.y) * alpha;
      this.currentPos.z += (camZ - this.currentPos.z) * alpha;
    }

    this.targetLook.set(playerPos.x, pivotY, playerPos.z);
    this.camera.position.copyFrom(this.currentPos);
    this.camera.setTarget(this.targetLook);
  }

  dispose(): void {
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.canvas.removeEventListener('wheel', this.onWheel);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button === 0) {
      this.isDragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    }
  };

  private onPointerUp = (): void => {
    this.isDragging = false;
  };

  private onPointerLockChange = (): void => {
    this.pointerLocked = document.pointerLockElement === this.canvas;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.pointerLocked && !this.isDragging) return;
    const dx = this.pointerLocked ? e.movementX : e.clientX - this.lastX;
    const dy = this.pointerLocked ? e.movementY : e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;

    this.yaw += dx * this.sensitivity;
    const dir = this.invertY ? -1 : 1;
    this.pitch = Math.max(-0.12, Math.min(1.18, this.pitch + dy * this.sensitivity * dir));
  };

  private onWheel = (e: WheelEvent): void => {
    this.distance = Math.max(2.6, Math.min(14.0, this.distance + Math.sign(e.deltaY) * 0.7));
  };
}
