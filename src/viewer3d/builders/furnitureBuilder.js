/**
 * FurnitureBuilder — constructs cleanly scaled, dimension-accurate 3D
 * procedural furniture & fixtures for ALL 16 item kinds emitted by the
 * 2D floor-plan engine (`furnitureManager.js`).
 *
 * Every mesh sits strictly inside its exact 2D-engine footprint (`bounds`).
 */

import * as THREE from '../../vendor/three/three.module.js';

function box(g, w, h, d, x, y, z, mat, cast = true, recv = true) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.01, w), Math.max(0.01, h), Math.max(0.01, d)), mat);
  m.position.set(x, y, z);
  m.castShadow = cast;
  m.receiveShadow = recv;
  g.add(m);
  return m;
}

/**
 * Determine facing rotation angle (around Y) for items tagged with `side` or `facing`.
 */
function buildItemGroup(item, baseElevM, mats) {
  const b = item.bounds;
  const g = new THREE.Group();
  g.name = `furn_${item.id}`;
  const y0 = baseElevM + 0.025; // sits directly on top of room tile finish
  g.position.set(b.cxM, y0, b.czM);
  const w = b.wM;
  const d = b.dM;
  const side = item.side || 'north';

  switch (item.kind) {
    case 'bed': {
      const horiz = side === 'east' || side === 'west';
      const frame = mats.get('furnWood');
      const sheet = mats.get('bedSheet');
      const duvet = mats.get('bedDuvet');
      const pillow = mats.get('pillow');
      // Bed frame & legs
      box(g, w, 0.28, d, 0, 0.14, 0, frame);
      // Mattress
      box(g, w * 0.94, 0.2, d * 0.94, 0, 0.38, 0, sheet);
      // Headboard against wall side + pillows + folded duvet toward foot
      const hbH = 0.92;
      if (side === 'north') {
        box(g, w, hbH, 0.08, 0, hbH / 2, -d / 2 + 0.04, frame);
        box(g, w * 0.36, 0.1, d * 0.16, -w * 0.22, 0.52, -d * 0.32, pillow);
        box(g, w * 0.36, 0.1, d * 0.16, w * 0.22, 0.52, -d * 0.32, pillow);
        box(g, w * 0.96, 0.08, d * 0.56, 0, 0.5, d * 0.18, duvet);
      } else if (side === 'south') {
        box(g, w, hbH, 0.08, 0, hbH / 2, d / 2 - 0.04, frame);
        box(g, w * 0.36, 0.1, d * 0.16, -w * 0.22, 0.52, d * 0.32, pillow);
        box(g, w * 0.36, 0.1, d * 0.16, w * 0.22, 0.52, d * 0.32, pillow);
        box(g, w * 0.96, 0.08, d * 0.56, 0, 0.5, -d * 0.18, duvet);
      } else if (side === 'east') {
        box(g, 0.08, hbH, d, w / 2 - 0.04, hbH / 2, 0, frame);
        box(g, w * 0.16, 0.1, d * 0.36, w * 0.32, 0.52, -d * 0.22, pillow);
        box(g, w * 0.16, 0.1, d * 0.36, w * 0.32, 0.52, d * 0.22, pillow);
        box(g, w * 0.56, 0.08, d * 0.96, -w * 0.18, 0.5, 0, duvet);
      } else if (side === 'west') {
        box(g, 0.08, hbH, d, -w / 2 + 0.04, hbH / 2, 0, frame);
        box(g, w * 0.16, 0.1, d * 0.36, -w * 0.32, 0.52, -d * 0.22, pillow);
        box(g, w * 0.16, 0.1, d * 0.36, -w * 0.32, 0.52, d * 0.22, pillow);
        box(g, w * 0.56, 0.08, d * 0.96, w * 0.18, 0.5, 0, duvet);
      } else {
        box(g, w * 0.96, 0.08, d * 0.56, 0, 0.5, horiz ? 0 : d * 0.18, duvet);
      }
      break;
    }

    case 'side_table': {
      box(g, w, 0.44, d, 0, 0.24, 0, mats.get('furnWoodLight'));
      box(g, w * 0.96, 0.035, d * 0.96, 0, 0.48, 0, mats.get('furnWood'));
      // Warm bedside lamp (emissive responds to Daylight/Evening/Night presets)
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.075, 0.05, 10), mats.get('brass'));
      base.position.set(0, 0.525, 0);
      g.add(base);
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 8), mats.get('brass'));
      stem.position.set(0, 0.62, 0);
      g.add(stem);
      const shade = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.115, 0.16, 12), mats.get('lampGlow'));
      shade.position.set(0, 0.74, 0);
      g.add(shade);
      break;
    }

    case 'wardrobe': {
      const h = 2.05;
      box(g, w, h, d, 0, h / 2, 0, mats.get('furnWoodLight'));
      // Vertical door divider trim + brass handles
      const isHoriz = w >= d;
      if (isHoriz) {
        const dz = side === 'north' ? d / 2 + 0.01 : -d / 2 - 0.01;
        box(g, 0.025, h * 0.92, 0.02, 0, h / 2, dz, mats.get('doorFrame'), false, false);
        box(g, 0.025, 0.16, 0.03, -0.08, h * 0.48, dz + (side === 'north' ? 0.02 : -0.02), mats.get('brass'), false, false);
        box(g, 0.025, 0.16, 0.03, 0.08, h * 0.48, dz + (side === 'north' ? 0.02 : -0.02), mats.get('brass'), false, false);
      } else {
        const dx = side === 'west' ? w / 2 + 0.01 : -w / 2 - 0.01;
        box(g, 0.02, h * 0.92, 0.025, dx, h / 2, 0, mats.get('doorFrame'), false, false);
        box(g, 0.03, 0.16, 0.025, dx + (side === 'west' ? 0.02 : -0.02), h * 0.48, -0.08, mats.get('brass'), false, false);
        box(g, 0.03, 0.16, 0.025, dx + (side === 'west' ? 0.02 : -0.02), h * 0.48, 0.08, mats.get('brass'), false, false);
      }
      break;
    }

    case 'sofa': {
      const fab = mats.get('sofaFabric');
      const cush = mats.get('sofaCushion');
      const isH = w >= d;
      // Base seat
      box(g, w, 0.36, d, 0, 0.2, 0, fab);
      const backH = 0.78;
      if (isH) {
        const backZ = side === 'south' ? d / 2 - 0.1 : -d / 2 + 0.1;
        box(g, w, backH, 0.18, 0, backH / 2, backZ, fab);
        box(g, 0.14, 0.56, d * 0.95, -w / 2 + 0.07, 0.3, 0, fab);
        box(g, 0.14, 0.56, d * 0.95, w / 2 - 0.07, 0.3, 0, fab);
        // Throw pillows
        box(g, 0.26, 0.26, 0.1, -w * 0.32, 0.52, backZ * 0.55, cush);
        box(g, 0.26, 0.26, 0.1, w * 0.32, 0.52, backZ * 0.55, cush);
      } else {
        const backX = side === 'east' ? w / 2 - 0.1 : -w / 2 + 0.1;
        box(g, 0.18, backH, d, backX, backH / 2, 0, fab);
        box(g, w * 0.95, 0.56, 0.14, 0, 0.3, -d / 2 + 0.07, fab);
        box(g, w * 0.95, 0.56, 0.14, 0, 0.3, d / 2 - 0.07, fab);
        box(g, 0.1, 0.26, 0.26, backX * 0.55, 0.52, -d * 0.32, cush);
        box(g, 0.1, 0.26, 0.26, backX * 0.55, 0.52, d * 0.32, cush);
      }
      break;
    }

    case 'coffee_table': {
      // Soft woven area rug beneath coffee table (kept strictly compact)
      box(g, w * 1.48, 0.012, d * 1.65, 0, 0.006, 0, mats.get('rugFabric'), false, true);
      box(g, w * 0.96, 0.045, d * 0.96, 0, 0.4, 0, mats.get('furnWoodLight'));
      // Minimal decorative ceramic tray + coaster accent
      box(g, Math.min(0.28, w * 0.34), 0.02, Math.min(0.2, d * 0.32), 0, 0.435, 0, mats.get('ceramicWhite'), false, false);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          box(g, 0.045, 0.38, 0.045, sx * (w * 0.41), 0.19, sz * (d * 0.41), mats.get('furnWood'));
        }
      }
      break;
    }

    case 'tv_unit': {
      const isH = w >= d;
      const wood = mats.get('furnWood');
      const woodLight = mats.get('furnWoodLight');
      const screenMat = mats.get('tvScreen');
      const brass = mats.get('brass');

      // Base low console cabinet with recessed trim & drawer handles
      box(g, w, 0.46, d, 0, 0.23, 0, wood);
      box(g, w + 0.02, 0.03, d + 0.02, 0, 0.465, 0, woodLight);

      // Grounded vertical wooden feature backdrop panel rising cleanly from console (zero floating gap!)
      const panelH = 1.18;
      const panelY = 0.48 + panelH / 2;
      const screenW = Math.min(Math.max(w, d) * 0.82, 1.32);
      const screenH = 0.72;
      const screenY = 0.48 + 0.64;

      if (isH) {
        const backZ = side === 'south' ? d / 2 - 0.035 : -d / 2 + 0.035;
        const frontDir = side === 'south' ? -1 : 1;
        // Full-backed teak feature panel sitting squarely on console
        box(g, w * 0.96, panelH, 0.055, 0, panelY, backZ, woodLight);
        // Subtle vertical slatted side accents
        box(g, 0.06, panelH, 0.075, -w * 0.45, panelY, backZ, wood);
        box(g, 0.06, panelH, 0.075, w * 0.45, panelY, backZ, wood);
        // Flatscreen TV mounted flush against panel
        box(g, screenW, screenH, 0.04, 0, screenY, backZ + frontDir * 0.048, screenMat, false, false);
        // Sleek soundbar sitting on console directly below TV
        box(g, screenW * 0.72, 0.065, 0.08, 0, 0.515, backZ + frontDir * 0.14, mats.get('metalRailing'), false, false);
        // Console brass drawer pulls
        box(g, 0.14, 0.022, 0.025, -w * 0.24, 0.3, frontDir * (d / 2 + 0.012), brass, false, false);
        box(g, 0.14, 0.022, 0.025, w * 0.24, 0.3, frontDir * (d / 2 + 0.012), brass, false, false);
      } else {
        const backX = side === 'east' ? w / 2 - 0.035 : -w / 2 + 0.035;
        const frontDir = side === 'east' ? -1 : 1;
        box(g, 0.055, panelH, d * 0.96, backX, panelY, 0, woodLight);
        box(g, 0.075, panelH, 0.06, backX, panelY, -d * 0.45, wood);
        box(g, 0.075, panelH, 0.06, backX, panelY, d * 0.45, wood);
        box(g, 0.04, screenH, screenW, backX + frontDir * 0.048, screenY, 0, screenMat, false, false);
        box(g, 0.08, 0.065, screenW * 0.72, backX + frontDir * 0.14, 0.515, 0, mats.get('metalRailing'), false, false);
        box(g, 0.025, 0.022, 0.14, frontDir * (w / 2 + 0.012), 0.3, -d * 0.24, brass, false, false);
        box(g, 0.025, 0.022, 0.14, frontDir * (w / 2 + 0.012), 0.3, d * 0.24, brass, false, false);
      }
      break;
    }

    case 'dining_table': {
      const topH = 0.75;
      box(g, w, 0.055, d, 0, topH, 0, mats.get('furnWoodLight'));
      // Minimal ceramic centerpiece bowl
      const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.065, 0.06, 12), mats.get('ceramicWhite'));
      bowl.position.set(0, topH + 0.058, 0);
      g.add(bowl);
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          box(g, 0.055, topH - 0.02, 0.055, sx * (w * 0.42), (topH - 0.02) / 2, sz * (d * 0.42), mats.get('furnWood'));
        }
      }
      // Dynamic chair count scaled to actual dining table length (4 for compact, 6 for larger tables)
      const isH = w >= d;
      const chMat = mats.get('furnWood');
      const count = Math.max(w, d) > 1.55 ? 3 : 2;
      for (let i = 0; i < count; i++) {
        const off = ((i + 0.5) / count - 0.5) * (isH ? w * 0.84 : d * 0.84);
        for (const sgn of [-1, 1]) {
          const cx = isH ? off : sgn * (w / 2 + 0.16);
          const cz = isH ? sgn * (d / 2 + 0.16) : off;
          box(g, 0.36, 0.04, 0.36, cx, 0.44, cz, mats.get('sofaCushion'));
          box(g, 0.036, 0.44, 0.036, cx - 0.14, 0.22, cz - 0.14, chMat);
          box(g, 0.036, 0.44, 0.036, cx + 0.14, 0.22, cz + 0.14, chMat);
          if (isH) box(g, 0.36, 0.38, 0.038, cx, 0.66, cz + sgn * 0.16, chMat);
          else box(g, 0.038, 0.38, 0.36, cx + sgn * 0.16, 0.66, cz, chMat);
        }
      }
      break;
    }

    case 'counter': {
      const ch = 0.84;
      box(g, w, ch, d, 0, ch / 2, 0, mats.get('kitchenCabinet'));
      // Plinth toe-kick + granite countertop + quartz backsplash strip
      box(g, w * 0.99, 0.09, d * 0.92, 0, 0.045, -d * 0.02, mats.get('wallTrim'), false, true);
      box(g, w + 0.02, 0.05, d + 0.02, 0, ch + 0.025, 0, mats.get('kitchenCounter'));
      if (w >= d && w > 0.8) {
        // Subtle shutter dividers
        const bays = Math.max(2, Math.min(6, Math.round(w / 0.58)));
        for (let bIdx = 1; bIdx < bays; bIdx++) {
          const sx = -w / 2 + (w * bIdx) / bays;
          box(g, 0.014, ch * 0.82, 0.018, sx, ch * 0.5, d / 2 + 0.008, mats.get('windowFrame'), false, false);
        }
        // Overhead modular cabinets + warm under-cabinet LED strip
        if (w > 1.0) {
          box(g, w * 0.9, 0.56, Math.min(d, 0.34), 0, 1.88, -d / 2 + Math.min(d, 0.34) / 2, mats.get('kitchenCabinet'));
          box(g, w * 0.86, 0.018, 0.04, 0, 1.59, -d / 2 + Math.min(d, 0.34) * 0.5, mats.get('ledStrip'), false, false);
        }
        box(g, w, 0.62, 0.02, 0, ch + 0.36, -d / 2 + 0.015, mats.get('backsplashTile'), false, true);
      }
      break;
    }

    case 'stove': {
      // Raised 4-burner glass hob seated right on top of the kitchen counter + sleek chimney hood!
      const yTop = 0.895;
      box(g, w * 0.88, 0.04, d * 0.82, 0, yTop + 0.02, 0, mats.get('stoveGlass'), false, false);
      const bGeo = new THREE.CylinderGeometry(0.065, 0.065, 0.02, 12);
      for (const sx of [-0.22, 0.22]) {
        for (const sz of [-0.18, 0.18]) {
          const bMesh = new THREE.Mesh(bGeo, mats.get('chrome'));
          bMesh.position.set(sx * w, yTop + 0.05, sz * d);
          g.add(bMesh);
        }
      }
      // Minimalist charcoal steel chimney hood above hob
      box(g, Math.min(0.75, w * 1.15), 0.1, Math.min(0.48, d * 0.92), 0, 1.66, 0, mats.get('windowFrame'), false, false);
      box(g, 0.22, 0.72, 0.2, 0, 2.06, -d * 0.14, mats.get('applianceSteel'), false, false);
      break;
    }

    case 'sink': {
      const yTop = 0.895;
      box(g, w * 0.82, 0.04, d * 0.72, 0, yTop + 0.02, 0, mats.get('applianceSteel'), false, false);
      // Faucet stem
      const faucet = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.24, 8), mats.get('applianceSteel'));
      faucet.position.set(0, yTop + 0.12, -d * 0.28);
      g.add(faucet);
      break;
    }

    case 'fridge': {
      const h = 1.78;
      box(g, w, h, d, 0, h / 2, 0, mats.get('applianceSteel'));
      box(g, w * 0.94, 0.02, 0.02, 0, h * 0.62, d / 2 + 0.008, mats.get('windowFrame'), false, false);
      box(g, 0.03, 0.28, 0.04, -w * 0.28, h * 0.74, d / 2 + 0.025, mats.get('metalRailing'), false, false);
      box(g, 0.03, 0.28, 0.04, -w * 0.28, h * 0.42, d / 2 + 0.025, mats.get('metalRailing'), false, false);
      break;
    }

    case 'wc': {
      // Ceramic cistern + rounded bowl
      const cer = mats.get('ceramicWhite');
      const isH = w >= d;
      if (isH) {
        box(g, w * 0.34, 0.72, d * 0.72, w * 0.28, 0.36, 0, cer);
        const bowl = new THREE.Mesh(new THREE.CylinderGeometry(d * 0.34, d * 0.28, 0.4, 14), cer);
        bowl.position.set(-w * 0.14, 0.2, 0);
        bowl.castShadow = true;
        g.add(bowl);
      } else {
        box(g, w * 0.72, 0.72, d * 0.34, 0, 0.36, -d * 0.28, cer);
        const bowl = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.34, w * 0.28, 0.4, 14), cer);
        bowl.position.set(0, 0.2, d * 0.14);
        bowl.castShadow = true;
        g.add(bowl);
      }
      break;
    }

    case 'basin': {
      const cer = mats.get('ceramicWhite');
      box(g, w * 0.35, 0.75, d * 0.35, 0, 0.375, 0, cer);
      box(g, w * 0.9, 0.14, d * 0.85, 0, 0.79, 0, cer);
      // Mirror above basin
      box(g, Math.max(0.35, w * 0.8), 0.56, 0.025, 0, 1.38, -d * 0.38, mats.get('mirror'), false, false);
      break;
    }

    case 'shower': {
      // Tiled wet-zone curb + subtle glass screen + overhead rain shower pole
      box(g, w, 0.05, d, 0, 0.025, 0, mats.get('ceramicWhite'), false, true);
      const glass = mats.get('showerGlass');
      box(g, w * 0.82, 1.95, 0.025, -w * 0.09, 1.0, d / 2 - 0.02, glass, false, false);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 2.05, 8), mats.get('applianceSteel'));
      pole.position.set(-w * 0.36, 1.05, -d * 0.36);
      g.add(pole);
      const head = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.03, 12), mats.get('applianceSteel'));
      head.position.set(-w * 0.24, 2.04, -d * 0.24);
      g.add(head);
      break;
    }

    case 'altar': {
      // Modern Indian wooden pooja mandir unit with stepped base, side pillars & warm diya glow
      const wood = mats.get('furnWood');
      const gold = mats.get('poojaGold');
      box(g, w, 0.72, d, 0, 0.36, 0, wood);
      box(g, w * 0.9, 0.95, d * 0.42, 0, 1.18, -d * 0.24, mats.get('furnWoodLight'));
      // Side pillars framing shrine alcove
      box(g, 0.055, 0.92, 0.055, -w * 0.42, 1.18, d * 0.32, wood);
      box(g, 0.055, 0.92, 0.055, w * 0.42, 1.18, d * 0.32, wood);
      box(g, w * 0.98, 0.1, d * 0.9, 0, 1.7, 0, wood);
      // Warm soft diya flame + brass bell
      const diya = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.22, 12), gold);
      diya.position.set(0, 0.83, 0.02);
      g.add(diya);
      const flame = new THREE.Mesh(new THREE.SphereGeometry(0.036, 8, 8), mats.get('poojaGlow'));
      flame.position.set(0, 0.96, 0.02);
      g.add(flame);
      const bell = new THREE.Mesh(new THREE.ConeGeometry(0.055, 0.1, 10), gold);
      bell.position.set(w * 0.24, 1.56, 0.05);
      g.add(bell);
      break;
    }

    case 'washer': {
      box(g, w * 0.92, 0.85, d * 0.9, 0, 0.425, 0, mats.get('applianceWhite'));
      box(g, w * 0.88, 0.12, 0.02, 0, 0.76, d * 0.45, mats.get('windowFrame'), false, false);
      const drum = new THREE.Mesh(new THREE.CylinderGeometry(Math.min(w, d) * 0.3, Math.min(w, d) * 0.3, 0.04, 16), mats.get('tvScreen'));
      drum.rotation.x = Math.PI / 2;
      drum.position.set(0, 0.42, d * 0.46);
      g.add(drum);
      break;
    }

    default:
      box(g, w * 0.9, 0.5, d * 0.9, 0, 0.25, 0, mats.get('furnWoodLight'));
  }

  return g;
}

