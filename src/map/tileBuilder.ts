import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { getUrbanMaterials } from './textures';
import type { BuildingCollider, RoadClass, TileData, Vec2 } from './types';

const ROAD_WIDTH: Record<RoadClass, { width: number; y: number; sidewalk: number }> = {
  highway: { width: 15.0, y: 0.14, sidewalk: 1.8 },
  primary: { width: 10.5, y: 0.12, sidewalk: 1.5 },
  secondary: { width: 8.0, y: 0.1, sidewalk: 1.2 },
  tertiary: { width: 6.2, y: 0.08, sidewalk: 0.9 },
  residential: { width: 4.6, y: 0.06, sidewalk: 0 },
  service: { width: 3.6, y: 0.05, sidewalk: 0 },
};

function pointToSegmentDistSq(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 0.0001) return (px - ax) ** 2 + (pz - az) ** 2;
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + t * dx;
  const cz = az + t * dz;
  return (px - cx) ** 2 + (pz - cz) ** 2;
}

interface RoadClearanceSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  clearSq: number;
}

function buildRoadClearanceSegments(data: TileData): RoadClearanceSegment[] {
  const segs: RoadClearanceSegment[] = [];

  const pushPath = (points: Vec2[], halfClearance: number) => {
    const clearSq = halfClearance * halfClearance;
    for (let i = 0; i < points.length - 1; i++) {
      const [ax, az] = points[i];
      const [bx, bz] = points[i + 1];
      segs.push({
        ax,
        az,
        bx,
        bz,
        minX: Math.min(ax, bx) - halfClearance,
        maxX: Math.max(ax, bx) + halfClearance,
        minZ: Math.min(az, bz) - halfClearance,
        maxZ: Math.max(az, bz) + halfClearance,
        clearSq,
      });
    }
  };

  for (const r of data.roads) {
    if (r.b === 1) continue; // Elevated flyovers pass over ground level
    const spec = ROAD_WIDTH[r.c] || ROAD_WIDTH.residential;
    // Keep the entire drivable road surface + 0.6m margin clear of buildings
    pushPath(r.p, spec.width * 0.5 + 0.6);
  }
  for (const rail of data.rails) {
    pushPath(rail.p, 3.0);
  }
  return segs;
}

function pointEncroachesRoad(px: number, pz: number, segs: RoadClearanceSegment[]): boolean {
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (px < s.minX || px > s.maxX || pz < s.minZ || pz > s.maxZ) continue;
    if (pointToSegmentDistSq(px, pz, s.ax, s.az, s.bx, s.bz) < s.clearSq) {
      return true;
    }
  }
  return false;
}

