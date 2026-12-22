import * as THREE from 'three';

export type DroneCameraMode = 'chase' | 'fpv' | 'top';

export class DroneController {
  public group = new THREE.Group();
  public position = new THREE.Vector3();
  public heading = 0; // radians, 0 = -Z (North)
  public speed = 0; // m/s horizontal/3D speed
  public cameraMode: DroneCameraMode = 'chase';
  public active = false;

  private velocity = new THREE.Vector3();
  private keys = new Set<string>();
  private rotors: THREE.Mesh[] = [];
  private bodyTiltGroup = new THREE.Group();
  private navBlinkMat: THREE.MeshBasicMaterial;
  private downLight: THREE.SpotLight;
  private downTarget = new THREE.Object3D();
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private blinkTimer = 0;

  constructor() {
    this.navBlinkMat = new THREE.MeshBasicMaterial({ color: 0x00ff88 });
    this.downLight = new THREE.SpotLight(0xdff6ff, 0, 120, Math.PI / 4, 0.6, 1.0);
    this.buildDroneMesh();
    this.group.visible = false;

    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (this.active && e.code === 'KeyC') {
        this.cameraMode =
          this.cameraMode === 'chase' ? 'fpv' : this.cameraMode === 'fpv' ? 'top' : 'chase';
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
  }

  private buildDroneMesh(): void {
    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0x1e242b,
      roughness: 0.4,
      metalness: 0.65,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xff9f43,
      roughness: 0.35,
      metalness: 0.4,
    });
    const rotorMat = new THREE.MeshBasicMaterial({
      color: 0xdce6f2,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    });
    const frontLedMat = new THREE.MeshBasicMaterial({ color: 0xff3b5c });

    this.group.add(this.bodyTiltGroup);

