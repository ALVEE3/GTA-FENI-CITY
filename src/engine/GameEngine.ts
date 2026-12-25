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

export type TimeOfDay = 'day' | 'sunset' | 'night';

const TIME_CONFIGS: Record<
  TimeOfDay,
  {
    label: string;
    fog: [number, number, number];
    zenith: [number, number, number];
    horizon: [number, number, number];
    sunDiff: [number, number, number];
    sunInt: number;
    sunOffset: [number, number, number];
    hemiSky: [number, number, number];
    hemiGround: [number, number, number];
    hemiInt: number;
  }
> = {
  day: {
    label: 'Daylight',
    fog: [0.76, 0.85, 0.92],
    zenith: [0.2, 0.46, 0.76],
    horizon: [0.76, 0.85, 0.92],
    sunDiff: [1.0, 0.95, 0.86],
    sunInt: 2.4,
    sunOffset: [140, 210, 120],
    hemiSky: [0.84, 0.92, 1.0],
    hemiGround: [0.34, 0.37, 0.3],
    hemiInt: 0.7,
  },
  sunset: {
    label: 'Golden Hour',
    fog: [0.86, 0.62, 0.49],
    zenith: [0.24, 0.31, 0.56],
    horizon: [0.92, 0.61, 0.42],
    sunDiff: [1.0, 0.71, 0.44],
    sunInt: 1.85,
    sunOffset: [-190, 68, 120],
    hemiSky: [0.95, 0.72, 0.56],
    hemiGround: [0.28, 0.24, 0.26],
    hemiInt: 0.68,
  },
  night: {
    label: 'Night',
    fog: [0.06, 0.09, 0.16],
    zenith: [0.02, 0.04, 0.09],
    horizon: [0.07, 0.11, 0.2],
    sunDiff: [0.46, 0.56, 0.82],
    sunInt: 0.45,
    sunOffset: [90, 170, -130],
    hemiSky: [0.16, 0.23, 0.4],
    hemiGround: [0.06, 0.07, 0.1],
    hemiInt: 0.42,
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
  private currentTimeOfDay: TimeOfDay = 'day';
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
    this.scene.ambientColor = new Color3(0.28, 0.31, 0.35);
    this.scene.fogMode = Scene.FOGMODE_LINEAR;
    this.scene.fogColor = new Color3(0.76, 0.85, 0.92);
    this.scene.fogStart = 260;
    this.scene.fogEnd = 950;

    // Sky hemisphere fill
    this.hemiLight = new HemisphericLight('hemiLight', new Vector3(0, 1, 0), this.scene);
    this.hemiLight.diffuse = new Color3(0.84, 0.92, 1.0);
    this.hemiLight.groundColor = new Color3(0.34, 0.37, 0.3);
    this.hemiLight.intensity = 0.7;

    // Tropical daylight directional sun with tight metric shadow frustum around player/camera
    this.sunLight = new DirectionalLight('sunLight', new Vector3(-0.55, -0.82, -0.45), this.scene);
    this.sunLight.position = this.sunOffset.clone();
    this.sunLight.diffuse = new Color3(1.0, 0.95, 0.86);
    this.sunLight.specular = new Color3(0.95, 0.92, 0.84);
    this.sunLight.intensity = 2.4;
    this.sunLight.shadowMinZ = 20;
    this.sunLight.shadowMaxZ = 480;
    this.sunLight.autoCalcShadowZBounds = false;
    this.sunLight.autoUpdateExtends = false;
    this.sunLight.shadowFrustumSize = 190;
    this.sunLight.orthoLeft = -95;
    this.sunLight.orthoRight = 95;
    this.sunLight.orthoTop = 95;
    this.sunLight.orthoBottom = -95;

    // Atmospheric daylight gradient sky dome via vertex colors (identical on WebGPU & WebGL 2)
    this.skyDome = CreateSphere('skyDome', { diameter: 2600, segments: 24, sideOrientation: 1 }, this.scene);
    const skyPos = this.skyDome.getVerticesData('position')!;
    const skyColors = new Float32Array((skyPos.length / 3) * 4);
    for (let i = 0; i < skyPos.length / 3; i++) {
      const ny = Math.max(0, Math.min(1, skyPos[i * 3 + 1] / 1300)); // 0 at horizon, 1 at zenith
      // Blend from humid lowland horizon haze (0.76, 0.85, 0.92) -> mid sky -> deep azure zenith (0.20, 0.46, 0.76)
      const t = Math.pow(ny, 0.6);
      skyColors[i * 4] = 0.76 * (1 - t) + 0.2 * t;
      skyColors[i * 4 + 1] = 0.85 * (1 - t) + 0.46 * t;
      skyColors[i * 4 + 2] = 0.92 * (1 - t) + 0.76 * t;
      skyColors[i * 4 + 3] = 1.0;
    }
    this.skyDome.setVerticesData('color', skyColors, true);
    this.skyDome.useVertexColors = true;
    const skyMat = new StandardMaterial('skyDomeMat', this.scene);
    skyMat.disableLighting = true;
    skyMat.diffuseColor = Color3.Black();
    skyMat.specularColor = Color3.Black();
    skyMat.emissiveColor = Color3.White();
    skyMat.fogEnabled = false;
    skyMat.backFaceCulling = false;
    this.skyDome.material = skyMat;
    this.skyDome.infiniteDistance = false;
    this.skyDome.isPickable = false;

    this.applyPreset('medium');
    window.addEventListener('resize', this.handleResize);
  }

  static async create(canvas: HTMLCanvasElement): Promise<GameEngine> {
    const res = await createGameRenderer(canvas);
    return new GameEngine(canvas, res.engine, res.backend, res.description);
  }

  get timeOfDay(): TimeOfDay {
    return this.currentTimeOfDay;
  }

  cycleTimeOfDay(): string {
    const next: TimeOfDay =
      this.currentTimeOfDay === 'day' ? 'sunset' : this.currentTimeOfDay === 'sunset' ? 'night' : 'day';
    this.setTimeOfDay(next);
    return TIME_CONFIGS[next].label;
  }

  setTimeOfDay(mode: TimeOfDay): void {
    this.currentTimeOfDay = mode;
    const cfg = TIME_CONFIGS[mode];
    this.scene.fogColor.set(cfg.fog[0], cfg.fog[1], cfg.fog[2]);
    this.scene.clearColor.set(cfg.horizon[0], cfg.horizon[1], cfg.horizon[2], 1.0);
    this.sunLight.diffuse.set(cfg.sunDiff[0], cfg.sunDiff[1], cfg.sunDiff[2]);
    this.sunLight.intensity = cfg.sunInt;
    this.sunOffset.set(cfg.sunOffset[0], cfg.sunOffset[1], cfg.sunOffset[2]);
    this.hemiLight.diffuse.set(cfg.hemiSky[0], cfg.hemiSky[1], cfg.hemiSky[2]);
    this.hemiLight.groundColor.set(cfg.hemiGround[0], cfg.hemiGround[1], cfg.hemiGround[2]);
    this.hemiLight.intensity = cfg.hemiInt;

    const skyPos = this.skyDome.getVerticesData('position')!;
    const skyColors = new Float32Array((skyPos.length / 3) * 4);
    for (let i = 0; i < skyPos.length / 3; i++) {
      const ny = Math.max(0, Math.min(1, skyPos[i * 3 + 1] / 1300));
      const t = Math.pow(ny, 0.6);
      skyColors[i * 4] = cfg.horizon[0] * (1 - t) + cfg.zenith[0] * t;
      skyColors[i * 4 + 1] = cfg.horizon[1] * (1 - t) + cfg.zenith[1] * t;
      skyColors[i * 4 + 2] = cfg.horizon[2] * (1 - t) + cfg.zenith[2] * t;
      skyColors[i * 4 + 3] = 1.0;
    }
    this.skyDome.setVerticesData('color', skyColors, true);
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
      sg.bias = 0.0005;
      sg.normalBias = 0.03;
      sg.setDarkness(0.25);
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
