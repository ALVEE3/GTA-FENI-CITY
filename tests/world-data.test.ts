import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateOrigin } from '../src/world/GeoCoordinates';
import type { BoundaryCollection, ChunkIndex, TerrainIndex, WorldManifest } from '../src/world/types';

const WORLD_DIR = path.resolve('public/world/feni-sadar');

describe('Generated Feni Sadar world dataset integrity', () => {
  const hasManifest = fs.existsSync(path.join(WORLD_DIR, 'manifest.json'));

  it.skipIf(!hasManifest)('manifest has verified non-null origin and spawn inside official Upazila', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(WORLD_DIR, 'manifest.json'), 'utf8')) as WorldManifest;
    validateOrigin(manifest.coordinateSystem.origin);
    expect(manifest.coordinateSystem.projectedCrs).toBe('EPSG:32646');
    expect(manifest.spawn.insideOfficialUpazila).toBe(true);
    expect(manifest.spawn.snappedRoadSourceId).toMatch(/^osm:/);
    expect(manifest.coverage.officialAreaKm2).toBeGreaterThan(100);
  });

  it.skipIf(!hasManifest)('exports official Upazila and ADM4 union boundaries', () => {
    const up = JSON.parse(fs.readFileSync(path.join(WORLD_DIR, 'boundaries/upazila.json'), 'utf8')) as BoundaryCollection;
    const un = JSON.parse(fs.readFileSync(path.join(WORLD_DIR, 'boundaries/unions.json'), 'utf8')) as BoundaryCollection;
    expect(up.features.length).toBeGreaterThanOrEqual(1);
    expect(un.features.length).toBeGreaterThanOrEqual(1);
  });

  it.skipIf(!hasManifest)('terrain heightfield binary chunks match 65x65 Float32 byte size', () => {
    const ti = JSON.parse(fs.readFileSync(path.join(WORLD_DIR, 'terrain/terrain-index.json'), 'utf8')) as TerrainIndex;
    expect(ti.chunkSizeMeters).toBe(512);
    expect(ti.gridSize).toBe(65);
    expect(ti.chunkCount).toBeGreaterThan(0);
    const sample = ti.chunks[Math.floor(ti.chunks.length / 2)];
    const stat = fs.statSync(path.join(WORLD_DIR, sample.file));
    expect(stat.size).toBe(65 * 65 * 4);
  });

  it.skipIf(!hasManifest)('vertical-slice vector chunks contain roads and buildings with source IDs', () => {
    const ci = JSON.parse(fs.readFileSync(path.join(WORLD_DIR, 'chunks/index.json'), 'utf8')) as ChunkIndex;
    expect(ci.totals.roads).toBeGreaterThan(0);
    expect(ci.totals.buildings).toBeGreaterThan(0);
    const center = ci.chunks.find((c) => c.key === '0_0') ?? ci.chunks[0];
    const data = JSON.parse(fs.readFileSync(path.join(WORLD_DIR, center.file), 'utf8'));
    if (data.roads.length > 0) expect(data.roads[0].id).toMatch(/^osm:/);
    if (data.buildings.length > 0) {
      expect(data.buildings[0].id).toMatch(/^osm:/);
      expect(typeof data.buildings[0].hs).toBe('string');
    }
  });
});
