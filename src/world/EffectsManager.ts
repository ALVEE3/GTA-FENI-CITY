import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import type { Scene } from '@babylonjs/core/scene';
import type { TimeOfDay } from '../engine/GameEngine';
import { geoToGame } from './GeoCoordinates';
import type { ProceduralTextures } from './ProceduralTextures';
import type { TerrainManager } from './TerrainManager';
import type { WorldOrigin } from './types';

/**
 * Orchestrates atmospheric AAA real-time effects across Feni Sadar:
 *  - Particle systems: sunlit ambient pollen motes
 *  - Volumetric lighting: sun-aligned additive god-ray light shafts drifting over canopies
 *  - Emissive + bloom lanterns: glowing heritage lamps & bollards at Town Centre, Dighi ghats,
 *    Shaheed Minar, Boddhobhumi, Feni Junction, Kazirbag Eco Park, Mohammad Ali Mosque,
 *    and Sharshadi Shahi (Mubarak Shah) Mosque!
 */
export class EffectsManager {
  private readonly scene: Scene;
  private readonly lanternGlowMat: StandardMaterial;
  private readonly lanternPostMat: PBRMaterial;
  private readonly shaftMat: StandardMaterial;
  private readonly shaftRoot: TransformNode;
  private readonly shaftMeshes: Mesh[] = [];
  private readonly lanternRoots: TransformNode[] = [];
  private readonly builtLanternIndices = new Set<number>();
  private readonly origin: WorldOrigin;
  private lanternPollTimer = 0;
  private ambientMotes: ParticleSystem | null = null;
  private time = 0;
  private readonly textures: ProceduralTextures;

  constructor(scene: Scene, origin: WorldOrigin, textures: ProceduralTextures) {
    this.scene = scene;
    this.origin = origin;
    this.textures = textures;

    // HDR Emissive glowing lantern globe (>1.0 triggers cinematic Bloom!)
    this.lanternGlowMat = new StandardMaterial('lanternGlowMat', scene);
    this.lanternGlowMat.diffuseColor = new Color3(1.0, 0.85, 0.52);
    this.lanternGlowMat.emissiveColor = new Color3(1.65, 1.15, 0.45);
    this.lanternGlowMat.disableLighting = true;

    this.lanternPostMat = new PBRMaterial('lanternPostMat', scene);
    this.lanternPostMat.albedoColor = new Color3(0.16, 0.17, 0.19);
    this.lanternPostMat.roughness = 0.48;
    this.lanternPostMat.metallic = 0.78;

    // Soft additive volumetric god-ray light shafts
    this.shaftMat = new StandardMaterial('shaftMat', scene);
    this.shaftMat.diffuseTexture = textures.shaftTex;
    this.shaftMat.opacityTexture = textures.shaftTex;
    this.shaftMat.emissiveColor = new Color3(0.95, 0.88, 0.68);
    this.shaftMat.disableLighting = true;
    this.shaftMat.alpha = 0.12;
    this.shaftMat.alphaMode = 2; // ALPHA_ADD
    this.shaftMat.backFaceCulling = false;
    this.shaftMat.disableDepthWrite = true;

    this.shaftRoot = new TransformNode('shaft_root', scene);
    for (let i = 0; i < 6; i++) {
      const plane = CreatePlane(`shaft_ray_${i}`, { width: 16 + (i % 3) * 8, height: 110 }, scene);
      plane.parent = this.shaftRoot;
      const a = (i / 6) * Math.PI * 2;
      plane.position.set(Math.cos(a) * (18 + (i % 2) * 20), 42, Math.sin(a) * (18 + (i % 2) * 20));
      plane.rotation.set(0.32, a, -0.28);
      plane.material = this.shaftMat;
      plane.isPickable = false;
      this.shaftMeshes.push(plane);
    }

    this.initAmbientPollen();
  }

