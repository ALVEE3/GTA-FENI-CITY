import type { Landmark, MapOverview } from '../map/types';

export class MapUI {
  private overview: MapOverview;
  private radarCanvas: HTMLCanvasElement;
  private radarCtx: CanvasRenderingContext2D;
  private radarNorthEl: HTMLElement;
  private fullCanvas: HTMLCanvasElement;
  private fullCtx: CanvasRenderingContext2D;
  private modalEl: HTMLElement;
  private onTeleport: (x: number, z: number, label: string) => void;

  // Full map transform state for click-to-teleport
  private fullScale = 0.04;
  private fullOffsetX = 0;
  private fullOffsetY = 0;
  private fullCenterX = 0;
  private fullCenterZ = 0;

  public isOpen = false;

  constructor(
    overview: MapOverview,
    onTeleport: (x: number, z: number, label: string) => void
  ) {
    this.overview = overview;
    this.onTeleport = onTeleport;

    this.radarCanvas = document.getElementById('minimap-canvas') as HTMLCanvasElement;
    this.radarCtx = this.radarCanvas.getContext('2d')!;
    this.radarNorthEl = document.getElementById('radar-north')!;
    this.fullCanvas = document.getElementById('fullmap-canvas') as HTMLCanvasElement;
    this.fullCtx = this.fullCanvas.getContext('2d')!;
    this.modalEl = document.getElementById('fullmap-modal')!;

    this.computeFullMapBounds();
    this.populateLandmarkSidebar();
    this.bindEvents();
  }

