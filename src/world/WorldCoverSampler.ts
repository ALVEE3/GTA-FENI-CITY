import type { WorldCoverMeta } from './types';

/**
 * Loads the lossless 10 m ESA WorldCover 2021 raster (`terrain/worldcover.png`) once
 * into a compact Uint8Array for fast biome tinting and satellite-accurate tree/forest placement.
 *
 * Class codes (ESA WorldCover v200):
 *  10 Tree cover | 20 Shrubland | 30 Grassland | 40 Cropland (paddy)
 *  50 Built-up   | 60 Bare/sand | 80 Permanent water | 90 Herbaceous wetland
 */
export class WorldCoverSampler {
  private readonly meta: WorldCoverMeta;
  private readonly data: Uint8Array;
  private readonly width: number;
  private readonly height: number;

  private constructor(meta: WorldCoverMeta, data: Uint8Array) {
    this.meta = meta;
    this.data = data;
    this.width = meta.width;
    this.height = meta.height;
  }

  static async load(baseUrl: string): Promise<WorldCoverSampler | null> {
    try {
      const metaRes = await fetch(`${baseUrl}terrain/worldcover-meta.json`);
      if (!metaRes.ok) return null;
      const meta = (await metaRes.json()) as WorldCoverMeta;

      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to load worldcover.png'));
        el.src = `${baseUrl}${meta.file}`;
      });

      const canvas = document.createElement('canvas');
      canvas.width = meta.width;
      canvas.height = meta.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, meta.width, meta.height);
      const rgba = ctx.getImageData(0, 0, meta.width, meta.height).data;
      const data = new Uint8Array(meta.width * meta.height);
      for (let i = 0; i < data.length; i++) {
        data[i] = rgba[i * 4];
      }
      return new WorldCoverSampler(meta, data);
    } catch (err) {
      console.warn('[WorldCoverSampler] Optional 10 m WorldCover unavailable, using procedural grass:', err);
      return null;
    }
  }

  sampleClass(x: number, z: number): number {
    const u = (x - this.meta.minGameX) / (this.meta.maxGameX - this.meta.minGameX);
    const v = (z - this.meta.minGameZ) / (this.meta.maxGameZ - this.meta.minGameZ);
    if (u < 0 || u >= 1 || v < 0 || v >= 1) return 0;
    const col = Math.min(this.width - 1, Math.floor(u * this.width));
    const row = Math.min(this.height - 1, Math.floor(v * this.height));
    return this.data[row * this.width + col];
  }

  /**
   * Fraction of nearby 3x3 cells (30 m x 30 m window) classified as real tree cover (10).
   */
  sampleTreeCoverFraction(x: number, z: number): number {
    const step = this.meta.pixelSizeMeters;
    let hits = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (this.sampleClass(x + dx * step, z + dz * step) === 10) hits++;
      }
    }
    return hits / 9;
  }

  /**
   * Smoothly blended RGB terrain tint matching real satellite land cover (neutral pale ground texture multiplier).
   */
  sampleBiomeTint(x: number, z: number): [number, number, number] {
    const step = this.meta.pixelSizeMeters * 1.4;
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cls = this.sampleClass(x + dx * step, z + dz * step);
        const weight = dx === 0 && dz === 0 ? 2.0 : 1.0;
        let cr = 0.56;
        let cg = 0.66;
        let cb = 0.4;
        switch (cls) {
          case 10: // Tree cover / village homestead forest floor
            cr = 0.28; cg = 0.46; cb = 0.22; break;
          case 20: // Shrubland
            cr = 0.42; cg = 0.55; cb = 0.29; break;
          case 30: // Grassland / meadow
            cr = 0.42; cg = 0.6; cb = 0.31; break;
          case 40: // Cropland / golden-green Bangladesh paddy field
            cr = 0.63; cg = 0.63; cb = 0.33; break;
          case 50: // Built-up urban earth/concrete
            cr = 0.58; cg = 0.56; cb = 0.51; break;
          case 60: // Bare / river char sand
            cr = 0.72; cg = 0.64; cb = 0.48; break;
          case 80: // Permanent water bed
            cr = 0.2; cg = 0.36; cb = 0.42; break;
          case 90: // Herbaceous wetland
            cr = 0.32; cg = 0.49; cb = 0.36; break;
          default:
            continue;
        }
        r += cr * weight;
        g += cg * weight;
        b += cb * weight;
        count += weight;
      }
    }
    if (count === 0) return [0.56, 0.66, 0.4];
    return [r / count, g / count, b / count];
  }
}
