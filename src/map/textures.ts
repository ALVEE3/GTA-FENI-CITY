import * as THREE from 'three';

export interface UrbanMaterials {
  highwayRoad: THREE.MeshStandardMaterial;
  primaryRoad: THREE.MeshStandardMaterial;
  localRoad: THREE.MeshStandardMaterial;
  flyoverDeck: THREE.MeshStandardMaterial;
  sidewalk: THREE.MeshStandardMaterial;
  pondBank: THREE.MeshStandardMaterial;
  railway: THREE.MeshStandardMaterial;
  commercialWall: THREE.MeshStandardMaterial;
  residentialWall: THREE.MeshStandardMaterial;
  mosqueWall: THREE.MeshStandardMaterial;
  heritageBrick: THREE.MeshStandardMaterial;
  rooftop: THREE.MeshStandardMaterial;
  concreteDetail: THREE.MeshStandardMaterial;
  darkMetal: THREE.MeshStandardMaterial;
  lampBulb: THREE.MeshStandardMaterial;
  waterTankBlue: THREE.MeshStandardMaterial;
  parkGrass: THREE.MeshStandardMaterial;
  stadiumTurf: THREE.MeshStandardMaterial;
  groundTerrain: THREE.MeshStandardMaterial;
  water: THREE.MeshStandardMaterial;
  waterNormalMap: THREE.CanvasTexture;
  treeFoliage: THREE.MeshStandardMaterial;
  treeTrunk: THREE.MeshStandardMaterial;
  setNightMode: (isNight: boolean) => void;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  repeatX = 1,
  repeatY = 1,
  isColor = true
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

function addNoise(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  amount: number,
  step = 2
): void {
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const v = Math.floor((Math.random() - 0.5) * amount);
      if (v > 0) ctx.fillStyle = `rgba(255,255,255,${v / 255})`;
      else ctx.fillStyle = `rgba(0,0,0,${-v / 255})`;
      ctx.fillRect(x, y, step, step);
    }
  }
}

function createRoadMaterial(kind: 'highway' | 'primary' | 'local' | 'flyover'): THREE.MeshStandardMaterial {
  const [c, ctx] = makeCanvas(512, 512);
  const [bCanvas, bCtx] = makeCanvas(256, 256);

  // Base weathered bitumen asphalt or concrete flyover deck
  const baseColor = kind === 'flyover' ? '#494e56' : kind === 'local' ? '#3d4149' : '#2d3036';
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, 512, 512);

  // Concrete sidewalks / curbs on left and right edges (u near 0 and 1)
  const curbW = kind === 'local' ? 30 : 42;
  ctx.fillStyle = kind === 'flyover' ? '#8c929c' : '#7b7f86';
  ctx.fillRect(0, 0, curbW, 512);
  ctx.fillRect(512 - curbW, 0, curbW, 512);

  // Curb inner shadow & yellow/white curb markings
  ctx.fillStyle = '#22252a';
  ctx.fillRect(curbW, 0, 5, 512);
  ctx.fillRect(512 - curbW - 5, 0, 5, 512);

  if (kind === 'highway' || kind === 'primary') {
    for (let y = 0; y < 512; y += 64) {
      ctx.fillStyle = (y / 64) % 2 === 0 ? '#d8a63c' : '#d5d8dc';
      ctx.fillRect(curbW - 8, y, 8, 64);
      ctx.fillRect(512 - curbW, y, 8, 64);
    }
  }

  // Subtle tire wear tracks
  ctx.fillStyle = 'rgba(15, 17, 20, 0.24)';
  ctx.fillRect(120, 0, 58, 512);
  ctx.fillRect(334, 0, 58, 512);

  // Asphalt aggregate grain
  addNoise(ctx, 512, 512, 34, 2);

  // Center lane markings
  if (kind === 'highway' || kind === 'flyover') {
    // Double yellow median lines + dashed white lane dividers
    ctx.fillStyle = '#eab543';
    ctx.fillRect(247, 0, 6, 512);
    ctx.fillRect(259, 0, 6, 512);
    ctx.fillStyle = 'rgba(240, 242, 245, 0.8)';
    for (let y = 20; y < 512; y += 96) {
      ctx.fillRect(145, y, 6, 48);
      ctx.fillRect(361, y, 6, 48);
    }
  } else if (kind === 'primary') {
    ctx.fillStyle = 'rgba(245, 245, 245, 0.85)';
    for (let y = 16; y < 512; y += 96) {
      ctx.fillRect(252, y, 8, 52);
    }
  }

  // Bump map for asphalt micro-roughness
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, 256, 256);
  addNoise(bCtx, 256, 256, 90, 2);

  return new THREE.MeshStandardMaterial({
    map: finalizeTexture(c, 1, 1, true),
    bumpMap: finalizeTexture(bCanvas, 1, 1, false),
    bumpScale: 0.08,
    roughness: 0.88,
    metalness: 0.05,
  });
}

