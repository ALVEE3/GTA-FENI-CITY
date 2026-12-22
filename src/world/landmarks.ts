import * as THREE from 'three';
import { getUrbanMaterials } from '../map/textures';
import type { Landmark } from '../map/types';

export interface LandmarkSystem {
  group: THREE.Group;
  getFlyoverElevation: (x: number, z: number) => number;
}

/**
 * Builds hand-crafted architectural 3D hero landmarks for Feni City based on real
 * engineering specs and visual references from Google Maps & Feni photography.
 */
export function buildFeniHeroLandmarks(landmarks: Landmark[]): LandmarkSystem {
  const mats = getUrbanMaterials();
  const group = new THREE.Group();

  const byId = new Map(landmarks.map((l) => [l.id, l]));

  // 1. MOHIPAL 6-LANE FLYOVER (660m total: 370m deck + two 145m ramps, 24.6m wide, 11 spans)
  const mohipal = byId.get('mohipal-flyover');
  // Dhaka-Chattogram N1 Highway runs ~NW to SE through Mohipal (~34 deg from North)
  const flyoverAngle = -0.58; // radians around Y
  const deckLen = 370;
  const rampLen = 145;
  const flyoverWidth = 24.6;
  const deckHeight = 6.2;

  if (mohipal) {
    const flyover = new THREE.Group();
    flyover.position.set(mohipal.x, 0, mohipal.z);
    flyover.rotation.y = flyoverAngle;

    const barrierMat = new THREE.MeshStandardMaterial({ color: 0xeaf0f6, roughness: 0.75 });
    const blueStripeMat = new THREE.MeshStandardMaterial({ color: 0x1b6ca8, roughness: 0.65 });

    // Main 370m elevated 6-lane deck
    const deckGeo = new THREE.BoxGeometry(flyoverWidth, 1.1, deckLen);
    const deck = new THREE.Mesh(deckGeo, mats.flyoverDeck);
    deck.position.set(0, deckHeight - 0.55, 0);
    deck.castShadow = true;
    deck.receiveShadow = true;
    flyover.add(deck);

    // Side concrete parapet barriers + iconic blue highway accent band
    for (const sx of [-flyoverWidth * 0.5 + 0.35, flyoverWidth * 0.5 - 0.35]) {
      const barrier = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.05, deckLen), barrierMat);
      barrier.position.set(sx, deckHeight + 0.52, 0);
      barrier.castShadow = true;
      flyover.add(barrier);

      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.28, deckLen), blueStripeMat);
      stripe.position.set(sx, deckHeight - 0.35, 0);
      flyover.add(stripe);
    }

    // Two 145m drivable approach ramps (North-West and South-East ends)
    const rampPitch = Math.atan2(deckHeight, rampLen);
    const rampHyp = Math.hypot(rampLen, deckHeight);
    for (const dir of [-1, 1]) {
      const rampGeo = new THREE.BoxGeometry(flyoverWidth, 0.9, rampHyp);
      const ramp = new THREE.Mesh(rampGeo, mats.flyoverDeck);
      ramp.position.set(0, deckHeight * 0.5 - 0.45, dir * (deckLen * 0.5 + rampLen * 0.5));
      ramp.rotation.x = dir * rampPitch;
      ramp.receiveShadow = true;
      ramp.castShadow = true;
      flyover.add(ramp);

      // Solid retaining abutment under outer half of ramp
      const abut = new THREE.Mesh(
        new THREE.BoxGeometry(flyoverWidth - 1.2, deckHeight * 0.48, rampLen * 0.6),
        mats.concreteDetail
      );
      abut.position.set(0, deckHeight * 0.24, dir * (deckLen * 0.5 + rampLen * 0.32));
      flyover.add(abut);
    }

    // 11 spans -> 12 reinforced concrete box-girder piers with hammerhead caps
    const pierSpacing = deckLen / 11;
    for (let i = 0; i <= 11; i++) {
      const pz = -deckLen * 0.5 + i * pierSpacing;
      // Twin pier columns + hammerhead cap
      for (const px of [-6.2, 6.2]) {
        const col = new THREE.Mesh(
          new THREE.CylinderGeometry(1.15, 1.35, deckHeight - 1.1, 10),
          mats.concreteDetail
        );
        col.position.set(px, (deckHeight - 1.1) * 0.5, pz);
        col.castShadow = true;
        flyover.add(col);
      }
      const cap = new THREE.Mesh(new THREE.BoxGeometry(flyoverWidth - 1.6, 1.1, 2.2), mats.concreteDetail);
      cap.position.set(0, deckHeight - 1.3, pz);
      flyover.add(cap);
    }

    // Central double-arm street lights along the entire 6-lane flyover deck
    for (let pz = -deckLen * 0.46; pz <= deckLen * 0.46; pz += 32) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 8.2, 6), mats.darkMetal);
      pole.position.set(0, deckHeight + 4.1, pz);
      flyover.add(pole);

      const crossbar = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.14, 0.14), mats.darkMetal);
      crossbar.position.set(0, deckHeight + 8.1, pz);
      flyover.add(crossbar);

      for (const lx of [-1.45, 1.45]) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.2, 0.35), mats.lampBulb);
        lamp.position.set(lx, deckHeight + 8.0, pz);
        flyover.add(lamp);
      }
    }

    group.add(flyover);
  }

  // 2. DOEL CHATTAR / ZERO POINT ROUNDABOUT (compact island beside Trunk Road intersection)
  const trunk = byId.get('trunk-road');
  if (trunk) {
    const chattar = new THREE.Group();
    chattar.position.set(trunk.x + 12, 0, trunk.z + 8);

    const island = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 4.6, 0.55, 20), mats.sidewalk);
    island.position.y = 0.28;
    chattar.add(island);

    const garden = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 0.65, 16), mats.parkGrass);
    garden.position.y = 0.32;
    chattar.add(garden);

    // Sculpted white central monument column with glowing crown
    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(1.0, 1.6, 2.0, 8), mats.mosqueWall);
    pedestal.position.y = 1.4;
    chattar.add(pedestal);

    const spire = new THREE.Mesh(new THREE.ConeGeometry(0.85, 5.4, 6), mats.mosqueWall);
    spire.position.y = 5.1;
    chattar.add(spire);

    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.6, 10, 8), mats.lampBulb);
    orb.position.y = 8.1;
    chattar.add(orb);

    group.add(chattar);
  }

  // 3. RAJA JHIR DIGHI & BIJOY SINGH DIGHI — Stepped Concrete Ghats & Lakeside Promenades
  for (const dighiId of ['raja-jhir-dighi', 'bijoy-singh-dighi']) {
    const d = byId.get(dighiId);
    if (!d) continue;
    const ghat = new THREE.Group();
    ghat.position.set(d.x, 0, d.z);

    // Concrete stepped ghat descending into water
    for (let step = 0; step < 5; step++) {
      const stair = new THREE.Mesh(
        new THREE.BoxGeometry(14, 0.32, 1.4),
        mats.sidewalk
      );
      stair.position.set(0, 1.2 - step * 0.26, step * 1.1);
      ghat.add(stair);
    }

    // Lakeside pavilion shelter & public benches
    const roof = new THREE.Mesh(new THREE.ConeGeometry(4.2, 1.8, 6), mats.heritageBrick);
    roof.position.set(10, 4.4, -3);
    ghat.add(roof);
    for (let p = 0; p < 4; p++) {
      const a = (p / 4) * Math.PI * 2 + Math.PI / 4;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 3.6, 6), mats.mosqueWall);
      post.position.set(10 + Math.cos(a) * 2.6, 1.8, -3 + Math.sin(a) * 2.6);
      ghat.add(post);
    }

    group.add(ghat);
  }

  // 4. FENI RAILWAY STATION (Assam-Bengal heritage brick station + tin canopies + steel footbridge)
  const station = byId.get('feni-railway');
  if (station) {
    const st = new THREE.Group();
    st.position.set(station.x, 0, station.z);

    // Main heritage red-brick station building
    const mainHall = new THREE.Mesh(new THREE.BoxGeometry(42, 7.5, 11), mats.heritageBrick);
    mainHall.position.set(0, 3.75, -14);
    mainHall.castShadow = true;
    st.add(mainHall);

    // Cream colonial fascia band
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(43, 1.2, 11.4), mats.mosqueWall);
    fascia.position.set(0, 7.8, -14);
    st.add(fascia);

    // Twin raised concrete passenger platforms with green corrugated canopies
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x2a7b54, roughness: 0.6, metalness: 0.35 });
    for (const pz of [-5.5, 6.5]) {
      const plat = new THREE.Mesh(new THREE.BoxGeometry(96, 1.1, 6.2), mats.sidewalk);
      plat.position.set(0, 0.55, pz);
      plat.receiveShadow = true;
      st.add(plat);

      const canopy = new THREE.Mesh(new THREE.BoxGeometry(72, 0.25, 5.4), canopyMat);
      canopy.position.set(0, 5.1, pz);
      canopy.castShadow = true;
      st.add(canopy);

      for (let ix = -32; ix <= 32; ix += 16) {
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 4.1, 6), mats.darkMetal);
        pillar.position.set(ix, 3.05, pz);
        st.add(pillar);
      }
    }

    // Steel overhead pedestrian foot-overbridge spanning the tracks
    const bridgeDeck = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.4, 22), mats.darkMetal);
    bridgeDeck.position.set(16, 7.2, 0.5);
    st.add(bridgeDeck);
    for (const bz of [-8.5, 9.5]) {
      const tower = new THREE.Mesh(new THREE.BoxGeometry(3.2, 7.2, 2.2), mats.concreteDetail);
      tower.position.set(16, 3.6, bz);
      st.add(tower);
    }

    group.add(st);
  }

  // 5. FENI GOVERNMENT COLLEGE & BODDHOBHUMI WAR MEMORIAL (40-foot concrete goalpost monument)
  const college = byId.get('feni-college');
  if (college) {
    const col = new THREE.Group();
    col.position.set(college.x, 0, college.z);

    // Heritage 1922 red-brick & white-pillared academic building
    const hall = new THREE.Mesh(new THREE.BoxGeometry(46, 9.5, 14), mats.heritageBrick);
    hall.position.set(0, 4.75, -18);
    hall.castShadow = true;
    col.add(hall);

    for (let px = -18; px <= 18; px += 6) {
      const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.4, 9.2, 8), mats.mosqueWall);
      pillar.position.set(px, 4.6, -10.6);
      col.add(pillar);
    }

    // Award-winning Boddhobhumi Sritisthombho War Memorial (40ft = 12.2m goalpost + black backdrop + crimson core)
    const plaza = new THREE.Mesh(new THREE.CylinderGeometry(16, 17, 0.6, 24), mats.sidewalk);
    plaza.position.set(0, 0.3, 8);
    col.add(plaza);

    const blackMat = new THREE.MeshStandardMaterial({ color: 0x181a1f, roughness: 0.7 });
    const redMat = new THREE.MeshStandardMaterial({
      color: 0xc0292b,
      emissive: new THREE.Color(0x5a0d0f),
      emissiveIntensity: 0.4,
      roughness: 0.5,
    });

    // Two 12.2m tall concrete goalpost monoliths + lintel
    for (const gx of [-5.5, 5.5]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(1.6, 12.2, 2.2), mats.concreteDetail);
      post.position.set(gx, 6.4, 8);
      post.castShadow = true;
      col.add(post);
    }
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(12.6, 1.8, 2.2), mats.concreteDetail);
    lintel.position.set(0, 12.2, 8);
    col.add(lintel);

    const backdrop = new THREE.Mesh(new THREE.BoxGeometry(9.2, 9.6, 0.6), blackMat);
    backdrop.position.set(0, 5.4, 6.2);
    col.add(backdrop);

    const crimsonDisc = new THREE.Mesh(new THREE.CylinderGeometry(2.3, 2.3, 0.7, 20), redMat);
    crimsonDisc.rotation.x = Math.PI / 2;
    crimsonDisc.position.set(0, 6.2, 6.55);
    col.add(crimsonDisc);

    group.add(col);
  }

  // 6. BHASHA SHAHEED SALAM STADIUM (Lined turf pitch + tiered concrete galleries + 4 floodlight towers)
  const stadium = byId.get('feni-stadium');
  if (stadium) {
    const st = new THREE.Group();
    st.position.set(stadium.x, 0, stadium.z);

    // Natural striped turf pitch
    const pitch = new THREE.Mesh(new THREE.PlaneGeometry(66, 98), mats.stadiumTurf);
    pitch.rotation.x = -Math.PI / 2;
    pitch.position.y = 0.08;
    pitch.receiveShadow = true;
    st.add(pitch);

    // Tiered concrete spectator galleries around perimeter
    for (let tier = 0; tier < 4; tier++) {
      const h = 1.4 + tier * 1.3;
      const offset = tier * 2.2;
      // Left & right long stands
      for (const sx of [-1, 1]) {
        const stand = new THREE.Mesh(new THREE.BoxGeometry(2.2, h, 102 + offset * 2), mats.concreteDetail);
        stand.position.set(sx * (38 + offset), h * 0.5, 0);
        stand.castShadow = true;
        st.add(stand);
      }
      // North & south end stands
      for (const sz of [-1, 1]) {
        const stand = new THREE.Mesh(new THREE.BoxGeometry(74 + offset * 2, h, 2.2), mats.concreteDetail);
        stand.position.set(0, h * 0.5, sz * (54 + offset));
        stand.castShadow = true;
        st.add(stand);
      }
    }

    // 4 Stadium Floodlight Towers
    for (const fx of [-44, 44]) {
      for (const fz of [-58, 58]) {
        const tower = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.85, 24, 6), mats.darkMetal);
        tower.position.set(fx, 12, fz);
        st.add(tower);

        const bank = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.2, 0.8), mats.lampBulb);
        bank.position.set(fx, 24, fz);
        bank.lookAt(stadium.x, 0, stadium.z);
        st.add(bank);
      }
    }

    group.add(st);
  }

  // Elevation helper so player car smoothly drives UP and OVER the 660m Mohipal 6-Lane Flyover!
  const getFlyoverElevation = (x: number, z: number): number => {
    if (!mohipal) return 0;
    const dx = x - mohipal.x;
    const dz = z - mohipal.z;
    const cos = Math.cos(-flyoverAngle);
    const sin = Math.sin(-flyoverAngle);
    const localX = dx * cos - dz * sin;
    const localZ = dx * sin + dz * cos;

    if (Math.abs(localX) > flyoverWidth * 0.5) return 0;
    const absZ = Math.abs(localZ);
    const halfDeck = deckLen * 0.5;
    if (absZ <= halfDeck) return deckHeight;
    if (absZ <= halfDeck + rampLen) {
      const t = 1 - (absZ - halfDeck) / rampLen;
      return deckHeight * t;
    }
    return 0;
  };

  return { group, getFlyoverElevation };
}
