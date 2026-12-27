export type Vec2 = [number, number];
/** Tree point: [x, z] (legacy OSM) or [x, z, canopyHeightM] (Meta/WRI 1 m CHM). */
export type TreeEntry = [number, number] | [number, number, number];

export interface PolygonRings {
  outer: Vec2[];
  holes: Vec2[][];
}

export interface WorldOrigin {
  E0: number;
  N0: number;
  H0: number;
  lat: number;
  lon: number;
}

export interface SpawnInfo {
  anchorLabel: string;
  anchorWgs84: { lat: number; lon: number };
  snapDistanceMeters: number;
  snappedRoadSource: string;
  snappedRoadSourceId: string;
  snappedRoadClass: string;
  snappedRoadName: string | null;
  insideOfficialUpazila: boolean;
  elevationMetersEgm2008: number;
  method: string;
}

export interface WorldManifest {
  schemaVersion: string;
  worldVersion: string;
  generatedAt: string;
  projectId: string;
  projectName: string;
  coverage: {
    scope: string;
    officialAreaKm2: number;
    streamingBufferMeters: number;
    subdivisionsCount: number;
    subdivisionsNames: string[];
  };
  coordinateSystem: {
    projectedCrs: string;
    projectedCrsName: string;
    sobReferenceCrsName: string;
    verticalDatum: string;
    units: string;
    scaleRatio: string;
    axisConvention: {
      east: string;
      west: string;
      north: string;
      south: string;
      up: string;
      formula: string;
    };
    origin: WorldOrigin;
  };
  spawn: SpawnInfo;
  terrain: {
    indexUrl: string;
    chunkSizeMeters: number;
    gridSize: number;
    stats: {
      upazilaElevation: { minM: number; maxM: number; meanM: number; medianM: number; p5M: number; p95M: number };
      pixelSizeMeters: number;
      source: string;
    };
  };
  chunks: {
    indexUrl: string;
    chunkSizeMeters: number;
    verticalSliceHalfExtentMeters: number;
    verticalSliceTotals: Record<string, number>;
  };
  boundaries: {
    upazilaUrl: string;
    unionsUrl: string;
    bufferUrl: string;
    osmCrossCheckUrl: string;
  };
  overviewUrl: string;
  provenanceUrl: string;
  qcReportUrl: string;
  previewImageUrl: string;
  attributionRequired: string[];
}

export interface BoundaryFeature {
  source: string;
  sourceId: string;
  name: string;
  areaKm2: number;
  polygons: PolygonRings[];
}

export interface BoundaryCollection {
  label: string;
  crs: string;
  features: BoundaryFeature[];
}

export interface TerrainChunkMeta {
  key: string;
  cx: number;
  cz: number;
  minY: number;
  maxY: number;
  file: string;
}

export interface TerrainIndex {
  chunkSizeMeters: number;
  gridSize: number;
  vertexSpacingMeters: number;
  encoding: string;
  verticalDatum: string;
  originH0Meters: number;
  minY: number;
  maxY: number;
  chunkCount: number;
  chunks: TerrainChunkMeta[];
}

export interface RoadSegment {
  source: string;
  id: string;
  c: string;
  hw: string;
  n: string | null;
  w: number;
  ws: string;
  sf: string | null;
  br: boolean;
  tn: boolean;
  ly: number;
  u: boolean;
  p: Vec2[];
}

export interface RailSegment {
  id: string;
  t: string;
  br: boolean;
  p: Vec2[];
}

export interface BuildingFeature {
  source: string;
  id: string;
  bc: string;
  n: string | null;
  h: number;
  lv: number;
  hs: 'verified_osm_height' | 'estimated_from_osm_levels' | 'estimated_from_class' | string;
  cf: 'high' | 'medium' | 'low' | string;
  rs: string | null;
  baseY: number;
  u: boolean;
  polys: PolygonRings[];
}

