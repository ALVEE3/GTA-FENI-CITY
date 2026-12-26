import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import { ParticleSystem } from '@babylonjs/core/Particles/particleSystem';
import type { Scene } from '@babylonjs/core/scene';
import type { TimeOfDay } from '../engine/GameEngine';
import { geoToGame } from './GeoCoordinates';
import type { ProceduralTextures } from './ProceduralTextures';
import type { TerrainManager } from './TerrainManager';
import type { WorldOrigin } from './types';

/** Real OSM-verified waterfall / sluice node in Feni Sadar */
export const SELONIA_WATERFALL_GEO = { lat: 23.0564623, lon: 91.4395611 };

/**
 * Orchestrates atmospheric AAA real-time effects across Feni Sadar:
 *  - Displacement-carved cracked-rock cliff waterfall + foaming flow-map cascade + plunge pool
 *    at real OSM node/1848936691 (Selonia River Link Canal Waterfall!)
 *  - Particle systems: billowing waterfall mist + arcing water spray droplets + sunlit pollen motes
 *  - Volumetric lighting: sun-aligned additive god-ray light shafts drifting over canopies & mist
 *  - Emissive + bloom lanterns: glowing heritage lamps & bollards at Town Centre, Dighi ghats,
 *    Shaheed Minar, Boddhobhumi, Feni Junction, Kazirbag Eco Park, and Mohammad Ali Mosque!
 */
export class EffectsManager {
  private readonly scene: Scene;
  private readonly lanternGlowMat: StandardMaterial;
  private readonly lanternPostMat: PBRMaterial;
  private readonly shaftMat: StandardMaterial;
  private readonly shaftRoot: TransformNode;
  private readonly shaftMeshes: Mesh[] = [];
  private readonly fallFoamMat: PBRMaterial;
  private readonly fallPoolMat: PBRMaterial;
  private readonly rockMat: PBRMaterial;
  private readonly mossMat: PBRMaterial;
  private readonly lanternRoots: TransformNode[] = [];
  private readonly builtLanternIndices = new Set<number>();
  private readonly origin: WorldOrigin;
  private lanternPollTimer = 0;
  private readonly mistSystems: ParticleSystem[] = [];
  private ambientMotes: ParticleSystem | null = null;
  private fallBuilt = false;
  private fallX = 0;
  private fallZ = 0;
  private time = 0;
  private readonly textures: ProceduralTextures;