  /** Build glowing heritage lanterns lazily at key public squares, ghats, mosques, parks & spawn street */
  buildLandmarkLanterns(origin: WorldOrigin, terrain: TerrainManager, reset = false): void {
    if (reset) {
      for (const r of this.lanternRoots) r.dispose();
      this.lanternRoots.length = 0;
      this.builtLanternIndices.clear();
    }

    const spots: Array<[number, number]> = [
      // Town Centre spawn street
      [0, 0], [16, -6], [-18, 6], [34, -12],
      // Shaheed Minar & Rajajhir Dighi east ghat promenade
      ...this.geoOffset(origin, 23.0103, 91.399262, [[-12, 8], [12, 8], [-12, -8], [12, -8]]),
      ...this.geoOffset(origin, 23.011737, 91.400436, [[4, -11], [4, 11], [10, 0]]),
      // Bijoy Singh Dighi north ghat & Circuit House forecourt
      ...this.geoOffset(origin, 23.004329, 91.379146, [[-13, -5], [13, -5]]),
      ...this.geoOffset(origin, 23.005106, 91.379602, [[-8, 12], [8, 12]]),
      // Feni Junction SW plaza
      ...this.geoOffset(origin, 23.013139, 91.403521, [[-14, 16], [-4, 24], [8, 18]]),
      // Kazirbag Eco Park gate & paths
      ...this.geoOffset(origin, 23.041339, 91.42365, [[-10, 21], [4, 21], [18, -16], [28, -68]]),
      // Mohammad Ali Chowdhury Mosque & Mubarak Shah Mosque gateways
      ...this.geoOffset(origin, 23.05967, 91.341072, [[12, -5], [12, 5], [5, -9], [5, 9]]),
      ...this.geoOffset(origin, 23.063616, 91.338665, [[7, -4], [7, 4]]),
    ];

    for (let i = 0; i < spots.length; i++) {
      if (this.builtLanternIndices.has(i)) continue;
      const [x, z] = spots[i];
      if (!terrain.hasChunk(`${Math.floor(x / 512)}_${Math.floor(z / 512)}`)) continue;
      this.builtLanternIndices.add(i);
      const gy = terrain.sampleHeight(x, z);
      const root = new TransformNode(`lantern_root_${i}`, this.scene);
      root.position.set(x, gy, z);
      const post = CreateCylinder(`lantern_post_${i}`, { height: 4.2, diameterTop: 0.12, diameterBottom: 0.22, tessellation: 6 }, this.scene);
      post.parent = root;
      post.position.y = 2.05;
      post.material = this.lanternPostMat;
      post.isPickable = false;

      const cap = CreateBox(`lantern_cap_${i}`, { width: 0.52, height: 0.16, depth: 0.52 }, this.scene);
      cap.parent = root;
      cap.position.y = 4.46;
      cap.material = this.lanternPostMat;
      cap.isPickable = false;

      const globe = CreateSphere(`lantern_globe_${i}`, { diameter: 0.44, segments: 8 }, this.scene);
      globe.parent = root;
      globe.position.y = 4.18;
      globe.material = this.lanternGlowMat;
      globe.isPickable = false;
      this.lanternRoots.push(root);
    }
  }

  setTimeOfDay(mode: TimeOfDay): void {
    if (mode === 'day') {
      this.lanternGlowMat.emissiveColor.set(1.45, 1.08, 0.52);
      this.shaftMat.alpha = 0.09;
      this.shaftMat.emissiveColor.set(1.0, 0.95, 0.78);
    } else if (mode === 'sunset') {
      this.lanternGlowMat.emissiveColor.set(2.35, 1.42, 0.55);
      this.shaftMat.alpha = 0.19;
      this.shaftMat.emissiveColor.set(1.0, 0.68, 0.34);
    } else {
      // Bright glowing golden lanterns feeding HDR Bloom at night!
      this.lanternGlowMat.emissiveColor.set(3.2, 2.05, 0.72);
      this.shaftMat.alpha = 0.0;
    }
  }

  update(dt: number, focusX: number, focusY: number, focusZ: number, terrain: TerrainManager): void {
    this.time += dt;

    // Keep volumetric light shafts & ambient pollen gently anchored around active camera/player
    this.shaftRoot.position.set(focusX, focusY - 8, focusZ);
    this.shaftRoot.rotation.y = Math.sin(this.time * 0.08) * 0.08;
    if (this.ambientMotes) {
      this.ambientMotes.emitter = new Vector3(focusX, focusY + 6, focusZ);
    }

    this.lanternPollTimer += dt;
    if (this.lanternPollTimer >= 0.6) {
      this.lanternPollTimer = 0;
      this.buildLandmarkLanterns(this.origin, terrain, false);
    }
  }

  dispose(): void {
    this.ambientMotes?.dispose();
    for (const r of this.lanternRoots) r.dispose();
    this.shaftRoot.dispose();
    this.lanternGlowMat.dispose();
    this.lanternPostMat.dispose();
    this.shaftMat.dispose();
  }

  private initAmbientPollen(): void {
    const motes = new ParticleSystem('ambient_motes_ps', 120, this.scene);
    motes.particleTexture = this.textures.mistSprite;
    motes.emitter = new Vector3(0, 6, 0);
    motes.minEmitBox = new Vector3(-36, -6, -36);
    motes.maxEmitBox = new Vector3(36, 18, 36);
    motes.color1 = new Color4(1.0, 0.96, 0.82, 0.24);
    motes.color2 = new Color4(0.95, 0.98, 0.88, 0.16);
    motes.colorDead = new Color4(1.0, 0.95, 0.8, 0.0);
    motes.minSize = 0.08;
    motes.maxSize = 0.22;
    motes.minLifeTime = 3.5;
    motes.maxLifeTime = 6.5;
    motes.emitRate = 22;
    motes.direction1 = new Vector3(-0.6, -0.15, -0.6);
    motes.direction2 = new Vector3(0.6, 0.35, 0.6);
    motes.gravity = new Vector3(0, -0.02, 0);
    motes.blendMode = ParticleSystem.BLENDMODE_ADD;
    motes.start();
    this.ambientMotes = motes;
  }

  private geoOffset(origin: WorldOrigin, lat: number, lon: number, offsets: Array<[number, number]>): Array<[number, number]> {
    const p = geoToGame({ lat, lon }, origin);
    return offsets.map(([dx, dz]) => [p.x + dx, p.z + dz]);
  }
}
