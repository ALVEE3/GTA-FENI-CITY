import './style.css';
import * as THREE from 'three';
import { unproject } from './map/projection';
import { getUrbanMaterials } from './map/textures';
import type { MapOverview, TileIndex } from './map/types';
import { WorldStreamer } from './map/worldStreamer';
import { CarController } from './player/carController';
import { DroneController } from './player/droneController';
import { MapUI } from './ui/mapUI';
import { buildFeniHeroLandmarks } from './world/landmarks';
import { TrafficSystem } from './world/trafficSystem';

type TimePreset = 'day' | 'sunset' | 'night';

const TIME_PRESETS: Record<
  TimePreset,
  {
    label: string;
    sky: number;
    fog: number;
    sunColor: number;
    sunIntensity: number;
    hemiSky: number;
    hemiGround: number;
    hemiIntensity: number;
    sunOffset: [number, number, number];
  }
> = {
  day: {
    label: 'FENI DAYLIGHT',
    sky: 0x8ec5ea,
    fog: 0xb7d5e8,
    sunColor: 0xfff4df,
    sunIntensity: 2.3,
    hemiSky: 0xd9efff,
    hemiGround: 0x5c6654,
    hemiIntensity: 0.9,
    sunOffset: [110, 175, 95],
  },
  sunset: {
    label: 'GOLDEN HOUR',
    sky: 0xe68a65,
    fog: 0xd99277,
    sunColor: 0xffb366,
    sunIntensity: 2.1,
    hemiSky: 0xffbfa3,
    hemiGround: 0x453b47,
    hemiIntensity: 0.72,
    sunOffset: [-170, 72, 110],
  },
  night: {
    label: 'FENI NIGHT',
    sky: 0x0c1122,
    fog: 0x10162b,
    sunColor: 0x7b96db,
    sunIntensity: 0.55,
    hemiSky: 0x263866,
    hemiGround: 0x11131a,
    hemiIntensity: 0.45,
    sunOffset: [90, 140, -110],
  },
};

