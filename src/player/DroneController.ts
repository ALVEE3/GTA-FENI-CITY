import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateDisc } from '@babylonjs/core/Meshes/Builders/discBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import type { WorldManager } from '../world/WorldManager';

export type DroneCameraMode = 'chase' | 'fpv' | 'topdown';

const CRUISE_SPEED = 18; // m/s (~65 km/h)
const BOOST_SPEED = 42; // m/s (~151 km/h)
const VERTICAL_SPEED = 13; // m/s
const MAX_AGL = 220; // m above terrain
const MIN_CLEARANCE = 0.7; // m above ground

/**
 * Switchable aerial quadcopter drone controller for Babylon.js.
 * Features realistic tilt/banking physics, 4 spinning rotors, blinking navigation LEDs,
 * terrain clearance clamping, and 3 camera modes: Chase, FPV, and Top-Down.
 */
export class DroneController {
  readonly root: TransformNode;
  readonly bodyTilt: TransformNode;
  readonly position = new Vector3();
  readonly velocity = new Vector3();
  readonly moveDirection = new Vector3();
  yaw = 0; // 0 faces North (-Z)
  pitchLook = 0.24; // camera pitch
  sensitivity = 0.0024;
  invertY = false;
  cameraMode: DroneCameraMode = 'chase';
  active = false;
  aglMeters = 0;
  speedKmh = 0;

  private readonly keys = new Set<string>();
  private readonly rotors: Mesh[] = [];
  private readonly shadowBlob: Mesh;
  private readonly shadowBlobMat: StandardMaterial;
  private readonly mats: Array<PBRMaterial | StandardMaterial> = [];
  private readonly frontLedMat: StandardMaterial;
  private readonly rearLedMat: StandardMaterial;
  private readonly camPos = new Vector3();
  private readonly camTarget = new Vector3();
  private isDragging = false;
  private pointerLocked = false;
  private lastX = 0;
  private lastY = 0;
  private blinkTimer = 0;
  private readonly canvas: HTMLCanvasElement;