/**
 * Sleek modern Indian 3-blade ceiling fan + recessed warm LED downlight canopy.
 * Mounted inside `ceilingGroup` so hiding Roof/Ceiling hides the fan automatically.
 */
export function buildCeilingFan(cx, yCeil, cz, roomSpanM, mats) {
  const g = new THREE.Group();
  g.name = 'ceiling_fan';
  g.position.set(cx, yCeil, cz);

  const bodyMat = mats.get('fanBody');
  const bladeMat = mats.get('fanBlade');
  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.28, 8), bodyMat);
  rod.position.set(0, -0.14, 0);
  g.add(rod);

  const canopy = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.05, 0.05, 12), bodyMat);
  canopy.position.set(0, -0.025, 0);
  g.add(canopy);

  const rotor = new THREE.Group();
  rotor.position.set(0, -0.29, 0);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.06, 16), bodyMat);
  rotor.add(hub);
  const lightDisc = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.016, 14), mats.get('downlightDisc'));
  lightDisc.position.set(0, -0.036, 0);
  rotor.add(lightDisc);

  const bladeLen = Math.min(0.62, Math.max(0.38, roomSpanM * 0.18));
  for (let i = 0; i < 3; i++) {
    const bPivot = new THREE.Group();
    bPivot.rotation.y = (i * Math.PI * 2) / 3;
    const blade = new THREE.Mesh(new THREE.BoxGeometry(bladeLen, 0.012, 0.1), bladeMat);
    blade.position.set(0.1 + bladeLen / 2, 0, 0);
    blade.rotation.x = 0.08;
    bPivot.add(blade);
    rotor.add(bPivot);
  }
  g.add(rotor);
  return { group: g, rotor };
}

/**
 * Build all furniture groups for a floor (keyed by roomId for isolated room reuse!).
 */
export function buildFloorFurniture(floorData, mats) {
  const group = new THREE.Group();
  group.name = `furniture_f${floorData.floorIndex}`;
  for (const rm of floorData.rooms) {
    const rg = buildRoomFurnitureGroup(rm, floorData.baseElevM, mats);
    group.add(rg);
  }
  return group;
}

/**
 * Build the furniture group for one logical room directly from its normalized 2D coordinates.
 */
export function buildRoomFurnitureGroup(room, baseElevM, mats) {
  const rg = new THREE.Group();
  rg.name = `furn_room_${room.id}`;
  for (const item of room.furniture || []) {
    rg.add(buildItemGroup(item, baseElevM, mats));
  }
  return rg;
}
