/**
 * Parses a local OpenStreetMap XML file (map.osm) and slices it into
 * 500m x 500m streaming tiles + feni-overview.json for Three.js.
 */

import fs from 'node:fs/promises';
import path from 'node:path';

const ORIGIN = {
  lat: 23.0100149,
  lon: 91.3991863,
};

const TILE_SIZE = 500; // meters per chunk
const MAX_TILE_RADIUS = 20;

const METERS_PER_DEG_LAT = 111320;
const METERS_PER_DEG_LON = 111320 * Math.cos((ORIGIN.lat * Math.PI) / 180);

function project(lat, lon) {
  const x = Number(((lon - ORIGIN.lon) * METERS_PER_DEG_LON).toFixed(1));
  const z = Number((-(lat - ORIGIN.lat) * METERS_PER_DEG_LAT).toFixed(1));
  return [x, z];
}

function decodeXml(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function parseAttrs(attrStr) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1]] = decodeXml(m[2]);
  }
  return attrs;
}

function parseOsmXml(xml) {
  let bounds = null;
  const boundsMatch = xml.match(/<bounds\s+([^>]+?)\/?>/);
  if (boundsMatch) {
    const a = parseAttrs(boundsMatch[1]);
    bounds = {
      minlat: Number(a.minlat),
      minlon: Number(a.minlon),
      maxlat: Number(a.maxlat),
      maxlon: Number(a.maxlon),
    };
  }

  const nodes = new Map();
  const nodeRe = /<node\s+([^>]+?)(?:\/>|>[\s\S]*?<\/node>)/g;
  let nm;
  while ((nm = nodeRe.exec(xml)) !== null) {
    const a = parseAttrs(nm[1]);
    if (a.id && a.lat && a.lon) {
      nodes.set(a.id, [Number(a.lat), Number(a.lon)]);
    }
  }

  const ways = [];
  const wayRe = /<way\s+([^>]+?)>([\s\S]*?)<\/way>/g;
  let wm;
  while ((wm = wayRe.exec(xml)) !== null) {
    const body = wm[2];
    const refs = [];
    const ndRe = /<nd\s+ref="([^"]+)"\s*\/>/g;
    let ndm;
    while ((ndm = ndRe.exec(body)) !== null) {
      refs.push(ndm[1]);
    }

    const tags = {};
    const tagRe = /<tag\s+k="([^"]+)"\s+v="([^"]*)"\s*\/>/g;
    let tm;
    while ((tm = tagRe.exec(body)) !== null) {
      tags[decodeXml(tm[1])] = decodeXml(tm[2]);
    }

    ways.push({ refs, tags });
  }

  return { bounds, nodes, ways };
}

function getRoadClass(tags = {}) {
  const h = tags.highway || '';
  if (h === 'motorway' || h === 'trunk' || h === 'motorway_link' || h === 'trunk_link') return 'highway';
  if (h === 'primary' || h === 'primary_link') return 'primary';
  if (h === 'secondary' || h === 'secondary_link') return 'secondary';
  if (h === 'tertiary' || h === 'tertiary_link') return 'tertiary';
  if (h === 'residential' || h === 'unclassified' || h === 'living_street') return 'residential';
  if (h === 'service' || h === 'track') return 'service';
  return null;
}

function isClosedRing(coords) {
  if (coords.length < 4) return false;
  const first = coords[0];
  const last = coords[coords.length - 1];
  return first[0] === last[0] && first[1] === last[1];
}

