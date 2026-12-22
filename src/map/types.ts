export type Vec2 = [number, number];

export type RoadClass = 'highway' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service';

export interface RoadFeature {
  c: RoadClass;
  p: Vec2[];
  n?: string;
  b?: number; // 1 if bridge/flyover
}

export interface RailFeature {
  p: Vec2[];
}

export interface WaterFeature {
  p: Vec2[];
  n?: string;
}

export interface WaterwayFeature {
  p: Vec2[];
  w: number;
}

export interface BuildingFeature {
  p: Vec2[];
  l?: number; // levels
  t?: 'mosque' | 'comm' | 'res';
}

export interface ParkFeature {
  p: Vec2[];
  n?: string;
}

export interface TileData {
  roads: RoadFeature[];
  rails: RailFeature[];
  water: WaterFeature[];
  waterways: WaterwayFeature[];
  buildings: BuildingFeature[];
  parks: ParkFeature[];
}

export interface TileIndex {
  tileSize: number;
  tiles: string[];
}

export interface Landmark {
  id: string;
  name: string;
  desc: string;
  lat: number;
  lon: number;
  x: number;
  z: number;
}

export interface MapOverview {
  origin: { lat: number; lon: number };
  tileSize: number;
  boundary: Vec2[][];
  roads: RoadFeature[];
  rails: RailFeature[];
  water: WaterFeature[];
  landmarks: Landmark[];
}

export interface BuildingCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  poly: Vec2[];
}
