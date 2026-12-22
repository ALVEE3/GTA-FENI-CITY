import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BuildingCollider, RoadClass, TileData, Vec2 } from './types';

const ROAD_STYLE: Record<RoadClass, { width: number; y: number; color: number; line: boolean }> = {
  highway: { width: 16, y: 0.14, color: 0x2c303a, line: true },
  primary: { width: 11.5, y: 0.12, color: 0x343944, line: true },
  secondary: { width: 8.5, y: 0.1, color: 0x3b404c, line: true },
  tertiary: { width: 6.5, y: 0.08, color: 0x454a57, line: false },
  residential: { width: 4.8, y: 0.06, color: 0x4f5461, line: false },
  service: { width: 3.5, y: 0.05, color: 0x575b66, line: false },
};

// Stylized GTA Vice City / San Andreas warm Bangladeshi urban palette
const RES_COLORS = [0xf2d7b6, 0xe8b89a, 0xd8d2c5, 0xc7dfd4, 0xf0c987, 0xd9a79c, 0xc9d6df];
const COMM_COLORS = [0xffb86c, 0xf28b82, 0x81ecec, 0xf6e58d, 0xbadc58, 0xdff9fb, 0xffcccc];
const MOSQUE_COLOR = 0xf4f9f4;

function hash2D(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function colorizeGeometry(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const nonIndexed = geo.index ? geo.toNonIndexed() : geo;
  const count = nonIndexed.attributes.position.count;
  const color = new THREE.Color(hex);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  nonIndexed.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  // Strip UVs if inconsistent before merging
  if (nonIndexed.attributes.uv) nonIndexed.deleteAttribute('uv');
  return nonIndexed;
}

function createRibbonGeometry(points: Vec2[], width: number, y: number): THREE.BufferGeometry | null {
  if (points.length < 2) return null;
  const half = width * 0.5;
  const positions: number[] = [];
  const normals: number[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const [x0, z0] = points[i];
    const [x1, z1] = points[i + 1];
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    if (len < 0.2) continue;
    const nx = (-dz / len) * half;
    const nz = (dx / len) * half;

    // Quad as 2 triangles (counter-clockwise facing +Y)
    const ax = x0 + nx, az = z0 + nz;
    const bx = x0 - nx, bz = z0 - nz;
    const cx = x1 + nx, cz = z1 + nz;
    const dx2 = x1 - nx, dz2 = z1 - nz;

    positions.push(
      ax, y, az,
      cx, y, cz,
      bx, y, bz,
      bx, y, bz,
      cx, y, cz,
      dx2, y, dz2
    );
    for (let k = 0; k < 6; k++) normals.push(0, 1, 0);
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  return geo;
}

function createFlatPolygonGeometry(points: Vec2[], y: number): THREE.BufferGeometry | null {
  if (points.length < 3) return null;
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], -points[0][1]);
  for (let i = 1; i < points.length; i++) {
    shape.lineTo(points[i][0], -points[i][1]);
  }
  shape.closePath();
  const geo = new THREE.ShapeGeometry(shape);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, y, 0);
  return geo;
}

// Shared materials across all tiles for ultra-low draw calls
const vertexColorMat = new THREE.MeshLambertMaterial({
  vertexColors: true,
  flatShading: true,
});

const waterMat = new THREE.MeshPhongMaterial({
  color: 0x1e90ff,
  emissive: 0x093159,
  specular: 0x88ddff,
  shininess: 65,
  flatShading: true,
});

export interface BuiltTile {
  group: THREE.Group;
  colliders: BuildingCollider[];
  dispose: () => void;
}