function createRailwayMaterial(): THREE.MeshStandardMaterial {
  const [c, ctx] = makeCanvas(256, 256);
  // Crushed stone ballast
  ctx.fillStyle = '#5c534c';
  ctx.fillRect(0, 0, 256, 256);
  addNoise(ctx, 256, 256, 55, 2);

  // Wooden/concrete sleepers
  ctx.fillStyle = '#3d322c';
  for (let y = 8; y < 256; y += 24) {
    ctx.fillRect(36, y, 184, 10);
  }

  // Twin steel rails
  ctx.fillStyle = '#aeb6bf';
  ctx.fillRect(68, 0, 12, 256);
  ctx.fillRect(176, 0, 12, 256);
  ctx.fillStyle = '#e5e8ec';
  ctx.fillRect(72, 0, 4, 256);
  ctx.fillRect(180, 0, 4, 256);

  return new THREE.MeshStandardMaterial({
    map: finalizeTexture(c, 1, 1, true),
    roughness: 0.78,
    metalness: 0.3,
  });
}

function createBuildingFacade(
  style: 'commercial' | 'residential' | 'mosque'
): THREE.MeshStandardMaterial {
  const [c, ctx] = makeCanvas(512, 512);
  const [eCanvas, eCtx] = makeCanvas(512, 512);
  const [bCanvas, bCtx] = makeCanvas(512, 512);

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, 512, 512);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, 512, 512);

  if (style === 'commercial') {
    // Realistic Feni Trunk Road / SSK Road multi-story commercial building
    ctx.fillStyle = '#cfc5b4';
    ctx.fillRect(0, 0, 512, 512);
    addNoise(ctx, 512, 512, 24, 2);

    // 4 floors vertically (128px each), 4 bays horizontally (128px each)
    const signColors = ['#1e6091', '#b53838', '#1b7a56', '#c87d1a'];
    for (let floor = 0; floor < 4; floor++) {
      const fy = floor * 128;
      // Floor concrete slab cornice
      ctx.fillStyle = '#8f877b';
      ctx.fillRect(0, fy, 512, 12);
      bCtx.fillStyle = '#c8c8c8';
      bCtx.fillRect(0, fy, 512, 12);

      // Colorful Bangladeshi shopfront signboard strip on lower floors
      if (floor === 2 || floor === 3) {
        for (let col = 0; col < 4; col++) {
          ctx.fillStyle = signColors[(col + floor) % signColors.length];
          ctx.fillRect(col * 128 + 6, fy + 16, 116, 22);
          // Stylized Bengali/English text bars on signboard
          ctx.fillStyle = '#fff3d6';
          ctx.fillRect(col * 128 + 16, fy + 24, 72, 6);
        }
      }

      for (let col = 0; col < 4; col++) {
        const wx = col * 128 + 18;
        const wy = floor >= 2 ? fy + 44 : fy + 28;
        const ww = 92;
        const wh = floor >= 2 ? 74 : 78;

        if (floor === 3) {
          // Ground floor metal shutter shop or lit storefront
          const isOpen = (col + floor) % 2 === 0;
          ctx.fillStyle = isOpen ? '#2d3a45' : '#4a6073';
          ctx.fillRect(wx, wy, ww, wh);
          if (!isOpen) {
            // Corrugated shutter lines
            ctx.fillStyle = 'rgba(0,0,0,0.28)';
            for (let sy = wy + 6; sy < wy + wh; sy += 8) {
              ctx.fillRect(wx, sy, ww, 2);
            }
          } else {
            eCtx.fillStyle = '#ffd996';
            eCtx.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);
          }
        } else {
          // Commercial tinted glass window with aluminum mullions
          ctx.fillStyle = '#1f2e3d';
          ctx.fillRect(wx, wy, ww, wh);
          ctx.fillStyle = '#334d66';
          ctx.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);
          ctx.fillStyle = '#9aa5b1';
          ctx.fillRect(wx + ww / 2 - 2, wy, 4, wh);
          ctx.fillRect(wx, wy + wh / 2 - 2, ww, 4);

          bCtx.fillStyle = '#353535';
          bCtx.fillRect(wx, wy, ww, wh);

          if ((col * 3 + floor * 5) % 3 !== 0) {
            eCtx.fillStyle = '#ffe2a8';
            eCtx.fillRect(wx + 5, wy + 5, ww - 10, wh - 10);
          }
        }
      }
    }
  } else if (style === 'residential') {
    // Realistic Bangladeshi concrete/plaster apartment facade with monsoon patina & balconies
    ctx.fillStyle = '#d6c3ad';
    ctx.fillRect(0, 0, 512, 512);
    // Subtle vertical rain weathering streaks
    for (let x = 0; x < 512; x += 24) {
      ctx.fillStyle = 'rgba(70, 62, 55, 0.07)';
      ctx.fillRect(x, 0, 8, 512);
    }
    addNoise(ctx, 512, 512, 26, 2);

    for (let floor = 0; floor < 4; floor++) {
      const fy = floor * 128;
      // Floor band
      ctx.fillStyle = '#a89581';
      ctx.fillRect(0, fy, 512, 10);
      bCtx.fillStyle = '#bcbcbc';
      bCtx.fillRect(0, fy, 512, 10);

      for (let col = 0; col < 4; col++) {
        const wx = col * 128 + 22;
        const wy = fy + 26;
        const ww = 84;
        const wh = 76;

        // Window recess + iron grill bars
        ctx.fillStyle = '#252c36';
        ctx.fillRect(wx, wy, ww, wh);
        ctx.fillStyle = '#394657';
        ctx.fillRect(wx + 5, wy + 5, ww - 10, wh - 10);

        // Window sill & balcony railing
        ctx.fillStyle = '#b9aa97';
        ctx.fillRect(wx - 6, wy + wh, ww + 12, 9);
        ctx.fillStyle = '#2c3035';
        for (let gx = wx + 8; gx < wx + ww; gx += 14) {
          ctx.fillRect(gx, wy + 4, 2, wh - 8);
        }

        bCtx.fillStyle = '#3c3c3c';
        bCtx.fillRect(wx, wy, ww, wh);

        if ((col * 7 + floor * 3) % 2 === 0) {
          eCtx.fillStyle = '#ffcf87';
          eCtx.fillRect(wx + 6, wy + 6, ww - 12, wh - 12);
        }
      }
    }
  } else {
    // Mosque / civic facade: clean whitewashed plaster with arched emerald windows
    ctx.fillStyle = '#ecefe9';
    ctx.fillRect(0, 0, 512, 512);
    addNoise(ctx, 512, 512, 16, 2);

    for (let floor = 0; floor < 2; floor++) {
      const fy = floor * 256;
      ctx.fillStyle = '#1f8a5b';
      ctx.fillRect(0, fy, 512, 14);
      for (let col = 0; col < 4; col++) {
        const cx = col * 128 + 64;
        const wy = fy + 56;
        ctx.fillStyle = '#155c3e';
        ctx.beginPath();
        ctx.arc(cx, wy + 34, 34, Math.PI, 0);
        ctx.lineTo(cx + 34, wy + 130);
        ctx.lineTo(cx - 34, wy + 130);
        ctx.closePath();
        ctx.fill();

        eCtx.fillStyle = '#d8ffe4';
        eCtx.beginPath();
        eCtx.arc(cx, wy + 36, 28, Math.PI, 0);
        eCtx.lineTo(cx + 28, wy + 124);
        eCtx.lineTo(cx - 28, wy + 124);
        eCtx.closePath();
        eCtx.fill();
      }
    }
  }

  return new THREE.MeshStandardMaterial({
    map: finalizeTexture(c, 1, 1, true),
    bumpMap: finalizeTexture(bCanvas, 1, 1, false),
    bumpScale: 0.14,
    emissiveMap: finalizeTexture(eCanvas, 1, 1, true),
    emissive: new THREE.Color(0xfff0cc),
    emissiveIntensity: 0.08,
    roughness: 0.84,
    metalness: 0.08,
  });
}