  constructor(scene: Scene, canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.root = new TransformNode('droneRoot', scene);
    this.bodyTilt = new TransformNode('droneTilt', scene);
    this.bodyTilt.parent = this.root;

    const frameMat = new PBRMaterial('droneFrameMat', scene);
    frameMat.albedoColor = new Color3(0.2, 0.22, 0.26);
    frameMat.roughness = 0.45;
    frameMat.metallic = 0.55;
    this.mats.push(frameMat);

    const accentMat = new PBRMaterial('droneAccentMat', scene);
    accentMat.albedoColor = new Color3(0.92, 0.42, 0.14);
    accentMat.roughness = 0.38;
    accentMat.metallic = 0.3;
    this.mats.push(accentMat);

    const rotorMat = new StandardMaterial('droneRotorMat', scene);
    rotorMat.diffuseColor = new Color3(0.15, 0.18, 0.22);
    rotorMat.emissiveColor = new Color3(0.08, 0.1, 0.12);
    rotorMat.alpha = 0.55;
    this.mats.push(rotorMat);

    this.frontLedMat = new StandardMaterial('droneFrontLed', scene);
    this.frontLedMat.emissiveColor = new Color3(0.15, 1.0, 0.42);
    this.frontLedMat.disableLighting = true;
    this.mats.push(this.frontLedMat);

    this.rearLedMat = new StandardMaterial('droneRearLed', scene);
    this.rearLedMat.emissiveColor = new Color3(1.0, 0.18, 0.16);
    this.rearLedMat.disableLighting = true;
    this.mats.push(this.rearLedMat);

    const lensMat = new PBRMaterial('droneLensMat', scene);
    lensMat.albedoColor = new Color3(0.06, 0.1, 0.16);
    lensMat.roughness = 0.08;
    lensMat.metallic = 0.9;
    this.mats.push(lensMat);

    // Central fuselage + top accent stripe
    const chassis = CreateBox('droneChassis', { width: 0.46, height: 0.18, depth: 0.68 }, scene);
    chassis.parent = this.bodyTilt;
    chassis.material = frameMat;
    chassis.isPickable = false;

    const topCap = CreateBox('droneCap', { width: 0.34, height: 0.07, depth: 0.52 }, scene);
    topCap.parent = this.bodyTilt;
    topCap.position.set(0, 0.11, -0.02);
    topCap.material = accentMat;
    topCap.isPickable = false;

    // Front camera gimbal (faces -Z forward)
    const gimbal = CreateSphere('droneGimbal', { diameter: 0.18, segments: 10 }, scene);
    gimbal.parent = this.bodyTilt;
    gimbal.position.set(0, -0.09, -0.32);
    gimbal.material = lensMat;
    gimbal.isPickable = false;

    // Landing skids
    for (const sx of [-0.22, 0.22]) {
      const skid = CreateBox(`droneSkid_${sx}`, { width: 0.04, height: 0.04, depth: 0.72 }, scene);
      skid.parent = this.bodyTilt;
      skid.position.set(sx, -0.22, 0);
      skid.material = frameMat;
      skid.isPickable = false;
      for (const sz of [-0.18, 0.18]) {
        const strut = CreateBox(`droneStrut_${sx}_${sz}`, { width: 0.03, height: 0.18, depth: 0.03 }, scene);
        strut.parent = this.bodyTilt;
        strut.position.set(sx, -0.12, sz);
        strut.material = frameMat;
        strut.isPickable = false;
      }
    }

    // 4 diagonal arms, motor pods, spinning rotor discs & navigation LEDs
    const armCoords: Array<[number, number, boolean]> = [
      [-0.46, -0.44, true], // front-left
      [0.46, -0.44, true], // front-right
      [-0.46, 0.44, false], // rear-left
      [0.46, 0.44, false], // rear-right
    ];
    for (let i = 0; i < armCoords.length; i++) {
      const [ax, az, isFront] = armCoords[i];
      const len = Math.hypot(ax, az);
      const arm = CreateBox(`droneArm_${i}`, { width: 0.07, height: 0.05, depth: len }, scene);
      arm.parent = this.bodyTilt;
      arm.position.set(ax * 0.5, 0.02, az * 0.5);
      arm.rotation.y = Math.atan2(ax, az);
      arm.material = frameMat;
      arm.isPickable = false;

      const pod = CreateCylinder(`dronePod_${i}`, { diameter: 0.13, height: 0.1, tessellation: 10 }, scene);
      pod.parent = this.bodyTilt;
      pod.position.set(ax, 0.06, az);
      pod.material = frameMat;
      pod.isPickable = false;

      // Rotor disc + blade bar so rotation reads clearly
      const disc = CreateCylinder(`droneRotor_${i}`, { diameter: 0.56, height: 0.015, tessellation: 14 }, scene);
      disc.parent = this.bodyTilt;
      disc.position.set(ax, 0.12, az);
      disc.material = rotorMat;
      disc.isPickable = false;

      const blade = CreateBox(`droneBlade_${i}`, { width: 0.54, height: 0.012, depth: 0.045 }, scene);
      blade.parent = disc;
      blade.material = frameMat;
      blade.isPickable = false;
      this.rotors.push(disc);

      const led = CreateSphere(`droneLed_${i}`, { diameter: 0.07, segments: 6 }, scene);
      led.parent = this.bodyTilt;
      led.position.set(ax, -0.02, az);
      led.material = isFront ? this.frontLedMat : this.rearLedMat;
      led.isPickable = false;
    }

    this.shadowBlobMat = new StandardMaterial('droneShadowBlobMat', scene);
    this.shadowBlobMat.diffuseColor = Color3.Black();
    this.shadowBlobMat.specularColor = Color3.Black();
    this.shadowBlobMat.emissiveColor = Color3.Black();
    this.shadowBlobMat.disableLighting = true;
    this.shadowBlobMat.alpha = 0.34;
    this.mats.push(this.shadowBlobMat);

    this.shadowBlob = CreateDisc('droneShadowBlob', { radius: 0.72, tessellation: 18 }, scene);
    this.shadowBlob.rotation.x = Math.PI * 0.5;
    this.shadowBlob.material = this.shadowBlobMat;
    this.shadowBlob.isPickable = false;
    this.shadowBlob.setEnabled(false);

    this.root.setEnabled(false);

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
  }

