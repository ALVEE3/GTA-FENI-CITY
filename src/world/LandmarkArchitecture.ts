import type { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import { PBRMaterial } from '@babylonjs/core/Materials/PBR/pbrMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Scene } from '@babylonjs/core/scene';
import { geoToGame, worldToChunk } from './GeoCoordinates';
import type { ProceduralTextures } from './ProceduralTextures';
import type { TerrainManager } from './TerrainManager';
import type { WorldOrigin } from './types';

export interface HeroLandmarkSpec {
  id: string;
  name: string;
  category:
    | 'monument'
    | 'mosque'
    | 'station'
    | 'stadium'
    | 'park'
    | 'heritage'
    | 'ghat'
    | 'flyover'
    | 'bridge'
    | 'highland'
    | 'civic'
    | 'education'
    | 'hospital'
    | 'square'
    | 'transport'
    | 'prison';
  lat: number;
  lon: number;
  source: string;
  /** True when the 3D scene uses the real OSM footprint instead of a custom procedural mesh. */
  mapOnly?: boolean;
}

/**
 * Verified geographic locations & architectural specs of iconic Feni Sadar landmarks
 * cross-checked against Google Maps pins & satellite imagery, OpenStreetMap footprints,
 * Wikimedia Commons, ArchDaily, and Wikipedia.
 */
export const HERO_LANDMARKS: HeroLandmarkSpec[] = [
  // Bespoke 3D architectural landmarks (aligned to exact OSM/Google Maps footprints & orientations)
  { id: 'hero_shaheed_minar', name: 'Feni Central Shaheed Minar', category: 'monument', lat: 23.0103, lon: 91.399262, source: 'osm:way/337817309+google_maps' },
  { id: 'hero_liberation_monument', name: 'Muktijodda Sriti Stombo', category: 'monument', lat: 23.01069, lon: 91.400849, source: 'google_maps+osm:way/1164597974' },
  { id: 'hero_boddhobhumi', name: 'Feni College Boddhobhumi Memorial', category: 'monument', lat: 23.01168, lon: 91.40395, source: 'google_maps+archdaily' },
  { id: 'hero_pilot_school', name: 'Feni Govt. Pilot High School (Old)', category: 'heritage', lat: 23.012354, lon: 91.401247, source: 'osm:way/1284139892+google_maps' },
  { id: 'hero_paurashava', name: 'Feni Paurashava Building', category: 'heritage', lat: 23.011412, lon: 91.401468, source: 'osm:way/337763026+google_maps' },
  { id: 'hero_feni_junction', name: 'Feni Junction Railway Station', category: 'station', lat: 23.013139, lon: 91.403521, source: 'google_maps+osm:node/540028232' },
  { id: 'hero_stadium', name: 'Bhasha Shaheed Salam Stadium', category: 'stadium', lat: 23.02015, lon: 91.40245, source: 'google_maps_satellite' },
  { id: 'hero_rajajhir_ghat', name: 'Rajajhir Dighi Ghat', category: 'ghat', lat: 23.011737, lon: 91.400436, source: 'osm:way/182189173+google_maps' },
  { id: 'hero_circuit_house', name: 'Feni Circuit House', category: 'heritage', lat: 23.005106, lon: 91.379602, source: 'osm:way/1093397897+google_maps' },
  { id: 'hero_bijoy_ghat', name: 'Bijoy Singh Dighi Ghat', category: 'ghat', lat: 23.004329, lon: 91.379146, source: 'osm:way/628041734+google_maps' },
  { id: 'hero_kazirbag_eco', name: 'Kazirbag Eco Park', category: 'park', lat: 23.041339, lon: 91.42365, source: 'google_maps_satellite+osm' },
  { id: 'hero_mohammad_ali_mosque', name: 'Mohammad Ali Chowdhury Mosque', category: 'mosque', lat: 23.05967, lon: 91.341072, source: 'osm:way/662564937+google_maps' },
  { id: 'hero_sharshadi_shahi', name: 'Sharshadi Shahi (Mubarak Shah) Mosque', category: 'mosque', lat: 23.063616, lon: 91.338665, source: 'google_maps+osm:way/670395251' },

  // Major highway structures & terrain landmarks (geometry streamed from OSM/DEM)
  { id: 'hero_mohipal_flyover', name: 'Mohipal 6-Lane Flyover', category: 'flyover', lat: 23.009472, lon: 91.38135, source: 'osm:way/1110572038+google_maps', mapOnly: true },
  { id: 'hero_fatehpur_overpass', name: 'Fatehpur Rail Overpass (N1)', category: 'bridge', lat: 23.039936, lon: 91.365564, source: 'osm:way/819198114+google_maps', mapOnly: true },
  { id: 'hero_lemua_bridge', name: 'Lemua Setu (N1)', category: 'bridge', lat: 22.961994, lon: 91.44205, source: 'osm:way/174176082+google_maps', mapOnly: true },
  { id: 'hero_lemua_beili_bridge', name: 'Lemua Bailey Bridge', category: 'bridge', lat: 22.956123, lon: 91.439897, source: 'google_maps', mapOnly: true },
  { id: 'hero_muhuri_bridge', name: 'Muhuri Setu (N1)', category: 'bridge', lat: 22.949557, lon: 91.50176, source: 'osm:way/279691067+google_maps', mapOnly: true },
  { id: 'hero_dharmapur_cliff', name: 'Dharmapur Highland', category: 'highland', lat: 23.066908, lon: 91.407412, source: 'copernicus-dem-30m', mapOnly: true },

  // Verified Google Maps civic, education, health, mosque, park & square anchors
  { id: 'hero_boro_jame_masjid', name: 'Feni Boro Jame Masjid', category: 'mosque', lat: 23.008081, lon: 91.400107, source: 'google_maps+osm:way/1283737344', mapOnly: true },
  { id: 'hero_tomizia_masjid', name: 'Tomizia Masjid', category: 'mosque', lat: 23.013935, lon: 91.400344, source: 'google_maps+osm:way/337763862', mapOnly: true },
  { id: 'hero_dc_office', name: "Deputy Commissioner's Office", category: 'civic', lat: 23.0195, lon: 91.387986, source: 'google_maps+osm:way/527444783', mapOnly: true },
  { id: 'hero_zila_parishad', name: 'Feni Zila Parishad', category: 'civic', lat: 23.013849, lon: 91.397383, source: 'google_maps+osm:way/972301039', mapOnly: true },
  { id: 'hero_model_thana', name: 'Feni Model Police Station', category: 'civic', lat: 23.011945, lon: 91.398302, source: 'google_maps+osm:way/1376927979', mapOnly: true },
  { id: 'hero_jail_new', name: 'Feni District Jail-1 (New)', category: 'prison', lat: 23.034771, lon: 91.42022, source: 'google_maps+osm:way/1310893721', mapOnly: true },
  { id: 'hero_jail_old', name: 'Feni District Jail-2 (Old)', category: 'prison', lat: 23.010188, lon: 91.400928, source: 'google_maps+osm:way/337747412', mapOnly: true },
  { id: 'hero_govt_college', name: 'Feni Government College', category: 'education', lat: 23.012186, lon: 91.402116, source: 'google_maps+osm:way/1284139876', mapOnly: true },
  { id: 'hero_alia_madrasah', name: 'Feni Alia Kamil Madrasah', category: 'education', lat: 23.013687, lon: 91.397923, source: 'google_maps+osm:way/1283729116', mapOnly: true },
  { id: 'hero_feni_university', name: 'Feni University', category: 'education', lat: 23.021681, lon: 91.386017, source: 'google_maps', mapOnly: true },
  { id: 'hero_girls_cadet', name: "Feni Girls' Cadet College", category: 'education', lat: 23.028952, lon: 91.396781, source: 'google_maps+osm:way/182867781', mapOnly: true },
  { id: 'hero_polytechnic', name: 'Feni Polytechnic Institute', category: 'education', lat: 23.031239, lon: 91.410695, source: 'google_maps+osm:way/1311506954', mapOnly: true },
  { id: 'hero_computer_inst', name: 'Feni Computer Institute', category: 'education', lat: 23.03471, lon: 91.419285, source: 'google_maps+osm:way/1310893715', mapOnly: true },
  { id: 'hero_general_hospital', name: '250-Bed General Hospital, Feni', category: 'hospital', lat: 23.029913, lon: 91.406101, source: 'google_maps+osm:node/2333176631', mapOnly: true },
  { id: 'hero_mizan_maidan', name: 'Mizan Maidan', category: 'park', lat: 23.013543, lon: 91.398326, source: 'google_maps', mapOnly: true },
  { id: 'hero_shishu_park', name: 'Feni Shishu Park', category: 'park', lat: 23.013073, lon: 91.400151, source: 'google_maps+osm:way/630628057', mapOnly: true },
  { id: 'hero_golden_shishu_park', name: 'Golden Sishu Park', category: 'park', lat: 23.002758, lon: 91.380676, source: 'google_maps', mapOnly: true },
  { id: 'hero_doyel_square', name: 'Doyel Square (Zero Point)', category: 'square', lat: 23.010044, lon: 91.399143, source: 'google_maps', mapOnly: true },
  { id: 'hero_khejur_chattar', name: 'Khejur Chattar (Trunk Rd 0 Pt)', category: 'square', lat: 23.009647, lon: 91.399378, source: 'google_maps', mapOnly: true },
  { id: 'hero_mohipal_bus_stand', name: 'Mohipal Bus Stand', category: 'transport', lat: 23.008606, lon: 91.381897, source: 'google_maps', mapOnly: true },
];

function hexToColor3(hex: string): Color3 {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  return new Color3(r, g, b);
}

/**
 * Constructs bespoke, photo-referenced 3D architectural silhouettes for iconic Feni Sadar landmarks,
 * spawned strictly inside the owning 512 m chunk so streaming & disposal stay clean.
 */
export class LandmarkArchitecture {
  private readonly scene: Scene;
  private readonly origin: WorldOrigin;
  private readonly chunkSize: number;
  private readonly byChunk = new Map<string, Array<{ spec: HeroLandmarkSpec; x: number; z: number }>>();
  private readonly mats = new Map<string, PBRMaterial>();

  constructor(scene: Scene, origin: WorldOrigin, chunkSize: number, textures?: ProceduralTextures | null) {
    this.scene = scene;
    this.origin = origin;
    this.chunkSize = chunkSize;

    const mk = (key: string, hex: string, rough = 0.78, metal = 0.05, emissiveHex?: string) => {
      const m = new PBRMaterial(`hero_${key}`, scene);
      m.albedoColor = hexToColor3(hex);
      if (emissiveHex) m.emissiveColor = hexToColor3(emissiveHex);
      m.roughness = rough;
      m.metallic = metal;
      m.backFaceCulling = false;
      this.mats.set(key, m);
    };

    // Exact colors verified from Wikimedia Commons / ArchDaily / Wikipedia photos!
    mk('white', '#EAE2D3', 0.72, 0.02);
    mk('pureWhite', '#E8E4DA', 0.7, 0.02);
    mk('crimson', '#B81D24', 0.55, 0.05, '#550A0D');
    const cGlow = new PBRMaterial('hero_crimsonGlow', scene);
    cGlow.albedoColor = hexToColor3('#B81D24');
    cGlow.emissiveColor = new Color3(1.35, 0.14, 0.16);
    cGlow.roughness = 0.35;
    cGlow.backFaceCulling = false;
    this.mats.set('crimsonGlow', cGlow);
    mk('fairConcrete', '#E4E2DC', 0.78, 0.02);
    mk('matteBlack', '#1C1E21', 0.9, 0.08);
    mk('copper', '#8C583A', 0.42, 0.65);
    mk('terracottaBrick', '#9A443C', 0.88, 0.02);
    mk('pilotBrick', '#8A2B26', 0.84, 0.02);
    mk('shahiBrick', '#A64B2A', 0.9, 0.02);
    mk('macPeach', '#C9785A', 0.84, 0.02);
    mk('macTealDoor', '#146E6E', 0.55, 0.15);
    mk('bronze', '#3B2F2A', 0.45, 0.55);
    mk('concrete', '#B8B6AE', 0.86, 0.02);
    mk('darkGhat', '#6E706E', 0.9, 0.02);
    mk('granite', '#4E545A', 0.62, 0.25);
    mk('saddleCream', '#F0EAD2', 0.78, 0.02);
    mk('circuitStucco', '#E6E7E4', 0.78, 0.02);
    mk('circuitPortico', '#787B7E', 0.68, 0.12);
    mk('circuitPaver', '#8C4C42', 0.9, 0.02);
    mk('pauroYellow', '#EFE8B8', 0.76, 0.02);
    mk('pauroMaroon', '#7C2D2B', 0.78, 0.05);
    mk('pauroTeal', '#66B2B2', 0.65, 0.15);
    mk('ecoCyan', '#19A8B8', 0.5, 0.22);
    mk('ecoCabin', '#A8483E', 0.82, 0.05);
    mk('ecoHedge', '#2D5E1E', 0.92, 0.0);
    mk('ecoPath', '#B8B2A4', 0.9, 0.0);
    mk('turf', '#2F7A33', 0.94, 0.0);
    mk('steel', '#5C646B', 0.46, 0.72);
    mk('canopyGreen', '#2C6144', 0.55, 0.35);
    mk('wood', '#6E4A2C', 0.85, 0.02);
    mk('waterTint', '#246B84', 0.38, 0.04);

    if (textures) {
      const woodMat = this.mats.get('wood')!;
      woodMat.albedoColor = Color3.White();
      woodMat.albedoTexture = textures.woodAlbedo;
      woodMat.bumpTexture = textures.woodNormal;
      woodMat.bumpTexture.level = 0.85;

      const graniteMat = this.mats.get('granite')!;
      graniteMat.albedoTexture = textures.rockAlbedo;
      graniteMat.bumpTexture = textures.rockNormal;
      graniteMat.bumpTexture.level = 0.75;

      const concreteMat = this.mats.get('concrete')!;
      concreteMat.bumpTexture = textures.rockNormal;
      concreteMat.bumpTexture.level = 0.42;

      const ghatMat = this.mats.get('darkGhat')!;
      ghatMat.albedoColor = new Color3(0.75, 0.82, 0.72);
      ghatMat.albedoTexture = textures.mossAlbedo;
      ghatMat.bumpTexture = textures.mossNormal;
      ghatMat.bumpTexture.level = 0.7;
    }

    for (const spec of HERO_LANDMARKS) {
      if (spec.mapOnly) continue;
      const gp = geoToGame({ lat: spec.lat, lon: spec.lon }, origin);
      const cc = worldToChunk(gp.x, gp.z, chunkSize);
      const list = this.byChunk.get(cc.key) ?? [];
      list.push({ spec, x: gp.x, z: gp.z });
      this.byChunk.set(cc.key, list);
    }
  }

  buildForChunk(chunkKey: string, terrain: TerrainManager, sg: ShadowGenerator | null): Mesh[] {
    const entries = this.byChunk.get(chunkKey);
    if (!entries || entries.length === 0) return [];
    const meshes: Mesh[] = [];

    for (const e of entries) {
      const gy = terrain.sampleHeight(e.x, e.z);
      const root = new TransformNode(`hero_root_${e.spec.id}`, this.scene);
      root.position.set(e.x, gy, e.z);
      const parts: Mesh[] = [];

      const box = (name: string, w: number, h: number, d: number, x: number, y: number, z: number, matKey: string, rx = 0, ry = 0, rz = 0) => {
        const m = CreateBox(name, { width: w, height: h, depth: d }, this.scene);
        m.parent = root;
        m.position.set(x, y, z);
        m.rotation.set(rx, ry, rz);
        m.material = this.mats.get(matKey)!;
        m.receiveShadows = true;
        m.isPickable = false;
        parts.push(m);
        return m;
      };
      const cyl = (name: string, h: number, dt: number, db: number, x: number, y: number, z: number, matKey: string, segs = 12, rx = 0, ry = 0, rz = 0) => {
        const m = CreateCylinder(name, { height: h, diameterTop: dt, diameterBottom: db, tessellation: segs }, this.scene);
        m.parent = root;
        m.position.set(x, y, z);
        m.rotation.set(rx, ry, rz);
        m.material = this.mats.get(matKey)!;
        m.receiveShadows = true;
        m.isPickable = false;
        parts.push(m);
        return m;
      };
      const sph = (name: string, d: number, x: number, y: number, z: number, matKey: string, slice = 1.0, sy = 1.0) => {
        const m = CreateSphere(name, { diameter: d, segments: 12, slice }, this.scene);
        m.parent = root;
        m.position.set(x, y, z);
        m.scaling.y = sy;
        m.material = this.mats.get(matKey)!;
        m.isPickable = false;
        parts.push(m);
        return m;
      };

      switch (e.spec.id) {
        case 'hero_shaheed_minar': {
          // Aligned to osm:way/337817309 (+7.9 deg ENU)
          root.rotation.y = 0.1386;
          box('sm_step1', 18, 0.45, 13, 0, 0.15, 0, 'concrete');
          box('sm_step2', 14.5, 0.45, 9.8, 0, 0.6, 0, 'pureWhite');
          box('sm_plinth', 11.5, 0.5, 7.2, 0, 1.05, 0, 'pureWhite');
          cyl('sm_sun', 0.35, 5.2, 5.2, 0, 5.0, -1.35, 'crimson', 24, Math.PI * 0.5, 0, 0);
          for (const ox of [-1.4, 1.4]) {
            box(`sm_c_${ox}`, 0.72, 7.6, 0.55, ox, 5.0, -0.3, 'pureWhite');
            box(`sm_ct_${ox}`, 0.7, 2.2, 0.55, ox, 9.5, 0.32, 'pureWhite', 0.48, 0, 0);
          }
          box('sm_beam_mid', 3.5, 0.55, 0.5, 0, 8.75, -0.3, 'pureWhite');
          box('sm_beam_top', 3.5, 0.5, 0.5, 0, 10.4, 0.78, 'pureWhite');
          for (const ox of [-3.3, -4.7, 3.3, 4.7]) {
            const h = Math.abs(ox) < 4 ? 6.2 : 4.9;
            box(`sm_fl_${ox}`, 0.56, h, 0.46, ox, 1.25 + h * 0.5, -0.1, 'pureWhite');
          }
          box('sm_lbar', 2.0, 0.38, 0.42, -4.0, 6.2, -0.1, 'pureWhite');
          box('sm_rbar', 2.0, 0.38, 0.42, 4.0, 6.2, -0.1, 'pureWhite');
          break;
        }

        case 'hero_liberation_monument': {
          // Aligned with Feni Rd south of Rajajhir Dighi SE corner (Muktijodda Sriti Stombo)
          root.rotation.y = 0.14;
          // Dark gray granite stele on curved cream saddle atop 4-step terracotta-red plinth (verified on Commons)
          for (let s = 0; s < 4; s++) {
            const sz = 11.5 - s * 1.4;
            box(`lm_st_${s}`, sz, 0.3, sz, 0, 0.15 + s * 0.28, 0, 'terracottaBrick');
          }
          box('lm_saddle', 4.6, 1.2, 2.4, 0, 1.65, 0, 'saddleCream');
          box('lm_stele', 2.4, 6.8, 0.85, 0, 5.4, 0, 'granite');
          box('lm_cap', 2.8, 0.45, 1.0, 0, 8.9, 0, 'saddleCream');
          break;
        }

        case 'hero_boddhobhumi': {
          // Aligned with Feni Govt. College eastern edge facing open plaza
          root.rotation.y = 0.09;
          // ArchDaily-verified Feni College Boddhobhumi Sritisthombho (Vector Plinth):
          // Two 40-ft (12.2 m) fair-faced concrete goalpost slabs, matte-black back wall with red-lit
          // bullet holes, 6 suspended copper cylinders, 16-step terracotta-red brick plinth!
          box('bd_plaza', 28, 0.4, 22, 0, 0.15, 0, 'terracottaBrick');
          for (let s = 0; s < 6; s++) {
            box(`bd_step_${s}`, 24 - s * 1.4, 0.32, 3.0, 0, 0.35 + s * 0.26, 7.2 - s * 1.05, 'terracottaBrick');
          }
          box('bd_blackwall', 16.5, 12.0, 0.65, 0, 6.2, -5.8, 'matteBlack');
          // Backlit blood-red gunshot openings (HDR emissive glows warmly with bloom at dusk/night)
          for (const [rx, ry] of [[-4.8, 8.4], [-2.1, 6.2], [0.4, 9.1], [2.6, 5.4], [4.9, 7.8], [-0.9, 3.8]]) {
            cyl(`bd_hole_${rx}`, 0.82, 0.85, 0.85, rx, ry, -5.75, 'crimsonGlow', 12, Math.PI * 0.5, 0, 0);
          }
          // Two 40-ft (12.2 m) concrete goalpost slabs + overhead beam
          for (const ox of [-7.2, 7.2]) {
            box(`bd_slab_${ox}`, 1.15, 12.2, 4.4, ox, 6.3, 0.6, 'fairConcrete');
          }
          box('bd_beam', 15.6, 1.35, 3.8, 0, 12.2, 0.6, 'fairConcrete');
          // 6 suspended aged-copper cylinders hanging beneath beam
          for (let c = 0; c < 6; c++) {
            const cx = -5.0 + c * 2.0;
            cyl(`bd_cop_${c}`, 3.8, 0.58, 0.58, cx, 9.4, 0.6, 'copper', 12);
          }
          break;
        }

        case 'hero_mohammad_ali_mosque': {
          // Aligned to osm:way/662564937 (+92.3 deg -> 3 eastern portals face +X EAST, qibla -X WEST)
          root.rotation.y = Math.PI * 0.5 + 0.04;
          // Wikimedia Commons verified: Terracotta-peach stucco (#C9785A), cream trim (#EAE2D3),
          // teal-green doors (#146E6E), 3 cream-white bulbous domes on octagonal drums with bronze finials,
          // 4 prominent octagonal corner turrets + 2 slender central-bay turrets, raised courtyard & gateway!
          box('mq_wall_s', 28, 1.4, 0.55, 0, 0.7, 10.5, 'white');
          box('mq_gate_l', 1.8, 4.2, 1.1, -3.2, 2.1, 10.5, 'white');
          box('mq_gate_r', 1.8, 4.2, 1.1, 3.2, 2.1, 10.5, 'white');
          box('mq_gate_top', 8.2, 1.0, 1.2, 0, 4.3, 10.5, 'white');
          box('mq_court', 26, 0.5, 19, 0, 0.15, 0.8, 'concrete');
          box('mq_body', 16.5, 6.5, 7.6, 0, 3.6, 0, 'macPeach');
          box('mq_cornice', 17.1, 0.6, 8.2, 0, 7.0, 0, 'white');
          // 3 arched eastern portal entrances with teal-green doors
          for (const ox of [-4.6, 0, 4.6]) {
            const w = ox === 0 ? 2.6 : 1.7;
            const h = ox === 0 ? 4.4 : 3.3;
            box(`mq_frame_${ox}`, w + 0.8, h + 0.7, 0.35, ox, 0.55 + h * 0.5, 3.85, 'white');
            box(`mq_door_${ox}`, w, h, 0.5, ox, 0.45 + h * 0.5, 3.68, 'macTealDoor');
          }
          // 4 prominent octagonal corner turrets
          for (const [tx, tz] of [[-8.2, -3.7], [8.2, -3.7], [-8.2, 3.7], [8.2, 3.7]]) {
            cyl(`mq_tur_${tx}_${tz}`, 9.2, 1.35, 1.6, tx, 4.7, tz, 'macPeach', 8);
            sph(`mq_tcup_${tx}_${tz}`, 1.5, tx, 9.4, tz, 'white', 0.68, 1.15);
            cyl(`mq_tfin_${tx}_${tz}`, 1.0, 0.06, 0.24, tx, 10.4, tz, 'bronze', 6);
          }
          // 2 slender central-bay turrets framing main portal
          for (const tx of [-2.4, 2.4]) {
            cyl(`mq_ctur_${tx}`, 8.8, 0.6, 0.72, tx, 4.6, 4.05, 'white', 8);
            sph(`mq_ccup_${tx}`, 0.7, tx, 9.15, 4.05, 'white', 0.7, 1.1);
            cyl(`mq_cfin_${tx}`, 0.7, 0.05, 0.16, tx, 9.7, 4.05, 'bronze', 6);
          }
          // 3 cream-white bulbous domes on octagonal drums with tall bronze kalasha finials
          for (const [dx, dr] of [[-4.8, 3.9], [0, 5.2], [4.8, 3.9]]) {
            cyl(`mq_drum_${dx}`, 1.15, dr * 0.94, dr * 1.0, dx, 7.45, 0, 'white', 8);
            sph(`mq_dome_${dx}`, dr, dx, 8.0, 0, 'white', 0.7, 0.98);
            cyl(`mq_fin_${dx}`, 1.65, 0.08, 0.34, dx, 8.0 + dr * 0.56, 0, 'bronze', 6);
          }
          break;
        }

        case 'hero_sharshadi_shahi': {
          // Google Maps Mubarak Shah Mosque (osm:way/670395251): eastern arches face +X EAST, qibla -X WEST
          root.rotation.y = Math.PI * 0.5 + 0.033;
          // Wikimedia Commons verified: Unplastered aged red-brick (#A64B2A), light-gray concrete plinth (#CFCAC0),
          // 3 low hemispherical brick domes directly on roof (NO corner turrets/minarets!), 3 recessed pointed arches
          box('sh_plinth', 18.5, 0.55, 9.5, 0, 0.2, 0, 'concrete');
          box('sh_body', 16.0, 5.4, 7.2, 0, 3.1, 0, 'shahiBrick');
          box('sh_cornice', 16.5, 0.38, 7.7, 0, 5.95, 0, 'shahiBrick');
          for (const ox of [-4.5, 0, 4.5]) {
            box(`sh_pan_${ox}`, ox === 0 ? 3.2 : 2.3, 4.3, 0.26, ox, 2.5, 3.62, 'bronze');
          }
          for (const [dx, dr] of [[-4.5, 3.5], [0, 4.2], [4.5, 3.5]]) {
            sph(`sh_dome_${dx}`, dr, dx, 5.9, 0, 'shahiBrick', 0.56, 0.85);
            cyl(`sh_fin_${dx}`, 0.8, 0.06, 0.22, dx, 5.9 + dr * 0.42, 0, 'bronze', 6);
          }
          break;
        }

        case 'hero_pilot_school': {
          // Matched exactly to osm:way/1284139892 (93.6 x 8.8 m, +11.9 deg ENU) — clear of Feni Garden City & service lane
          root.rotation.y = 0.2075;
          // Wikimedia Commons verified: Deep colonial red brick (#8A2B26), cream arch trim & stringcourses (#E8E4DA),
          // continuous rhythm of ~20 arched verandah bays on 2 floors, central rooftop pavilion!
          box('ps_plinth', 92, 0.7, 9.6, 0, 0.2, 0, 'concrete');
          box('ps_body', 90, 8.8, 8.6, 0, 4.9, 0, 'pilotBrick');
          // Cream stringcourses & flat parapet
          box('ps_sc1', 90.8, 0.48, 9.2, 0, 4.85, 0, 'pureWhite');
          box('ps_sc2', 91.2, 0.52, 9.6, 0, 9.3, 0, 'pureWhite');
          // Central small rooftop sign pavilion
          box('ps_top_pav', 12.0, 2.1, 3.8, 0, 10.6, 2.2, 'pilotBrick');
          box('ps_top_trim', 12.8, 0.38, 4.4, 0, 11.75, 2.2, 'pureWhite');
          // Symmetrical cream colonnade pillars across both levels facing south playing field
          for (let ox = -40; ox <= 40; ox += 4.2) {
            box(`ps_col_${ox}`, 0.55, 8.3, 0.85, ox, 4.7, 4.55, 'pureWhite');
          }
          break;
        }

        case 'hero_paurashava': {
          // Aligned to osm:way/337763026 (+9.3 deg ENU) at Google Maps Feni Municipality pin
          root.rotation.y = 0.1629;
          // Wikimedia Commons verified: 2-story pale butter-yellow (#EFE8B8), deep maroon-red pilasters (#7C2D2B),
          // teal-turquoise roof fascia (#66B2B2), upper colonnade balustrade
          box('pv_plinth', 36, 0.65, 16, 0, 0.2, 0, 'concrete');
          box('pv_body', 34, 8.2, 14, 0, 4.6, 0, 'pauroYellow');
          box('pv_fascia', 35.0, 0.9, 14.8, 0, 8.9, 0, 'pauroTeal');
          box('pv_mid', 34.6, 0.42, 14.4, 0, 4.6, 0, 'pauroMaroon');
          for (let ox = -15; ox <= 15; ox += 5.0) {
            box(`pv_pil_${ox}`, 0.72, 8.3, 0.85, ox, 4.65, 7.15, 'pauroMaroon');
          }
          box('pv_sign', 12.0, 1.4, 0.45, 0, 9.95, 7.1, 'pauroTeal');
          break;
        }

        case 'hero_circuit_house': {
          // Aligned to osm:way/1093397897 (+7.2 deg ENU); portico faces south toward Bijoy Singh Dighi Rd
          root.rotation.y = 0.1258;
          // Wikimedia Commons verified: Off-white stucco (#E6E7E4), dark-gray stone portico (#787B7E),
          // black balcony railings (#2B2E33), red brick-paved forecourt (#8C4C42)
          box('ch_fore', 42, 0.28, 28, 0, 0.1, 6, 'circuitPaver');
          box('ch_body', 36, 8.0, 15.5, 0, 4.25, 0, 'circuitStucco');
          box('ch_parapet', 36.8, 0.75, 16.2, 0, 8.5, 0, 'circuitStucco');
          // Projecting dark-gray segmental-arched porte-cochère entrance portico
          box('ch_port_l', 1.4, 5.2, 6.2, -4.6, 2.7, 10.6, 'circuitPortico');
          box('ch_port_r', 1.4, 5.2, 6.2, 4.6, 2.7, 10.6, 'circuitPortico');
          box('ch_port_roof', 10.8, 1.25, 6.8, 0, 5.65, 10.6, 'circuitPortico');
          // Black metal balcony railings along upper floor
          box('ch_rail', 35.6, 0.95, 0.18, 0, 4.9, 7.85, 'matteBlack');
          break;
        }

        case 'hero_feni_junction': {
          // Exact NW-SE orientation of osm:way/182865712 & 182865709 platforms (-37.8 deg = -0.660 rad).
          // Station building sits on the SW side (+Z local) facing the tracks (-Z local); foot overbridge spans ACROSS both tracks.
          root.rotation.y = -0.66;
          box('fj_plinth', 42, 0.95, 12, 0, 0.4, 15.0, 'concrete');
          box('fj_body', 38, 6.2, 9.5, 0, 3.9, 15.0, 'pauroYellow');
          box('fj_band', 38.6, 0.55, 9.9, 0, 6.8, 15.0, 'terracottaBrick');
          box('fj_roof', 40.5, 0.45, 11.5, 0, 7.35, 15.0, 'canopyGreen');
          for (let ox = -16; ox <= 16; ox += 4) {
            box(`fj_col_${ox}`, 0.55, 5.4, 0.55, ox, 3.4, 9.5, 'pureWhite');
          }
          box('fj_ver', 38, 0.35, 3.0, 0, 4.8, 9.2, 'canopyGreen');
          // Overhead steel foot overbridge spanning perpendicular ACROSS both platforms (z = -24 to +5.5)
          for (const oz of [-24.0, 5.5]) {
            box(`fj_fb_leg_${oz}`, 2.6, 6.8, 2.6, 0, 3.4, oz, 'steel');
          }
          box('fj_fb_deck', 3.2, 0.48, 31.5, 0, 6.7, -9.25, 'steel');
          box('fj_fb_roof', 3.6, 0.25, 31.9, 0, 9.2, -9.25, 'canopyGreen');
          break;
        }

        case 'hero_stadium': {
          // Google Maps pitch center (23.02015, 91.40245), long axis NNE-SSW parallel to Feni Rd (-0.395 rad = -22.6 deg).
          // Concrete gallery on west (-X) side, roofed main pavilion on north (-Z) end, open east/south (>24 m clear of all roads).
          const hw = 34;
          const hd = 42;
          let maxStY = gy;
          for (const [sx, sz] of [[-hw, -hd], [hw, -hd], [-hw, hd], [hw, hd], [0, 0]]) {
            const wx = e.x + sx * Math.cos(-0.395) + sz * Math.sin(-0.395);
            const wz = e.z - sx * Math.sin(-0.395) + sz * Math.cos(-0.395);
            const hy = terrain.sampleHeight(wx, wz);
            if (hy > maxStY) maxStY = hy;
          }
          root.position.y = maxStY + 0.35;
          root.rotation.y = -0.395;
          box('st_skirt', 72, 4.4, 88, 0, -2.15, 0, 'concrete');
          box('st_pitch', 48, 0.26, 74, 2, 0.14, 2, 'turf');
          box('st_l1', 42, 0.06, 0.42, 2, 0.29, -31, 'pureWhite');
          box('st_l2', 42, 0.06, 0.42, 2, 0.29, 35, 'pureWhite');
          box('st_l3', 0.42, 0.06, 66, -19, 0.29, 2, 'pureWhite');
          box('st_l4', 0.42, 0.06, 66, 23, 0.29, 2, 'pureWhite');
          box('st_mid', 42, 0.06, 0.42, 2, 0.29, 2, 'pureWhite');
          for (const gz of [-31, 35]) {
            cyl(`st_gp1_${gz}`, 2.5, 0.14, 0.14, -1.5, 1.4, gz, 'pureWhite', 6);
            cyl(`st_gp2_${gz}`, 2.5, 0.14, 0.14, 5.5, 1.4, gz, 'pureWhite', 6);
            box(`st_gb_${gz}`, 7.1, 0.14, 0.14, 2, 2.65, gz, 'pureWhite');
          }
          // West/NW tiered concrete gallery along -X side
          for (let t = 0; t < 4; t++) {
            box(`st_gw_${t}`, 2.5, 1.25, 76, -24.5 - t * 2.2, 0.6 + t * 1.25, 0, 'concrete');
          }
          // North tiered stand + roofed main pavilion along -Z end
          for (let t = 0; t < 4; t++) {
            box(`st_gn_${t}`, 48, 1.2, 2.5, 2, 0.58 + t * 1.2, -37.5 - t * 2.1, 'concrete');
          }
          box('st_pav_roof', 30, 0.4, 10.5, 2, 9.2, -41.5, 'canopyGreen');
          for (let px = -11; px <= 15; px += 6.5) {
            cyl(`st_pp_${px}`, 4.4, 0.28, 0.28, px, 7.0, -37.5, 'steel', 6);
          }
          box('st_ws', 62, 2.4, 0.55, 1, 1.2, 42, 'pureWhite');
          box('st_we', 0.55, 2.4, 82, 31, 1.2, 1, 'pureWhite');
          for (const [fx, fz] of [[-32, -41], [31, -41], [-32, 41], [31, 41]]) {
            cyl(`st_fl_${fx}_${fz}`, 22, 0.42, 0.85, fx, 11, fz, 'steel', 8);
            box(`st_flh_${fx}_${fz}`, 4.0, 1.6, 0.55, fx, 22.3, fz, 'pureWhite');
          }
          break;
        }

        case 'hero_rajajhir_ghat':
        case 'hero_bijoy_ghat': {
          const isBijoy = e.spec.id === 'hero_bijoy_ghat';
          // Rajajhir Dighi main ghat is on the EAST shore facing WEST into water (-78.1 deg);
          // Bijoy Singh Dighi main ghat is on the NORTH shore facing SOUTH into water (+0.5 deg).
          root.rotation.y = isBijoy ? 0.009 : -Math.PI * 0.5 + 0.208;
          const w = isBijoy ? 22 : 18;
          const stepMat = isBijoy ? 'darkGhat' : 'concrete';
          box('gh_deck', w, 0.55, 6.0, 0, 0.25, -2.5, stepMat);
          for (let s = 0; s < 6; s++) {
            box(`gh_st_${s}`, w - 0.6, 0.34, 1.0, 0, 0.25 - s * 0.22, 0.8 + s * 0.92, stepMat);
          }
          for (const sx of [-w * 0.5, w * 0.5]) {
            box(`gh_wall_${sx}`, 0.6, 1.25, 11.2, sx, 0.6, 0.5, 'terracottaBrick');
            cyl(`gh_pil_${sx}`, 2.1, 0.65, 0.85, sx, 1.1, -4.8, 'pureWhite', 8);
          }
          break;
        }

        case 'hero_kazirbag_eco': {
          // Aligned strictly inside the real OSM parcel NORTH of Feni-Parshuram Rd (osm:way/465413199)
          // and flanking internal park drive (osm:way/1552972492) & east lane (osm:way/1552972491) —
          // ZERO asphalt roads crossing the gate, hedges, cabin, gazebos, pond, or deer enclosure!
          const dy = (lx: number, lz: number) => terrain.sampleHeight(e.x + lx, e.z + lz) - gy;
          const gGate = dy(-3, 21);
          // Entrance archway facing Feni-Parshuram Rd just north of junction (-1.3, 29.8)
          box('ek_plaza', 20, 0.34, 8, -3, gGate + 0.12, 21, 'ecoPath');
          box('ek_gl', 2.0, 6.2, 2.0, -9.2, gGate + 3.1, 21, 'terracottaBrick');
          box('ek_gr', 2.0, 6.2, 2.0, 3.2, gGate + 3.1, 21, 'terracottaBrick');
          box('ek_gtop', 14.8, 1.35, 2.2, -3, gGate + 6.5, 21, 'ecoCyan');
          // Manicured dark-green boxwood hedges flanking the real park entry lane (x = -3..-4)
          for (const hx of [-8.8, 2.8]) {
            box(`ek_hdg_${hx}`, 0.9, 1.15, 26, hx, dy(hx, -2) + 0.58, -2, 'ecoHedge');
          }
          // Rectangular western park pond cleanly west of entry drive (-3) & north of highway
          let pMax = dy(-36, -34);
          for (const pz of [-62, -34, -8]) pMax = Math.max(pMax, dy(-46, pz), dy(-24, pz));
          box('ek_pond_rim', 26, 1.6, 62, -35, pMax - 0.72, -34, 'ecoPath');
          box('ek_pond', 23.5, 0.28, 59.5, -35, pMax + 0.18, -34, 'waterTint');
          // Short cream courtyard connectors east of the park drive (clear of asphalt!)
          box('ek_conn1', 18, 0.24, 3.2, 13, dy(13, -16) + 0.14, -16, 'ecoPath');
          box('ek_conn2', 16, 0.24, 3.2, 21, dy(21, -72) + 0.14, -72, 'ecoPath');
          // Bright cyan/teal octagonal gazebos cleanly inside the east lawn
          for (const [gx, gz] of [[24, -16], [28, -72]]) {
            const gBase = dy(gx, gz);
            cyl(`ek_pf_${gx}`, 1.2, 7.6, 8.4, gx, gBase + 0.15, gz, 'ecoPath', 8);
            for (let k = 0; k < 8; k++) {
              const a = (k / 8) * Math.PI * 2;
              cyl(`ek_pp_${gx}_${k}`, 3.5, 0.16, 0.2, gx + Math.cos(a) * 3.0, gBase + 2.35, gz + Math.sin(a) * 3.0, 'matteBlack', 6);
            }
            cyl(`ek_pr_${gx}`, 2.6, 0.28, 9.0, gx, gBase + 5.2, gz, 'ecoCyan', 8);
            cyl(`ek_pfin_${gx}`, 0.8, 0.08, 0.3, gx, gBase + 6.75, gz, 'pureWhite', 6);
          }
          // Red-brown eco-park rest cabin cleanly east of entry lane
          const gCab = dy(18, -2);
          box('ek_cab_pad', 12, 1.1, 7.4, 18, gCab - 0.2, -2, 'ecoPath');
          box('ek_cab', 11, 3.4, 6.4, 18, gCab + 1.95, -2, 'ecoCabin');
          box('ek_cabr', 12.2, 0.58, 7.6, 18, gCab + 3.9, -2, 'ecoCyan');
          // Deer enclosure (Chitra Harin Safari Park) neatly bounded between drive (x=12) & east lane (x=66)
          box('ek_df1', 32, 1.8, 0.18, 40, dy(40, -60) + 0.9, -60, 'wood');
          box('ek_df2', 32, 1.8, 0.18, 40, dy(40, -30) + 0.9, -30, 'wood');
          box('ek_df3', 0.18, 1.8, 30, 56, dy(56, -45) + 0.9, -45, 'wood');
          box('ek_df4', 0.18, 1.8, 30, 24, dy(24, -45) + 0.9, -45, 'wood');
          break;
        }
      }

      if (parts.length > 0) {
        root.computeWorldMatrix(true);
        for (const p of parts) {
          p.computeWorldMatrix(true);
          p.bakeTransformIntoVertices(p.getWorldMatrix());
          p.parent = null;
          p.position.set(0, 0, 0);
          p.rotation.set(0, 0, 0);
          p.scaling.set(1, 1, 1);
          p.freezeWorldMatrix();
          if (sg) sg.addShadowCaster(p);
          meshes.push(p);
        }
        root.dispose();
      }
    }
    return meshes;
  }

  dispose(): void {
    for (const m of this.mats.values()) m.dispose();
    this.mats.clear();
  }
}
