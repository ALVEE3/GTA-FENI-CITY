import proj4 from 'proj4';
import type { WorldOrigin } from './types';

export const WGS84_CRS = 'EPSG:4326';
export const UTM_46N_CRS = 'EPSG:32646';
export const UTM_46N_PROJ4 =
  '+proj=utm +zone=46 +datum=WGS84 +units=m +no_defs +type=crs';

proj4.defs(UTM_46N_CRS, UTM_46N_PROJ4);

export interface ProjectedCoord {
  easting: number;
  northing: number;
  elevation: number;
}

export interface GameCoord {
  x: number;
  y: number;
  z: number;
}

export interface GeoCoord {
  lat: number;
  lon: number;
  elevation?: number;
}

export interface ChunkCoord {
  cx: number;
  cz: number;
  key: string;
}

export interface WorldBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Converts projected metric coordinates (EPSG:32646 Easting, Northing, EGM2008 H)
 * into Babylon.js world coordinates (1 unit = 1 metre):
 *   X =  E - E0  (+X East,  -X West)
 *   Y =  H - H0  (+Y Up)
 *   Z = -(N - N0) (+Z South, -Z North)
 */
export function projectedToGame(p: ProjectedCoord, origin: WorldOrigin): GameCoord {
  return {
    x: p.easting - origin.E0,
    y: p.elevation - origin.H0,
    z: -(p.northing - origin.N0),
  };
}

/**
 * Inverse transform from Babylon.js game coordinates back to projected EPSG:32646 metres.
 */
export function gameToProjected(g: GameCoord, origin: WorldOrigin): ProjectedCoord {
  return {
    easting: origin.E0 + g.x,
    northing: origin.N0 - g.z,
    elevation: origin.H0 + g.y,
  };
}

/**
 * Converts WGS84 (lat, lon) to projected EPSG:32646 metres.
 * Intended only for infrequent UI / save / debug conversions — never per-vertex per frame.
 */
export function geoToProjected(geo: GeoCoord): ProjectedCoord {
  const [easting, northing] = proj4(WGS84_CRS, UTM_46N_CRS, [geo.lon, geo.lat]);
  return {
    easting,
    northing,
    elevation: geo.elevation ?? 0,
  };
}

export function projectedToGeo(p: ProjectedCoord): GeoCoord {
  const [lon, lat] = proj4(UTM_46N_CRS, WGS84_CRS, [p.easting, p.northing]);
  return { lat, lon, elevation: p.elevation };
}

export function geoToGame(geo: GeoCoord, origin: WorldOrigin): GameCoord {
  const p = geoToProjected(geo);
  return projectedToGame(p, origin);
}

export function gameToGeo(g: GameCoord, origin: WorldOrigin): GeoCoord {
  const p = gameToProjected(g, origin);
  return projectedToGeo(p);
}

export function worldToChunk(x: number, z: number, chunkSizeMeters: number): ChunkCoord {
  const cx = Math.floor(x / chunkSizeMeters);
  const cz = Math.floor(z / chunkSizeMeters);
  return { cx, cz, key: `${cx}_${cz}` };
}

export function chunkBounds(cx: number, cz: number, chunkSizeMeters: number): WorldBounds {
  const minX = cx * chunkSizeMeters;
  const minZ = cz * chunkSizeMeters;
  return {
    minX,
    maxX: minX + chunkSizeMeters,
    minZ,
    maxZ: minZ + chunkSizeMeters,
  };
}

export function isWithinBounds(x: number, z: number, bounds: WorldBounds): boolean {
  return x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ;
}

export function validateOrigin(origin: WorldOrigin): void {
  if (
    !Number.isFinite(origin.E0) ||
    !Number.isFinite(origin.N0) ||
    !Number.isFinite(origin.H0) ||
    !Number.isFinite(origin.lat) ||
    !Number.isFinite(origin.lon)
  ) {
    throw new Error('Invalid world origin: E0, N0, H0, lat, and lon must be finite numbers.');
  }
}