  constructor(scene: Scene, origin: WorldOrigin, textures: ProceduralTextures) {
    this.scene = scene;
    this.origin = origin;
    this.textures = textures;

    const wfGame = geoToGame(SELONIA_WATERFALL_GEO, origin);
    this.fallX = wfGame.x;
    this.fallZ = wfGame.z;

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

    this.fallFoamMat = new PBRMaterial('wf_foamMat', scene);
    this.fallFoamMat.albedoTexture = textures.waterFoam;
    this.fallFoamMat.emissiveColor = new Color3(0.28, 0.36, 0.42);
    this.fallFoamMat.roughness = 0.28;
    this.fallFoamMat.alpha = 0.92;
    this.fallFoamMat.backFaceCulling = false;

    this.fallPoolMat = new PBRMaterial('wf_poolMat', scene);
    this.fallPoolMat.albedoTexture = textures.waterAlbedo;
    this.fallPoolMat.bumpTexture = textures.waterNormalA;
    this.fallPoolMat.bumpTexture.level = 0.55;
    this.fallPoolMat.roughness = 0.12;
    this.fallPoolMat.metallic = 0.25;
    this.fallPoolMat.alpha = 0.9;

    this.rockMat = new PBRMaterial('wf_rockMat', scene);
    this.rockMat.albedoTexture = textures.rockAlbedo;
    this.rockMat.bumpTexture = textures.rockNormal;
    this.rockMat.bumpTexture.level = 1.25;
    this.rockMat.roughness = 0.92;
    this.rockMat.metallic = 0.04;

    this.mossMat = new PBRMaterial('wf_mossMat', scene);
    this.mossMat.albedoTexture = textures.mossAlbedo;
    this.mossMat.bumpTexture = textures.mossNormal;
    this.mossMat.bumpTexture.level = 0.9;
    this.mossMat.roughness = 0.95;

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
      // Shaheed Minar & Rajajhir Dighi promenade/ghat
      ...this.geoOffset(origin, 23.010256, 91.399299, [[-12, 8], [12, 8], [-12, -8], [12, -8]]),
      ...this.geoOffset(origin, 23.01118, 91.40025, [[-9, -4], [9, -4], [0, -14]]),
      // Bijoy Singh Dighi Ghat & Circuit House forecourt
      ...this.geoOffset(origin, 23.00446, 91.3792, [[-12, -4], [12, -4]]),
      ...this.geoOffset(origin, 23.005097, 91.379564, [[-8, 12], [8, 12]]),
      // Feni Junction & Pilot School
      ...this.geoOffset(origin, 23.013104, 91.403182, [[-12, 10], [0, 12], [12, 10]]),
      // Kazirbag Eco Park gate & paths
      ...this.geoOffset(origin, 23.041339, 91.42365, [[-10, 21], [4, 21], [18, -16], [28, -68]]),
      // Mohammad Ali Chowdhury Mosque gateway & courtyard
      ...this.geoOffset(origin, 23.059656, 91.341245, [[-5, 11], [5, 11], [-9, 4], [9, 4]]),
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

  /** Ensure real OSM Selonia River Link Canal Waterfall showcase is built when player enters its region */
  ensureWaterfall(terrain: TerrainManager, playerX: number, playerZ: number): void {
    const dist = Math.hypot(playerX - this.fallX, playerZ - this.fallZ);
    if (dist > 1400 || this.fallBuilt) return;
    const ck = `${Math.floor(this.fallX / 512)}_${Math.floor(this.fallZ / 512)}`;
    if (!terrain.hasChunk(ck)) return;
    this.fallBuilt = true;

    const gy = terrain.sampleHeight(this.fallX, this.fallZ);
    const root = new TransformNode('wf_root', this.scene);
    root.position.set(this.fallX, gy, this.fallZ);

    // Cracked-rock displacement-subdivided cliff wall & mossy boulders framing the waterfall cascade
    const cliff = CreateBox('wf_cliff_back', { width: 32, height: 11.5, depth: 12 }, this.scene);
    cliff.increaseVertices(8);
    const cPos = cliff.getVerticesData('position');
    if (cPos) {
      for (let k = 0; k < cPos.length; k += 3) {
        const vx = cPos[k];
        const vy = cPos[k + 1];
        const vz = cPos[k + 2];
        const ridge = Math.sin(vx * 0.42 + vy * 0.55) * 0.72 + Math.cos(vy * 0.9 - vz * 0.35) * 0.45;
        if (vz > 0) cPos[k + 2] += ridge * 1.1;
        cPos[k] += Math.sin(vy * 0.6 + vz * 0.3) * 0.38;
        cPos[k + 1] += Math.cos(vx * 0.35) * 0.28;
      }
      cliff.setVerticesData('position', cPos, false);
      const cIdx = cliff.getIndices();
      if (cIdx) {
        const cNorm = new Float32Array(cPos.length);
        VertexData.ComputeNormals(cPos, cIdx, cNorm);
        cliff.setVerticesData('normal', cNorm, false);
      }
    }
    cliff.parent = root;
    cliff.position.set(0, 4.8, -6.5);
    cliff.material = this.rockMat;
    cliff.receiveShadows = true;

    for (const [bx, by, bz, sx, sy, sz] of [
      [-12, 3.2, 1.5, 8.5, 7.2, 8.5],
      [12.5, 3.5, 1.8, 9.0, 7.8, 8.2],
      [-8, 0.8, 6.2, 4.4, 2.2, 3.8],
      [8.5, 0.9, 6.8, 4.8, 2.5, 4.0],
      [-2.5, 8.2, -3.2, 7.5, 2.6, 5.2],
      [3.5, 8.0, -3.0, 7.0, 2.4, 5.0],
    ]) {
      const b = CreateSphere(`wf_boulder_${bx}_${bz}`, { diameter: 1, segments: 10 }, this.scene);
      b.parent = root;
      b.scaling.set(sx, sy, sz);
      b.position.set(bx, by, bz);
      b.material = by > 6 ? this.mossMat : this.rockMat;
      b.receiveShadows = true;
    }

    // Cascading flow-map waterfall sheet plunging 8.2 m into plunge pool
    const sheet = CreatePlane('wf_cascade', { width: 12.5, height: 8.8 }, this.scene);
    sheet.parent = root;
    sheet.position.set(0, 4.6, 0.35);
    sheet.rotation.x = -0.18;
    sheet.material = this.fallFoamMat;

    // Upper crest spill & mossy ledge lip
    const crest = CreatePlane('wf_crest', { width: 12.5, height: 5.5 }, this.scene);
    crest.parent = root;
    crest.position.set(0, 8.9, -2.5);
    crest.rotation.x = Math.PI * 0.5;
    crest.material = this.fallFoamMat;

    // Rippled reflective plunge pool
    const pool = CreateCylinder('wf_pool', { height: 0.28, diameter: 28, tessellation: 24 }, this.scene);
    pool.parent = root;
    pool.position.set(0, 0.24, 6.8);
    pool.material = this.fallPoolMat;

    // Particle System 1: Billowing rising mist clouds under the falls
    const mist = new ParticleSystem('wf_mist_ps', 280, this.scene);
    mist.particleTexture = this.textures.mistSprite;
    mist.emitter = new Vector3(this.fallX, gy + 0.9, this.fallZ + 2.2);
    mist.minEmitBox = new Vector3(-5.8, -0.3, -1.2);
    mist.maxEmitBox = new Vector3(5.8, 0.8, 1.8);
    mist.color1 = new Color4(0.92, 0.96, 1.0, 0.36);
    mist.color2 = new Color4(0.84, 0.92, 0.98, 0.28);
    mist.colorDead = new Color4(0.85, 0.92, 0.98, 0.0);
    mist.minSize = 2.6;
    mist.maxSize = 6.2;
    mist.minLifeTime = 1.6;
    mist.maxLifeTime = 3.2;
    mist.emitRate = 75;
    mist.direction1 = new Vector3(-1.4, 2.2, 1.8);
    mist.direction2 = new Vector3(1.4, 4.2, 3.6);
    mist.gravity = new Vector3(0, -0.4, 0);
    mist.blendMode = ParticleSystem.BLENDMODE_STANDARD;
    mist.start();
    this.mistSystems.push(mist);

    // Particle System 2: Fine arcing water spray droplets splashing outward
    const spray = new ParticleSystem('wf_spray_ps', 220, this.scene);
    spray.particleTexture = this.textures.mistSprite;
    spray.emitter = new Vector3(this.fallX, gy + 0.7, this.fallZ + 1.4);
    spray.minEmitBox = new Vector3(-5.5, 0, -0.5);
    spray.maxEmitBox = new Vector3(5.5, 0.5, 0.8);
    spray.color1 = new Color4(0.96, 0.99, 1.0, 0.65);
    spray.color2 = new Color4(0.82, 0.93, 1.0, 0.45);
    spray.colorDead = new Color4(0.85, 0.95, 1.0, 0.0);
    spray.minSize = 0.28;
    spray.maxSize = 0.72;
    spray.minLifeTime = 0.55;
    spray.maxLifeTime = 1.25;
    spray.emitRate = 110;
    spray.direction1 = new Vector3(-2.4, 3.4, 2.6);
    spray.direction2 = new Vector3(2.4, 5.8, 5.0);
    spray.gravity = new Vector3(0, -9.8, 0);
    spray.start();
    this.mistSystems.push(spray);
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
    // Animate waterfall cascade flow sheet downward rapidly
    this.textures.waterFoam.vOffset = (this.textures.waterFoam.vOffset + dt * 0.85) % 1;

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
    this.ensureWaterfall(terrain, focusX, focusZ);
  }

  dispose(): void {
    for (const ps of this.mistSystems) ps.dispose();
    this.ambientMotes?.dispose();
    for (const r of this.lanternRoots) r.dispose();
    this.shaftRoot.dispose();
    this.lanternGlowMat.dispose();
    this.lanternPostMat.dispose();
    this.shaftMat.dispose();
    this.fallFoamMat.dispose();
    this.fallPoolMat.dispose();
    this.rockMat.dispose();
    this.mossMat.dispose();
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