function createRooftopMaterial(): THREE.MeshStandardMaterial {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#7f848a';
  ctx.fillRect(0, 0, 256, 256);
  // Concrete slab grid & weathering
  ctx.strokeStyle = 'rgba(40,44,48,0.35)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 256; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }
  addNoise(ctx, 256, 256, 36, 2);

  return new THREE.MeshStandardMaterial({
    map: finalizeTexture(c, 1, 1, true),
    roughness: 0.92,
    metalness: 0.04,
  });
}

function createGroundMaterial(): THREE.MeshStandardMaterial {
  const [c, ctx] = makeCanvas(512, 512);
  // Realistic Bengal countryside + urban soil/grass patchwork
  ctx.fillStyle = '#4e6b43';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle paddy-field / plot variation
  const tones = ['#49663e', '#567448', '#425e39', '#5e784b', '#4f6845'];
  for (let y = 0; y < 512; y += 64) {
    for (let x = 0; x < 512; x += 64) {
      ctx.fillStyle = tones[((x + y * 3) / 64) % tones.length];
      ctx.fillRect(x + 2, y + 2, 60, 60);
    }
  }
  addNoise(ctx, 512, 512, 34, 2);

  return new THREE.MeshStandardMaterial({
    map: finalizeTexture(c, 180, 180, true),
    roughness: 0.95,
    metalness: 0.0,
  });
}