    // Central aerodynamic chassis
    const core = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.28, 1.35), carbonMat);
    core.castShadow = true;
    this.bodyTiltGroup.add(core);

    // Top orange canopy cover
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.14, 0.92), accentMat);
    cap.position.y = 0.2;
    this.bodyTiltGroup.add(cap);

    // Front camera gimbal
    const gimbal = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), carbonMat);
    gimbal.position.set(0, -0.18, -0.55);
    this.bodyTiltGroup.add(gimbal);

    // 4 Diagonal arms + motors + spinning rotor discs
    const armOffsets: [number, number][] = [
      [-0.95, -0.95],
      [0.95, -0.95],
      [-0.95, 0.95],
      [0.95, 0.95],
    ];

    for (const [ax, az] of armOffsets) {
      const armLen = Math.hypot(ax, az);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.08, armLen), carbonMat);
      arm.position.set(ax * 0.5, 0.04, az * 0.5);
      arm.rotation.y = Math.atan2(ax, az);
      this.bodyTiltGroup.add(arm);

      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 0.22, 8), carbonMat);
      motor.position.set(ax, 0.12, az);
      this.bodyTiltGroup.add(motor);

      // Spinning blade + blurred rotor ring
      const blade = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.025, 0.12), rotorMat);
      blade.position.set(ax, 0.25, az);
      this.bodyTiltGroup.add(blade);
      this.rotors.push(blade);

      // Navigation LED under each motor
      const led = new THREE.Mesh(
        new THREE.SphereGeometry(0.06, 6, 6),
        az < 0 ? frontLedMat : this.navBlinkMat
      );
      led.position.set(ax, -0.02, az);
      this.bodyTiltGroup.add(led);
    }

    // Night downward searchlight
    this.downLight.position.set(0, -0.2, 0);
    this.downTarget.position.set(0, -40, -10);
    this.bodyTiltGroup.add(this.downLight);
    this.bodyTiltGroup.add(this.downTarget);
    this.downLight.target = this.downTarget;
  }

  public launchFrom(x: number, y: number, z: number, heading: number): void {
    this.active = true;
    this.group.visible = true;
    this.position.set(x, Math.max(y + 4.5, 5.5), z);
    this.heading = heading;
    this.velocity.set(0, 0, 0);
    this.group.position.copy(this.position);
    this.group.rotation.y = this.heading;
    this.camPos.set(
      this.position.x + Math.sin(heading) * 8,
      this.position.y + 3.5,
      this.position.z + Math.cos(heading) * 8
    );
    this.camLook.copy(this.position);
  }

  public dock(): void {
    this.active = false;
    this.group.visible = false;
    this.velocity.set(0, 0, 0);
    this.speed = 0;
  }

  public teleport(x: number, z: number): void {
    this.position.set(x, Math.max(this.position.y, 32), z);
    this.velocity.set(0, 0, 0);
    this.group.position.copy(this.position);
  }

  public setNightMode(isNight: boolean): void {
    this.downLight.intensity = isNight ? 55 : 0;
  }

  public update(dt: number, paused: boolean, getElevation: (x: number, z: number) => number): void {
    if (!this.active) return;

    // Spin all 4 propellers fast
    for (let i = 0; i < this.rotors.length; i++) {
      this.rotors[i].rotation.y += (i % 2 === 0 ? 1 : -1) * dt * 38;
    }

    // Blink green aviation LEDs
    this.blinkTimer += dt;
    this.navBlinkMat.color.setHex(Math.sin(this.blinkTimer * 7) > 0 ? 0x00ff88 : 0x0a3d24);

    if (!paused) {
      const forward = this.keys.has('KeyW') || this.keys.has('ArrowUp');
      const backward = this.keys.has('KeyS') || this.keys.has('ArrowDown');
      const turnLeft = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
      const turnRight = this.keys.has('KeyD') || this.keys.has('ArrowRight');
      const ascend = this.keys.has('Space') || this.keys.has('KeyE');
      const descend = this.keys.has('ControlLeft') || this.keys.has('ControlRight') || this.keys.has('KeyQ');
      const turbo = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

      const yawInput = (turnLeft ? 1 : 0) - (turnRight ? 1 : 0);
      this.heading += yawInput * 2.1 * dt;

      const moveInput = (forward ? 1 : 0) - (backward ? 1 : 0);
      const vertInput = (ascend ? 1 : 0) - (descend ? 1 : 0);

      const maxHoriz = turbo ? 52 : 28; // up to ~187 km/h turbo aerial survey
      const maxVert = turbo ? 26 : 16;

      const fwdX = -Math.sin(this.heading);
      const fwdZ = -Math.cos(this.heading);

      const targetVx = fwdX * moveInput * maxHoriz;
      const targetVz = fwdZ * moveInput * maxHoriz;
      const targetVy = vertInput * maxVert;

      const accelLerp = 1 - Math.pow(0.015, dt);
      this.velocity.x += (targetVx - this.velocity.x) * accelLerp;
      this.velocity.y += (targetVy - this.velocity.y) * accelLerp;
      this.velocity.z += (targetVz - this.velocity.z) * accelLerp;

      this.position.addScaledVector(this.velocity, dt);

      // Keep drone safely above ground/flyover and below 240m ceiling
      const minY = getElevation(this.position.x, this.position.z) + 2.2;
      if (this.position.y < minY) {
        this.position.y = minY;
        if (this.velocity.y < 0) this.velocity.y = 0;
      } else if (this.position.y > 240) {
        this.position.y = 240;
        if (this.velocity.y > 0) this.velocity.y = 0;
      }

      // Smooth pitch & bank tilt based on thrust/yaw
      const targetPitch = -moveInput * (turbo ? 0.34 : 0.22);
      const targetRoll = yawInput * 0.24;
      this.bodyTiltGroup.rotation.x += (targetPitch - this.bodyTiltGroup.rotation.x) * Math.min(1, dt * 8);
      this.bodyTiltGroup.rotation.z += (targetRoll - this.bodyTiltGroup.rotation.z) * Math.min(1, dt * 8);

      this.speed = this.velocity.length();
    }

    // Subtle hover bob
    const hoverBob = Math.sin(this.blinkTimer * 3.5) * 0.08;
    this.group.position.set(this.position.x, this.position.y + hoverBob, this.position.z);
    this.group.rotation.y = this.heading;
  }

  public updateCamera(camera: THREE.PerspectiveCamera, dt: number): void {
    const sin = Math.sin(this.heading);
    const cos = Math.cos(this.heading);

    let targetPos: THREE.Vector3;
    let lookAt: THREE.Vector3;

    if (this.cameraMode === 'chase') {
      targetPos = new THREE.Vector3(
        this.position.x + sin * 8.5,
        this.position.y + 3.2,
        this.position.z + cos * 8.5
      );
      lookAt = new THREE.Vector3(
        this.position.x - sin * 14,
        this.position.y - 1.5,
        this.position.z - cos * 14
      );
    } else if (this.cameraMode === 'fpv') {
      targetPos = new THREE.Vector3(
        this.position.x - sin * 0.8,
        this.position.y - 0.3,
        this.position.z - cos * 0.8
      );
      lookAt = new THREE.Vector3(
        this.position.x - sin * 35,
        this.position.y - 5.5,
        this.position.z - cos * 35
      );
    } else {
      // Top-down satellite inspection view directly beneath the drone
      targetPos = new THREE.Vector3(
        this.position.x + sin * 2,
        this.position.y + 42,
        this.position.z + cos * 2
      );
      lookAt = new THREE.Vector3(this.position.x, 0, this.position.z);
    }

    const lerpAmt = 1 - Math.pow(0.0008, dt);
    this.camPos.lerp(targetPos, lerpAmt);
    this.camLook.lerp(lookAt, lerpAmt);

    camera.position.copy(this.camPos);
    camera.lookAt(this.camLook);
  }
}
