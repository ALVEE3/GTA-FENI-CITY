import type { InteractionPrompt } from '../systems/InteractionSystem';
import type { WorldOrigin } from '../world/types';
import { gameToGeo } from '../world/GeoCoordinates';

export interface HudSnapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  fps: number;
  drawCalls: number;
  chunksLoaded: number;
  terrainChunks: number;
  pendingChunks: number;
  backend: string;
  discoveredCount: number;
  surface: 'road' | 'terrain';
  prompt: InteractionPrompt | null;
  nearestPlace: string;
  showDebug: boolean;
}

export class HUD {
  private readonly root: HTMLElement;
  private readonly coordsEl: HTMLElement;
  private readonly locationEl: HTMLElement;
  private readonly statsEl: HTMLElement;
  private readonly debugEl: HTMLElement;
  private readonly promptEl: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly discoveryEl: HTMLElement;
  private toastTimer = 0;

  constructor(private readonly origin: WorldOrigin) {
    this.root = document.getElementById('hud')!;
    this.coordsEl = document.getElementById('hud-coords')!;
    this.locationEl = document.getElementById('hud-location')!;
    this.statsEl = document.getElementById('hud-stats')!;
    this.debugEl = document.getElementById('hud-debug')!;
    this.promptEl = document.getElementById('hud-prompt')!;
    this.toastEl = document.getElementById('hud-toast')!;
    this.discoveryEl = document.getElementById('hud-discoveries')!;
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }

  showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('hidden');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, 3600);
  }

  update(s: HudSnapshot): void {
    const geo = gameToGeo({ x: s.x, y: s.y, z: s.z }, this.origin);
    const elev = this.origin.H0 + s.y;
    this.coordsEl.textContent = `${geo.lat.toFixed(5)}° N, ${geo.lon.toFixed(5)}° E  •  ${elev.toFixed(1)} m EGM2008`;
    this.locationEl.textContent = s.nearestPlace || 'Feni Sadar Upazila';
    this.discoveryEl.textContent = `Discovered: ${s.discoveredCount}`;
    this.statsEl.textContent = `${s.backend.toUpperCase()} • ${s.fps} FPS • ${s.chunksLoaded} chunks`;

    if (s.showDebug) {
      this.debugEl.classList.remove('hidden');
      this.debugEl.textContent =
        `DEBUG  X=${s.x.toFixed(1)}m  Y=${s.y.toFixed(1)}m  Z=${s.z.toFixed(1)}m  ` +
        `Yaw=${((s.yaw * 180) / Math.PI).toFixed(0)}°  Surface=${s.surface}  ` +
        `TerrainChunks=${s.terrainChunks}  Pending=${s.pendingChunks}  ActiveMeshes=${s.drawCalls}`;
    } else {
      this.debugEl.classList.add('hidden');
    }

    if (s.prompt) {
      this.promptEl.classList.remove('hidden');
      this.promptEl.textContent = s.prompt.label;
      this.promptEl.classList.toggle('discovered', s.prompt.alreadyDiscovered);
    } else {
      this.promptEl.classList.add('hidden');
    }
  }
}