export function buildTileMesh(data: TileData): BuiltTile {
  const group = new THREE.Group();
  const solidGeos: THREE.BufferGeometry[] = [];
  const waterGeos: THREE.BufferGeometry[] = [];
  const colliders: BuildingCollider[] = [];

  // 1. Parks / green fields
  for (const park of data.parks) {
    const geo = createFlatPolygonGeometry(park.p, 0.03);
    if (geo) solidGeos.push(colorizeGeometry(geo, 0x45a85f));
  }

  // 2. Water bodies (Raja Jhir Dighi, Bijoy Singh Dighi, ponds) & waterways
  for (const w of data.water) {
    const geo = createFlatPolygonGeometry(w.p, 0.04);
    if (geo) {
      const nonIdx = geo.index ? geo.toNonIndexed() : geo;
      if (nonIdx.attributes.uv) nonIdx.deleteAttribute('uv');
      waterGeos.push(nonIdx);
    }
  }
  for (const ww of data.waterways) {
    const geo = createRibbonGeometry(ww.p, ww.w, 0.04);
    if (geo) waterGeos.push(geo);
  }

  // 3. Roads & Bridges (e.g. Mohipal Flyover)
  for (const r of data.roads) {
    const style = ROAD_STYLE[r.c] || ROAD_STYLE.residential;
    const isBridge = r.b === 1;
    const roadY = isBridge ? 4.8 : style.y;

    const roadGeo = createRibbonGeometry(r.p, style.width, roadY);
    if (roadGeo) solidGeos.push(colorizeGeometry(roadGeo, isBridge ? 0x5c6370 : style.color));

    // Center lane stripe for major roads
    if (style.line) {
      const stripeGeo = createRibbonGeometry(r.p, 0.35, roadY + 0.03);
      if (stripeGeo) {
        solidGeos.push(colorizeGeometry(stripeGeo, r.c === 'highway' ? 0xffb142 : 0xf5f6fa));
      }
    }

    // Bridge piers for Mohipal Flyover / highway bridges
    if (isBridge && r.p.length >= 2) {
      for (let i = 0; i < r.p.length; i += 2) {
        const [px, pz] = r.p[i];
        const pier = new THREE.BoxGeometry(1.6, roadY, 1.6);
        pier.translate(px, roadY * 0.5, pz);
        solidGeos.push(colorizeGeometry(pier, 0x8d95a5));
      }
    }
  }

  // 4. Bangladesh Railway lines
  for (const rail of data.rails) {
    const bed = createRibbonGeometry(rail.p, 4.2, 0.09);
    if (bed) solidGeos.push(colorizeGeometry(bed, 0x6b5b53));
    const track = createRibbonGeometry(rail.p, 1.6, 0.13);
    if (track) solidGeos.push(colorizeGeometry(track, 0xc2ccd6));
  }

  // 5. Stylized Low-Poly Bangladeshi Buildings from real OSM footprints
  for (const b of data.buildings) {
    if (b.p.length < 3) continue;

    // Bounding box for collider + deterministic pseudo-random height/color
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

    const levels = b.l && b.l > 0 ? Math.min(b.l, 12) : b.t === 'comm' ? 2 + Math.floor(seed * 4) : 1 + Math.floor(seed * 3);
    const height = Math.max(3.4, levels * 3.2);

    try {
      const shape = new THREE.Shape();
      shape.moveTo(b.p[0][0], -b.p[0][1]);
      for (let i = 1; i < b.p.length; i++) {
        shape.lineTo(b.p[i][0], -b.p[i][1]);
      }
      shape.closePath();

      const extrude = new THREE.ExtrudeGeometry(shape, {
        depth: height,
        bevelEnabled: false,
      });
      extrude.rotateX(-Math.PI / 2);

      let hex: number;
      if (b.t === 'mosque') {
        hex = MOSQUE_COLOR;
      } else if (b.t === 'comm') {
        hex = COMM_COLORS[Math.floor(seed * COMM_COLORS.length)];
      } else {
        hex = RES_COLORS[Math.floor(seed * RES_COLORS.length)];
      }

      solidGeos.push(colorizeGeometry(extrude, hex));

      // Stylized rooftop detail: mosque dome or Bangladeshi overhead water tank
      if (b.t === 'mosque') {
        const dome = new THREE.SphereGeometry(Math.min(3.5, (maxX - minX) * 0.25), 8, 6);
        dome.translate(cx, height + 1.2, cz);
        solidGeos.push(colorizeGeometry(dome, 0x2ecc71));
      } else if (levels >= 2 && seed > 0.45) {
        const tank = new THREE.CylinderGeometry(0.65, 0.65, 1.3, 6);
        tank.translate(cx, height + 0.65, cz);
        solidGeos.push(colorizeGeometry(tank, 0x222f3e));
      }

      colliders.push({ minX, maxX, minZ, maxZ });
    } catch {
      // Skip degenerate OSM polygons
    }
  }

  // 6. Stylized Low-Poly Trees along parks & open spots
  let treeCount = 0;
  for (const park of data.parks) {
    if (treeCount > 24 || park.p.length < 3) break;
    const [tx, tz] = park.p[0];
    const trunk = new THREE.CylinderGeometry(0.25, 0.35, 3.2, 5);
    trunk.translate(tx, 1.6, tz);
    solidGeos.push(colorizeGeometry(trunk, 0x6d4c41));

    const crown = new THREE.DodecahedronGeometry(2.1, 0);
    crown.translate(tx, 4.1, tz);
    solidGeos.push(colorizeGeometry(crown, 0x27ae60));
    treeCount++;
  }

  const createdGeos: THREE.BufferGeometry[] = [];

  if (solidGeos.length > 0) {
    const merged = mergeGeometries(solidGeos, false);
    for (const g of solidGeos) g.dispose();
    if (merged) {
      merged.computeVertexNormals();
      const mesh = new THREE.Mesh(merged, vertexColorMat);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      group.add(mesh);
      createdGeos.push(merged);
    }
  }

  if (waterGeos.length > 0) {
    const mergedWater = mergeGeometries(waterGeos, false);
    for (const g of waterGeos) g.dispose();
    if (mergedWater) {
      mergedWater.computeVertexNormals();
      const waterMesh = new THREE.Mesh(mergedWater, waterMat);
      group.add(waterMesh);
      createdGeos.push(mergedWater);
    }
  }

  return {
    group,
    colliders,
    dispose: () => {
      for (const g of createdGeos) g.dispose();
    },
  };
}
