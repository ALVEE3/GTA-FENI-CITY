import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import { pointInPolygonWithHoles } from '../world/BuildingManager';
import type { BuildingCollider, Vec2 } from '../world/types';
import type { WorldManager } from '../world/WorldManager';
import { PlayerAnimation, type LocomotionState } from './PlayerAnimation';
import type { PlayerCamera } from './PlayerCamera';

const CAPSULE_RADIUS = 0.42;
const WALK_SPEED = 4.6; // m/s
const SPRINT_SPEED = 8.4; // m/s
const GRAVITY = -22.0; // m/s^2
const JUMP_SPEED = 7.4; // m/s
const MAX_SLOPE_STEP = 1.1; // max upward terrain/curb step per physics frame

function closestPointOnSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): Vec2 {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-6) return [ax, az];
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return [ax + t * dx, az + t * dz];
}

/**
 * Third-person character controller with camera-relative WASD locomotion, Shift sprint,
 * Space jump, slope/ground detection, surface reporting, and robust 2D building polygon
 * capsule collision resolution with smooth wall sliding.
 */
export class PlayerController {
  readonly position = new Vector3();
  readonly moveDirection = new Vector3();
  readonly animation: PlayerAnimation;
  yaw = 0;
  vy = 0;
  grounded = true;
  currentSpeed = 0;
  currentSurface: 'road' | 'terrain' = 'road';
  locomotion: LocomotionState = 'idle';
  private readonly keys = new Set<string>();
  private stepAccum = 0;
  private onFootstep?: (surface: 'road' | 'terrain', sprinting: boolean) => void;

  constructor(
    scene: Scene,
    shadowGenerator: ShadowGenerator | null,
    spawnX: number,
    spawnY: number,
    spawnZ: number,
    onFootstep?: (surface: 'road' | 'terrain', sprinting: boolean) => void
  ) {
    this.position.set(spawnX, spawnY, spawnZ);
    this.onFootstep = onFootstep;
    this.animation = new PlayerAnimation(scene, shadowGenerator);
    this.animation.root.position.copyFrom(this.position);

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  teleport(x: number, y: number, z: number, yaw = this.yaw): void {
    this.position.set(x, y, z);
    this.vy = 0;
    this.yaw = yaw;
    this.grounded = true;
    this.animation.root.position.copyFrom(this.position);
    this.animation.root.rotation.y = yaw;
  }

  update(dt: number, camera: PlayerCamera, world: WorldManager, paused: boolean): void {
    if (paused) {
      this.animation.update(dt, 'idle', 0);
      return;
    }

    let inF = 0;
    let inR = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inF += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inF -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) inR += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) inR -= 1;

    const fwd = camera.getForwardXZ();
    const right = camera.getRightXZ();
    let dx = fwd.x * inF + right.x * inR;
    let dz = fwd.z * inF + right.z * inR;
    const len = Math.hypot(dx, dz);
    const sprinting = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    if (len > 0.01) {
      dx /= len;
      dz /= len;
      this.moveDirection.set(dx, 0, dz);
      const speed = sprinting ? SPRINT_SPEED : WALK_SPEED;
      const candX = this.position.x + dx * speed * dt;
      const candZ = this.position.z + dz * speed * dt;

      const resolved = this.resolveBuildingCollisions(
        candX,
        candZ,
        this.position.y,
        world.getNearbyColliders(candX, candZ)
      );

      // Slope guard against impossibly steep steps (retaining playable terrain traversal)
      const groundAtCand = world.sampleGroundHeight(resolved.x, resolved.z);
      if (!this.grounded || groundAtCand.y - this.position.y <= MAX_SLOPE_STEP) {
        this.currentSpeed = Math.hypot(resolved.x - this.position.x, resolved.z - this.position.z) / Math.max(dt, 1e-4);
        this.position.x = resolved.x;
        this.position.z = resolved.z;
      } else {
        this.currentSpeed = 0;
      }

      // Smoothly orient avatar toward movement vector (Babylon Y rotation where 0 faces -Z)
      const targetYaw = Math.atan2(dx, -dz);
      let diff = targetYaw - this.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.yaw += diff * Math.min(1, dt * 12);
    } else {
      this.currentSpeed = 0;
      this.moveDirection.set(0, 0, 0);
    }

