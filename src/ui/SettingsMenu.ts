import type { GameSettings, GraphicsPreset } from '../world/types';

export class SettingsMenu {
  private readonly root: HTMLElement;
  private readonly presetEl: HTMLSelectElement;
  private readonly sensEl: HTMLInputElement;
  private readonly invertEl: HTMLInputElement;
  private readonly distEl: HTMLInputElement;
  private readonly fovEl: HTMLInputElement;
  private readonly volEl: HTMLInputElement;
  private readonly debugEl: HTMLInputElement;

  constructor(initial: GameSettings, private readonly onChange: (s: GameSettings) => void) {
    this.root = document.getElementById('settings-menu')!;
    this.presetEl = document.getElementById('set-preset') as HTMLSelectElement;
    this.sensEl = document.getElementById('set-sens') as HTMLInputElement;
    this.invertEl = document.getElementById('set-invert') as HTMLInputElement;
    this.distEl = document.getElementById('set-dist') as HTMLInputElement;
    this.fovEl = document.getElementById('set-fov') as HTMLInputElement;
    this.volEl = document.getElementById('set-vol') as HTMLInputElement;
    this.debugEl = document.getElementById('set-debug') as HTMLInputElement;

    this.applyValues(initial);

    const emit = () => {
      onChange({
        preset: this.presetEl.value as GraphicsPreset,
        mouseSensitivity: Number(this.sensEl.value),
        invertY: this.invertEl.checked,
        cameraDistance: Number(this.distEl.value),
        fovDegrees: Number(this.fovEl.value),
        volume: Number(this.volEl.value),
        showDebug: this.debugEl.checked,
      });
    };

    [this.presetEl, this.sensEl, this.invertEl, this.distEl, this.fovEl, this.volEl, this.debugEl].forEach((el) =>
      el.addEventListener('change', emit)
    );
    document.getElementById('btn-settings-close')!.addEventListener('click', () => this.setVisible(false));
  }

  applyValues(s: GameSettings): void {
    this.presetEl.value = s.preset;
    this.sensEl.value = String(s.mouseSensitivity);
    this.invertEl.checked = s.invertY;
    this.distEl.value = String(s.cameraDistance);
    this.fovEl.value = String(s.fovDegrees);
    this.volEl.value = String(s.volume);
    this.debugEl.checked = s.showDebug;
  }

  get isOpen(): boolean {
    return !this.root.classList.contains('hidden');
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }
}