function getTileKeysForCoords(coords) {
  const keys = new Set();
  for (let i = 0; i < coords.length; i++) {
    const [x, z] = coords[i];
    const tx = Math.floor(x / TILE_SIZE);
    const tz = Math.floor(z / TILE_SIZE);
    if (Math.abs(tx) <= MAX_TILE_RADIUS && Math.abs(tz) <= MAX_TILE_RADIUS) {
      keys.add(`${tx}_${tz}`);
    }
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
  let sx = 0;
  let sz = 0;
  for (const [x, z] of coords) {
    sx += x;
    sz += z;
  }
  return `${Math.floor(sx / coords.length / TILE_SIZE)}_${Math.floor(sz / coords.length / TILE_SIZE)}`;
}

async function main() {
  const osmPath = path.resolve(process.argv[2] || 'map.osm');
  console.log(`Reading ${osmPath}...`);
  const xml = await fs.readFile(osmPath, 'utf8');
  const { bounds, nodes, ways } = parseOsmXml(xml);
  console.log(`Parsed ${nodes.size} nodes and ${ways.length} ways.`);

  const outDir = path.resolve('public/map');
  const tilesDir = path.join(outDir, 'tiles');
  await fs.rm(tilesDir, { recursive: true, force: true });
  await fs.mkdir(tilesDir, { recursive: true });

  const tiles = new Map();
  const ensureTile = (key) => {
    if (!tiles.has(key)) {
      tiles.set(key, { roads: [], rails: [], water: [], waterways: [], buildings: [], parks: [] });
    }
    return tiles.get(key);
  };

  const overviewRoads = [];
  const overviewRails = [];
  const overviewWater = [];

  let roadCount = 0;
  let buildingCount = 0;
  let waterCount = 0;
  let parkCount = 0;

  for (const way of ways) {
    const coords = [];
    for (const ref of way.refs) {
      const pt = nodes.get(ref);
      if (pt) coords.push(project(pt[0], pt[1]));
    }
    if (coords.length < 2) continue;

    const tags = way.tags;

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
      if (cls === 'highway' || cls === 'primary' || cls === 'secondary' || cls === 'tertiary') {
        overviewRoads.push(roadObj);
      }
      for (const k of getTileKeysForCoords(coords)) {
        ensureTile(k).roads.push(roadObj);
      }
      roadCount++;
    } else if (tags.railway === 'rail' || tags.railway === 'narrow_gauge') {
      const railObj = { p: coords };
      overviewRails.push(railObj);
      for (const k of getTileKeysForCoords(coords)) {
        ensureTile(k).rails.push(railObj);
      }
    } else if (tags.natural === 'water' && isClosedRing(coords)) {
      const waterObj = { p: coords, n: tags.name || undefined };
      if (coords.length >= 6) overviewWater.push(waterObj);
      ensureTile(getCenterTileKey(coords)).water.push(waterObj);
      waterCount++;
    } else if (tags.waterway === 'river' || tags.waterway === 'canal') {
      const wwObj = { p: coords, w: tags.waterway === 'river' ? 14 : 6 };
      for (const k of getTileKeysForCoords(coords)) {
        ensureTile(k).waterways.push(wwObj);
      }
    } else if (tags.building && coords.length >= 4 && isClosedRing(coords)) {
      const levels = Number(tags['building:levels']) || 0;
      const isMosque =
        tags.amenity === 'place_of_worship' ||
        tags.building === 'mosque' ||
        /mosque|masjid/i.test(tags.name || '');
      const isCommercial = ['commercial', 'retail', 'office', 'hospital', 'school', 'college', 'public'].includes(
        tags.building
      );
      ensureTile(getCenterTileKey(coords)).buildings.push({
        p: coords.slice(0, -1),
        l: levels || undefined,
        t: isMosque ? 'mosque' : isCommercial ? 'comm' : 'res',
      });
      buildingCount++;
    } else if (
      ['park', 'pitch', 'stadium', 'garden'].includes(tags.leisure) &&
      coords.length >= 4 &&
      isClosedRing(coords)
    ) {
      ensureTile(getCenterTileKey(coords)).parks.push({
        p: coords.slice(0, -1),
        n: tags.name || undefined,
      });
      parkCount++;
    }
  }

  const boundaryRings = [];
  if (bounds) {
    boundaryRings.push([
      project(bounds.minlat, bounds.minlon),
      project(bounds.minlat, bounds.maxlon),
      project(bounds.maxlat, bounds.maxlon),
      project(bounds.maxlat, bounds.minlon),
      project(bounds.minlat, bounds.minlon),
    ]);
  }

  const allLandmarks = [
    { id: 'trunk-road', name: 'Trunk Road / Zero Point', desc: 'Heart of Feni City commercial hub', lat: 23.0156, lon: 91.3976 },
    { id: 'raja-jhir-dighi', name: 'Raja Jhir Dighi', desc: 'Historic central lake of Feni town', lat: 23.0148, lon: 91.3961 },
    { id: 'feni-railway', name: 'Feni Railway Station', desc: 'Main Dhaka–Chattogram rail junction', lat: 23.0189, lon: 91.4046 },
    { id: 'feni-college', name: 'Feni Government College', desc: 'Historic campus & Central Shaheed Minar', lat: 23.0128, lon: 91.4017 },
    { id: 'feni-stadium', name: 'Bhasha Shaheed Salam Stadium', desc: 'Feni district sports stadium', lat: 23.0169, lon: 91.4021 },
  ];

  const landmarks = allLandmarks
    .filter((lm) =>
      bounds
        ? lm.lat >= bounds.minlat && lm.lat <= bounds.maxlat && lm.lon >= bounds.minlon && lm.lon <= bounds.maxlon
        : true
    )
    .map((lm) => {
      const [x, z] = project(lm.lat, lm.lon);
      return { ...lm, x, z };
    });

  const tileIndex = [];
  for (const [key, data] of tiles.entries()) {
    const total =
      data.roads.length +
      data.rails.length +
      data.water.length +
      data.waterways.length +
      data.buildings.length +
      data.parks.length;
    if (total === 0) continue;
    await fs.writeFile(path.join(tilesDir, `${key}.json`), JSON.stringify(data));
    tileIndex.push(key);
  }

  await fs.writeFile(path.join(tilesDir, 'index.json'), JSON.stringify({ tileSize: TILE_SIZE, tiles: tileIndex }));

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

  console.log(`\nDone! Built 1-mile Feni map from ${path.basename(osmPath)}:`);
  console.log(`  - Roads: ${roadCount} (${overviewRoads.length} major in overview)`);
  console.log(`  - Buildings: ${buildingCount}`);
  console.log(`  - Water bodies: ${waterCount}, Parks: ${parkCount}`);
  console.log(`  - Landmarks in bounds: ${landmarks.length}`);
  console.log(`  - Streaming 500m tiles: ${tileIndex.length}`);
}

main().catch((err) => {
  console.error('Failed to build map from OSM:', err);
  process.exit(1);
});
