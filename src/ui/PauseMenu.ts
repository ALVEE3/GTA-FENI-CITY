export class PauseMenu {
  private readonly root: HTMLElement;

  constructor(handlers: {
    onResume: () => void;
    onSettings: () => void;
    onSave: () => void;
    onResetSave: () => void;
    onRespawn: () => void;
  }) {
    this.root = document.getElementById('pause-menu')!;
    document.getElementById('btn-resume')!.addEventListener('click', handlers.onResume);
    document.getElementById('btn-pause-settings')!.addEventListener('click', handlers.onSettings);
    document.getElementById('btn-save')!.addEventListener('click', handlers.onSave);
    document.getElementById('btn-respawn')!.addEventListener('click', handlers.onRespawn);
    document.getElementById('btn-reset-save')!.addEventListener('click', () => {
      if (window.confirm('Reset all local Feni Sadar save data and discoveries?')) {
        handlers.onResetSave();
      }
    });
  }

  get isOpen(): boolean {
    return !this.root.classList.contains('hidden');
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }
}