  launchFrom(x: number, y: number, z: number, yaw: number): void {
    this.active = true;
    this.position.set(x, y + 2.8, z);
    this.velocity.set(0, 1.5, 0);
    this.yaw = yaw;
    this.pitchLook = 0.24;
    this.camPos.set(0, 0, 0);
    this.root.position.copyFrom(this.position);
    this.root.rotation.y = this.yaw;
    this.root.setEnabled(true);
    this.bodyTilt.setEnabled(this.cameraMode !== 'fpv');
  }

  dock(): void {
    this.active = false;
    this.velocity.set(0, 0, 0);
    this.moveDirection.set(0, 0, 0);
    this.keys.clear();
    this.root.setEnabled(false);
    this.shadowBlob.setEnabled(false);
  }

  teleport(x: number, y: number, z: number): void {
    this.position.set(x, y + 18, z);
    this.velocity.set(0, 0, 0);
    this.camPos.set(0, 0, 0);
    this.root.position.copyFrom(this.position);
  }

  cycleCameraMode(): DroneCameraMode {
    this.cameraMode =
      this.cameraMode === 'chase' ? 'fpv' : this.cameraMode === 'fpv' ? 'topdown' : 'chase';
    this.bodyTilt.setEnabled(this.cameraMode !== 'fpv');
    this.camPos.set(0, 0, 0);
    return this.cameraMode;
  }

