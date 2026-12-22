import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getUrbanMaterials } from './textures';
import type { BuildingCollider, RoadClass, TileData, Vec2 } from './types';

const ROAD_WIDTH: Record<RoadClass, { width: number; y: number }> = {
  highway: { width: 17, y: 0.14 },
  primary: { width: 12.5, y: 0.12 },
  secondary: { width: 9.2, y: 0.1 },
  tertiary: { width: 7.2, y: 0.08 },
  residential: { width: 5.4, y: 0.06 },
  service: { width: 4.0, y: 0.05 },
};

function hash2D(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function normalizeForMerge(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    const count = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return g;
}

/**
 * Builds a UV-mapped road/railway/waterway ribbon where u = 0..1 across width
 * and v advances smoothly in world meters along the path.
 */
function createUVRibbonGeometry(
  points: Vec2[],
  width: number,
  y: number,
  vRepeatMeters = 14
): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const half = width * 0.5;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];

  let vCursor = 0;

  for (let i = 0; i < points.length - 1; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[i + 1];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) continue;

    const nx = (-dz / len) * half;
    const nz = (dx / len) * half;

    const ax = x0 + nx, az = z0 + nz;
    const bx = x0 - nx, bz = z0 - nz;
    const cx = x1 + nx, cz = z1 + nz;
    const dx2 = x1 - nx, dz2 = z1 - nz;

    const v0 = vCursor;
    const v1 = vCursor + len / vRepeatMeters;
    vCursor = v1;

    positions.push(
      ax, y, az,
      cx, y, cz,
      bx, y, bz,
      bx, y, bz,
      cx, y, cz,
      dx2, y, dz2
    );
    for (let k = 0; k < 6; k++) normals.push(0, 1, 0);
    uvs.push(
      0, v0,
      0, v1,
      1, v0,
      1, v0,
      0, v1,
      1, v1
    );
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geo;
}

/**
 * Builds a flat world-UV polygon (used for rooftops, lakes, parks).
 */
function createWorldUVPolygon(
  points: Vec2[],
  y: number,
  uvScale = 12
): THREE.BufferGeometry | null {
  if (points.length < 3) return null;
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], -points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], -points[i][1]);
  }
  shape.closePath();

  const geo = normalizeForMerge(new THREE.ShapeGeometry(shape));
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, y, 0);

  // World-space planar UVs so textures never stretch
  const pos = geo.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    uv[i * 2] = pos.getX(i) / uvScale;
    uv[i * 2 + 1] = pos.getZ(i) / uvScale;
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

/**
 * Builds clean world-UV extruded walls for a building footprint (no stretched roof UVs).
 */
