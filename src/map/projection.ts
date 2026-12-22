const METERS_PER_DEG_LAT = 111320;

export function unproject(
  x: number,
  z: number,
  originLat: number,
  originLon: number
): { lat: number; lon: number } {
  const metersPerDegLon = METERS_PER_DEG_LAT * Math.cos((originLat * Math.PI) / 180);
  const lat = originLat - z / METERS_PER_DEG_LAT;
  const lon = originLon + x / metersPerDegLon;
  return { lat, lon };
}
