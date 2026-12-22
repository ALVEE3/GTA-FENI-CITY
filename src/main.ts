import './style.css';
import * as THREE from 'three';
import { unproject } from './map/projection';
import type { MapOverview, TileIndex } from './map/types';
import { WorldStreamer } from './map/worldStreamer';
import { CarController } from './player/carController';
import { MapUI } from './ui/mapUI';

type TimePreset = 'sunset' | 'day' | 'night';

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
    sunPos: [number, number, number];
  }
> = {
  sunset: {
    label: 'VICE SUNSET',
    sky: 0xff8a65,
    fog: 0xf08c78,
    sunColor: 0xffb74d,
    sunIntensity: 1.5,
    hemiSky: 0xffab91,
    hemiGround: 0x3b2d4d,
    hemiIntensity: 0.75,
    sunPos: [-220, 110, 140],
  },
  day: {
    label: 'FENI DAY',
    sky: 0x74b9ff,
    fog: 0xa4d4ff,
    sunColor: 0xfff8e7,
    sunIntensity: 1.4,
    hemiSky: 0xdff6ff,
    hemiGround: 0x456b4d,
    hemiIntensity: 0.85,
    sunPos: [160, 260, 120],
  },
  night: {
    label: 'NEON NIGHT',
    sky: 0x101428,
    fog: 0x151a33,
    sunColor: 0x748ffc,
    sunIntensity: 0.55,
    hemiSky: 0x364fc7,
    hemiGround: 0x120d1d,
    hemiIntensity: 0.5,
    sunPos: [100, 180, -140],
  },
};

async function bootstrap(): Promise<void> {
  const loadingBar = document.getElementById('loading-bar')!;
  const loadingStatus = document.getElementById('loading-status')!;
  const loadingScreen = document.getElementById('loading-screen')!;
  const hudEl = document.getElementById('hud')!;
  const baseUrl = import.meta.env.BASE_URL;

  try {
    loadingBar.style.width = '35%';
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

    loadingBar.style.width = '75%';
    loadingStatus.textContent = `Initializing 3D world (${tileIndex.tiles.length} streaming tiles)...`;

    // Three.js Scene & Renderer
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
    renderer.shadowMap.enabled = false; // Crisp GTA San Andreas low-poly 60fps
    document.getElementById('app')!.appendChild(renderer.domElement);

    // Lighting
    const hemiLight = new THREE.HemisphereLight(0xffab91, 0x3b2d4d, 0.75);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xffb74d, 1.5);
    scene.add(sunLight);

    // World Streamer
    const streamer = new WorldStreamer(scene, overview, tileIndex, baseUrl);

    // Spawn player at Trunk Road / Zero Point
    const spawn = overview.landmarks[0] || { x: 0, z: 0 };
    const car = new CarController(spawn.x, spawn.z);
    scene.add(car.group);

    // Apply initial Vice Sunset mood
    let currentTime: TimePreset = 'sunset';
    const timePill = document.getElementById('time-pill')!;
    const applyTimePreset = (preset: TimePreset) => {
      currentTime = preset;
      const cfg = TIME_PRESETS[preset];
      scene.background = new THREE.Color(cfg.sky);
      scene.fog = new THREE.Fog(cfg.fog, 280, 1250);
      sunLight.color.setHex(cfg.sunColor);
      sunLight.intensity = cfg.sunIntensity;
      sunLight.position.set(...cfg.sunPos);
      hemiLight.color.setHex(cfg.hemiSky);
      hemiLight.groundColor.setHex(cfg.hemiGround);
      hemiLight.intensity = cfg.hemiIntensity;
      car.setNightMode(preset === 'night');
      timePill.textContent = cfg.label;
    };
    applyTimePreset('sunset');

    window.addEventListener('keydown', (e) => {
      if (e.code === 'KeyT') {
        const next: TimePreset =
          currentTime === 'sunset' ? 'day' : currentTime === 'day' ? 'night' : 'sunset';
        applyTimePreset(next);
      } else if (e.code === 'KeyR') {
        car.teleport(spawn.x, spawn.z);
      }
    });

    // Map & Radar UI
    const districtNameEl = document.getElementById('district-name')!;
    const coordsEl = document.getElementById('coords-display')!;
    const speedEl = document.getElementById('speed-value')!;
    const statsEl = document.getElementById('stats-mini')!;

    const mapUI = new MapUI(overview, (x, z, label) => {
      car.teleport(x, z);
      districtNameEl.textContent = label.toUpperCase();
    });

    // Trigger initial tile load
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

      car.update(dt, streamer.activeColliders, mapUI.isOpen);
      car.updateCamera(camera, dt);
      streamer.update(car.position.x, car.position.z);

      // Update HUD
      const kmh = Math.round(Math.abs(car.speed) * 3.6);
      speedEl.textContent = String(kmh);
      statsEl.textContent = `Tiles: ${streamer.loadedCount} • FPS: ${currentFps}`;

      const { lat, lon } = unproject(
        car.position.x,
        car.position.z,
        overview.origin.lat,
        overview.origin.lon
      );
      coordsEl.textContent = `${lat.toFixed(4)}° N, ${lon.toFixed(4)}° E`;

      const nearest = mapUI.getNearestLandmark(car.position.x, car.position.z);
      if (nearest) {
        districtNameEl.textContent = `${nearest.name} • FENI SADAR`;
      }

      mapUI.drawRadar(car.position.x, car.position.z, car.heading);
      if (mapUI.isOpen) {
        mapUI.drawFullMap(car.position.x, car.position.z);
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