  private computeFullMapBounds(): void {
    let minX = -8500, maxX = 8500, minZ = -8500, maxZ = 8500;
    if (this.overview.boundary.length > 0) {
      minX = Infinity; maxX = -Infinity; minZ = Infinity; maxZ = -Infinity;
      for (const ring of this.overview.boundary) {
        for (const [x, z] of ring) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
    }
    this.fullCenterX = (minX + maxX) * 0.5;
    this.fullCenterZ = (minZ + maxZ) * 0.5;
  }

  private populateLandmarkSidebar(): void {
    const listEl = document.getElementById('landmark-list')!;
    listEl.innerHTML = '';
    for (const lm of this.overview.landmarks) {
      const btn = document.createElement('button');
      btn.className = 'landmark-btn';
      btn.innerHTML = `<span class="lm-name">${lm.name}</span><span class="lm-desc">${lm.desc}</span>`;
      btn.addEventListener('click', () => {
        this.onTeleport(lm.x, lm.z, lm.name);
        this.setOpen(false);
      });
      listEl.appendChild(btn);
    }
  }

  private bindEvents(): void {
    document.getElementById('radar-wrap')!.addEventListener('click', () => this.setOpen(true));
    document.getElementById('close-fullmap')!.addEventListener('click', () => this.setOpen(false));

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyM') {
        this.setOpen(!this.isOpen);
      } else if (e.code === 'Escape' && this.isOpen) {
        this.setOpen(false);
      }
    });

    this.fullCanvas.addEventListener('click', (e) => {
      const rect = this.fullCanvas.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const worldX = (px - this.fullOffsetX) / this.fullScale + this.fullCenterX;
      const worldZ = (py - this.fullOffsetY) / this.fullScale + this.fullCenterZ;
      this.onTeleport(worldX, worldZ, 'CUSTOM WAYPOINT');
      this.setOpen(false);
    });
  }

  public setOpen(open: boolean): void {
    this.isOpen = open;
    this.modalEl.classList.toggle('hidden', !open);
  }

  public getNearestLandmark(x: number, z: number): Landmark | null {
    let best: Landmark | null = null;
    let bestDist = Infinity;
    for (const lm of this.overview.landmarks) {
      const d = Math.hypot(lm.x - x, lm.z - z);
      if (d < bestDist) {
        bestDist = d;
        best = lm;
      }
    }
    return best;
  }

  public drawRadar(playerX: number, playerZ: number, heading: number): void {
    const ctx = this.radarCtx;
    const w = this.radarCanvas.width;
    const h = this.radarCanvas.height;
    const half = w * 0.5;
    const scale = 0.14; // pixels per meter (~750m radar radius)

    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#18242e';
    ctx.fillRect(0, 0, w, h);

    ctx.save();
    ctx.translate(half, half);
    // Rotate map opposite to car heading so "forward" is always UP like GTA
    ctx.rotate(heading);

    // Water bodies
    ctx.fillStyle = '#2475b0';
    for (const water of this.overview.water) {
      if (water.p.length < 3) continue;
      ctx.beginPath();
      for (let i = 0; i < water.p.length; i++) {
        const dx = (water.p[i][0] - playerX) * scale;
        const dy = (water.p[i][1] - playerZ) * scale;
        if (i === 0) ctx.moveTo(dx, dy);
        else ctx.lineTo(dx, dy);
      }
      ctx.closePath();
      ctx.fill();
    }

    // Major roads
    for (const r of this.overview.roads) {
      ctx.beginPath();
      ctx.strokeStyle =
        r.c === 'highway' ? '#ff9f43' : r.c === 'primary' ? '#feca57' : '#8395a7';
      ctx.lineWidth = r.c === 'highway' ? 3.5 : r.c === 'primary' ? 2.4 : 1.3;
      for (let i = 0; i < r.p.length; i++) {
        const dx = (r.p[i][0] - playerX) * scale;
        const dy = (r.p[i][1] - playerZ) * scale;
        if (i === 0) ctx.moveTo(dx, dy);
        else ctx.lineTo(dx, dy);
      }
      ctx.stroke();
    }

    // Railway
    ctx.strokeStyle = '#ff6b81';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([4, 3]);
    for (const rail of this.overview.rails) {
      ctx.beginPath();
      for (let i = 0; i < rail.p.length; i++) {
        const dx = (rail.p[i][0] - playerX) * scale;
        const dy = (rail.p[i][1] - playerZ) * scale;
        if (i === 0) ctx.moveTo(dx, dy);
        else ctx.lineTo(dx, dy);
      }
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Landmark blips
    ctx.fillStyle = '#ffb142';
    for (const lm of this.overview.landmarks) {
      const dx = (lm.x - playerX) * scale;
      const dy = (lm.z - playerZ) * scale;
      if (Math.hypot(dx, dy) < half - 8) {
        ctx.beginPath();
        ctx.arc(dx, dy, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();

    // Update orbiting N indicator around radar edge
    const northAngle = heading - Math.PI / 2;
    const nr = half - 14;
    this.radarNorthEl.style.left = `${half + Math.cos(northAngle) * nr}px`;
    this.radarNorthEl.style.top = `${half + Math.sin(northAngle) * nr}px`;
    this.radarNorthEl.style.transform = 'translate(-50%, -50%)';

    // Player arrow at center (always pointing up)
    ctx.save();
    ctx.translate(half, half);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#120d1d';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -9);
    ctx.lineTo(6.5, 7);
    ctx.lineTo(0, 3.5);
    ctx.lineTo(-6.5, 7);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  public drawFullMap(playerX: number, playerZ: number): void {
    if (!this.isOpen) return;

    const rect = this.fullCanvas.getBoundingClientRect();
    if (this.fullCanvas.width !== Math.floor(rect.width) || this.fullCanvas.height !== Math.floor(rect.height)) {
      this.fullCanvas.width = Math.floor(rect.width);
      this.fullCanvas.height = Math.floor(rect.height);
    }

    const ctx = this.fullCtx;
    const w = this.fullCanvas.width;
    const h = this.fullCanvas.height;

    this.fullScale = Math.min(w, h) / 18500;
    this.fullOffsetX = w * 0.5;
    this.fullOffsetY = h * 0.5;

    const toScreen = (x: number, z: number): [number, number] => [
      (x - this.fullCenterX) * this.fullScale + this.fullOffsetX,
      (z - this.fullCenterZ) * this.fullScale + this.fullOffsetY,
    ];

    ctx.fillStyle = '#101822';
    ctx.fillRect(0, 0, w, h);

    // Upazila boundary fill + outline
    for (const ring of this.overview.boundary) {
      if (ring.length < 3) continue;
      ctx.beginPath();
      ring.forEach(([x, z], i) => {
        const [sx, sy] = toScreen(x, z);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(46, 125, 84, 0.16)';
      ctx.fill();
      ctx.strokeStyle = '#ff4757';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Water
    ctx.fillStyle = '#2e86de';
    for (const water of this.overview.water) {
      if (water.p.length < 3) continue;
      ctx.beginPath();
      water.p.forEach(([x, z], i) => {
        const [sx, sy] = toScreen(x, z);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.closePath();
      ctx.fill();
    }

    // Major roads
    for (const r of this.overview.roads) {
      ctx.beginPath();
      ctx.strokeStyle =
        r.c === 'highway' ? '#ff9f43' : r.c === 'primary' ? '#feca57' : '#637588';
      ctx.lineWidth = r.c === 'highway' ? 2.8 : r.c === 'primary' ? 1.8 : 0.9;
      r.p.forEach(([x, z], i) => {
        const [sx, sy] = toScreen(x, z);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
    }

    // Railway
    ctx.strokeStyle = '#ff6b81';
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    for (const rail of this.overview.rails) {
      ctx.beginPath();
      rail.p.forEach(([x, z], i) => {
        const [sx, sy] = toScreen(x, z);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Landmarks
    ctx.font = '600 11px Segoe UI, sans-serif';
    for (const lm of this.overview.landmarks) {
      const [sx, sy] = toScreen(lm.x, lm.z);
      ctx.fillStyle = '#ffb142';
      ctx.beginPath();
      ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff5e4';
      ctx.fillText(lm.name, sx + 8, sy + 4);
    }

    // Player marker
    const [px, py] = toScreen(playerX, playerZ);
    ctx.fillStyle = '#ff477e';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(px, py, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}
