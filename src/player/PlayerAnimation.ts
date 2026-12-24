import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';

export type LocomotionState = 'idle' | 'walk' | 'run' | 'jump' | 'fall';

/**
 * Procedural articulated third-person explorer character with smooth animation blending
 * between idle, walk, run, jump, and landing states. Ready to be replaced by a rigged GLB avatar.
 */
export class PlayerAnimation {
  readonly root: TransformNode;
  private readonly torso: TransformNode;
  private readonly head: TransformNode;
  private readonly leftArm: TransformNode;
  private readonly rightArm: TransformNode;
  private readonly leftLeg: TransformNode;
  private readonly rightLeg: TransformNode;
  private readonly materials: PBRMaterial[] = [];
  private phase = 0;
  private blendWeight = 0;
  private landSquash = 0;

  constructor(scene: Scene, shadowGenerator: ShadowGenerator | null) {
    this.root = new TransformNode('playerAvatar', scene);

    const skinMat = new PBRMaterial('pSkin', scene);
    skinMat.albedoColor = new Color3(0.68, 0.49, 0.36);
    skinMat.roughness = 0.78;
    this.materials.push(skinMat);

    const shirtMat = new PBRMaterial('pShirt', scene);
    shirtMat.albedoColor = new Color3(0.14, 0.42, 0.62);
    shirtMat.roughness = 0.85;
    this.materials.push(shirtMat);

    const pantsMat = new PBRMaterial('pPants', scene);
    pantsMat.albedoColor = new Color3(0.18, 0.21, 0.25);
    pantsMat.roughness = 0.9;
    this.materials.push(pantsMat);

    const packMat = new PBRMaterial('pPack', scene);
    packMat.albedoColor = new Color3(0.76, 0.44, 0.16);
    packMat.roughness = 0.82;
    this.materials.push(packMat);

    const hairMat = new PBRMaterial('pHair', scene);
    hairMat.albedoColor = new Color3(0.11, 0.09, 0.08);
    hairMat.roughness = 0.92;
    this.materials.push(hairMat);

    const shoeMat = new PBRMaterial('pShoe', scene);
    shoeMat.albedoColor = new Color3(0.14, 0.14, 0.16);
    shoeMat.roughness = 0.88;
    this.materials.push(shoeMat);

    const addCaster = (m: Mesh) => {
      m.isPickable = false;
      shadowGenerator?.addShadowCaster(m);
    };

    // Legs (hip pivot at y = 0.90) + shoes
    this.leftLeg = new TransformNode('pLeftLeg', scene);
    this.leftLeg.parent = this.root;
    this.leftLeg.position.set(-0.11, 0.9, 0);
    const lLegMesh = CreateBox('pLLegM', { width: 0.16, height: 0.82, depth: 0.17 }, scene);
    lLegMesh.parent = this.leftLeg;
    lLegMesh.position.y = -0.43;
    lLegMesh.material = pantsMat;
    addCaster(lLegMesh);
    const lShoe = CreateBox('pLShoe', { width: 0.17, height: 0.1, depth: 0.25 }, scene);
    lShoe.parent = this.leftLeg;
    lShoe.position.set(0, -0.85, -0.04);
    lShoe.material = shoeMat;
    addCaster(lShoe);

    this.rightLeg = new TransformNode('pRightLeg', scene);
    this.rightLeg.parent = this.root;
    this.rightLeg.position.set(0.11, 0.9, 0);
    const rLegMesh = CreateBox('pRLegM', { width: 0.16, height: 0.82, depth: 0.17 }, scene);
    rLegMesh.parent = this.rightLeg;
    rLegMesh.position.y = -0.43;
    rLegMesh.material = pantsMat;
    addCaster(rLegMesh);
    const rShoe = CreateBox('pRShoe', { width: 0.17, height: 0.1, depth: 0.25 }, scene);
    rShoe.parent = this.rightLeg;
    rShoe.position.set(0, -0.85, -0.04);
    rShoe.material = shoeMat;
    addCaster(rShoe);

    // Torso (waist pivot at y = 0.92) + backpack on back (+Z faces behind player when yaw=0 faces -Z)
    this.torso = new TransformNode('pTorso', scene);
    this.torso.parent = this.root;
    this.torso.position.set(0, 0.92, 0);
    const torsoMesh = CreateBox('pTorsoM', { width: 0.42, height: 0.56, depth: 0.24 }, scene);
    torsoMesh.parent = this.torso;
    torsoMesh.position.y = 0.28;
    torsoMesh.material = shirtMat;
    addCaster(torsoMesh);

    const pack = CreateBox('pPackM', { width: 0.3, height: 0.38, depth: 0.14 }, scene);
    pack.parent = this.torso;
    pack.position.set(0, 0.3, 0.17);
    pack.material = packMat;
    addCaster(pack);

    // Head + hair cap
    this.head = new TransformNode('pHead', scene);
    this.head.parent = this.torso;
    this.head.position.set(0, 0.62, 0);
    const neck = CreateBox('pNeck', { width: 0.11, height: 0.1, depth: 0.11 }, scene);
    neck.parent = this.head;
    neck.position.y = -0.02;
    neck.material = skinMat;
    const headMesh = CreateSphere('pHeadM', { diameter: 0.27, segments: 12 }, scene);
    headMesh.parent = this.head;
    headMesh.position.y = 0.13;
    headMesh.material = skinMat;
    addCaster(headMesh);
    const hairMesh = CreateSphere('pHairM', { diameter: 0.29, segments: 10, slice: 0.56 }, scene);
    hairMesh.parent = this.head;
    hairMesh.position.set(0, 0.16, 0.02);
    hairMesh.material = hairMat;
    addCaster(hairMesh);

    // Arms (shoulder pivot)
    this.leftArm = new TransformNode('pLeftArm', scene);
    this.leftArm.parent = this.torso;
    this.leftArm.position.set(-0.29, 0.5, 0);
    const lArmMesh = CreateBox('pLArmM', { width: 0.13, height: 0.58, depth: 0.14 }, scene);
    lArmMesh.parent = this.leftArm;
    lArmMesh.position.y = -0.26;
    lArmMesh.material = shirtMat;
    addCaster(lArmMesh);

    this.rightArm = new TransformNode('pRightArm', scene);
    this.rightArm.parent = this.torso;
    this.rightArm.position.set(0.29, 0.5, 0);
    const rArmMesh = CreateBox('pRArmM', { width: 0.13, height: 0.58, depth: 0.14 }, scene);
    rArmMesh.parent = this.rightArm;
    rArmMesh.position.y = -0.26;
    rArmMesh.material = shirtMat;
    addCaster(rArmMesh);
  }

