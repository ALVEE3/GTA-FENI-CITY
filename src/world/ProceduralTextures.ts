import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture';
import type { Scene } from '@babylonjs/core/scene';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Deterministic seamless tileable value noise in [0, 1] */
function makeTileNoise(period: number, seed: number): (u: number, v: number) => number {
  const rand = mulberry32(seed);
  const grid = new Float32Array(period * period);
  for (let i = 0; i < grid.length; i++) grid[i] = rand();
  return (u: number, v: number) => {
    const x = ((u % 1) + 1) % 1 * period;
    const y = ((v % 1) + 1) % 1 * period;
    const x0 = Math.floor(x) % period;
    const y0 = Math.floor(y) % period;
    const x1 = (x0 + 1) % period;
    const y1 = (y0 + 1) % period;
    const fx = x - Math.floor(x);
    const fy = y - Math.floor(y);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const v00 = grid[y0 * period + x0];
    const v10 = grid[y0 * period + x1];
    const v01 = grid[y1 * period + x0];
    const v11 = grid[y1 * period + x1];
    return (v00 * (1 - sx) + v10 * sx) * (1 - sy) + (v01 * (1 - sx) + v11 * sx) * sy;
  };
}

/** Converts a scalar height buffer [0, 1] into a tileable tangent-space RGB normal map */
function writeNormalFromHeight(
  ctx: CanvasRenderingContext2D,
  height: Float32Array,
  size: number,
  strength: number
): void {
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const hAt = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (hAt(x + 1, y) - hAt(x - 1, y)) * strength;
      const dy = (hAt(x, y + 1) - hAt(x, y - 1)) * strength;
      const nx = -dx;
      const ny = -dy;
      const nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      const idx = (y * size + x) * 4;
      d[idx] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      d[idx + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      d[idx + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Shared procedural PBR texture library (albedo + tangent-space normal/bump + alpha-cutout
 * botanical cards + water flow ripples + particle sprites). Zero external copyrighted files.
 */
export class ProceduralTextures {
  readonly rockAlbedo: DynamicTexture;
  readonly rockNormal: DynamicTexture;
  readonly barkAlbedo: DynamicTexture;
  readonly barkNormal: DynamicTexture;
  readonly woodAlbedo: DynamicTexture;
  readonly woodNormal: DynamicTexture;
  readonly mossAlbedo: DynamicTexture;
  readonly mossNormal: DynamicTexture;
  readonly leafCard: DynamicTexture;
  readonly palmCard: DynamicTexture;
  readonly fernCard: DynamicTexture;
  readonly vineCard: DynamicTexture;
  readonly waterAlbedo: DynamicTexture;
  readonly waterNormalA: DynamicTexture;
  readonly waterNormalB: DynamicTexture;
  readonly waterFoam: DynamicTexture;
  readonly mistSprite: DynamicTexture;
  readonly shaftTex: DynamicTexture;

  constructor(scene: Scene) {
    const rock = this.buildCrackedRock(scene, 256);
    this.rockAlbedo = rock.albedo;
    this.rockNormal = rock.normal;

    const bark = this.buildBark(scene, 256);
    this.barkAlbedo = bark.albedo;
    this.barkNormal = bark.normal;

    const wood = this.buildWoodGrain(scene, 256);
    this.woodAlbedo = wood.albedo;
    this.woodNormal = wood.normal;

    const moss = this.buildMoss(scene, 256);
    this.mossAlbedo = moss.albedo;
    this.mossNormal = moss.normal;

    this.leafCard = this.buildLeafClusterCard(scene, 256);
    this.palmCard = this.buildPalmFrondCard(scene, 256);
    this.fernCard = this.buildFernCard(scene, 256);
    this.vineCard = this.buildVineCard(scene, 256);

    const water = this.buildWaterFlowSet(scene, 256);
    this.waterAlbedo = water.albedo;
    this.waterNormalA = water.normalA;
    this.waterNormalB = water.normalB;
    this.waterFoam = water.foam;

    this.mistSprite = this.buildMistSprite(scene, 128);
    this.shaftTex = this.buildShaftTexture(scene, 128);
  }

  dispose(): void {
    [
      this.rockAlbedo, this.rockNormal,
      this.barkAlbedo, this.barkNormal,
      this.woodAlbedo, this.woodNormal,
      this.mossAlbedo, this.mossNormal,
      this.leafCard, this.palmCard, this.fernCard, this.vineCard,
      this.waterAlbedo, this.waterNormalA, this.waterNormalB, this.waterFoam,
      this.mistSprite, this.shaftTex,
    ].forEach((t) => t.dispose());
  }

  private mkTex(scene: Scene, name: string, size: number, hasAlpha = false): DynamicTexture {
    const dt = new DynamicTexture(name, { width: size, height: size }, scene, true);
    dt.wrapU = 1;
    dt.wrapV = 1;
    dt.hasAlpha = hasAlpha;
    return dt;
  }

  /** Voronoi fracture cracks + sedimentary strata + mineral grain + matching normal map */
  private buildCrackedRock(scene: Scene, size: number): { albedo: DynamicTexture; normal: DynamicTexture } {
    const albedo = this.mkTex(scene, 'proc_rock_alb', size);
    const normal = this.mkTex(scene, 'proc_rock_nrm', size);
    const n1 = makeTileNoise(8, 101);
    const n2 = makeTileNoise(16, 103);
    const n3 = makeTileNoise(32, 107);
    const rand = mulberry32(404);
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < 24; i++) pts.push([rand(), rand()]);

    const height = new Float32Array(size * size);
    const ctx = albedo.getContext() as unknown as CanvasRenderingContext2D;
    const img = ctx.createImageData(size, size);
    const d = img.data;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        // Tileable Voronoi edge distance (cracked rock fissures!)
        let d1 = 99;
        let d2 = 99;
        for (let i = 0; i < pts.length; i++) {
          let dx = Math.abs(u - pts[i][0]);
          let dy = Math.abs(v - pts[i][1]);
          if (dx > 0.5) dx = 1 - dx;
          if (dy > 0.5) dy = 1 - dy;
          const dist = Math.hypot(dx, dy);
          if (dist < d1) {
            d2 = d1;
            d1 = dist;
          } else if (dist < d2) {
            d2 = dist;
          }
        }
        const edge = Math.min(1, (d2 - d1) * 14.0);
        const strata = 0.5 + 0.5 * Math.sin((v * 14.0 + n1(u, v) * 2.2) * Math.PI);
        const grain = n1(u, v) * 0.45 + n2(u, v) * 0.35 + n3(u, v) * 0.2;
        const h = Math.max(0, Math.min(1, edge * 0.62 + grain * 0.26 + strata * 0.12));
        height[y * size + x] = h;

        // Warm grey-brown cliff rock with dark cracks and subtle mossy crevices
        const crackDark = 0.36 + 0.64 * edge;
        const r = Math.round((88 + strata * 34 + grain * 36) * crackDark);
        const g = Math.round((86 + strata * 28 + grain * 34 + (edge < 0.22 ? 18 : 0)) * crackDark);
        const b = Math.round((78 + strata * 22 + grain * 28) * crackDark);
        const idx = (y * size + x) * 4;
        d[idx] = Math.min(255, r);
        d[idx + 1] = Math.min(255, g);
        d[idx + 2] = Math.min(255, b);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    albedo.update();
    writeNormalFromHeight(normal.getContext() as unknown as CanvasRenderingContext2D, height, size, 6.2);
    normal.update();
    return { albedo, normal };
  }

  /** Deep vertical furrowed tropical tree bark + subtle green lichen flecks */
  private buildBark(scene: Scene, size: number): { albedo: DynamicTexture; normal: DynamicTexture } {
    const albedo = this.mkTex(scene, 'proc_bark_alb', size);
    const normal = this.mkTex(scene, 'proc_bark_nrm', size);
    const n1 = makeTileNoise(10, 211);
    const n2 = makeTileNoise(24, 223);
    const n3 = makeTileNoise(48, 227);
    const height = new Float32Array(size * size);
    const ctx = albedo.getContext() as unknown as CanvasRenderingContext2D;
    const img = ctx.createImageData(size, size);
    const d = img.data;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const warp = n1(u, v) * 0.12;
        const furrow = Math.pow(0.5 + 0.5 * Math.sin((u + warp) * 18 * Math.PI * 2), 0.7);
        const detail = n2(u * 2, v) * 0.55 + n3(u, v * 2) * 0.45;
        const h = furrow * 0.7 + detail * 0.3;
        height[y * size + x] = h;
        const lichen = detail > 0.72 && n1(u + 0.3, v + 0.7) > 0.58;
        const idx = (y * size + x) * 4;
        d[idx] = Math.round(lichen ? 92 + h * 34 : 52 + h * 46);
        d[idx + 1] = Math.round(lichen ? 112 + h * 36 : 38 + h * 35);
        d[idx + 2] = Math.round(lichen ? 76 + h * 26 : 26 + h * 24);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    albedo.update();
    writeNormalFromHeight(normal.getContext() as unknown as CanvasRenderingContext2D, height, size, 5.5);
    normal.update();
    return { albedo, normal };
  }

  /** Warm swirling timber wood grain for eco-park fences, gazebos, bridges & docks */
  private buildWoodGrain(scene: Scene, size: number): { albedo: DynamicTexture; normal: DynamicTexture } {
    const albedo = this.mkTex(scene, 'proc_wood_alb', size);
    const normal = this.mkTex(scene, 'proc_wood_nrm', size);
    const n1 = makeTileNoise(6, 307);
    const n2 = makeTileNoise(20, 311);
    const height = new Float32Array(size * size);
    const ctx = albedo.getContext() as unknown as CanvasRenderingContext2D;
    const img = ctx.createImageData(size, size);
    const d = img.data;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const ring = 0.5 + 0.5 * Math.sin((u * 10 + n1(u, v) * 3.0) * Math.PI * 2);
        const plank = Math.abs(((v * 4) % 1) - 0.5) > 0.485 ? 0.4 : 1.0;
        const fiber = n2(u * 4, v) * 0.25;
        const h = (ring * 0.65 + fiber + 0.1) * plank;
        height[y * size + x] = h;
        const idx = (y * size + x) * 4;
        d[idx] = Math.round((96 + ring * 48 + fiber * 28) * plank);
        d[idx + 1] = Math.round((64 + ring * 34 + fiber * 22) * plank);
        d[idx + 2] = Math.round((38 + ring * 20 + fiber * 16) * plank);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    albedo.update();
    writeNormalFromHeight(normal.getContext() as unknown as CanvasRenderingContext2D, height, size, 3.2);
    normal.update();
    return { albedo, normal };
  }

  /** Rich velvety cushion moss texture for pond banks, waterfall boulders & old brick plinths */
  private buildMoss(scene: Scene, size: number): { albedo: DynamicTexture; normal: DynamicTexture } {
    const albedo = this.mkTex(scene, 'proc_moss_alb', size);
    const normal = this.mkTex(scene, 'proc_moss_nrm', size);
    const n1 = makeTileNoise(8, 409);
    const n2 = makeTileNoise(20, 419);
    const n3 = makeTileNoise(44, 421);
    const height = new Float32Array(size * size);
    const ctx = albedo.getContext() as unknown as CanvasRenderingContext2D;
    const img = ctx.createImageData(size, size);
    const d = img.data;

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const h = n1(u, v) * 0.4 + n2(u, v) * 0.35 + n3(u, v) * 0.25;
        height[y * size + x] = h;
        const idx = (y * size + x) * 4;
        d[idx] = Math.round(32 + h * 58);
        d[idx + 1] = Math.round(64 + h * 78);
        d[idx + 2] = Math.round(24 + h * 30);
        d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    albedo.update();
    writeNormalFromHeight(normal.getContext() as unknown as CanvasRenderingContext2D, height, size, 4.0);
    normal.update();
    return { albedo, normal };
  }

  /** Alpha-masked botanical compound leaf cluster card (clear twig + individual cutout leaves!) */
  private buildLeafClusterCard(scene: Scene, size: number): DynamicTexture {
    const dt = this.mkTex(scene, 'proc_leaf_card', size, true);
    dt.wrapU = 0;
    dt.wrapV = 0;
    const ctx = dt.getContext();
    ctx.clearRect(0, 0, size, size);
    const rand = mulberry32(9911);

    // Subtle dark woody twigs radiating from center
    ctx.strokeStyle = 'rgba(72, 54, 34, 1)';
    ctx.lineWidth = 4;
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2 + (rand() - 0.5) * 0.3;
      const len = size * (0.28 + rand() * 0.14);
      ctx.beginPath();
      ctx.moveTo(size * 0.5, size * 0.54);
      ctx.lineTo(size * 0.5 + Math.cos(ang) * len, size * 0.5 + Math.sin(ang) * len);
      ctx.stroke();
    }

    // 32 layered pointed oval tropical leaves with natural green shading & midribs
    const palette = ['#1d4f1c', '#266122', '#2f7225', '#3a802b', '#478f31', '#225820'];
    for (let i = 0; i < 32; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = size * (0.06 + Math.sqrt(rand()) * 0.34);
      const lx = size * 0.5 + Math.cos(ang) * dist;
      const ly = size * 0.5 + Math.sin(ang) * dist;
      const lw = 22 + rand() * 20;
      const lh = 40 + rand() * 28;
      ctx.save();
      ctx.translate(lx, ly);
      ctx.rotate(ang + Math.PI * 0.5 + (rand() - 0.5) * 0.9);
      ctx.fillStyle = palette[Math.floor(rand() * palette.length)];
      ctx.beginPath();
      ctx.moveTo(0, -lh * 0.55);
      ctx.quadraticCurveTo(lw * 0.72, -lh * 0.08, 0, lh * 0.5);
      ctx.quadraticCurveTo(-lw * 0.72, -lh * 0.08, 0, -lh * 0.55);
      ctx.closePath();
      ctx.fill();
      // Subtle center vein
      ctx.strokeStyle = 'rgba(130, 190, 96, 0.45)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, -lh * 0.4);
      ctx.lineTo(0, lh * 0.38);
      ctx.stroke();
      ctx.restore();
    }
    dt.update();
    return dt;
  }

  /** Alpha-masked feathered coconut / betel-nut palm frond with individual crisp leaflets */
  private buildPalmFrondCard(scene: Scene, size: number): DynamicTexture {
    const dt = this.mkTex(scene, 'proc_palm_card', size, true);
    dt.wrapU = 0;
    dt.wrapV = 0;
    const ctx = dt.getContext();
    ctx.clearRect(0, 0, size, size);

    // Central woody rachis spine
    ctx.strokeStyle = '#4e6f28';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(size * 0.5, size * 0.96);
    ctx.lineTo(size * 0.5, size * 0.05);
    ctx.stroke();

    // 32 pairs of slender feathered leaflets tapering toward tip
    for (let i = 0; i < 18; i++) {
      const t = i / 17;
      const y = size * (0.92 - t * 0.82);
      const span = size * (0.44 * Math.sin(Math.pow(t, 0.72) * Math.PI * 0.92) + 0.08);
      for (const side of [-1, 1]) {
        ctx.fillStyle = i % 2 === 0 ? '#2f6e24' : '#3d822c';
        ctx.beginPath();
        ctx.moveTo(size * 0.5, y + 3);
        ctx.quadraticCurveTo(size * 0.5 + side * span * 0.55, y - 14, size * 0.5 + side * span, y + 4 - t * 8);
        ctx.quadraticCurveTo(size * 0.5 + side * span * 0.52, y - 3, size * 0.5, y - 4);
        ctx.closePath();
        ctx.fill();
      }
    }
    dt.update();
    return dt;
  }

  /** Alpha-masked serrated tropical riverbank fern frond card */
  private buildFernCard(scene: Scene, size: number): DynamicTexture {
    const dt = this.mkTex(scene, 'proc_fern_card', size, true);
    dt.wrapU = 0;
    dt.wrapV = 0;
    const ctx = dt.getContext();
    ctx.clearRect(0, 0, size, size);

    ctx.strokeStyle = '#2d5c1c';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(size * 0.5, size * 0.96);
    ctx.lineTo(size * 0.5, size * 0.08);
    ctx.stroke();

    for (let i = 0; i < 14; i++) {
      const t = i / 13;
      const y = size * (0.9 - t * 0.78);
      const w = size * (0.38 * (1 - t * 0.76) + 0.04);
      for (const side of [-1, 1]) {
        ctx.fillStyle = i % 3 === 0 ? '#3a7a26' : '#2a621f';
        ctx.beginPath();
        ctx.moveTo(size * 0.5, y + 4);
        ctx.quadraticCurveTo(size * 0.5 + side * w * 0.5, y - 8, size * 0.5 + side * w, y - 2);
        ctx.quadraticCurveTo(size * 0.5 + side * w * 0.45, y + 8, size * 0.5, y - 3);
        ctx.closePath();
        ctx.fill();
      }
    }
    dt.update();
    return dt;
  }

  /** Alpha-masked hanging tropical vine / creeper curtain card */
  private buildVineCard(scene: Scene, size: number): DynamicTexture {
    const dt = this.mkTex(scene, 'proc_vine_card', size, true);
    dt.wrapU = 0;
    dt.wrapV = 0;
    const ctx = dt.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, size, size);
    const rand = mulberry32(5151);

    for (let s = 0; s < 5; s++) {
      let x = size * (0.14 + s * 0.18);
      const len = size * (0.62 + rand() * 0.32);
      ctx.strokeStyle = '#2d5820';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      for (let y = 16; y <= len; y += 16) {
        x += (rand() - 0.5) * 14;
        ctx.lineTo(x, y);
        // Dangling leaves along the vine stem
        for (const side of [-1, 1]) {
          if (rand() < 0.35) continue;
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(side * (0.4 + rand() * 0.6));
          ctx.fillStyle = rand() > 0.45 ? '#2f7024' : '#43892d';
          ctx.beginPath();
          ctx.ellipse(side * 9, 4, 11, 6, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
      }
      ctx.stroke();
    }
    dt.update();
    return dt;
  }

  /** Dual-phase swirling water flow ripple normal maps + river foam texture */
  private buildWaterFlowSet(scene: Scene, size: number): {
    albedo: DynamicTexture;
    normalA: DynamicTexture;
    normalB: DynamicTexture;
    foam: DynamicTexture;
  } {
    const albedo = this.mkTex(scene, 'proc_water_alb', size);
    const normalA = this.mkTex(scene, 'proc_water_nrm_a', size);
    const normalB = this.mkTex(scene, 'proc_water_nrm_b', size);
    const foam = this.mkTex(scene, 'proc_water_foam', size);

    const n1 = makeTileNoise(8, 601);
    const n2 = makeTileNoise(16, 607);
    const n3 = makeTileNoise(32, 613);
    const hA = new Float32Array(size * size);
    const hB = new Float32Array(size * size);

    const ctxA = albedo.getContext() as unknown as CanvasRenderingContext2D;
    const imgA = ctxA.createImageData(size, size);
    const ctxF = foam.getContext() as unknown as CanvasRenderingContext2D;
    const imgF = ctxF.createImageData(size, size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        // Elongated flowing ripples along V direction (water moves smoothly!)
        const wA = n1(u, v) * 0.4 + n2(u * 2, v * 0.5) * 0.35 + Math.sin((v * 8 + n1(u, v) * 1.4) * Math.PI * 2) * 0.12 + 0.12;
        const wB = n2(u + 0.37, v + 0.19) * 0.45 + n3(u, v) * 0.35 + Math.sin((u * 6 - v * 6 + n2(u, v)) * Math.PI * 2) * 0.1 + 0.1;
        hA[y * size + x] = wA;
        hB[y * size + x] = wB;

        const caust = Math.max(0, wA * wB * 1.45 - 0.16);
        const idx = (y * size + x) * 4;
        imgA.data[idx] = Math.round(24 + caust * 115);
        imgA.data[idx + 1] = Math.round(86 + caust * 130);
        imgA.data[idx + 2] = Math.round(112 + caust * 120);
        imgA.data[idx + 3] = 255;

        // Waterfall streaking white foam sheet
        const streak = n1(u * 3, v) * 0.5 + n2(u * 5, v * 0.5) * 0.5;
        const white = Math.max(0, Math.min(1, (streak - 0.25) * 1.7));
        imgF.data[idx] = Math.round(145 + white * 110);
        imgF.data[idx + 1] = Math.round(198 + white * 57);
        imgF.data[idx + 2] = Math.round(220 + white * 35);
        imgF.data[idx + 3] = 255;
      }
    }
    ctxA.putImageData(imgA, 0, 0);
    albedo.update();
    ctxF.putImageData(imgF, 0, 0);
    foam.update();

    writeNormalFromHeight(normalA.getContext() as unknown as CanvasRenderingContext2D, hA, size, 3.8);
    normalA.update();
    writeNormalFromHeight(normalB.getContext() as unknown as CanvasRenderingContext2D, hB, size, 3.2);
    normalB.update();

    return { albedo, normalA, normalB, foam };
  }

  /** Soft radial Gaussian wispy mist sprite for waterfall spray particles */
  private buildMistSprite(scene: Scene, size: number): DynamicTexture {
    const dt = this.mkTex(scene, 'proc_mist_sprite', size, true);
    dt.wrapU = 0;
    dt.wrapV = 0;
    const ctx = dt.getContext();
    const grad = ctx.createRadialGradient(size * 0.5, size * 0.5, 2, size * 0.5, size * 0.5, size * 0.48);
    grad.addColorStop(0.0, 'rgba(245, 250, 255, 0.85)');
    grad.addColorStop(0.42, 'rgba(225, 240, 252, 0.42)');
    grad.addColorStop(1.0, 'rgba(215, 232, 248, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    dt.update();
    return dt;
  }

  /** Smooth additive volumetric god-ray light-shaft gradient */
  private buildShaftTexture(scene: Scene, size: number): DynamicTexture {
    const dt = this.mkTex(scene, 'proc_shaft_tex', size, true);
    dt.wrapU = 0;
    dt.wrapV = 0;
    const ctx = dt.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, size, size);
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      const v = y / (size - 1);
      // Soft fade top and bottom
      const vFade = Math.sin(v * Math.PI) * Math.pow(1 - v * 0.65, 1.3);
      for (let x = 0; x < size; x++) {
        const u = Math.abs(x / (size - 1) - 0.5) * 2;
        const hFade = Math.pow(Math.max(0, 1 - u), 1.85);
        const a = Math.round(Math.max(0, Math.min(1, vFade * hFade)) * 255);
        const idx = (y * size + x) * 4;
        img.data[idx] = 255;
        img.data[idx + 1] = 246;
        img.data[idx + 2] = 218;
        img.data[idx + 3] = a;
      }
    }
    ctx.putImageData(img, 0, 0);
    dt.update();
    return dt;
  }
}