async function bootstrap(): Promise<void> {
  const loadingBar = document.getElementById('loading-bar')!;
  const loadingStatus = document.getElementById('loading-status')!;
  const loadingScreen = document.getElementById('loading-screen')!;
  const hudEl = document.getElementById('hud')!;
  const baseUrl = import.meta.env.BASE_URL;

  try {
    loadingBar.style.width = '30%';
    loadingStatus.textContent = 'Generating realistic urban PBR textures...';
    const urbanMats = getUrbanMaterials();

    loadingBar.style.width = '55%';
    loadingStatus.textContent = 'Loading Feni Sadar Upazila street network...';

    const [overviewRes, indexRes] = await Promise.all([
      fetch(`${baseUrl}map/feni-overview.json`),
      fetch(`${baseUrl}map/tiles/index.json`),
    ]);

    if (!overviewRes.ok || !indexRes.ok) {
      throw new Error('Map data not found. Run `npm run fetch-map` first.');
    }

    const overview: MapOverview = await overviewRes.json();
    const tileIndex: TileIndex = await indexRes.json();

    loadingBar.style.width = '82%';
    loadingStatus.textContent = `Initializing textured 3D world (${tileIndex.tiles.length} streaming tiles)...`;

    // Three.js Scene & Physically-Based Renderer
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      62,
      window.innerWidth / window.innerHeight,
      0.5,
      1400
    );

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    document.getElementById('app')!.appendChild(renderer.domElement);

    // Realistic Outdoor Sun + Sky Hemisphere Lighting
    const hemiLight = new THREE.HemisphereLight(0xd9efff, 0x5c6654, 0.9);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff4df, 2.3);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 520;
    const shadowBound = 140;
    sunLight.shadow.camera.left = -shadowBound;
    sunLight.shadow.camera.right = shadowBound;
    sunLight.shadow.camera.top = shadowBound;
    sunLight.shadow.camera.bottom = -shadowBound;
    sunLight.shadow.bias = -0.0005;
    scene.add(sunLight);
    scene.add(sunLight.target);

    // World Streamer + Architectural Hero Landmarks + Local Feni AI Traffic
    const streamer = new WorldStreamer(scene, overview, tileIndex, baseUrl);
    const landmarkSystem = buildFeniHeroLandmarks(overview.landmarks);
    scene.add(landmarkSystem.group);

    const traffic = new TrafficSystem(overview.roads, 65);
    scene.add(traffic.group);

    // Spawn player car at Trunk Road / Zero Point + dockable aerial drone
    const spawn = overview.landmarks[0] || { x: 0, z: 0 };
    const car = new CarController(spawn.x, spawn.z);
    scene.add(car.group);

    const drone = new DroneController();
    scene.add(drone.group);

    let vehicleMode: 'car' | 'drone' = 'car';
    const modePill = document.getElementById('mode-pill')!;
    const altReadout = document.getElementById('alt-readout')!;

    const toggleVehicleMode = () => {
      if (vehicleMode === 'car') {
        vehicleMode = 'drone';
        car.speed = 0;
        drone.launchFrom(car.position.x, car.position.y, car.position.z, car.heading);
        modePill.textContent = 'DRONE MODE [V]';
        modePill.classList.add('drone-active');
        altReadout.classList.remove('hidden');
      } else {
        vehicleMode = 'car';
        drone.dock();
        modePill.textContent = 'CAR MODE [V]';
        modePill.classList.remove('drone-active');
        altReadout.classList.add('hidden');
      }
    };
    modePill.addEventListener('click', toggleVehicleMode);

    let currentTime: TimePreset = 'day';
    let sunOffset: [number, number, number] = TIME_PRESETS.day.sunOffset;
    const timePill = document.getElementById('time-pill')!;

    const applyTimePreset = (preset: TimePreset) => {
      currentTime = preset;
      const cfg = TIME_PRESETS[preset];
      sunOffset = cfg.sunOffset;
      scene.background = new THREE.Color(cfg.sky);
      scene.fog = new THREE.Fog(cfg.fog, 260, 1200);
      sunLight.color.setHex(cfg.sunColor);
      sunLight.intensity = cfg.sunIntensity;
      hemiLight.color.setHex(cfg.hemiSky);
      hemiLight.groundColor.setHex(cfg.hemiGround);
      hemiLight.intensity = cfg.hemiIntensity;
      const isNight = preset === 'night';
      car.setNightMode(isNight);
      drone.setNightMode(isNight);
      urbanMats.setNightMode(isNight);
      timePill.textContent = cfg.label;
    };
    applyTimePreset('day');

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyT') {
        const next: TimePreset =
          currentTime === 'day' ? 'sunset' : currentTime === 'sunset' ? 'night' : 'day';
        applyTimePreset(next);
      } else if (e.code === 'KeyV') {
        toggleVehicleMode();
      } else if (e.code === 'KeyR') {
        if (vehicleMode === 'drone') {
          drone.teleport(spawn.x, spawn.z);
        } else {
          car.teleport(spawn.x, spawn.z);
        }
      }
    });

    // Map & Radar UI
    const districtNameEl = document.getElementById('district-name')!;
    const coordsEl = document.getElementById('coords-display')!;
    const speedEl = document.getElementById('speed-value')!;
    const statsEl = document.getElementById('stats-mini')!;

    const mapUI = new MapUI(overview, (x, z, label) => {
      if (vehicleMode === 'drone') {
        drone.teleport(x, z);
      } else {
        car.teleport(x, z);
      }
      districtNameEl.textContent = label.toUpperCase();
    });

    streamer.update(car.position.x, car.position.z);

    loadingBar.style.width = '100%';
    setTimeout(() => {
      loadingScreen.classList.add('hidden');
      hudEl.classList.remove('hidden');
    }, 250);

    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(window.innerWidth, window.innerHeight);
    });

    // Main loop
    let lastTime = performance.now();
    let frameCount = 0;
    let fpsAccum = 0;
    let currentFps = 60;

    const animate = (now: number) => {
      requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      frameCount++;
      fpsAccum += dt;
      if (fpsAccum >= 0.5) {
        currentFps = Math.round(frameCount / fpsAccum);
        frameCount = 0;
        fpsAccum = 0;
      }

      if (vehicleMode === 'drone') {
        drone.update(dt, mapUI.isOpen, landmarkSystem.getFlyoverElevation);
        drone.updateCamera(camera, dt);
      } else {
        car.update(dt, streamer.activeColliders, mapUI.isOpen, landmarkSystem.getFlyoverElevation);
        car.updateCamera(camera, dt);
      }

      const activePos = vehicleMode === 'drone' ? drone.position : car.position;
      const activeHeading = vehicleMode === 'drone' ? drone.heading : car.heading;
      const activeSpeed = vehicleMode === 'drone' ? drone.speed : car.speed;

      streamer.update(activePos.x, activePos.z);
      if (!mapUI.isOpen) {
        traffic.update(dt, landmarkSystem.getFlyoverElevation);
      }

      // Keep directional sun shadow frustum centered around active vehicle
      sunLight.position.set(
        activePos.x + sunOffset[0],
        sunOffset[1],
        activePos.z + sunOffset[2]
      );
      sunLight.target.position.set(activePos.x, 0, activePos.z);

      // Subtle animated water ripples on Raja Jhir Dighi & Bijoy Singh Dighi
      urbanMats.waterNormalMap.offset.x += dt * 0.03;
      urbanMats.waterNormalMap.offset.y += dt * 0.02;

      // Update HUD
      const kmh = Math.round(Math.abs(activeSpeed) * 3.6);
      speedEl.textContent = String(kmh);
      if (vehicleMode === 'drone') {
        altReadout.textContent = `• ALT ${Math.round(drone.position.y)}M`;
      }
      statsEl.textContent = `Tiles: ${streamer.loadedCount} • FPS: ${currentFps}`;

      const { lat, lon } = unproject(
        activePos.x,
        activePos.z,
        overview.origin.lat,
        overview.origin.lon
      );
      coordsEl.textContent = `${lat.toFixed(4)}° N, ${lon.toFixed(4)}° E`;

      const nearest = mapUI.getNearestLandmark(activePos.x, activePos.z);
      if (nearest) {
        districtNameEl.textContent = `${nearest.name} • FENI SADAR`;
      }

      mapUI.drawRadar(activePos.x, activePos.z, activeHeading);
      if (mapUI.isOpen) {
        mapUI.drawFullMap(activePos.x, activePos.z);
      }

      renderer.render(scene, camera);
    };

    requestAnimationFrame(animate);
  } catch (err) {
    loadingStatus.textContent = `Error: ${(err as Error).message}`;
    loadingBar.style.background = '#ff4757';
  }
}

void bootstrap();
