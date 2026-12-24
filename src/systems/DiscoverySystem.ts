export interface DiscoveryEntry {
  id: string;
  name: string;
  category: string;
  discoveredAt: string;
}

/**
 * Tracks discovered real-world landmarks/POIs in the player's exploration journal.
 * State persists independently of chunk unloading.
 */
export class DiscoverySystem {
  private readonly discovered = new Map<string, DiscoveryEntry>();
  private readonly listeners = new Set<(entry: DiscoveryEntry) => void>();

  hydrate(ids: string[]): void {
    for (const id of ids) {
      if (!this.discovered.has(id)) {
        this.discovered.set(id, {
          id,
          name: id,
          category: 'saved',
          discoveredAt: new Date().toISOString(),
        });
      }
    }
  }

  get count(): number {
    return this.discovered.size;
  }

  getIds(): string[] {
    return Array.from(this.discovered.keys());
  }

  getIdSet(): Set<string> {
    return new Set(this.discovered.keys());
  }

  has(id: string): boolean {
    return this.discovered.has(id);
  }

  getEntries(): DiscoveryEntry[] {
    return Array.from(this.discovered.values());
  }

  discover(id: string, name: string, category: string): boolean {
    const existing = this.discovered.get(id);
    if (existing) {
      if (existing.name === id) {
        existing.name = name;
        existing.category = category;
      }
      return false;
    }
    const entry: DiscoveryEntry = {
      id,
      name,
      category,
      discoveredAt: new Date().toISOString(),
    };
    this.discovered.set(id, entry);
    for (const l of this.listeners) l(entry);
    return true;
  }

  clear(): void {
    this.discovered.clear();
  }

  onDiscover(cb: (entry: DiscoveryEntry) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}