function buildingEncroachesRoad(
  poly: Vec2[],
  cx: number,
  cz: number,
  segs: RoadClearanceSegment[]
): boolean {
  if (pointEncroachesRoad(cx, cz, segs)) return true;
  for (let i = 0; i < poly.length; i++) {
    const [x0, z0] = poly[i];
    if (pointEncroachesRoad(x0, z0, segs)) return true;
    const [x1, z1] = poly[(i + 1) % poly.length];
    // Also check edge midpoint so long facades never bridge across a street
    if (pointEncroachesRoad((x0 + x1) * 0.5, (z0 + z1) * 0.5, segs)) return true;
  }
  return false;
}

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
  vRepeatMeters = 14,
  lateralOffset = 0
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

    const ux = -dz / len;
    const uz = dx / len;
    const ox = ux * lateralOffset;
    const oz = uz * lateralOffset;
    const nx = ux * half;
    const nz = uz * half;

    const ax = x0 + ox + nx, az = z0 + oz + nz;
    const bx = x0 + ox - nx, bz = z0 + oz - nz;
    const cx = x1 + ox + nx, cz = z1 + oz + nz;
    const dx2 = x1 + ox - nx, dz2 = z1 + oz - nz;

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

  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[(i + 1) % points.length];
    area += x0 * z1 - x1 * z0;
  }
  const ring = area > 0 ? [...points].reverse() : points;

  const uTileMeters = 14;
  const vTileMeters = 12.8;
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

    positions.push(
      x0, 0, z0,
      x1, 0, z1,
      x1, height, z1,
      x0, 0, z0,
      x1, height, z1,
      x0, height, z0
    );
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
    sidewalk: [] as THREE.BufferGeometry[],
    pondBank: [] as THREE.BufferGeometry[],
    railway: [] as THREE.BufferGeometry[],
    commercialWall: [] as THREE.BufferGeometry[],
    residentialWall: [] as THREE.BufferGeometry[],
    mosqueWall: [] as THREE.BufferGeometry[],
    rooftop: [] as THREE.BufferGeometry[],
    concreteDetail: [] as THREE.BufferGeometry[],
    darkMetal: [] as THREE.BufferGeometry[],
    lampBulb: [] as THREE.BufferGeometry[],
    waterTankBlue: [] as THREE.BufferGeometry[],
    parkGrass: [] as THREE.BufferGeometry[],
    stadiumTurf: [] as THREE.BufferGeometry[],
    water: [] as THREE.BufferGeometry[],
    treeFoliage: [] as THREE.BufferGeometry[],
    treeTrunk: [] as THREE.BufferGeometry[],
  };

  // 1. Parks, Pitches, Woods & Open Green Shapes
  for (const park of data.parks) {
    const geo = createWorldUVPolygon(park.p, park.k === 'pitch' ? 0.04 : 0.03, 18);
    if (!geo) continue;
    if (park.k === 'pitch') buckets.stadiumTurf.push(geo);
    else buckets.parkGrass.push(geo);
  }

  // 1b. Parking Lots & Paved Plazas
  if (data.parking) {
    for (const lot of data.parking) {
      const geo = createWorldUVPolygon(lot, 0.04, 8);
      if (geo) buckets.sidewalk.push(geo);
    }
  }

  // 2. Ponds, Dighis & Rivers with Concrete/Stone Perimeter Embankments
  for (const w of data.water) {
    const geo = createWorldUVPolygon(w.p, 0.05, 24);
    if (geo) buckets.water.push(geo);

    // Raised concrete/earthen pond bank border around every Feni pukur / dighi
    if (w.p.length >= 4) {
      const bankGeo = createUVRibbonGeometry(w.p, 1.8, 0.24, 6);
      if (bankGeo) buckets.pondBank.push(bankGeo);
    }
  }
  for (const ww of data.waterways) {
    const geo = createUVRibbonGeometry(ww.p, ww.w, 0.04, 24);
    if (geo) buckets.water.push(geo);
  }

  // 3. Textured Roads, Raised Sidewalks, Street Lamps & Bridges
  let lampCount = 0;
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

    // Raised concrete sidewalks flanking major urban roads
    if (!isBridge && spec.sidewalk > 0) {
      const offset = spec.width * 0.5 + spec.sidewalk * 0.5;
      const leftWalk = createUVRibbonGeometry(r.p, spec.sidewalk, roadY + 0.12, 4, offset);
      const rightWalk = createUVRibbonGeometry(r.p, spec.sidewalk, roadY + 0.12, 4, -offset);
      if (leftWalk) buckets.sidewalk.push(leftWalk);
      if (rightWalk) buckets.sidewalk.push(rightWalk);
    }

    // Street lamps & concrete utility poles along highway, primary, and secondary roads
    if ((r.c === 'highway' || r.c === 'primary' || r.c === 'secondary') && lampCount < 28) {
      let distAccum = 0;
      for (let i = 0; i < r.p.length - 1 && lampCount < 28; i++) {
        const [x0, z0] = r.p[i];
        const [x1, z1] = r.p[i + 1];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz);
        distAccum += len;
        if (distAccum >= 46 && len > 0.5) {
          distAccum = 0;
          const ux = -dz / len;
          const uz = dx / len;
          const side = lampCount % 2 === 0 ? 1 : -1;
          const poleDist = spec.width * 0.5 + 0.9;
          const px = x1 + ux * poleDist * side;
          const pz = z1 + uz * poleDist * side;

          const pole = normalizeForMerge(new THREE.CylinderGeometry(0.11, 0.16, 7.2, 6));
          pole.translate(px, roadY + 3.6, pz);
          buckets.darkMetal.push(pole);

          const armX = px - ux * 1.1 * side;
          const armZ = pz - uz * 1.1 * side;
          const bulb = normalizeForMerge(new THREE.BoxGeometry(0.75, 0.22, 0.35));
          bulb.translate(armX, roadY + 7.1, armZ);
          buckets.lampBulb.push(bulb);
          lampCount++;
        }
      }
    }

    // Concrete piers for bridges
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
  // Precompute road/rail clearance corridors so no building ever blocks a drivable road
  const roadSegs = buildRoadClearanceSegments(data);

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

    // Skip any building footprint overlapping a drivable road or railway
    if (buildingEncroachesRoad(b.p, cx, cz, roadSegs)) continue;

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

      // Bangladeshi rooftop details: Mosque dome + minaret, or chileykotha stair-head + Gazi blue/black water tank
      if (b.t === 'mosque') {
        const domeR = Math.min(3.8, (maxX - minX) * 0.25);
        const dome = normalizeForMerge(new THREE.SphereGeometry(domeR, 10, 8));
        dome.translate(cx, height + domeR * 0.4, cz);
        buckets.mosqueWall.push(dome);

        const minaret = normalizeForMerge(new THREE.CylinderGeometry(0.45, 0.65, 8.5, 8));
        minaret.translate(minX + 1.2, height + 4.25, minZ + 1.2);
        buckets.mosqueWall.push(minaret);
      } else if (levels >= 2) {
        if (seed > 0.35) {
          const tank = normalizeForMerge(new THREE.CylinderGeometry(0.68, 0.68, 1.35, 8));
          tank.translate(cx + 0.8, height + 0.68, cz);
          if (seed > 0.68) buckets.waterTankBlue.push(tank);
          else buckets.darkMetal.push(tank);
        }
        if (seed > 0.55 && maxX - minX > 6 && maxZ - minZ > 6) {
          // Chileykotha (rooftop stair access room common across Bangladesh)
          const stair = normalizeForMerge(new THREE.BoxGeometry(2.8, 2.4, 2.8));
          stair.translate(cx - 1.0, height + 1.2, cz - 0.6);
          buckets.concreteDetail.push(stair);
        }
      }

      colliders.push({ minX, maxX, minZ, maxZ, poly: b.p });
    } catch {
      // Skip malformed OSM polygons
    }
  }

  // 6. Real OSM Trees, Tree Rows, Woods, Compound Walls & Street Lamps
  let treeCount = 0;
  const addTree = (tx: number, tz: number, scale = 1.0) => {
    if (pointEncroachesRoad(tx, tz, roadSegs)) return;
    const h = 3.8 * scale;
    const trunk = normalizeForMerge(new THREE.CylinderGeometry(0.22 * scale, 0.36 * scale, h, 6));
    trunk.translate(tx, h * 0.5, tz);
    buckets.treeTrunk.push(trunk);

    const crown1 = normalizeForMerge(new THREE.DodecahedronGeometry(2.35 * scale, 1));
    crown1.translate(tx, h + 0.9 * scale, tz);
    buckets.treeFoliage.push(crown1);
    treeCount++;
  };

  if (data.trees) {
    for (const [tx, tz] of data.trees) {
      if (treeCount >= 90) break;
      const s = 0.82 + hash2D(tx, tz) * 0.42;
      addTree(tx, tz, s);
    }
  }

  for (const park of data.parks) {
    if (treeCount >= 110 || park.p.length < 3) break;
    if (park.k === 'wood') {
      for (let i = 0; i < park.p.length && treeCount < 110; i += 2) {
        addTree(park.p[i][0], park.p[i][1], 1.05);
      }
    } else if (park.k !== 'pitch') {
      addTree(park.p[0][0], park.p[0][1]);
      if (park.p.length > 4) addTree(park.p[2][0], park.p[2][1]);
    }
  }
  for (const w of data.water) {
    if (treeCount >= 120 || w.p.length < 5) break;
    addTree(w.p[0][0] + 2.5, w.p[0][1] + 2.5);
  }

  // Compound walls, fences & pond ghats/piers
  if (data.barriers) {
    for (const line of data.barriers) {
      for (let i = 0; i < line.length - 1; i++) {
        const [x0, z0] = line[i];
        const [x1, z1] = line[i + 1];
        const len = Math.hypot(x1 - x0, z1 - z0);
        if (len < 0.6 || len > 180) continue;
        const wall = normalizeForMerge(new THREE.BoxGeometry(len, 1.5, 0.35));
        wall.rotateY(-Math.atan2(z1 - z0, x1 - x0));
        wall.translate((x0 + x1) * 0.5, 0.75, (z0 + z1) * 0.5);
        buckets.concreteDetail.push(wall);
      }
    }
  }

  // Real OSM street lamps
  if (data.lamps) {
    for (const [lx, lz] of data.lamps.slice(0, 24)) {
      const pole = normalizeForMerge(new THREE.CylinderGeometry(0.1, 0.14, 6.8, 6));
      pole.translate(lx, 3.4, lz);
      buckets.darkMetal.push(pole);

      const bulb = normalizeForMerge(new THREE.BoxGeometry(0.6, 0.2, 0.35));
      bulb.translate(lx, 6.8, lz);
      buckets.lampBulb.push(bulb);
    }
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
  flushBucket(buckets.stadiumTurf, mats.stadiumTurf, false, true);
  flushBucket(buckets.water, mats.water, false, true);
  flushBucket(buckets.pondBank, mats.pondBank, false, true);
  flushBucket(buckets.sidewalk, mats.sidewalk, false, true);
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
  flushBucket(buckets.darkMetal, mats.darkMetal, true, true);
  flushBucket(buckets.lampBulb, mats.lampBulb, false, false);
  flushBucket(buckets.waterTankBlue, mats.waterTankBlue, true, true);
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
