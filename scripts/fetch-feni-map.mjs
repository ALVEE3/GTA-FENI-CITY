/**
 * Fetches real-world OpenStreetMap data for Feni Sadar Upazila, Bangladesh
 * (matching Google Maps Feni Sadar Upazila @ 23.0100149, 91.3991863)
 * and slices it into lightweight 500m x 500m streaming tiles for Three.js.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

// Exact center from user's Google Maps Feni Sadar Upazila link
const ORIGIN = {
  lat: 23.0100149,
  lon: 91.3991863,
};

const TILE_SIZE = 500; // meters per chunk

// Full Feni Sadar Upazila bounding box (approx 16km x 16km)
const UPAZILA_BBOX = {
  south: 22.925,
  west: 91.315,
  north: 23.085,
  east: 91.485,
};

// High-detail Feni City Core bounding box (Mohipal, Bijoy Singh Dighi, Trunk Rd, SSK Rd, Railway, College, Stadium)
const CORE_BBOX = {
  south: 22.996,
  west: 91.372,
  north: 23.028,
  east: 91.412,
};

const OVERPASS_ENDPOINTS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchUpazilaBoundaryFromNominatim() {
  const url =
    'https://nominatim.openstreetmap.org/search?q=Feni+Sadar+Upazila,+Feni,+Bangladesh&format=json&polygon_geojson=1&limit=1';
  console.log('[Nominatim] Fetching exact Feni Sadar Upazila boundary polygon...');
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'GTA-Feni-City-MapBuilder/1.0 (https://github.com/ALVEE3/GTA-FENI-CITY)' },
      signal: AbortSignal.timeout(30000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const results = await res.json();
    const geo = results?.[0]?.geojson;
    if (!geo) return [];
    const rings = [];
    if (geo.type === 'Polygon') {
      for (const ring of geo.coordinates) {
        rings.push(ring.map(([lon, lat]) => project(lat, lon)));
      }
    } else if (geo.type === 'MultiPolygon') {
      for (const poly of geo.coordinates) {
        if (poly[0]) rings.push(poly[0].map(([lon, lat]) => project(lat, lon)));
      }
    }
    console.log(`  Got ${rings.length} boundary ring(s) from Nominatim.`);
    return rings;
  } catch (err) {
    console.warn(`  Nominatim boundary fetch failed: ${err.message}`);
    return [];
  }
}

const METERS_PER_DEG_LAT = 111320;
const METERS_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

function project(lat, lon) {
  const x = Number(((lon - ORIGIN.lon) * METERS_PER_DEG_LON).toFixed(1));
  const z = Number((-(lat - ORIGIN.lat) * METERS_PER_DEG_LAT).toFixed(1));
  return [x, z];
}

async function queryOverpass(query, label) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    for (const endpoint of OVERPASS_ENDPOINTS) {
      try {
        console.log(`[Overpass] Fetching ${label} (attempt ${attempt}) via ${endpoint}...`);
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'GTA-Feni-City-MapBuilder/1.0',
          },
          body: `data=${encodeURIComponent(query)}`,
          signal: AbortSignal.timeout(90000),
        });
        if (!res.ok) {
          console.warn(`  HTTP ${res.status} from ${endpoint}, trying next...`);
          await sleep(1200);
          continue;
        }
        const json = await res.json();
        console.log(`  Got ${json.elements?.length ?? 0} elements for ${label}.`);
        await sleep(1500);
        return json;
      } catch (err) {
        console.warn(`  Error from ${endpoint}: ${err.message}`);
        await sleep(1200);
      }
    }
  }
  throw new Error(`All Overpass endpoints failed for ${label}`);
}

function bboxStr(b) {
  return `${b.south},${b.west},${b.north},${b.east}`;
}

function getRoadClass(tags = {}) {
  const h = tags.highway || '';
  if (h === 'motorway' || h === 'trunk' || h === 'motorway_link' || h === 'trunk_link') return 'highway';
  if (h === 'primary' || h === 'primary_link') return 'primary';
  if (h === 'secondary' || h === 'secondary_link') return 'secondary';
  if (h === 'tertiary' || h === 'tertiary_link') return 'tertiary';
  if (h === 'residential' || h === 'unclassified' || h === 'living_street') return 'residential';
  if (h === 'service' || h === 'track' || h === 'pedestrian') return 'service';
  return null;
}

function getWaterwayWidth(waterway) {
  if (waterway === 'river') return 14;
  if (waterway === 'canal') return 7;
  if (waterway === 'stream') return 4;
  return 2.5; // drain, ditch
}

function extractRelationOuterRings(el) {
  if (!Array.isArray(el.members)) return [];
  const outerMembers = el.members.filter(
    (m) => m.type === 'way' && Array.isArray(m.geometry) && m.geometry.length >= 3 && (m.role === 'outer' || !m.role)
  );
  if (outerMembers.length === 0) return [];
  const closed = [];
  const open = [];
  for (const m of outerMembers) {
    const coords = m.geometry.map((p) => project(p.lat, p.lon));
    if (isClosedRing(coords)) {
      closed.push(coords);
    } else {
      open.push(m);
    }
  }
  if (open.length > 0) {
    for (const stitched of stitchBoundaryWays(open)) {
      if (stitched.length >= 4) closed.push(stitched);
    }
  }
  return closed;
}

function sampleLinePoints(coords, stepMeters = 14) {
  const pts = [];
  for (let i = 0; i < coords.length - 1; i++) {
    const [x0, z0] = coords[i];
    const [x1, z1] = coords[i + 1];
    const len = Math.hypot(x1 - x0, z1 - z0);
    const steps = Math.max(1, Math.floor(len / stepMeters));
    for (let s = 0; s <= steps; s++) {
      if (i > 0 && s === 0) continue;
      const t = s / steps;
      pts.push([Number((x0 + (x1 - x0) * t).toFixed(1)), Number((z0 + (z1 - z0) * t).toFixed(1))]);
    }
  }
  return pts;
}

function isClosedRing(coords) {
  if (coords.length < 4) return false;
  const first = coords[0];
  const last = coords[coords.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}

function stitchBoundaryWays(members) {
  const segments = members
    .filter((m) => m.type === 'way' && Array.isArray(m.geometry) && m.geometry.length >= 2)
    .map((m) => m.geometry.map((p) => project(p.lat, p.lon)));

  if (segments.length === 0) return [];

  const rings = [];
  const unused = [...segments];

  while (unused.length > 0) {
    let ring = [...unused.shift()];
    let extended = true;
    while (extended) {
      extended = false;
      const tail = ring[ring.length - 1];
      const head = ring[0];
      if (Math.hypot(tail[0] - head[0], tail[1] - head[1]) < 5 && ring.length > 4) break;

      let bestIdx = -1;
      let reverse = false;
      let bestDist = 40;
      for (let i = 0; i < unused.length; i++) {
        const seg = unused[i];
        const dStart = Math.hypot(seg[0][0] - tail[0], seg[0][1] - tail[1]);
        const dEnd = Math.hypot(seg[seg.length - 1][0] - tail[0], seg[seg.length - 1][1] - tail[1]);
        if (dStart < bestDist) {
          bestDist = dStart;
          bestIdx = i;
          reverse = false;
        }
        if (dEnd < bestDist) {
          bestDist = dEnd;
          bestIdx = i;
          reverse = true;
        }
      }
      if (bestIdx !== -1) {
        let next = unused.splice(bestIdx, 1)[0];
        if (reverse) next = next.reverse();
        ring.push(...next.slice(1));
        extended = true;
      }
    }
    // Downsample slightly for clean overview rendering
    const simplified = ring.filter((_, idx) => idx === 0 || idx === ring.length - 1 || idx % 2 === 0);
    if (simplified.length >= 4) rings.push(simplified);
  }
  return rings;
}

const MAX_TILE_RADIUS = 20; // +/- 10km from Feni Sadar center (covers entire 197 km^2 Upazila)

function getTileKeysForCoords(coords) {
  const keys = new Set();
  for (let i = 0; i < coords.length; i++) {
    const [x, z] = coords[i];
    const tx = Math.floor(x / TILE_SIZE);
    const tz = Math.floor(z / TILE_SIZE);
    if (Math.abs(tx) <= MAX_TILE_RADIUS && Math.abs(tz) <= MAX_TILE_RADIUS) {
      keys.add(`${tx}_${tz}`);
    }
    // Also sample midpoint for long road segments
    if (i + 1 < coords.length) {
      const [x2, z2] = coords[i + 1];
      const dist = Math.hypot(x2 - x, z2 - z);
      if (dist > TILE_SIZE * 0.5) {
        const steps = Math.min(20, Math.ceil(dist / (TILE_SIZE * 0.5)));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          const mtx = Math.floor((x + (x2 - x) * t) / TILE_SIZE);
          const mtz = Math.floor((z + (z2 - z) * t) / TILE_SIZE);
          if (Math.abs(mtx) <= MAX_TILE_RADIUS && Math.abs(mtz) <= MAX_TILE_RADIUS) {
            keys.add(`${mtx}_${mtz}`);
          }
        }
      }
    }
  }
  return Array.from(keys);
}

function getCenterTileKey(coords) {
  let sx = 0, sz = 0;
  for (const [x, z] of coords) {
    sx += x;
    sz += z;
  }
  const cx = sx / coords.length;
  const cz = sz / coords.length;
  return `${Math.floor(cx / TILE_SIZE)}_${Math.floor(cz / TILE_SIZE)}`;
}

async function main() {
  const outDir = path.resolve('public/map');
  const tilesDir = path.join(outDir, 'tiles');
  await fs.rm(tilesDir, { recursive: true, force: true });
  await fs.mkdir(tilesDir, { recursive: true });

  // 1. Fetch Feni Sadar Upazila Boundary (via Nominatim polygon_geojson)
  const boundaryRings = await fetchUpazilaBoundaryFromNominatim();

  // 2. Fetch Full Upazila Roads, Railways, Ponds, Lakes, Rivers & Canals
  const upazilaQuery = `
    [out:json][timeout:90];
    (
      way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|service|track|pedestrian|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"](${bboxStr(UPAZILA_BBOX)});
      way["railway"~"^(rail|narrow_gauge)$"](${bboxStr(UPAZILA_BBOX)});
      way["natural"="water"](${bboxStr(UPAZILA_BBOX)});
      relation["natural"="water"](${bboxStr(UPAZILA_BBOX)});
      way["water"](${bboxStr(UPAZILA_BBOX)});
      way["landuse"~"^(reservoir|pond|basin)$"](${bboxStr(UPAZILA_BBOX)});
      way["waterway"="riverbank"](${bboxStr(UPAZILA_BBOX)});
      way["waterway"~"^(river|canal|stream|drain|ditch)$"](${bboxStr(UPAZILA_BBOX)});
    );
    out tags geom;
  `;
  const upazilaData = await queryOverpass(upazilaQuery, 'Feni Sadar roads, rail, ponds, rivers & canals');

  // 3. Fetch High-Detail Feni City Core Buildings, Trees, Parks, Green Shapes & Urban Details
  const coreBuildingsQuery = `
    [out:json][timeout:90];
    (
      way["building"](${bboxStr(CORE_BBOX)});
      relation["building"](${bboxStr(CORE_BBOX)});
      way["leisure"~"^(park|pitch|stadium|garden|playground|recreation_ground)$"](${bboxStr(CORE_BBOX)});
      way["landuse"~"^(forest|orchard|grass|meadow|village_green|cemetery)$"](${bboxStr(CORE_BBOX)});
      way["natural"~"^(wood|scrub|grassland|wetland)$"](${bboxStr(CORE_BBOX)});
      node["natural"="tree"](${bboxStr(CORE_BBOX)});
      way["natural"="tree_row"](${bboxStr(CORE_BBOX)});
      way["amenity"="parking"](${bboxStr(CORE_BBOX)});
      way["barrier"~"^(wall|fence)$"](${bboxStr(CORE_BBOX)});
      way["man_made"="pier"](${bboxStr(CORE_BBOX)});
      node["highway"="street_lamp"](${bboxStr(CORE_BBOX)});
    );
    out tags geom;
  `;
  const coreData = await queryOverpass(coreBuildingsQuery, 'Feni City Core buildings, trees, shapes & details');

  // Bucket features into 500m tiles + overview
  const tiles = new Map();
  const ensureTile = (key) => {
    if (!tiles.has(key)) {
      tiles.set(key, {
        roads: [],
        rails: [],
        water: [],
        waterways: [],
        buildings: [],
        parks: [],
        trees: [],
        parking: [],
        barriers: [],
        lamps: [],
      });
    }
    return tiles.get(key);
  };

  const overviewRoads = [];
  const overviewRails = [];
  const overviewWater = [];

  for (const el of upazilaData.elements || []) {
    const tags = el.tags || {};

    if (el.type === 'relation' && tags.natural === 'water') {
      for (const ring of extractRelationOuterRings(el)) {
        const waterObj = { p: ring, n: tags.name || undefined };
        if (ring.length >= 6) overviewWater.push(waterObj);
        const k = getCenterTileKey(ring);
        ensureTile(k).water.push(waterObj);
      }
      continue;
    }

    if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    const coords = el.geometry.map((p) => project(p.lat, p.lon));

    if (tags.highway) {
      const cls = getRoadClass(tags);
      if (!cls) continue;
      const isBridge = tags.bridge === 'yes' || tags.bridge === 'viaduct' || Number(tags.layer || 0) > 0;
      const roadObj = {
        c: cls,
        p: coords,
        n: tags.name || undefined,
        b: isBridge ? 1 : undefined,
      };
      // Add major roads to overview for full Upazila map & radar
      if (cls === 'highway' || cls === 'primary' || cls === 'secondary' || cls === 'tertiary') {
        overviewRoads.push(roadObj);
      }
      // Assign to all tiles it crosses
      const keys = getTileKeysForCoords(coords);
      for (const k of keys) {
        ensureTile(k).roads.push(roadObj);
      }
    } else if (tags.railway) {
      const railObj = { p: coords };
      overviewRails.push(railObj);
      for (const k of getTileKeysForCoords(coords)) {
        ensureTile(k).rails.push(railObj);
      }
    } else if (
      (tags.natural === 'water' ||
        tags.water ||
        tags.waterway === 'riverbank' ||
        ['reservoir', 'pond', 'basin'].includes(tags.landuse)) &&
      isClosedRing(coords)
    ) {
      const waterObj = { p: coords, n: tags.name || undefined };
      // Keep bigger lakes/ponds in overview
      if (coords.length >= 6) overviewWater.push(waterObj);
      const k = getCenterTileKey(coords);
      ensureTile(k).water.push(waterObj);
    } else if (tags.waterway && tags.waterway !== 'riverbank') {
      const wwObj = { p: coords, w: getWaterwayWidth(tags.waterway) };
      for (const k of getTileKeysForCoords(coords)) {
        ensureTile(k).waterways.push(wwObj);
      }
    }
  }

  let buildingCount = 0;
  let treeCount = 0;
  let parkCount = 0;
  let detailCount = 0;

  const pushBuilding = (coords, tags) => {
    const k = getCenterTileKey(coords);
    const levels = Number(tags['building:levels']) || (tags.height ? Math.round(Number(tags.height) / 3.2) : 0);
    const isMosque =
      tags.amenity === 'place_of_worship' ||
      tags.building === 'mosque' ||
      /mosque|masjid/i.test(tags.name || '');
    const isCommercial = [
      'commercial',
      'retail',
      'office',
      'hospital',
      'school',
      'college',
      'university',
      'public',
      'civic',
      'hotel',
      'supermarket',
      'warehouse',
      'industrial',
    ].includes(tags.building);
    ensureTile(k).buildings.push({
      p: coords.slice(0, -1), // open polygon ring saves bytes
      l: levels || undefined,
      t: isMosque ? 'mosque' : isCommercial ? 'comm' : 'res',
    });
    buildingCount++;
  };

  for (const el of coreData.elements || []) {
    const tags = el.tags || {};

    if (el.type === 'node') {
      if (typeof el.lat !== 'number' || typeof el.lon !== 'number') continue;
      const pt = project(el.lat, el.lon);
      const k = `${Math.floor(pt[0] / TILE_SIZE)}_${Math.floor(pt[1] / TILE_SIZE)}`;
      if (tags.natural === 'tree') {
        ensureTile(k).trees.push(pt);
        treeCount++;
      } else if (tags.highway === 'street_lamp') {
        ensureTile(k).lamps.push(pt);
        detailCount++;
      }
      continue;
    }

    if (el.type === 'relation' && tags.building) {
      for (const ring of extractRelationOuterRings(el)) {
        pushBuilding(ring, tags);
      }
      continue;
    }

    if (el.type !== 'way' || !Array.isArray(el.geometry) || el.geometry.length < 2) continue;
    const coords = el.geometry.map((p) => project(p.lat, p.lon));

    if (tags.natural === 'tree_row') {
      for (const pt of sampleLinePoints(coords, 12)) {
        const k = `${Math.floor(pt[0] / TILE_SIZE)}_${Math.floor(pt[1] / TILE_SIZE)}`;
        ensureTile(k).trees.push(pt);
        treeCount++;
      }
      continue;
    }

    if (tags.barrier === 'wall' || tags.barrier === 'fence' || tags.man_made === 'pier') {
      const k = getCenterTileKey(coords);
      ensureTile(k).barriers.push(coords);
      detailCount++;
      continue;
    }

    if (coords.length < 4 || !isClosedRing(coords)) continue;
    const k = getCenterTileKey(coords);

    if (tags.building) {
      pushBuilding(coords, tags);
    } else if (tags.amenity === 'parking') {
      ensureTile(k).parking.push(coords.slice(0, -1));
      detailCount++;
    } else if (tags.leisure) {
      const kind = tags.leisure === 'pitch' || tags.leisure === 'stadium' ? 'pitch' : 'park';
      ensureTile(k).parks.push({ p: coords.slice(0, -1), n: tags.name || undefined, k: kind });
      parkCount++;
    } else if (tags.natural || tags.landuse) {
      const isWood =
        tags.natural === 'wood' || tags.landuse === 'forest' || tags.landuse === 'orchard';
      ensureTile(k).parks.push({
        p: coords.slice(0, -1),
        n: tags.name || undefined,
        k: isWood ? 'wood' : 'grass',
      });
      parkCount++;
    }
  }

  // Curated Feni Sadar Upazila Hero Landmarks (exact real-world GPS)
  const landmarks = [
    { id: 'trunk-road', name: 'Trunk Road / Zero Point', desc: 'Heart of Feni City commercial hub', lat: 23.0156, lon: 91.3976 },
    { id: 'mohipal-flyover', name: 'Mohipal 6-Lane Flyover', desc: 'Iconic Dhaka–Chattogram Highway interchange', lat: 23.0086, lon: 91.3819 },
    { id: 'raja-jhir-dighi', name: 'Raja Jhir Dighi', desc: 'Historic central lake of Feni town', lat: 23.0148, lon: 91.3961 },
    { id: 'bijoy-singh-dighi', name: 'Bijoy Singh Dighi', desc: 'Ancient royal lake on the southwest side', lat: 23.0078, lon: 91.3806 },
    { id: 'feni-railway', name: 'Feni Railway Station', desc: 'Main Dhaka–Chattogram rail junction', lat: 23.0189, lon: 91.4046 },
    { id: 'feni-college', name: 'Feni Government College', desc: 'Historic campus & Central Shaheed Minar', lat: 23.0128, lon: 91.4017 },
    { id: 'feni-stadium', name: 'Bhasha Shaheed Salam Stadium', desc: 'Feni district sports stadium', lat: 23.0169, lon: 91.4021 },
    { id: 'panchgachhia', name: 'Panchgachhia Bazaar', desc: 'Northern union along Feni–Noakhali corridor', lat: 23.0285, lon: 91.3665 },
    { id: 'sharishadi', name: 'Sharishadi', desc: 'Northwestern union & railway corridor', lat: 23.0448, lon: 91.3728 },
    { id: 'lemua', name: 'Lemua (Highway N1)', desc: 'Southern N1 highway gateway', lat: 22.9765, lon: 91.4302 },
    { id: 'fazilpur', name: 'Fazilpur', desc: 'Southeastern union & railway station', lat: 22.9570, lon: 91.4485 },
    { id: 'baligaon', name: 'Baligaon / Dhalia', desc: 'Southern countryside unions', lat: 22.9595, lon: 91.3910 },
  ].map((lm) => {
    const [x, z] = project(lm.lat, lm.lon);
    return { ...lm, x, z };
  });

  // Write tile files
  const tileIndex = [];
  for (const [key, data] of tiles.entries()) {
    // Only write non-empty tiles
    const total =
      data.roads.length +
      data.rails.length +
      data.water.length +
      data.waterways.length +
      data.buildings.length +
      data.parks.length +
      data.trees.length +
      data.parking.length +
      data.barriers.length +
      data.lamps.length;
    if (total === 0) continue;
    const out = {
      roads: data.roads,
      rails: data.rails,
      water: data.water,
      waterways: data.waterways,
      buildings: data.buildings,
      parks: data.parks,
    };
    if (data.trees.length > 0) out.trees = data.trees;
    if (data.parking.length > 0) out.parking = data.parking;
    if (data.barriers.length > 0) out.barriers = data.barriers;
    if (data.lamps.length > 0) out.lamps = data.lamps;
    await fs.writeFile(path.join(tilesDir, `${key}.json`), JSON.stringify(out));
    tileIndex.push(key);
  }

  await fs.writeFile(
    path.join(tilesDir, 'index.json'),
    JSON.stringify({ tileSize: TILE_SIZE, tiles: tileIndex })
  );

  await fs.writeFile(
    path.join(outDir, 'feni-overview.json'),
    JSON.stringify({
      origin: ORIGIN,
      tileSize: TILE_SIZE,
      boundary: boundaryRings,
      roads: overviewRoads,
      rails: overviewRails,
      water: overviewWater,
      landmarks,
    })
  );

  console.log(`\nDone! Generated Feni Sadar Upazila map:`);
  console.log(`  - Boundary rings: ${boundaryRings.length}`);
  console.log(`  - Overview major roads: ${overviewRoads.length}`);
  console.log(`  - Core buildings: ${buildingCount}`);
  console.log(`  - Parks / woods / green shapes: ${parkCount}`);
  console.log(`  - Real OSM trees & tree rows: ${treeCount}`);
  console.log(`  - Urban details (parking, walls, lamps): ${detailCount}`);
  console.log(`  - Streaming 500m tiles: ${tileIndex.length}`);
}

main().catch((err) => {
  console.error('Failed to fetch Feni map:', err);
  process.exit(1);
});
