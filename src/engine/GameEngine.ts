import type { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import type { IShadowLight } from '@babylonjs/core/Lights/shadowLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { Scene } from '@babylonjs/core/scene';
import type { GraphicsPreset } from '../world/types';
import { createGameRenderer, type RendererBackend } from './Renderer';

export interface PresetConfig {
  hardwareScaling: number;
  shadowMapSize: number; // 0 = disabled
  fogStart: number;
  fogEnd: number;
  maxActiveRadiusChunks: number;
  vegetationDensity: number;
}

export const GRAPHICS_PRESETS: Record<GraphicsPreset, PresetConfig> = {
  low: {
    hardwareScaling: 1.25,
    shadowMapSize: 0,
    fogStart: 180,
    fogEnd: 650,
    maxActiveRadiusChunks: 1,
    vegetationDensity: 0.35,
  },
  medium: {
    hardwareScaling: 1.0,
    shadowMapSize: 1024,
    fogStart: 260,
    fogEnd: 950,
    maxActiveRadiusChunks: 2,
    vegetationDensity: 0.7,
  },
  high: {
    hardwareScaling: 1.0,
    shadowMapSize: 2048,
    fogStart: 360,
    fogEnd: 1350,
    maxActiveRadiusChunks: 3,
    vegetationDensity: 1.0,
  },
};

export class GameEngine {
  readonly canvas: HTMLCanvasElement;
  readonly engine: AbstractEngine;
  readonly backend: RendererBackend;
  readonly backendDescription: string;
  readonly scene: Scene;
  readonly sunLight: DirectionalLight;
  readonly hemiLight: HemisphericLight;
  shadowGenerator: ShadowGenerator | null = null;
  private skyDome;
  private currentPreset: GraphicsPreset = 'medium';
  private sunOffset = new Vector3(140, 210, 120);

  private constructor(
    canvas: HTMLCanvasElement,
    engine: AbstractEngine,
    backend: RendererBackend,
    backendDescription: string
  ) {
    this.canvas = canvas;
    this.engine = engine;
    this.backend = backend;
    this.backendDescription = backendDescription;

    this.scene = new Scene(engine);
    this.scene.clearColor = new Color4(0.62, 0.79, 0.91, 1.0);
    this.scene.ambientColor = new Color3(0.32, 0.36, 0.4);
    this.scene.fogMode = Scene.FOGMODE_LINEAR;
    this.scene.fogColor = new Color3(0.76, 0.85, 0.92);
    this.scene.fogStart = 260;
    this.scene.fogEnd = 950;

    // Sky hemisphere fill
    this.hemiLight = new HemisphericLight('hemiLight', new Vector3(0, 1, 0), this.scene);
    this.hemiLight.diffuse = new Color3(0.84, 0.92, 1.0);
    this.hemiLight.groundColor = new Color3(0.34, 0.37, 0.3);
    this.hemiLight.intensity = 0.85;

    // Tropical daylight directional sun
    this.sunLight = new DirectionalLight('sunLight', new Vector3(-0.55, -0.82, -0.45), this.scene);
    this.sunLight.position = this.sunOffset.clone();
    this.sunLight.diffuse = new Color3(1.0, 0.95, 0.86);
    this.sunLight.specular = new Color3(0.95, 0.92, 0.84);
    this.sunLight.intensity = 2.0;
    this.sunLight.shadowMinZ = 20;
    this.sunLight.shadowMaxZ = 620;
    this.sunLight.autoCalcShadowZBounds = false;
    this.sunLight.shadowOrthoScale = 0.6;

    // Subtle unlit sky dome for horizon continuity
    this.skyDome = CreateSphere('skyDome', { diameter: 2400, segments: 18, sideOrientation: 1 }, this.scene);
    const skyMat = new StandardMaterial('skyDomeMat', this.scene);
    skyMat.disableLighting = true;
    skyMat.emissiveColor = new Color3(0.55, 0.77, 0.93);
    skyMat.fogEnabled = false;
    skyMat.backFaceCulling = false;
    this.skyDome.material = skyMat;
    this.skyDome.infiniteDistance = true;
    this.skyDome.isPickable = false;

    this.applyPreset('medium');
    window.addEventListener('resize', this.handleResize);
  }

  static async create(canvas: HTMLCanvasElement): Promise<GameEngine> {
    const res = await createGameRenderer(canvas);
    return new GameEngine(canvas, res.engine, res.backend, res.description);
  }

  get preset(): GraphicsPreset {
    return this.currentPreset;
  }

  get presetConfig(): PresetConfig {
    return GRAPHICS_PRESETS[this.currentPreset];
  }

  applyPreset(preset: GraphicsPreset): void {
    this.currentPreset = preset;
    const cfg = GRAPHICS_PRESETS[preset];
    this.engine.setHardwareScalingLevel(cfg.hardwareScaling);
    this.scene.fogStart = cfg.fogStart;
    this.scene.fogEnd = cfg.fogEnd;

    if (this.shadowGenerator) {
      this.shadowGenerator.dispose();
      this.shadowGenerator = null;
    }
    if (cfg.shadowMapSize > 0) {
      const sg = new ShadowGenerator(cfg.shadowMapSize, this.sunLight as IShadowLight);
      sg.useBlurExponentialShadowMap = false;
      sg.usePercentageCloserFiltering = true;
      sg.filteringQuality = preset === 'high' ? ShadowGenerator.QUALITY_HIGH : ShadowGenerator.QUALITY_LOW;
      sg.bias = 0.0007;
      sg.normalBias = 0.04;
      this.shadowGenerator = sg;
    }
  }

  updateFocus(targetPos: Vector3): void {
    this.sunLight.position.copyFrom(targetPos).addInPlace(this.sunOffset);
    this.sunLight.setDirectionToTarget(targetPos);
    this.skyDome.position.copyFrom(targetPos);
  }

  getDrawCallEstimate(): number {
    return this.scene.getActiveMeshes().length;
  }

  getFps(): number {
    return Math.round(this.engine.getFps());
  }

  dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    this.shadowGenerator?.dispose();
    this.scene.dispose();
    this.engine.dispose();
  }

  private handleResize = (): void => {
    this.engine.resize();
  };
}