  triggerLand(): void {
    this.landSquash = 0.18;
  }

  update(dt: number, state: LocomotionState, speed: number): void {
    const targetWeight = state === 'walk' ? Math.min(1, speed / 4.2) : state === 'run' ? 1.35 : 0;
    this.blendWeight += (targetWeight - this.blendWeight) * Math.min(1, dt * 10);

    const freq = state === 'run' ? 11.5 : state === 'walk' ? 7.2 : 1.8;
    this.phase += dt * freq;

    if (this.landSquash > 0) {
      this.landSquash = Math.max(0, this.landSquash - dt * 1.4);
    }

    const s = Math.sin(this.phase);
    const bob = Math.abs(Math.cos(this.phase)) * 0.06 * this.blendWeight;
    const idleBreath = Math.sin(this.phase) * 0.012 * Math.max(0, 1 - this.blendWeight);

    if (state === 'jump' || state === 'fall') {
      this.leftLeg.rotation.x = 0.35;
      this.rightLeg.rotation.x = -0.28;
      this.leftArm.rotation.x = -0.65;
      this.rightArm.rotation.x = 0.45;
      this.torso.position.y = 0.94;
      this.torso.rotation.x = 0.12;
    } else {
      const swing = s * 0.55 * this.blendWeight;
      this.leftLeg.rotation.x = swing;
      this.rightLeg.rotation.x = -swing;
      this.leftArm.rotation.x = -swing * 0.85;
      this.rightArm.rotation.x = swing * 0.85;
      this.torso.position.y = 0.92 + bob + idleBreath - this.landSquash * 0.25;
      this.torso.rotation.x = state === 'run' ? 0.14 : state === 'walk' ? 0.05 : 0;
    }

    this.root.scaling.y = 1 - this.landSquash * 0.35;
  }

  dispose(): void {
    this.root.dispose();
    for (const m of this.materials) m.dispose();
  }
}
