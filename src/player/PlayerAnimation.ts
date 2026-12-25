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
  private readonly casterMeshes: Mesh[] = [];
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

    const soleMat = new PBRMaterial('pSole', scene);
    soleMat.albedoColor = new Color3(0.86, 0.86, 0.83);
    soleMat.roughness = 0.9;
    this.materials.push(soleMat);

    const addCaster = (m: Mesh) => {
      m.isPickable = false;
      this.casterMeshes.push(m);
      shadowGenerator?.addShadowCaster(m);
    };

    // Legs (hip pivot at y = 0.90) + shoes with light soles for clarity on dark asphalt
    const pelvis = CreateBox('pPelvis', { width: 0.4, height: 0.16, depth: 0.22 }, scene);
    pelvis.parent = this.root;
    pelvis.position.set(0, 0.9, 0);
    pelvis.material = pantsMat;
    addCaster(pelvis);

    this.leftLeg = new TransformNode('pLeftLeg', scene);
    this.leftLeg.parent = this.root;
    this.leftLeg.position.set(-0.11, 0.9, 0);
    const lLegMesh = CreateBox('pLLegM', { width: 0.16, height: 0.84, depth: 0.17 }, scene);
    lLegMesh.parent = this.leftLeg;
    lLegMesh.position.y = -0.4;
    lLegMesh.material = pantsMat;
    addCaster(lLegMesh);
    const lShoe = CreateBox('pLShoe', { width: 0.17, height: 0.08, depth: 0.25 }, scene);
    lShoe.parent = this.leftLeg;
    lShoe.position.set(0, -0.83, -0.04);
    lShoe.material = shoeMat;
    addCaster(lShoe);
    const lSole = CreateBox('pLSole', { width: 0.18, height: 0.035, depth: 0.26 }, scene);
    lSole.parent = this.leftLeg;
    lSole.position.set(0, -0.885, -0.04);
    lSole.material = soleMat;
    lSole.isPickable = false;

    this.rightLeg = new TransformNode('pRightLeg', scene);
    this.rightLeg.parent = this.root;
    this.rightLeg.position.set(0.11, 0.9, 0);
    const rLegMesh = CreateBox('pRLegM', { width: 0.16, height: 0.84, depth: 0.17 }, scene);
    rLegMesh.parent = this.rightLeg;
    rLegMesh.position.y = -0.4;
    rLegMesh.material = pantsMat;
    addCaster(rLegMesh);
    const rShoe = CreateBox('pRShoe', { width: 0.17, height: 0.08, depth: 0.25 }, scene);
    rShoe.parent = this.rightLeg;
    rShoe.position.set(0, -0.83, -0.04);
    rShoe.material = shoeMat;
    addCaster(rShoe);
    const rSole = CreateBox('pRSole', { width: 0.18, height: 0.035, depth: 0.26 }, scene);
    rSole.parent = this.rightLeg;
    rSole.position.set(0, -0.885, -0.04);
    rSole.material = soleMat;
    rSole.isPickable = false;

    // Torso (waist pivot at y = 0.92) + backpack & shoulder straps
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

    for (const sx of [-0.12, 0.12]) {
      const strap = CreateBox(`pStrap_${sx}`, { width: 0.045, height: 0.42, depth: 0.28 }, scene);
      strap.parent = this.torso;
      strap.position.set(sx, 0.35, 0.01);
      strap.material = packMat;
      strap.isPickable = false;
    }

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

    // Arms (shoulder pivot): short shirt sleeves + exposed skin forearms
    this.leftArm = new TransformNode('pLeftArm', scene);
    this.leftArm.parent = this.torso;
    this.leftArm.position.set(-0.29, 0.5, 0);
    const lSleeve = CreateBox('pLSleeve', { width: 0.14, height: 0.22, depth: 0.15 }, scene);
    lSleeve.parent = this.leftArm;
    lSleeve.position.y = -0.09;
    lSleeve.material = shirtMat;
    addCaster(lSleeve);
    const lArmMesh = CreateBox('pLArmM', { width: 0.11, height: 0.36, depth: 0.12 }, scene);
    lArmMesh.parent = this.leftArm;
    lArmMesh.position.y = -0.37;
    lArmMesh.material = skinMat;
    addCaster(lArmMesh);

    this.rightArm = new TransformNode('pRightArm', scene);
    this.rightArm.parent = this.torso;
    this.rightArm.position.set(0.29, 0.5, 0);
    const rSleeve = CreateBox('pRSleeve', { width: 0.14, height: 0.22, depth: 0.15 }, scene);
    rSleeve.parent = this.rightArm;
    rSleeve.position.y = -0.09;
    rSleeve.material = shirtMat;
    addCaster(rSleeve);
    const rArmMesh = CreateBox('pRArmM', { width: 0.11, height: 0.36, depth: 0.12 }, scene);
    rArmMesh.parent = this.rightArm;
    rArmMesh.position.y = -0.37;
    rArmMesh.material = skinMat;
    addCaster(rArmMesh);
  }

  setShadowGenerator(sg: ShadowGenerator | null): void {
    if (!sg) return;
    for (const m of this.casterMeshes) {
      sg.addShadowCaster(m);
    }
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
