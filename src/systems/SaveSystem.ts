import type { GameSettings } from '../world/types';

export interface SavePayload {
  schemaVersion: string;
  worldVersion: string;
  savedAt: string;
  player: {
    x: number;
    y: number;
    z: number;
    yaw: number;
  };
  lastSafeSpawn: {
    x: number;
    y: number;
    z: number;
  };
  discoveredLandmarks: string[];
  settings: GameSettings;
}

const DB_NAME = 'feni_sadar_open_world';
const DB_VERSION = 1;
const STORE_NAME = 'saves';
const SAVE_KEY = 'primary_slot';

export const DEFAULT_SETTINGS: GameSettings = {
  preset: 'medium',
  mouseSensitivity: 0.0024,
  invertY: false,
  cameraDistance: 6.2,
  fovDegrees: 62,
  volume: 0.5,
  showDebug: false,
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class SaveSystem {
  private readonly worldVersion: string;

  constructor(worldVersion: string) {
    this.worldVersion = worldVersion;
  }

  async load(): Promise<SavePayload | null> {
    if (typeof indexedDB === 'undefined') return null;
    try {
      const db = await openDb();
      const raw = await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(SAVE_KEY);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (!raw || typeof raw !== 'object') return null;
      const p = raw as Partial<SavePayload>;
      if (p.worldVersion !== this.worldVersion) {
        console.warn('[SaveSystem] Incompatible save worldVersion; ignoring old state safely.');
        return null;
      }
      if (
        !p.player ||
        !Number.isFinite(p.player.x) ||
        !Number.isFinite(p.player.y) ||
        !Number.isFinite(p.player.z)
      ) {
        console.warn('[SaveSystem] Corrupted player coordinates in save; resetting safely.');
        return null;
      }
      return {
        schemaVersion: '1.0.0',
        worldVersion: this.worldVersion,
        savedAt: String(p.savedAt ?? new Date().toISOString()),
        player: {
          x: p.player.x,
          y: p.player.y,
          z: p.player.z,
          yaw: Number.isFinite(p.player.yaw) ? p.player.yaw : 0,
        },
        lastSafeSpawn: p.lastSafeSpawn && Number.isFinite(p.lastSafeSpawn.x)
          ? p.lastSafeSpawn
          : { x: 0, y: 0, z: 0 },
        discoveredLandmarks: Array.isArray(p.discoveredLandmarks)
          ? p.discoveredLandmarks.filter((s) => typeof s === 'string')
          : [],
        settings: { ...DEFAULT_SETTINGS, ...(p.settings ?? {}) },
      };
    } catch (err) {
      console.warn('[SaveSystem] Failed to read IndexedDB save:', err);
      return null;
    }
  }

  async save(payload: Omit<SavePayload, 'schemaVersion' | 'worldVersion' | 'savedAt'>): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await openDb();
      const full: SavePayload = {
        schemaVersion: '1.0.0',
        worldVersion: this.worldVersion,
        savedAt: new Date().toISOString(),
        ...payload,
      };
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(full, SAVE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch (err) {
      console.warn('[SaveSystem] Failed to persist IndexedDB save:', err);
    }
  }

  async reset(): Promise<void> {
    if (typeof indexedDB === 'undefined') return;
    try {
      const db = await openDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).delete(SAVE_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    } catch (err) {
      console.warn('[SaveSystem] Failed to reset IndexedDB save:', err);
    }
  }
}