function createWaterMaterial(): { mat: THREE.MeshStandardMaterial; normalMap: THREE.CanvasTexture } {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#8080ff';
  ctx.fillRect(0, 0, 256, 256);

  // Gentle water ripples for normal/bump
  for (let y = 0; y < 256; y += 4) {
    for (let x = 0; x < 256; x += 4) {
      const wave =
        Math.sin(x * 0.12 + y * 0.05) * 24 +
        Math.cos(y * 0.16 - x * 0.06) * 20;
      const r = Math.max(0, Math.min(255, Math.floor(128 + wave)));
      const g = Math.max(0, Math.min(255, Math.floor(128 - wave * 0.7)));
      ctx.fillStyle = `rgb(${r},${g},240)`;
      ctx.fillRect(x, y, 4, 4);
    }
  }

  const normalMap = finalizeTexture(c, 1, 1, false);
  const mat = new THREE.MeshStandardMaterial({
    color: 0x1a6985,
    normalMap,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughness: 0.14,
    metalness: 0.25,
  });

  return { mat, normalMap };
}

function createSidewalkMaterial(): THREE.MeshStandardMaterial {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#9aa0a6';
  ctx.fillRect(0, 0, 256, 256);
  // Concrete paving slabs
  ctx.strokeStyle = 'rgba(40,44,48,0.4)';
  ctx.lineWidth = 2;
  for (let i = 0; i < 256; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 256);
    ctx.moveTo(0, i);
    ctx.lineTo(256, i);
    ctx.stroke();
  }
  addNoise(ctx, 256, 256, 30, 2);
  return new THREE.MeshStandardMaterial({
    map: finalizeTexture(c, 1, 1, true),
    roughness: 0.9,
    metalness: 0.02,
  });
}

function createHeritageBrickMaterial(): THREE.MeshStandardMaterial {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#8f3d32';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#cbbba8';
  for (let y = 0; y < 256; y += 16) {
    ctx.fillRect(0, y, 256, 2);
    const offset = (y / 16) % 2 === 0 ? 0 : 16;
    for (let x = offset; x < 256; x += 32) {
      ctx.fillRect(x, y, 2, 16);
    }
  }
  addNoise(ctx, 256, 256, 28, 2);
  return new THREE.MeshStandardMaterial({
    map: finalizeTexture(c, 2, 2, true),
    roughness: 0.88,
    metalness: 0.04,
  });
}