export interface WaterFeature {
  id: string;
  wt: string;
  n: string | null;
  y: number;
  polys: PolygonRings[];
}

export interface WaterwayFeature {
  id: string;
  wt: string;
  w: number;
  p: Vec2[];
}

export interface LanduseFeature {
  id: string;
  k: string;
  n: string | null;
  polys: PolygonRings[];
}

export interface BarrierFeature {
  id: string;
  t: string;
  p: Vec2[];
}

export interface PoiFeature {
  id: string;
  cat: string;
  n: string;
  cf: string;
  x: number;
  y: number;
  z: number;
}

export interface RailPlatformFeature {
  id: string;
  type: 'poly' | 'line';
  outer?: Vec2[];
  p?: Vec2[];
}

export interface BusStopFeature {
  p: Vec2;
  n: string | null;
  k: string;
}

export interface HistoricSiteFeature {
  p: Vec2;
  k: string;
  n: string | null;
}

export interface ChunkData {
  key: string;
  cx: number;
  cz: number;
  chunkSizeMeters: number;
  boundsGame: { minX: number; maxX: number; minZ: number; maxZ: number };
  roads: RoadSegment[];
  rails: RailSegment[];
  buildings: BuildingFeature[];
  water: WaterFeature[];
  waterways: WaterwayFeature[];
  landuse: LanduseFeature[];
  trees: TreeEntry[];
  barriers: BarrierFeature[];
  lamps: Vec2[];
  pois: PoiFeature[];
  powerTowers?: Vec2[];
  chimneys?: Vec2[];
  railPlatforms?: RailPlatformFeature[];
  levelCrossings?: Vec2[];
  busStops?: BusStopFeature[];
  historicSites?: HistoricSiteFeature[];
}

export interface ChunkIndex {
  chunkSizeMeters: number;
  sliceLabel: string;
  sliceHalfExtentMeters: number;
  chunkCount: number;
  totals: Record<string, number>;
  chunks: Array<{
    key: string;
    cx: number;
    cz: number;
    file: string;
    counts: Record<string, number>;
  }>;
}

export interface OverviewPoi {
  source: string;
  sourceId: string;
  category: string;
  name: string;
  nameBn: string | null;
  confidence: string;
  inUpazila: boolean;
  x: number;
  y: number;
  z: number;
  lat: number;
  lon: number;
}

export interface WorldOverview {
  generatedAt: string;
  crs: string;
  verticalDatum: string;
  origin: WorldOrigin;
  majorRoads: Array<{ id: string; c: string; n: string | null; w: number; b: boolean; u: boolean; p: Vec2[] }>;
  rails: Array<{ id: string; n: string | null; u: boolean; p: Vec2[] }>;
  water: Array<{ id: string; n: string | null; u: boolean; outer: Vec2[] }>;
  waterways?: Array<{ id: string; wt: string; w: number; n: string | null; p: Vec2[] }>;
  pois: OverviewPoi[];
  places: Array<{ sourceId: string; placeType: string; name: string; x: number; z: number; inUpazila: boolean }>;
}

export interface WorldCoverMeta {
  file: string;
  width: number;
  height: number;
  pixelSizeMeters: number;
  minGameX: number;
  maxGameX: number;
  minGameZ: number;
  maxGameZ: number;
  extraWaterPolysAdded: number;
  extraWaterAreaHa: number;
}

export interface MapBasemapMeta {
  file: string;
  minGameX: number;
  maxGameX: number;
  minGameZ: number;
  maxGameZ: number;
}

export interface BuildingCollider {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  outer: Vec2[];
  holes: Vec2[][];
  minY: number;
  maxY: number;
}

export type GraphicsPreset = 'low' | 'medium' | 'high';

export interface GameSettings {
  preset: GraphicsPreset;
  mouseSensitivity: number;
  invertY: boolean;
  cameraDistance: number;
  fovDegrees: number;
  volume: number;
  showDebug: boolean;
}