  update(dt: number, camera: FreeCamera, world: WorldManager, paused: boolean): void {
    if (!this.active) return;

    // Spin rotors fast regardless of pause-safe hover
    for (let i = 0; i < this.rotors.length; i++) {
      this.rotors[i].rotation.y += (i % 2 === 0 ? 1 : -1) * dt * 36;
    }

    // Blink nav LEDs
    this.blinkTimer += dt;
    const pulse = Math.sin(this.blinkTimer * 7) > 0.2 ? 1.0 : 0.22;
    this.frontLedMat.emissiveColor.set(0.15 * pulse, 1.0 * pulse, 0.42 * pulse);
    this.rearLedMat.emissiveColor.set(1.0 * pulse, 0.16 * pulse, 0.15 * pulse);

    if (!paused) {
      let inF = 0;
      let inR = 0;
      let inU = 0;
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) inF += 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) inF -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) inR += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) inR -= 1;
      if (this.keys.has('Space')) inU += 1;
      if (this.keys.has('KeyQ') || this.keys.has('ControlLeft') || this.keys.has('ControlRight')) inU -= 1;

      const fwdX = Math.sin(this.yaw);
      const fwdZ = -Math.cos(this.yaw);
      const rightX = Math.cos(this.yaw);
      const rightZ = Math.sin(this.yaw);

      let dirX = fwdX * inF + rightX * inR;
      let dirZ = fwdZ * inF + rightZ * inR;
      const len = Math.hypot(dirX, dirZ);
      if (len > 0.01) {
        dirX /= len;
        dirZ /= len;
      }
      this.moveDirection.set(dirX, 0, dirZ);

      const boosting = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
      const maxSpeed = boosting ? BOOST_SPEED : CRUISE_SPEED;

      const targetVx = dirX * maxSpeed;
      const targetVz = dirZ * maxSpeed;
      const targetVy = inU * (boosting ? VERTICAL_SPEED * 1.6 : VERTICAL_SPEED);

      const accel = Math.min(1, dt * 6.5);
      this.velocity.x += (targetVx - this.velocity.x) * accel;
      this.velocity.y += (targetVy - this.velocity.y) * Math.min(1, dt * 8.0);
      this.velocity.z += (targetVz - this.velocity.z) * accel;

      this.position.x += this.velocity.x * dt;
      this.position.y += this.velocity.y * dt;
      this.position.z += this.velocity.z * dt;

      // Ground clearance & ceiling clamp against real DEM terrain / road surface
      const g = world.sampleGroundHeight(this.position.x, this.position.z);
      const minY = g.y + MIN_CLEARANCE;
      const maxY = g.y + MAX_AGL;
      if (this.position.y < minY) {
        this.position.y = minY;
        if (this.velocity.y < 0) this.velocity.y = 0;
      } else if (this.position.y > maxY) {
        this.position.y = maxY;
        if (this.velocity.y > 0) this.velocity.y = 0;
      }
      this.aglMeters = Math.max(0, this.position.y - g.y);
      this.speedKmh = Math.round(this.velocity.length() * 3.6);

      // Subtle hover bob + forward/sideways tilt banking
      const localFwd = this.velocity.x * fwdX + this.velocity.z * fwdZ;
      const localRight = this.velocity.x * rightX + this.velocity.z * rightZ;
      this.bodyTilt.rotation.x = Math.max(-0.42, Math.min(0.42, -localFwd * 0.015));
      this.bodyTilt.rotation.z = Math.max(-0.42, Math.min(0.42, -localRight * 0.015));
      this.bodyTilt.position.y = Math.sin(this.blinkTimer * 3.2) * 0.04;
    }

    this.root.position.copyFrom(this.position);
    this.root.rotation.y = this.yaw;

    // Ground contact shadow blob beneath drone for clearer depth perception when flying low
    if (this.aglMeters < 35) {
      const g = world.sampleGroundHeight(this.position.x, this.position.z);
      const t = Math.max(0, Math.min(1, this.aglMeters / 35));
      const scale = 0.85 + t * 1.45;
      this.shadowBlob.position.set(this.position.x, g.y + 0.08, this.position.z);
      this.shadowBlob.scaling.set(scale, scale, 1);
      this.shadowBlobMat.alpha = 0.36 * (1 - t);
      this.shadowBlob.setEnabled(true);
    } else {
      this.shadowBlob.setEnabled(false);
    }

    this.updateCamera(dt, camera, world);
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.shadowBlob.dispose();
    this.root.dispose();
    for (const m of this.mats) m.dispose();
  }

  private updateCamera(dt: number, camera: FreeCamera, world: WorldManager): void {
    const fwdX = Math.sin(this.yaw);
    const fwdZ = -Math.cos(this.yaw);

    if (this.cameraMode === 'fpv') {
      camera.position.set(
        this.position.x + fwdX * 0.35,
        this.position.y - 0.04,
        this.position.z + fwdZ * 0.35
      );
      this.camTarget.set(
        this.position.x + fwdX * 40,
        this.position.y - Math.sin(this.pitchLook) * 28,
        this.position.z + fwdZ * 40
      );
      camera.setTarget(this.camTarget);
      return;
    }

    let desiredX: number;
    let desiredY: number;
    let desiredZ: number;

    if (this.cameraMode === 'topdown') {
      desiredX = this.position.x;
      desiredY = this.position.y + 72;
      desiredZ = this.position.z + 2.5;
      this.camTarget.set(this.position.x, this.position.y - 10, this.position.z);
    } else {
      const dist = 5.4;
      const elev = 2.0 + Math.sin(this.pitchLook) * 2.4;
      desiredX = this.position.x - fwdX * dist;
      desiredZ = this.position.z - fwdZ * dist;
      const groundAtCam = world.terrain.sampleHeight(desiredX, desiredZ) + 0.6;
      desiredY = Math.max(groundAtCam, this.position.y + elev);
      this.camTarget.set(
        this.position.x + fwdX * 6.0,
        this.position.y - 0.2,
        this.position.z + fwdZ * 6.0
      );
    }

    const alpha = Math.min(1, dt * 10);
    if (this.camPos.lengthSquared() < 0.001) {
      this.camPos.set(desiredX, desiredY, desiredZ);
    } else {
      this.camPos.x += (desiredX - this.camPos.x) * alpha;
      this.camPos.y += (desiredY - this.camPos.y) * alpha;
      this.camPos.z += (desiredZ - this.camPos.z) * alpha;
    }
    camera.position.copyFrom(this.camPos);
    camera.setTarget(this.camTarget);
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
    if (!this.active || (!this.pointerLocked && !this.isDragging)) return;
    const dx = this.pointerLocked ? e.movementX : e.clientX - this.lastX;
    const dy = this.pointerLocked ? e.movementY : e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.yaw += dx * this.sensitivity;
    const dir = this.invertY ? -1 : 1;
    this.pitchLook = Math.max(-0.55, Math.min(1.15, this.pitchLook + dy * this.sensitivity * dir));
  };
}
