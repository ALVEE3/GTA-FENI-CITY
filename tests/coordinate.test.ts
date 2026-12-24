import { describe, expect, it } from 'vitest';
import {
  chunkBounds,
  gameToGeo,
  gameToProjected,
  geoToGame,
  geoToProjected,
  isWithinBounds,
  projectedToGame,
  projectedToGeo,
  validateOrigin,
  worldToChunk,
} from '../src/world/GeoCoordinates';
import type { WorldOrigin } from '../src/world/types';

// Representative verified Feni Sadar town-centre reference (matches EPSG:32646 zone 46N)
const REF_WGS = { lat: 23.0156, lon: 91.3976 };
const proj = geoToProjected(REF_WGS);
const ORIGIN: WorldOrigin = {
  E0: proj.easting,
  N0: proj.northing,
  H0: 12.5,
  lat: REF_WGS.lat,
  lon: REF_WGS.lon,
};

function wgs84MeridionalMetersPerDeg(latDeg: number): number {
  const a = 6378137.0;
  const f = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const phi = (latDeg * Math.PI) / 180;
  const sinPhi = Math.sin(phi);
  const M = (a * (1 - e2)) / Math.pow(1 - e2 * sinPhi * sinPhi, 1.5);
  return (M * Math.PI) / 180;
}

describe('GeoCoordinates (EPSG:32646 <-> Babylon 1:1 metre space)', () => {
  it('enforces axis convention (+X East, -X West, -Z North, +Z South, +Y Up)', () => {
    const east = projectedToGame({ easting: ORIGIN.E0 + 100, northing: ORIGIN.N0, elevation: 15.5 }, ORIGIN);
    expect(east.x).toBeCloseTo(100, 6);
    expect(east.y).toBeCloseTo(3.0, 6);
    expect(east.z).toBeCloseTo(0, 6);

    const north = projectedToGame({ easting: ORIGIN.E0, northing: ORIGIN.N0 + 100, elevation: ORIGIN.H0 }, ORIGIN);
    expect(north.x).toBeCloseTo(0, 6);
    expect(north.z).toBeCloseTo(-100, 6);

    const south = projectedToGame({ easting: ORIGIN.E0, northing: ORIGIN.N0 - 50, elevation: ORIGIN.H0 }, ORIGIN);
    expect(south.z).toBeCloseTo(50, 6);
  });

  it('round-trips projected <-> game coordinates without drift', () => {
    const sample = { easting: ORIGIN.E0 + 1234.56, northing: ORIGIN.N0 - 789.12, elevation: 21.34 };
    const g = projectedToGame(sample, ORIGIN);
    const back = gameToProjected(g, ORIGIN);
    expect(back.easting).toBeCloseTo(sample.easting, 6);
    expect(back.northing).toBeCloseTo(sample.northing, 6);
    expect(back.elevation).toBeCloseTo(sample.elevation, 6);
  });

  it('measures a real 100 m geographic segment as ~100 game units (tolerance 0.05 m)', () => {
    // 100 m north along WGS84 ellipsoid meridian at ~23.0156°N
    const mPerDeg = wgs84MeridionalMetersPerDeg(REF_WGS.lat);
    const deltaLat = 100 / mPerDeg;
    const targetGeo = { lat: REF_WGS.lat + deltaLat, lon: REF_WGS.lon, elevation: ORIGIN.H0 };
    const g = geoToGame(targetGeo, ORIGIN);
    const gameDist = Math.hypot(g.x, g.z);
    expect(Math.abs(gameDist - 100.0)).toBeLessThan(0.05);
  });

  it('round-trips WGS84 <-> game space accurately', () => {
    const g = { x: 420.5, y: 4.2, z: -610.75 };
    const geo = gameToGeo(g, ORIGIN);
    const back = geoToGame({ ...geo, elevation: ORIGIN.H0 + g.y }, ORIGIN);
    expect(back.x).toBeCloseTo(g.x, 3);
    expect(back.z).toBeCloseTo(g.z, 3);
    expect(projectedToGeo(gameToProjected(g, ORIGIN)).lat).toBeCloseTo(geo.lat, 8);
  });

  it('computes 512 m chunks and bounds consistently', () => {
    expect(worldToChunk(0, 0, 512)).toEqual({ cx: 0, cz: 0, key: '0_0' });
    expect(worldToChunk(-1, -513, 512)).toEqual({ cx: -1, cz: -2, key: '-1_-2' });
    const b = chunkBounds(1, -1, 512);
    expect(b).toEqual({ minX: 512, maxX: 1024, minZ: -512, maxZ: 0 });
    expect(isWithinBounds(600, -100, b)).toBe(true);
    expect(isWithinBounds(100, -100, b)).toBe(false);
  });

  it('rejects null/non-finite origin values', () => {
    expect(() => validateOrigin({ ...ORIGIN, E0: Number.NaN })).toThrow();
  });
});