    // Jump & gravity
    if (this.grounded && this.keys.has('Space')) {
      this.vy = JUMP_SPEED;
      this.grounded = false;
    }

    const wasGrounded = this.grounded;
    this.vy += GRAVITY * dt;
    this.position.y += this.vy * dt;

    const g = world.sampleGroundHeight(this.position.x, this.position.z);
    this.currentSurface = g.surface;
    if (this.position.y <= g.y) {
      this.position.y = g.y;
      if (!wasGrounded && this.vy < -3.5) {
        this.animation.triggerLand();
      }
      this.vy = 0;
      this.grounded = true;
    } else if (this.position.y - g.y > 0.25) {
      this.grounded = false;
    }

    // Locomotion state & footsteps
    if (!this.grounded) {
      this.locomotion = this.vy > 0 ? 'jump' : 'fall';
    } else if (this.currentSpeed > 5.8) {
      this.locomotion = 'run';
    } else if (this.currentSpeed > 0.25) {
      this.locomotion = 'walk';
    } else {
      this.locomotion = 'idle';
    }

    if (this.grounded && this.currentSpeed > 0.8) {
      this.stepAccum += dt * (sprinting ? 1.55 : 1.0);
      if (this.stepAccum >= 0.44) {
        this.stepAccum = 0;
        this.onFootstep?.(this.currentSurface, sprinting);
      }
    }

    this.animation.root.position.copyFrom(this.position);
    this.animation.root.rotation.y = this.yaw;
    this.animation.update(dt, this.locomotion, this.currentSpeed);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.animation.dispose();
  }

  private resolveBuildingCollisions(
    x: number,
    z: number,
    playerY: number,
    colliders: BuildingCollider[]
  ): { x: number; z: number } {
    let px = x;
    let pz = z;

    for (const c of colliders) {
      if (playerY + 1.8 < c.minY || playerY > c.maxY - 0.1) continue;
      if (
        px < c.minX - CAPSULE_RADIUS ||
        px > c.maxX + CAPSULE_RADIUS ||
        pz < c.minZ - CAPSULE_RADIUS ||
        pz > c.maxZ + CAPSULE_RADIUS
      ) {
        continue;
      }

      const inside = pointInPolygonWithHoles(px, pz, c.outer, c.holes);
      const rings = [c.outer, ...c.holes];
      let bestDistSq = Infinity;
      let bestPt: Vec2 = [px, pz];

      for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          const cp = closestPointOnSegment(px, pz, a[0], a[1], b[0], b[1]);
          const d2 = (px - cp[0]) ** 2 + (pz - cp[1]) ** 2;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            bestPt = cp;
          }
        }
      }

      if (inside) {
        // Push outward past closest edge
        let nx = bestPt[0] - px;
        let nz = bestPt[1] - pz;
        const nLen = Math.hypot(nx, nz) || 1;
        nx /= nLen;
        nz /= nLen;
        px = bestPt[0] + nx * (CAPSULE_RADIUS + 0.02);
        pz = bestPt[1] + nz * (CAPSULE_RADIUS + 0.02);
      } else if (bestDistSq < CAPSULE_RADIUS * CAPSULE_RADIUS) {
        let nx = px - bestPt[0];
        let nz = pz - bestPt[1];
        const nLen = Math.hypot(nx, nz) || 1;
        nx /= nLen;
        nz /= nLen;
        px = bestPt[0] + nx * CAPSULE_RADIUS;
        pz = bestPt[1] + nz * CAPSULE_RADIUS;
      }
    }
    return { x: px, z: pz };
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.keys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onBlur = (): void => {
    this.keys.clear();
  };
}
