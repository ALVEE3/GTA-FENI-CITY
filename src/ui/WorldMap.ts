import { pointInPolygonWithHoles } from '../world/BuildingManager';
import { geoToGame } from '../world/GeoCoordinates';
import { HERO_LANDMARKS } from '../world/LandmarkArchitecture';
import type { BoundaryCollection, MapBasemapMeta, WorldManifest, WorldOverview } from '../world/types';

/**
 * In-game interactive 2D geographic map sharing the exact local metre coordinate system
 * (X = East, -Z = North) as the Babylon.js 3D world. Clearly distinguishes official Upazila
 * boundary, ADM4 unions/Paurashava, 1 km buffer, verified OSM roads/rail/water, and POIs.
 */
export class WorldMap {
  private readonly modal: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly closeBtn: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly miniCanvas: HTMLCanvasElement;
  private readonly miniCtx: CanvasRenderingContext2D;

  private open = false;
  private centerX = 0;
  private centerZ = 0;
  private pixelsPerMeter = 0.045;
  private isDragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;
  private basemapImg: HTMLImageElement | null = null;
  private basemapMeta: MapBasemapMeta | null = null;
  private readonly heroPoints: Array<{ name: string; category: string; x: number; z: number }>;

  constructor(
    private readonly manifest: WorldManifest,
    private readonly upazila: BoundaryCollection,
    private readonly unions: BoundaryCollection,
    private readonly buffer: BoundaryCollection,
    private readonly overview: WorldOverview,
    private readonly onTeleport?: (x: number, z: number, label: string) => void,
    baseUrl = '/world/feni-sadar/'
  ) {
    this.heroPoints = HERO_LANDMARKS.map((h) => {
      const g = geoToGame({ lat: h.lat, lon: h.lon }, manifest.coordinateSystem.origin);
      return { name: h.name, category: h.category, x: g.x, z: g.z };
    });
    void this.loadBasemap(baseUrl);
    this.modal = document.getElementById('map-modal')!;
    this.canvas = document.getElementById('worldmap-canvas') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.closeBtn = document.getElementById('map-close-btn')!;
    this.statusEl = document.getElementById('map-status')!;
    this.miniCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    this.miniCtx = this.miniCanvas.getContext('2d')!;

    this.closeBtn.addEventListener('click', () => this.setOpen(false));
    this.canvas.addEventListener('mousedown', (e) => {
      this.isDragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.isDragging || !this.open) return;
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.centerX -= dx / this.pixelsPerMeter;
      this.centerZ -= dy / this.pixelsPerMeter;
      this.clampCenter();
    });
    window.addEventListener('mouseup', () => {
      this.isDragging = false;
    });
    this.canvas.addEventListener(
      'wheel',
      (e) => {
        if (!this.open) return;
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
        this.pixelsPerMeter = Math.max(0.032, Math.min(1.8, this.pixelsPerMeter * factor));
        this.clampCenter();
      },
      { passive: false }
    );
    this.canvas.addEventListener('dblclick', (e) => {
      if (!this.onTeleport) return;
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wx = this.centerX + (sx - rect.width * 0.5) / this.pixelsPerMeter;
      const wz = this.centerZ + (sy - rect.height * 0.5) / this.pixelsPerMeter;
      this.onTeleport(wx, wz, 'Map teleport');
      this.setOpen(false);
    });
    this.miniCanvas.addEventListener('click', () => this.toggle());
  }

  get isOpen(): boolean {
    return this.open;
  }

  toggle(): void {
    this.setOpen(!this.open);
  }

  setOpen(open: boolean): void {
    this.open = open;
    this.modal.classList.toggle('hidden', !open);
    if (open) {
      this.resizeCanvas();
      this.clampCenter();
    }
  }

  getNearestPlaceLabel(x: number, z: number): string {
    // Prefer exact point-in-polygon against verified geoBoundaries ADM4 union / Paurashava polygons
    for (const feat of this.unions.features) {
      for (const poly of feat.polygons) {
        if (poly.outer.length >= 3 && pointInPolygonWithHoles(x, z, poly.outer, poly.holes)) {
          return `${feat.name} • Feni Sadar`;
        }
      }
    }
    // Check if inside official HDX Upazila polygon (border sliver outside ADM4 snapshot)
    for (const feat of this.upazila.features) {
      for (const poly of feat.polygons) {
        if (poly.outer.length >= 3 && pointInPolygonWithHoles(x, z, poly.outer, poly.holes)) {
          return 'Feni Sadar Upazila';
        }
      }
    }
    return 'Streaming Buffer (Outside Feni Sadar)';
  }

  drawMinimap(px: number, pz: number, yaw: number): void {
    const c = this.miniCtx;
    const w = this.miniCanvas.width;
    const h = this.miniCanvas.height;
    const scale = 0.22; // px/m (~800 m across)

    c.clearRect(0, 0, w, h);
    c.fillStyle = '#0f1722';
    c.fillRect(0, 0, w, h);

    const toMini = (x: number, z: number): [number, number] => [
      w * 0.5 + (x - px) * scale,
      h * 0.5 + (z - pz) * scale,
    ];

    // Waterways on minimap
    if (this.overview.waterways) {
      c.strokeStyle = 'rgba(56, 189, 248, 0.72)';
      for (const ww of this.overview.waterways) {
        if (ww.p.length < 2) continue;
        c.lineWidth = Math.max(1.0, Math.min(3.5, ww.w * scale * 0.7));
        c.beginPath();
        ww.p.forEach(([x, z], idx) => {
          const [sx, sy] = toMini(x, z);
          if (idx === 0) c.moveTo(sx, sy);
          else c.lineTo(sx, sy);
        });
        c.stroke();
      }
    }

    // Water
    c.fillStyle = 'rgba(14, 116, 174, 0.72)';
    for (const wf of this.overview.water) {
      if (wf.outer.length < 3) continue;
      c.beginPath();
      wf.outer.forEach(([x, z], idx) => {
        const [sx, sy] = toMini(x, z);
        if (idx === 0) c.moveTo(sx, sy);
        else c.lineTo(sx, sy);
      });
      c.closePath();
      c.fill();
    }

    // Major roads
    c.lineCap = 'round';
    for (const r of this.overview.majorRoads) {
      if (r.p.length < 2) continue;
      c.strokeStyle = r.c.includes('national') ? '#f97316' : '#cbd5e1';
      c.lineWidth = r.c.includes('national') ? 2.6 : 1.5;
      c.beginPath();
      r.p.forEach(([x, z], idx) => {
        const [sx, sy] = toMini(x, z);
        if (idx === 0) c.moveTo(sx, sy);
        else c.lineTo(sx, sy);
      });
      c.stroke();
    }

    // Upazila border
    c.strokeStyle = '#38bdf8';
    c.lineWidth = 1.6;
    this.strokeCollection(c, this.upazila, toMini);

    // Player arrow
    c.save();
    c.translate(w * 0.5, h * 0.5);
    c.rotate(yaw);
    c.fillStyle = '#22c55e';
    c.beginPath();
    c.moveTo(0, -7);
    c.lineTo(5, 6);
    c.lineTo(0, 3);
    c.lineTo(-5, 6);
    c.closePath();
    c.fill();
    c.restore();

    // North tag
    c.fillStyle = '#e2e8f0';
    c.font = 'bold 10px sans-serif';
    c.fillText('N', w * 0.5 - 3, 12);
  }

  drawFullMap(px: number, pz: number, yaw: number, discoveredIds: Set<string>, activeChunkKeys: string[]): void {
    if (!this.open) return;
    this.resizeCanvas();
    const c = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const dpr = window.devicePixelRatio || 1;
    const vw = w / dpr;
    const vh = h / dpr;

    c.save();
    c.scale(dpr, dpr);
    c.fillStyle = '#0c131d';
    c.fillRect(0, 0, vw, vh);

    const toScreen = (x: number, z: number): [number, number] => [
      vw * 0.5 + (x - this.centerX) * this.pixelsPerMeter,
      vh * 0.5 + (z - this.centerZ) * this.pixelsPerMeter,
    ];

    // Hillshaded ESA WorldCover 10 m satellite landcover basemap underneath vectors!
    if (this.basemapImg && this.basemapMeta) {
      const [bx, by] = toScreen(this.basemapMeta.minGameX, this.basemapMeta.minGameZ);
      const bw = (this.basemapMeta.maxGameX - this.basemapMeta.minGameX) * this.pixelsPerMeter;
      const bh = (this.basemapMeta.maxGameZ - this.basemapMeta.minGameZ) * this.pixelsPerMeter;
      c.save();
      c.globalAlpha = 0.72;
      c.drawImage(this.basemapImg, bx, by, bw, bh);
      c.restore();
    }

    // Buffer boundary (clearly dashed grey, outside Upazila)
    c.setLineDash([4, 4]);
    c.strokeStyle = 'rgba(148, 163, 184, 0.55)';
    c.lineWidth = 1.2;
    this.strokeCollection(c, this.buffer, toScreen);

    // ADM4 Unions & Paurashava
    c.setLineDash([3, 3]);
    c.strokeStyle = 'rgba(253, 230, 138, 0.55)';
    c.lineWidth = 1.0;
    this.strokeCollection(c, this.unions, toScreen);
    c.setLineDash([]);

    // Active streaming chunks (subtle grid)
    const cs = this.manifest.chunks.chunkSizeMeters;
    c.strokeStyle = 'rgba(34, 197, 94, 0.25)';
    c.lineWidth = 1;
    for (const key of activeChunkKeys) {
      const [cx, cz] = key.split('_').map(Number);
      const [sx, sy] = toScreen(cx * cs, cz * cs);
      c.strokeRect(sx, sy, cs * this.pixelsPerMeter, cs * this.pixelsPerMeter);
    }

    // Waterways (rivers, canals, drains)
    if (this.overview.waterways) {
      c.strokeStyle = 'rgba(56, 189, 248, 0.78)';
      for (const ww of this.overview.waterways) {
        if (ww.p.length < 2) continue;
        c.lineWidth = Math.max(1.0, Math.min(4.0, ww.w * this.pixelsPerMeter * 0.6 + 0.8));
        c.beginPath();
        ww.p.forEach(([x, z], idx) => {
          const [sx, sy] = toScreen(x, z);
          if (idx === 0) c.moveTo(sx, sy);
          else c.lineTo(sx, sy);
        });
        c.stroke();
      }
    }

    // Water bodies (OSM + ESA WorldCover 10 m filled gaps)
    c.fillStyle = 'rgba(14, 165, 233, 0.72)';
    for (const wf of this.overview.water) {
      if (wf.outer.length < 3) continue;
      c.beginPath();
      wf.outer.forEach(([x, z], idx) => {
        const [sx, sy] = toScreen(x, z);
        if (idx === 0) c.moveTo(sx, sy);
        else c.lineTo(sx, sy);
      });
      c.closePath();
      c.fill();
    }

    // Vertical slice extent box
    const half = this.manifest.chunks.verticalSliceHalfExtentMeters;
    const [bx0, by0] = toScreen(-half, -half);
    c.strokeStyle = '#22c55e';
    c.lineWidth = 1.6;
    c.strokeRect(bx0, by0, half * 2 * this.pixelsPerMeter, half * 2 * this.pixelsPerMeter);

    // Major roads
    for (const r of this.overview.majorRoads) {
      if (r.p.length < 2) continue;
      c.strokeStyle = r.u
        ? r.c.includes('national')
          ? '#f97316'
          : r.c.includes('regional')
          ? '#fbbf24'
          : '#94a3b8'
        : 'rgba(100,116,139,0.5)';
      c.lineWidth = r.c.includes('national') ? 2.4 : 1.3;
      c.beginPath();
      r.p.forEach(([x, z], idx) => {
        const [sx, sy] = toScreen(x, z);
        if (idx === 0) c.moveTo(sx, sy);
        else c.lineTo(sx, sy);
      });
      c.stroke();
    }

    // Railways
    c.setLineDash([5, 4]);
    c.strokeStyle = '#e2e8f0';
    c.lineWidth = 1.2;
    for (const rl of this.overview.rails) {
      if (rl.p.length < 2) continue;
      c.beginPath();
      rl.p.forEach(([x, z], idx) => {
        const [sx, sy] = toScreen(x, z);
        if (idx === 0) c.moveTo(sx, sy);
        else c.lineTo(sx, sy);
      });
      c.stroke();
    }
    c.setLineDash([]);

    // Official Feni Sadar Upazila boundary
    c.strokeStyle = '#38bdf8';
    c.lineWidth = 2.4;
    this.strokeCollection(c, this.upazila, toScreen);

    // Shared screen-space label collision table (Hero landmarks -> Union labels -> POI labels)
    const drawnBoxes: Array<[number, number, number, number]> = [];
    const tryDrawLabel = (text: string, lx: number, ly: number, font: string, color: string, align: CanvasTextAlign = 'left') => {
      c.font = font;
      c.textAlign = align;
      const tw = c.measureText(text).width + 6;
      const th = 13;
      const x0 = align === 'center' ? lx - tw * 0.5 : lx;
      const y0 = ly - th + 3;
      for (const [bx0, by0, bx1, by1] of drawnBoxes) {
        if (x0 < bx1 && x0 + tw > bx0 && y0 < by1 && y0 + th > by0) {
          c.textAlign = 'left';
          return;
        }
      }
      drawnBoxes.push([x0, y0, x0 + tw, y0 + th]);
      c.fillStyle = color;
      c.fillText(text, lx, ly);
      c.textAlign = 'left';
    };

    // 1. Verified Hero Landmarks (highest priority)
    for (const h of this.heroPoints) {
      const [sx, sy] = toScreen(h.x, h.z);
      if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;
      c.fillStyle =
        h.category === 'mosque'
          ? '#10b981'
          : h.category === 'flyover' || h.category === 'bridge' || h.category === 'transport'
          ? '#f97316'
          : h.category === 'park'
          ? '#4ade80'
          : h.category === 'hospital'
          ? '#ef4444'
          : h.category === 'education'
          ? '#38bdf8'
          : h.category === 'civic' || h.category === 'prison'
          ? '#a78bfa'
          : h.category === 'square'
          ? '#fbbf24'
          : h.category === 'highland'
          ? '#d97706'
          : '#f43f5e';
      c.strokeStyle = '#0f172a';
      c.lineWidth = 1.2;
      c.beginPath();
      c.arc(sx, sy, 4.6, 0, Math.PI * 2);
      c.fill();
      c.stroke();
      if (this.pixelsPerMeter >= 0.045) {
        tryDrawLabel(h.name, sx + 7, sy + 3, 'bold 10px sans-serif', '#ffffff');
      }
    }

    // 2. Union labels (collision-checked against Hero labels)
    if (this.pixelsPerMeter < 0.22) {
      for (const feat of this.unions.features) {
        const outer = feat.polygons[0]?.outer;
        if (!outer || outer.length === 0) continue;
        let sxSum = 0;
        let szSum = 0;
        for (const [x, z] of outer) {
          sxSum += x;
          szSum += z;
        }
        const [tx, ty] = toScreen(sxSum / outer.length, szSum / outer.length);
        tryDrawLabel(feat.name, tx, ty, '600 10px sans-serif', 'rgba(254, 243, 199, 0.9)', 'center');
      }
    }

    // 3. Verified POIs (collision-checked against Hero & Union labels)
    for (const p of this.overview.pois) {
      if (this.pixelsPerMeter < 0.08 && !discoveredIds.has(p.sourceId)) continue;
      const [sx, sy] = toScreen(p.x, p.z);
      if (sx < -20 || sx > vw + 20 || sy < -20 || sy > vh + 20) continue;
      c.fillStyle = discoveredIds.has(p.sourceId) ? '#22c55e' : '#fbbf24';
      c.beginPath();
      c.arc(sx, sy, 3.2, 0, Math.PI * 2);
      c.fill();
      if (this.pixelsPerMeter > 0.25) {
        tryDrawLabel(p.name, sx + 6, sy + 4, '11px sans-serif', '#f8fafc');
      }
    }

    // Player marker
    const [mx, my] = toScreen(px, pz);
    c.save();
    c.translate(mx, my);
    c.rotate(yaw);
    c.fillStyle = '#ef4444';
    c.strokeStyle = '#ffffff';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(0, -9);
    c.lineTo(6, 7);
    c.lineTo(0, 3);
    c.lineTo(-6, 7);
    c.closePath();
    c.fill();
    c.stroke();
    c.restore();

    c.restore();

    this.statusEl.textContent =
      `Scale: ${(this.pixelsPerMeter * 100).toFixed(1)} px / 100 m  •  ` +
      `Loaded chunks: ${activeChunkKeys.length}  •  ` +
      `Double-click map to relocate  •  Wheel to zoom  •  Drag to pan`;
  }

  private strokeCollection(
    c: CanvasRenderingContext2D,
    col: BoundaryCollection,
    toScreen: (x: number, z: number) => [number, number]
  ): void {
    for (const f of col.features) {
      for (const p of f.polygons) {
        if (p.outer.length < 3) continue;
        c.beginPath();
        p.outer.forEach(([x, z], idx) => {
          const [sx, sy] = toScreen(x, z);
          if (idx === 0) c.moveTo(sx, sy);
          else c.lineTo(sx, sy);
        });
        c.closePath();
        c.stroke();
      }
    }
  }

  private async loadBasemap(baseUrl: string): Promise<void> {
    try {
      const res = await fetch(`${baseUrl}map-basemap-meta.json`);
      if (!res.ok) return;
      const meta = (await res.json()) as MapBasemapMeta;
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('basemap load error'));
        el.src = `${baseUrl}${meta.file}`;
      });
      this.basemapMeta = meta;
      this.basemapImg = img;
    } catch {
      // Optional basemap enhancement
    }
  }

  private clampCenter(): void {
    const rect = this.canvas.getBoundingClientRect();
    const halfW = (rect.width * 0.5) / this.pixelsPerMeter;
    const halfH = (rect.height * 0.5) / this.pixelsPerMeter;
    const minX = this.basemapMeta?.minGameX ?? -10500;
    const maxX = this.basemapMeta?.maxGameX ?? 12500;
    const minZ = this.basemapMeta?.minGameZ ?? -7500;
    const maxZ = this.basemapMeta?.maxGameZ ?? 13000;
    const loX = minX + Math.min(halfW, (maxX - minX) * 0.5);
    const hiX = maxX - Math.min(halfW, (maxX - minX) * 0.5);
    const loZ = minZ + Math.min(halfH, (maxZ - minZ) * 0.5);
    const hiZ = maxZ - Math.min(halfH, (maxZ - minZ) * 0.5);
    this.centerX = Math.max(loX, Math.min(hiX, this.centerX));
    this.centerZ = Math.max(loZ, Math.min(hiZ, this.centerZ));
  }

  private resizeCanvas(): void {
    const dpr = window.devicePixelRatio || 1;
    const rect = this.canvas.getBoundingClientRect();
    const tw = Math.max(1, Math.floor(rect.width * dpr));
    const th = Math.max(1, Math.floor(rect.height * dpr));
    if (this.canvas.width !== tw || this.canvas.height !== th) {
      this.canvas.width = tw;
      this.canvas.height = th;
    }
  }
}