function createStadiumTurfMaterial(): THREE.MeshStandardMaterial {
  const [c, ctx] = makeCanvas(512, 512);
  // Striped mowed football/cricket field
  for (let y = 0; y < 512; y += 32) {
    ctx.fillStyle = (y / 32) % 2 === 0 ? '#2f8a47' : '#389b52';
    ctx.fillRect(0, y, 512, 32);
  }
  // White pitch markings
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 4;
  ctx.strokeRect(26, 26, 460, 460);
  ctx.beginPath();
  ctx.moveTo(26, 256);
  ctx.lineTo(486, 256);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(256, 256, 56, 0, Math.PI * 2);
  ctx.stroke();
  // Penalty boxes
  ctx.strokeRect(146, 26, 220, 74);
  ctx.strokeRect(146, 412, 220, 74);
  return new THREE.MeshStandardMaterial({
    map: finalizeTexture(c, 1, 1, true),
    roughness: 0.9,
  });
}

let cachedMaterials: UrbanMaterials | null = null;

export function getUrbanMaterials(): UrbanMaterials {
  if (cachedMaterials) return cachedMaterials;

  const commercialWall = createBuildingFacade('commercial');
  const residentialWall = createBuildingFacade('residential');
  const mosqueWall = createBuildingFacade('mosque');
  const { mat: water, normalMap: waterNormalMap } = createWaterMaterial();
  const lampBulb = new THREE.MeshStandardMaterial({
    color: 0xffeaa7,
    emissive: new THREE.Color(0xffbe55),
    emissiveIntensity: 0.2,
    roughness: 0.3,
  });

  const [parkCanvas, parkCtx] = makeCanvas(256, 256);
  parkCtx.fillStyle = '#3f7d47';
  parkCtx.fillRect(0, 0, 256, 256);
  addNoise(parkCtx, 256, 256, 36, 2);

  cachedMaterials = {
    highwayRoad: createRoadMaterial('highway'),
    primaryRoad: createRoadMaterial('primary'),
    localRoad: createRoadMaterial('local'),
    flyoverDeck: createRoadMaterial('flyover'),
    sidewalk: createSidewalkMaterial(),
    pondBank: new THREE.MeshStandardMaterial({
      color: 0x7c7b72,
      roughness: 0.92,
      metalness: 0.02,
    }),
    railway: createRailwayMaterial(),
    commercialWall,
    residentialWall,
    mosqueWall,
    heritageBrick: createHeritageBrickMaterial(),
    rooftop: createRooftopMaterial(),
    concreteDetail: new THREE.MeshStandardMaterial({
      color: 0x8d939c,
      roughness: 0.88,
      metalness: 0.08,
    }),
    darkMetal: new THREE.MeshStandardMaterial({
      color: 0x353b44,
      roughness: 0.55,
      metalness: 0.72,
    }),
    lampBulb,
    waterTankBlue: new THREE.MeshStandardMaterial({
      color: 0x1e6091,
      roughness: 0.45,
      metalness: 0.12,
    }),
    parkGrass: new THREE.MeshStandardMaterial({
      map: finalizeTexture(parkCanvas, 1, 1, true),
      roughness: 0.92,
    }),
    stadiumTurf: createStadiumTurfMaterial(),
    groundTerrain: createGroundMaterial(),
    water,
    waterNormalMap,
    treeFoliage: new THREE.MeshStandardMaterial({
      color: 0x2e6f3e,
      roughness: 0.88,
      flatShading: true,
    }),
    treeTrunk: new THREE.MeshStandardMaterial({
      color: 0x5c4033,
      roughness: 0.95,
    }),
    setNightMode(isNight: boolean) {
      const intensity = isNight ? 1.15 : 0.06;
      commercialWall.emissiveIntensity = intensity;
      residentialWall.emissiveIntensity = isNight ? 0.95 : 0.04;
      mosqueWall.emissiveIntensity = isNight ? 1.0 : 0.06;
      lampBulb.emissiveIntensity = isNight ? 3.2 : 0.15;
    },
  };

  return cachedMaterials;
}
