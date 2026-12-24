import './style.css';
import { GameEngine } from './engine/GameEngine';
import { PlayerCamera } from './player/PlayerCamera';
import { PlayerController } from './player/PlayerController';
import { AudioSystem } from './systems/AudioSystem';
import { DiscoverySystem } from './systems/DiscoverySystem';
import { InteractionSystem } from './systems/InteractionSystem';
import { DEFAULT_SETTINGS, SaveSystem } from './systems/SaveSystem';
import { HUD } from './ui/HUD';
import { MainMenu } from './ui/MainMenu';
import { PauseMenu } from './ui/PauseMenu';
import { SettingsMenu } from './ui/SettingsMenu';
import { WorldMap } from './ui/WorldMap';
import { validateOrigin } from './world/GeoCoordinates';
import { TrafficSystem } from './world/TrafficSystem';
import type {
  BoundaryCollection,
  ChunkIndex,
  GameSettings,
  TerrainIndex,
  WorldManifest,
  WorldOverview,
} from './world/types';
import { WorldManager } from './world/WorldManager';

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
  return (await res.json()) as T;
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('render-canvas') as HTMLCanvasElement;
  const loadingScreen = document.getElementById('loading-screen')!;
  const loadingBar = document.getElementById('loading-bar')!;
  const loadingStatus = document.getElementById('loading-status')!;
  const loadingError = document.getElementById('loading-error')!;

  const baseUrl = `${import.meta.env.BASE_URL}world/feni-sadar/`;

  try {
    loadingBar.style.width = '18%';
    loadingStatus.textContent = 'Detecting WebGPU / WebGL 2 renderer...';
    const game = await GameEngine.create(canvas);

    loadingBar.style.width = '36%';
    loadingStatus.textContent = 'Loading verified Feni Sadar manifest and boundaries...';
    const manifest = await fetchJson<WorldManifest>(`${baseUrl}manifest.json`);
    validateOrigin(manifest.coordinateSystem.origin);

    const [terrainIndex, chunkIndex, upazila, unions, buffer, overview] = await Promise.all([
      fetchJson<TerrainIndex>(`${baseUrl}${manifest.terrain.indexUrl}`),
      fetchJson<ChunkIndex>(`${baseUrl}${manifest.chunks.indexUrl}`),
      fetchJson<BoundaryCollection>(`${baseUrl}${manifest.boundaries.upazilaUrl}`),
      fetchJson<BoundaryCollection>(`${baseUrl}${manifest.boundaries.unionsUrl}`),
      fetchJson<BoundaryCollection>(`${baseUrl}${manifest.boundaries.bufferUrl}`),
      fetchJson<WorldOverview>(`${baseUrl}${manifest.overviewUrl}`),
    ]);

    const saveSystem = new SaveSystem(manifest.worldVersion);
    const saved = await saveSystem.load();
    let settings: GameSettings = saved?.settings ?? { ...DEFAULT_SETTINGS };

    game.applyPreset(settings.preset);
    const audio = new AudioSystem();
    audio.setVolume(settings.volume);

    const world = new WorldManager(
      game.scene,
      baseUrl,
      manifest,
      terrainIndex,
      chunkIndex,
      game.shadowGenerator,
      game.presetConfig.vegetationDensity
    );
    const traffic = new TrafficSystem(game.scene, overview, 24);

    const discoveries = new DiscoverySystem();
    if (saved) discoveries.hydrate(saved.discoveredLandmarks);
    world.landmarks.setDiscoveredIds(discoveries.getIdSet());

    const spawnX = saved?.player.x ?? 0;
    const spawnZ = saved?.player.z ?? 0;

    loadingBar.style.width = '60%';
    loadingStatus.textContent = 'Streaming Copernicus DEM terrain and Feni town-centre chunks...';
    await world.preloadAround(spawnX, spawnZ, (done, total) => {
      loadingBar.style.width = `${60 + Math.round((done / total) * 35)}%`;
    });

    const groundAtSpawn = world.sampleGroundHeight(spawnX, spawnZ);
    const spawnY = saved?.player.y !== undefined ? Math.max(saved.player.y, groundAtSpawn.y) : groundAtSpawn.y;
    world.terrain.setDebugVisible(settings.showDebug);

    const camera = new PlayerCamera(game.scene, canvas);
    camera.sensitivity = settings.mouseSensitivity;
    camera.invertY = settings.invertY;
    camera.distance = settings.cameraDistance;
    camera.setFovDegrees(settings.fovDegrees);
    game.scene.activeCamera = camera.camera;

    const player = new PlayerController(
      game.scene,
      game.shadowGenerator,
      spawnX,
      spawnY,
      spawnZ,
      (surface, sprinting) => audio.playFootstep(surface, sprinting)
    );
    if (saved?.player.yaw) player.yaw = saved.player.yaw;

    const hud = new HUD(manifest.coordinateSystem.origin);
    const interactions = new InteractionSystem(world.landmarks, discoveries, (lm) => {
      audio.playDiscoveryChime();
      hud.showToast(`Discovered: ${lm.name}`);
      void saveNow();
    });

    const saveNow = async () => {
      await saveSystem.save({
        player: { x: player.position.x, y: player.position.y, z: player.position.z, yaw: player.yaw },
        lastSafeSpawn: { x: 0, y: world.sampleGroundHeight(0, 0).y, z: 0 },
        discoveredLandmarks: discoveries.getIds(),
        settings,
      });
    };

    const worldMap = new WorldMap(manifest, upazila, unions, buffer, overview, (tx, tz, label) => {
      const jumpDist = Math.hypot(tx - player.position.x, tz - player.position.z);
      const loader =
        jumpDist > 1200 ? world.clearAndReloadAround(tx, tz) : world.preloadAround(tx, tz);
      void loader.then(() => {
        const open = world.findSafeOpenSpot(tx, tz);
        const safe = world.sampleGroundHeight(open.x, open.z);
        player.teleport(open.x, safe.y + 0.15, open.z);
        camera.snapToTarget(player.position);
        hud.showToast(`Relocated: ${label}`);
      });
    });

    let started = false;
    let menuSubtitle = document.getElementById('menu-subtitle')!;
    menuSubtitle.textContent =
      `${manifest.coverage.officialAreaKm2} km² Upazila • ${manifest.coverage.subdivisionsCount} ADM4 subdivisions • ` +
      `Renderer: ${game.backendDescription} • Spawn: ${manifest.spawn.snappedRoadName ?? manifest.spawn.snappedRoadClass}`;

    const applySettings = (next: GameSettings) => {
      settings = next;
      game.applyPreset(settings.preset);
      world.setGraphicsConfig(
        game.shadowGenerator,
        game.presetConfig.maxActiveRadiusChunks,
        game.presetConfig.vegetationDensity
      );
      world.terrain.setDebugVisible(settings.showDebug);
      camera.sensitivity = settings.mouseSensitivity;
      camera.invertY = settings.invertY;
      camera.distance = settings.cameraDistance;
      camera.setFovDegrees(settings.fovDegrees);
      audio.setVolume(settings.volume);
      void saveNow();
    };

    const settingsMenu = new SettingsMenu(settings, applySettings);
    const pauseMenu = new PauseMenu({
      onResume: () => {
        pauseMenu.setVisible(false);
        audio.unlock();
      },
      onSettings: () => settingsMenu.setVisible(true),
      onSave: () => {
        void saveNow();
        hud.showToast('Progress saved locally (IndexedDB).');
      },
      onRespawn: () => {
        const g = world.sampleGroundHeight(0, 0);
        player.teleport(0, g.y + 0.1, 0, 0);
        pauseMenu.setVisible(false);
        hud.showToast('Returned to verified Feni town-centre spawn.');
      },
      onResetSave: () => {
        void saveSystem.reset();
        discoveries.clear();
        world.landmarks.setDiscoveredIds(new Set());
        const g = world.sampleGroundHeight(0, 0);
        player.teleport(0, g.y + 0.1, 0, 0);
        pauseMenu.setVisible(false);
        hud.showToast('Local save cleared.');
      },
    });

    const mainMenu = new MainMenu(
      () => {
        started = true;
        audio.unlock();
        mainMenu.setVisible(false);
        hud.setVisible(true);
        hud.showToast(
          saved
            ? 'Resumed saved session.'
            : `Spawned at ${manifest.spawn.snappedRoadName ?? manifest.spawn.snappedRoadClass} (${manifest.spawn.elevationMetersEgm2008.toFixed(1)} m)`
        );
      },
      () => settingsMenu.setVisible(true)
    );

    window.addEventListener('keydown', (e) => {
      if (!started) return;
      if (e.code === 'Escape') {
        if (settingsMenu.isOpen) {
          settingsMenu.setVisible(false);
        } else if (worldMap.isOpen) {
          worldMap.setOpen(false);
        } else {
          camera.releaseLock();
          pauseMenu.setVisible(!pauseMenu.isOpen);
        }
      } else if (e.code === 'KeyM' && !pauseMenu.isOpen && !settingsMenu.isOpen) {
        camera.releaseLock();
        worldMap.toggle();
      } else if (e.code === 'KeyE' && !pauseMenu.isOpen && !settingsMenu.isOpen && !worldMap.isOpen) {
        interactions.tryInteract(player.position.x, player.position.z);
      } else if (e.code === 'KeyT' && !pauseMenu.isOpen && !settingsMenu.isOpen) {
        const label = game.cycleTimeOfDay();
        hud.showToast(`Time of day: ${label}`);
      }
    });

    loadingBar.style.width = '100%';
    loadingStatus.textContent = 'Ready.';
    setTimeout(() => {
      loadingScreen.classList.add('hidden');
      mainMenu.setVisible(true);
    }, 180);

    // Expose read-only runtime diagnostics handle for automated verification & profiling
    (window as unknown as Record<string, unknown>).__FENI_WORLD__ = {
      manifest,
      backend: game.backend,
      getState: () => ({
        x: player.position.x,
        y: player.position.y,
        z: player.position.z,
        chunksLoaded: world.loadedChunkCount,
        terrainChunks: world.terrain.loadedCount,
        fps: game.getFps(),
        discovered: discoveries.count,
      }),
    };

    let autosaveTimer = 0;
    let lastNow = performance.now();

    game.engine.runRenderLoop(() => {
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - lastNow) / 1000));
      lastNow = now;

      const isPaused = !started || pauseMenu.isOpen || settingsMenu.isOpen || worldMap.isOpen;
      player.update(dt, camera, world, isPaused);
      camera.update(dt, player.position, world);
      game.updateFocus(player.position);
      world.update(player.position.x, player.position.z, player.moveDirection.x, player.moveDirection.z, dt);
      if (!isPaused) {
        traffic.update(dt, player.position.x, player.position.z, world);
      }

      if (started && !isPaused) {
        autosaveTimer += dt;
        if (autosaveTimer >= 15) {
          autosaveTimer = 0;
          void saveNow();
        }
      }

      if (started) {
        const prompt = isPaused ? null : interactions.getPrompt(player.position.x, player.position.z);
        hud.update({
          x: player.position.x,
          y: player.position.y,
          z: player.position.z,
          yaw: player.yaw,
          fps: game.getFps(),
          drawCalls: game.getDrawCallEstimate(),
          chunksLoaded: world.loadedChunkCount,
          terrainChunks: world.terrain.loadedCount,
          pendingChunks: world.pendingLoadCount,
          backend: game.backend,
          discoveredCount: discoveries.count,
          surface: player.currentSurface,
          prompt,
          nearestPlace: worldMap.getNearestPlaceLabel(player.position.x, player.position.z),
          showDebug: settings.showDebug,
        });
        worldMap.drawMinimap(player.position.x, player.position.z, player.yaw);
        if (worldMap.isOpen) {
          worldMap.drawFullMap(
            player.position.x,
            player.position.z,
            player.yaw,
            discoveries.getIdSet(),
            world.getActiveChunkKeys()
          );
        }
      }

      game.scene.render();
    });
  } catch (err) {
    console.error('[FeniSadar] Fatal bootstrap error:', err);
    loadingStatus.textContent = 'Initialization failed';
    loadingError.classList.remove('hidden');
    loadingError.textContent = (err as Error).message;
  }
}

void bootstrap();
