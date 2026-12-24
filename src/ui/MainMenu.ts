export class MainMenu {
  private readonly root: HTMLElement;
  private readonly playBtn: HTMLElement;
  private readonly settingsBtn: HTMLElement;

  constructor(onPlay: () => void, onOpenSettings: () => void) {
    this.root = document.getElementById('main-menu')!;
    this.playBtn = document.getElementById('btn-play')!;
    this.settingsBtn = document.getElementById('btn-main-settings')!;
    this.playBtn.addEventListener('click', onPlay);
    this.settingsBtn.addEventListener('click', onOpenSettings);
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible);
  }
}
