import type { ActiveLandmark, LandmarkManager } from '../world/LandmarkManager';
import type { DiscoverySystem } from './DiscoverySystem';

export interface InteractionPrompt {
  landmark: ActiveLandmark;
  alreadyDiscovered: boolean;
  label: string;
}

/**
 * Checks proximity to verified OSM POIs/landmarks and handles `E` interaction discovery.
 */
export class InteractionSystem {
  constructor(
    private readonly landmarks: LandmarkManager,
    private readonly discoveries: DiscoverySystem,
    private readonly onNewDiscovery: (lm: ActiveLandmark) => void
  ) {}

  getPrompt(playerX: number, playerZ: number): InteractionPrompt | null {
    const lm = this.landmarks.getNearestLandmark(playerX, playerZ, 22);
    if (!lm) return null;
    const already = this.discoveries.has(lm.id);
    return {
      landmark: lm,
      alreadyDiscovered: already,
      label: already
        ? `${lm.name} (${lm.category.replace(/_/g, ' ')}) — Already discovered`
        : `Press [E] to discover ${lm.name}`,
    };
  }

  tryInteract(playerX: number, playerZ: number): ActiveLandmark | null {
    const lm = this.landmarks.getNearestLandmark(playerX, playerZ, 22);
    if (!lm) return null;
    const isNew = this.discoveries.discover(lm.id, lm.name, lm.category);
    this.landmarks.markDiscovered(lm.id);
    if (isNew) {
      this.onNewDiscovery(lm);
    }
    return lm;
  }
}