function createBuildingWalls(points: Vec2[], height: number): THREE.BufferGeometry | null {
  if (points.length < 3) return null;
  const positions: number[] = [];
  const uvs: number[] = [];

  // Ensure consistent outward-facing winding using signed area
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[(i + 1) % points.length];
    area += x0 * z1 - x1 * z0;
  }
  const ring = area > 0 ? [...points].reverse() : points;

  const uTileMeters = 14; // 4 facade bays across 14m
  const vTileMeters = 12.8; // 4 floors vertically across 12.8m
  let uCursor = 0;

  for (let i = 0; i < ring.length; i++) {
    const [x0, z0] = ring[i];
    const [x1, z1] = ring[(i + 1) % ring.length];
    const segLen = Math.hypot(x1 - x0, z1 - z0);
    if (segLen < 0.2) continue;

    const u0 = uCursor;
    const u1 = uCursor + segLen / uTileMeters;
    uCursor = u1;

    const vTop = height / vTileMeters;

    // Two triangles per wall quad
    positions.push(
      x0, 0, z0,
      x1, 0, z1,
      x1, height, z1,
      x0, 0, z0,
      x1, height, z1,
      x0, height, z0
    );
    // Align floor 3 (ground floor) to v=0 and top floors upward
    uvs.push(
      u0, 0,
      u1, 0,
      u1, vTop,
      u0, 0,
      u1, vTop,
      u0, vTop
    );
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

export interface BuiltTile {
  group: THREE.Group;
  colliders: BuildingCollider[];
  dispose: () => void;
}

export function buildTileMesh(data: TileData): BuiltTile {
  const mats = getUrbanMaterials();
  const group = new THREE.Group();
  const colliders: BuildingCollider[] = [];

  const buckets = {
    highwayRoad: [] as THREE.BufferGeometry[],
    primaryRoad: [] as THREE.BufferGeometry[],
    localRoad: [] as THREE.BufferGeometry[],
    flyoverDeck: [] as THREE.BufferGeometry[],
    railway: [] as THREE.BufferGeometry[],
    commercialWall: [] as THREE.BufferGeometry[],
    residentialWall: [] as THREE.BufferGeometry[],
    mosqueWall: [] as THREE.BufferGeometry[],
    rooftop: [] as THREE.BufferGeometry[],
    concreteDetail: [] as THREE.BufferGeometry[],
    parkGrass: [] as THREE.BufferGeometry[],
    water: [] as THREE.BufferGeometry[],
    treeFoliage: [] as THREE.BufferGeometry[],
    treeTrunk: [] as THREE.BufferGeometry[],
  };

  // 1. Parks & Stadium Grass
  for (const park of data.parks) {
    const geo = createWorldUVPolygon(park.p, 0.03, 18);
    if (geo) buckets.parkGrass.push(geo);
  }

  // 2. Water bodies (Raja Jhir Dighi, Bijoy Singh Dighi, rivers & canals)
  for (const w of data.water) {
    const geo = createWorldUVPolygon(w.p, 0.04, 24);
    if (geo) buckets.water.push(geo);
  }
  for (const ww of data.waterways) {
    const geo = createUVRibbonGeometry(ww.p, ww.w, 0.04, 24);
    if (geo) buckets.water.push(geo);
  }

  // 3. Textured Roads & Mohipal Flyover Bridges
  for (const r of data.roads) {
    const spec = ROAD_WIDTH[r.c] || ROAD_WIDTH.residential;
    const isBridge = r.b === 1;
    const roadY = isBridge ? 5.0 : spec.y;

    const roadGeo = createUVRibbonGeometry(r.p, spec.width, roadY, 16);
    if (roadGeo) {
      if (isBridge) buckets.flyoverDeck.push(roadGeo);
      else if (r.c === 'highway') buckets.highwayRoad.push(roadGeo);
      else if (r.c === 'primary' || r.c === 'secondary') buckets.primaryRoad.push(roadGeo);
      else buckets.localRoad.push(roadGeo);
    }

    // Concrete piers for Mohipal Flyover & bridges
    if (isBridge && r.p.length >= 2) {
      for (let i = 0; i < r.p.length; i += 2) {
        const [px, pz] = r.p[i];
        const pier = normalizeForMerge(new THREE.BoxGeometry(1.8, roadY, 1.8));
        pier.translate(px, roadY * 0.5, pz);
        buckets.concreteDetail.push(pier);
      }
    }
  }

  // 4. Bangladesh Railway
  for (const rail of data.rails) {
    const geo = createUVRibbonGeometry(rail.p, 4.4, 0.1, 6);
    if (geo) buckets.railway.push(geo);
  }

  // 5. Realistic Textured Bangladeshi Buildings from real OSM footprints
  for (const b of data.buildings) {
    if (b.p.length < 3) continue;

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const [x, z] of b.p) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const seed = hash2D(cx, cz);

    const levels =
      b.l && b.l > 0
        ? Math.min(b.l, 12)
        : b.t === 'comm'
          ? 2 + Math.floor(seed * 5)
          : 1 + Math.floor(seed * 4);
    const height = Math.max(3.6, levels * 3.2);

    try {
      const walls = createBuildingWalls(b.p, height);
      if (walls) {
        if (b.t === 'mosque') buckets.mosqueWall.push(walls);
        else if (b.t === 'comm' || seed > 0.62) buckets.commercialWall.push(walls);
        else buckets.residentialWall.push(walls);
      }

      const roof = createWorldUVPolygon(b.p, height + 0.02, 12);
      if (roof) buckets.rooftop.push(roof);

      // Rooftop architectural details: Mosque dome or Bangladeshi overhead water tank & stair-head
      if (b.t === 'mosque') {
        const dome = normalizeForMerge(
          new THREE.SphereGeometry(Math.min(3.8, (maxX - minX) * 0.25), 10, 8)
        );
        dome.translate(cx, height + 1.4, cz);
        buckets.mosqueWall.push(dome);
      } else if (levels >= 2 && seed > 0.42) {
        const tank = normalizeForMerge(new THREE.CylinderGeometry(0.7, 0.7, 1.4, 8));
        tank.translate(cx, height + 0.7, cz);
        buckets.concreteDetail.push(tank);
      }

      colliders.push({ minX, maxX, minZ, maxZ });
    } catch {
      // Skip malformed OSM polygons
    }
  }

  // 6. Lush layered trees in parks
  let treeCount = 0;
  for (const park of data.parks) {
    if (treeCount > 24 || park.p.length < 3) break;
    const [tx, tz] = park.p[0];
    const trunk = normalizeForMerge(new THREE.CylinderGeometry(0.22, 0.36, 3.6, 6));
    trunk.translate(tx, 1.8, tz);
    buckets.treeTrunk.push(trunk);

    const crown1 = normalizeForMerge(new THREE.DodecahedronGeometry(2.3, 1));
    crown1.translate(tx, 4.4, tz);
    buckets.treeFoliage.push(crown1);
    treeCount++;
  }

  const createdGeos: THREE.BufferGeometry[] = [];

  const flushBucket = (
    geos: THREE.BufferGeometry[],
    mat: THREE.Material,
    castShadow = false,
    receiveShadow = true
  ) => {
    if (geos.length === 0) return;
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    group.add(mesh);
    createdGeos.push(merged);
  };

  flushBucket(buckets.parkGrass, mats.parkGrass, false, true);
  flushBucket(buckets.water, mats.water, false, true);
  flushBucket(buckets.highwayRoad, mats.highwayRoad, false, true);
  flushBucket(buckets.primaryRoad, mats.primaryRoad, false, true);
  flushBucket(buckets.localRoad, mats.localRoad, false, true);
  flushBucket(buckets.flyoverDeck, mats.flyoverDeck, true, true);
  flushBucket(buckets.railway, mats.railway, false, true);
  flushBucket(buckets.commercialWall, mats.commercialWall, true, true);
  flushBucket(buckets.residentialWall, mats.residentialWall, true, true);
  flushBucket(buckets.mosqueWall, mats.mosqueWall, true, true);
  flushBucket(buckets.rooftop, mats.rooftop, false, true);
  flushBucket(buckets.concreteDetail, mats.concreteDetail, true, true);
  flushBucket(buckets.treeTrunk, mats.treeTrunk, true, true);
  flushBucket(buckets.treeFoliage, mats.treeFoliage, true, true);

  return {
    group,
    colliders,
    dispose: () => {
      for (const g of createdGeos) g.dispose();
    },
  };
}
