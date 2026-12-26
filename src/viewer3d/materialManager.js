/**
 * MaterialManager — reusable, coordinated PBR architectural materials with
 * lightweight procedural canvas textures (zero external image downloads).
 *
 * Includes proper disposal for clean teardown when leaving the 3D viewer.
 */

import * as THREE from '../vendor/three/three.module.js';

function makeCanvasTexture(width, height, drawFn, repeatX = 1, repeatY = 1, srgb = true) {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  drawFn(ctx, width, height);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function drawTileGrid(ctx, w, h, base, grout, cells = 2, speck = 0.03) {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  // Subtle natural stone/tile variation
  for (let i = 0; i < 650; i++) {
    const x = (i * 73) % w;
    const y = (i * 137) % h;
    ctx.fillStyle = i % 2 === 0 ? `rgba(255,255,255,${speck})` : `rgba(15,23,42,${speck})`;
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.strokeStyle = grout;
  ctx.lineWidth = Math.max(1.5, w / 96);
  const stepX = w / cells;
  const stepY = h / cells;
  for (let i = 0; i <= cells; i++) {
    ctx.beginPath();
    ctx.moveTo(i * stepX, 0);
    ctx.lineTo(i * stepX, h);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i * stepY);
    ctx.lineTo(w, i * stepY);
    ctx.stroke();
  }
}

function drawWoodPlanks(ctx, w, h, base, dark, grain) {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  const rows = 6;
  const rh = h / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rh;
    ctx.fillStyle = r % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(60,30,10,0.05)';
    ctx.fillRect(0, y, w, rh);
    // Grain streaks
    ctx.strokeStyle = grain;
    ctx.lineWidth = 1;
    for (let g = 0; g < 6; g++) {
      const gy = y + ((g + 0.5) / 6) * rh;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(w * 0.3, gy + 2, w * 0.65, gy - 2, w, gy);
      ctx.stroke();
    }
    ctx.strokeStyle = dark;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
    const seamX = ((r * 97 + 45) % (w - 30)) + 15;
    ctx.beginPath();
    ctx.moveTo(seamX, y);
    ctx.lineTo(seamX, y + rh);
    ctx.stroke();
  }
}

function drawTileBump(ctx, w, h, cells = 2, grain = 18) {
  ctx.fillStyle = '#e8e8e8';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 420; i++) {
    const v = 220 + ((i * 37) % grain);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect((i * 71) % w, (i * 113) % h, 3, 2);
  }
  ctx.strokeStyle = '#606060';
  ctx.lineWidth = Math.max(2, w / 86);
  const sx = w / cells;
  const sy = h / cells;
  for (let i = 0; i <= cells; i++) {
    ctx.beginPath(); ctx.moveTo(i * sx, 0); ctx.lineTo(i * sx, h); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * sy); ctx.lineTo(w, i * sy); ctx.stroke();
  }
}

function drawWoodBump(ctx, w, h) {
  ctx.fillStyle = '#dcdcdc';
  ctx.fillRect(0, 0, w, h);
  const rows = 6;
  const rh = h / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * rh;
    ctx.strokeStyle = '#b8b8b8';
    ctx.lineWidth = 1;
    for (let g = 0; g < 6; g++) {
      const gy = y + ((g + 0.5) / 6) * rh;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(w * 0.3, gy + 2, w * 0.65, gy - 2, w, gy);
      ctx.stroke();
    }
    ctx.strokeStyle = '#505050';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    const seamX = ((r * 97 + 45) % (w - 30)) + 15;
    ctx.beginPath(); ctx.moveTo(seamX, y); ctx.lineTo(seamX, y + rh); ctx.stroke();
  }
}

function drawPlasterBump(ctx, w, h) {
  ctx.fillStyle = '#dadada';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 1600; i++) {
    const v = 195 + ((i * 29) % 45);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect((i * 59) % w, (i * 97) % h, 2, 2);
  }
}

function drawFabricBump(ctx, w, h) {
  ctx.fillStyle = '#c8c8c8';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#dcdcdc';
  for (let y = 0; y < h; y += 6) {
    for (let x = 0; x < w; x += 6) {
      if (((x + y) / 6) % 2 === 0) ctx.fillRect(x, y, 4, 2);
      else ctx.fillRect(x, y, 2, 4);
    }
  }
}

export class MaterialManager {
  constructor() {
    this.textures = [];
    this.materials = {};
    this._init();
  }

  _trackTex(t) {
    if (t) this.textures.push(t);
    return t;
  }

  _mat(key, cfg) {
    const m = new THREE.MeshStandardMaterial(cfg);
    this.materials[key] = m;
    return m;
  }

  _init() {
    // Procedural textures — use 1×1 repeat here so FloorBuilder scales UVs to REAL-WORLD metric size!
    // (1 repeat = 1.2 m vitrified tiles / 1.5 m wood planks / 1.0 m paving -> big rooms visibly show more tiles!)
    const livingTile = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      drawTileGrid(ctx, w, h, '#f2eee6', '#d8d0c2', 2, 0.03);
    }, 1, 1));
    const diningTile = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      drawTileGrid(ctx, w, h, '#efe8dc', '#d2c7b5', 2, 0.035);
    }, 1, 1));
    const kitchenTile = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      drawTileGrid(ctx, w, h, '#e8e4dc', '#c6bfb2', 2, 0.04);
    }, 1, 1));
    const bathTile = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      drawTileGrid(ctx, w, h, '#dde6eb', '#b8c7d1', 3, 0.04);
    }, 1, 1));
    const terraceTile = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      drawTileGrid(ctx, w, h, '#cfc9be', '#aba395', 2, 0.06);
    }, 1, 1));
    const woodFloor = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      drawWoodPlanks(ctx, w, h, '#c9a47a', '#9c7751', 'rgba(120,76,38,0.16)');
    }, 1, 1));
    const poojaFloor = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      drawTileGrid(ctx, w, h, '#f6e7cb', '#dbc39b', 2, 0.035);
    }, 1, 1));
    const doorWood = this._trackTex(makeCanvasTexture(128, 256, (ctx, w, h) => {
      drawWoodPlanks(ctx, w, h, '#8c5a34', '#5b361c', 'rgba(40,20,8,0.2)');
    }, 1, 1));
    const mainDoorWood = this._trackTex(makeCanvasTexture(128, 256, (ctx, w, h) => {
      drawWoodPlanks(ctx, w, h, '#6f3e20', '#442310', 'rgba(30,12,4,0.24)');
    }, 1, 1));
    const lawnTex = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#a5be8f';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 1200; i++) {
        ctx.fillStyle = i % 3 === 0 ? 'rgba(92,126,70,0.28)' : 'rgba(205,224,184,0.25)';
        ctx.fillRect((i * 89) % w, (i * 53) % h, 3, 3);
      }
    }, 8, 8));
    const pavingTex = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      drawTileGrid(ctx, w, h, '#d7d5ce', '#b3afa6', 6, 0.05);
    }, 6, 6));
    const plasterTex = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#f3eee5';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 900; i++) {
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.09)' : 'rgba(115,100,82,0.04)';
        ctx.fillRect((i * 61) % w, (i * 103) % h, 3, 2);
      }
    }, 2, 2));
    const plasterBump = this._trackTex(makeCanvasTexture(256, 256, drawPlasterBump, 2, 2, false));
    const tileBump2 = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => drawTileBump(ctx, w, h, 2, 16), 1, 1, false));
    const tileBump3 = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => drawTileBump(ctx, w, h, 3, 20), 1, 1, false));
    const pavingBump = this._trackTex(makeCanvasTexture(256, 256, (ctx, w, h) => drawTileBump(ctx, w, h, 6, 26), 6, 6, false));
    const woodBump = this._trackTex(makeCanvasTexture(256, 256, drawWoodBump, 1, 1, false));
    const fabricBump = this._trackTex(makeCanvasTexture(128, 128, drawFabricBump, 3, 3, false));

    // Architectural walls & structure (refined modern Indian residential palette)
    this._mat('wallExterior', { color: 0xf3eee5, map: plasterTex, bumpMap: plasterBump, bumpScale: 0.012, roughness: 0.89, metalness: 0.0 });
    this._mat('wallInterior', { color: 0xfbf8f3, bumpMap: plasterBump, bumpScale: 0.004, roughness: 0.92, metalness: 0.0 });
    this._mat('wallTrim', { color: 0x3b4652, roughness: 0.58, metalness: 0.14 });
    this._mat('wallAccent', { color: 0x9c6644, roughness: 0.8, metalness: 0.0 });
    this._mat('parapet', { color: 0xe8e1d5, bumpMap: plasterBump, bumpScale: 0.008, roughness: 0.88, metalness: 0.0 });
    this._mat('compoundWall', { color: 0xdfd8cc, bumpMap: plasterBump, bumpScale: 0.01, roughness: 0.9, metalness: 0.0 });
    this._mat('compoundCap', { color: 0x475569, roughness: 0.68, metalness: 0.1 });
    this._mat('plinth', { color: 0x8b867d, bumpMap: plasterBump, bumpScale: 0.018, roughness: 0.9, metalness: 0.0 });
    this._mat('slab', { color: 0xd2cdc4, roughness: 0.88, metalness: 0.0 });
    this._mat('ceiling', { color: 0xfcfbf8, roughness: 0.96, metalness: 0.0, side: THREE.DoubleSide });
    this._mat('roof', { color: 0xc8c1b6, map: terraceTile, bumpMap: tileBump2, bumpScale: 0.012, roughness: 0.87, metalness: 0.0 });

    // Ground, road, parking & tasteful perimeter landscaping
    this._mat('groundOutside', { color: 0xdde3d7, roughness: 0.98, metalness: 0.0 });
    this._mat('lawn', { color: 0x8cae74, map: lawnTex, bumpMap: plasterBump, bumpScale: 0.014, roughness: 0.96, metalness: 0.0 });
    this._mat('road', { color: 0x3d4754, bumpMap: plasterBump, bumpScale: 0.016, roughness: 0.92, metalness: 0.02 });
    this._mat('roadLine', { color: 0xf1f5f9, roughness: 0.85, metalness: 0.0 });
    this._mat('paving', { color: 0xd3cfc6, map: pavingTex, bumpMap: pavingBump, bumpScale: 0.018, roughness: 0.86, metalness: 0.0 });
    this._mat('pedestrianPath', { color: 0xe3d6b8, bumpMap: tileBump2, bumpScale: 0.01, roughness: 0.88, metalness: 0.0 });
    this._mat('planterBox', { color: 0x7c746a, roughness: 0.88, metalness: 0.02 });
    this._mat('shrubDark', { color: 0x456b3a, roughness: 0.92, metalness: 0.0 });
    this._mat('shrubLight', { color: 0x5c8549, roughness: 0.9, metalness: 0.0 });
    this._mat('bark', { color: 0x5c4028, roughness: 0.94, metalness: 0.0 });

    // Room floors (real-world metric UVs scaled in FloorBuilder & SceneBuilder)
    this._mat('floorLiving', { color: 0xf3efe8, map: livingTile, bumpMap: tileBump2, bumpScale: 0.008, roughness: 0.28, metalness: 0.04 });
    this._mat('floorDining', { color: 0xefe8dc, map: diningTile, bumpMap: tileBump2, bumpScale: 0.008, roughness: 0.32, metalness: 0.03 });
    this._mat('floorBedroom', { color: 0xc59b70, map: woodFloor, bumpMap: woodBump, bumpScale: 0.014, roughness: 0.52, metalness: 0.02 });
    this._mat('floorKitchen', { color: 0xe7e2d9, map: kitchenTile, bumpMap: tileBump2, bumpScale: 0.01, roughness: 0.44, metalness: 0.03 });
    this._mat('floorBath', { color: 0xdbe5eb, map: bathTile, bumpMap: tileBump3, bumpScale: 0.016, roughness: 0.66, metalness: 0.02 });
    this._mat('floorPooja', { color: 0xf6e8cd, map: poojaFloor, bumpMap: tileBump2, bumpScale: 0.008, roughness: 0.26, metalness: 0.06 });
    this._mat('floorTerrace', { color: 0xcdc6ba, map: terraceTile, bumpMap: tileBump2, bumpScale: 0.014, roughness: 0.84, metalness: 0.0 });
    this._mat('floorUtility', { color: 0xdad7ce, map: kitchenTile, bumpMap: tileBump2, bumpScale: 0.012, roughness: 0.72, metalness: 0.0 });
    this._mat('floorPassage', { color: 0xece6dc, map: livingTile, bumpMap: tileBump2, bumpScale: 0.008, roughness: 0.34, metalness: 0.03 });

    // Doors, windows, curtains & metal
    this._mat('doorFrame', { color: 0x452815, roughness: 0.6, metalness: 0.05 });
    this._mat('doorPanel', { color: 0x875430, map: doorWood, bumpMap: woodBump, bumpScale: 0.012, roughness: 0.52, metalness: 0.03 });
    this._mat('mainDoorPanel', { color: 0x67391c, map: mainDoorWood, bumpMap: woodBump, bumpScale: 0.014, roughness: 0.46, metalness: 0.06 });
    this._mat('brass', { color: 0xd4a438, roughness: 0.26, metalness: 0.85 });
    this._mat('chrome', { color: 0xd9e0e7, roughness: 0.18, metalness: 0.9 });
    this._mat('windowFrame', { color: 0x2c3643, roughness: 0.42, metalness: 0.5 });
    this._mat('windowSill', { color: 0xb2aba0, roughness: 0.62, metalness: 0.05 });
    this._mat('glass', {
      color: 0xaad4eb,
      roughness: 0.06,
      metalness: 0.12,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
    });
    this._mat('curtainSheer', {
      color: 0xf4efe6,
      bumpMap: fabricBump,
      bumpScale: 0.008,
      roughness: 0.92,
      metalness: 0.0,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
    });
    this._mat('showerGlass', {
      color: 0xc8e4f0,
      roughness: 0.08,
      metalness: 0.05,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
    });
    this._mat('metalRailing', { color: 0x2f3a47, roughness: 0.38, metalness: 0.68 });
    this._mat('gateMetal', { color: 0x1e293b, roughness: 0.4, metalness: 0.72 });

    // Ceiling fans & architectural lighting fixtures (emissive intensity tuned by Day/Evening/Night preset!)
    this._mat('fanBody', { color: 0xe6e0d6, roughness: 0.38, metalness: 0.35 });
    this._mat('fanBlade', { color: 0x5f432c, roughness: 0.48, metalness: 0.08 });
    this._mat('downlightDisc', { color: 0xfff8e7, emissive: 0xffe4b0, emissiveIntensity: 0.18, roughness: 0.25, metalness: 0.0 });
    this._mat('lampGlow', { color: 0xfff2d6, emissive: 0xffc970, emissiveIntensity: 0.22, roughness: 0.78, metalness: 0.0 });
    this._mat('ledStrip', { color: 0xfff7e6, emissive: 0xffe1a6, emissiveIntensity: 0.24, roughness: 0.3, metalness: 0.0 });
    this._mat('poojaGlow', { color: 0xffe6a3, emissive: 0xffaa33, emissiveIntensity: 0.65, roughness: 0.3, metalness: 0.1 });

    // Staircase
    this._mat('stairConcrete', { color: 0xdad4c9, bumpMap: plasterBump, bumpScale: 0.01, roughness: 0.84, metalness: 0.0 });
    this._mat('stairTread', { color: 0xb1a89b, bumpMap: plasterBump, bumpScale: 0.012, roughness: 0.58, metalness: 0.06 });

    // Furniture & fixtures
    this._mat('furnWood', { color: 0x6f482a, bumpMap: woodBump, bumpScale: 0.008, roughness: 0.54, metalness: 0.03 });
    this._mat('furnWoodLight', { color: 0xb88b5f, bumpMap: woodBump, bumpScale: 0.007, roughness: 0.52, metalness: 0.02 });
    this._mat('sofaFabric', { color: 0x5c6f82, bumpMap: fabricBump, bumpScale: 0.014, roughness: 0.9, metalness: 0.0 });
    this._mat('sofaCushion', { color: 0xd2a063, bumpMap: fabricBump, bumpScale: 0.012, roughness: 0.88, metalness: 0.0 });
    this._mat('rugFabric', { color: 0xdcd4c6, bumpMap: fabricBump, bumpScale: 0.018, roughness: 0.95, metalness: 0.0 });
    this._mat('bedSheet', { color: 0xf1f3f6, bumpMap: fabricBump, bumpScale: 0.007, roughness: 0.92, metalness: 0.0 });
    this._mat('bedDuvet', { color: 0x48647f, bumpMap: fabricBump, bumpScale: 0.012, roughness: 0.88, metalness: 0.0 });
    this._mat('pillow', { color: 0xf8fafc, bumpMap: fabricBump, bumpScale: 0.007, roughness: 0.92, metalness: 0.0 });
    this._mat('kitchenCabinet', { color: 0xe6dfd3, roughness: 0.44, metalness: 0.04 });
    this._mat('kitchenCounter', { color: 0x262c33, roughness: 0.22, metalness: 0.16 });
    this._mat('backsplashTile', { color: 0xebe6de, map: kitchenTile, bumpMap: tileBump3, bumpScale: 0.01, roughness: 0.3, metalness: 0.04 });
    this._mat('applianceSteel', { color: 0xc2cad2, roughness: 0.26, metalness: 0.78 });
    this._mat('applianceWhite', { color: 0xf1f5f9, roughness: 0.3, metalness: 0.12 });
    this._mat('stoveGlass', { color: 0x111827, roughness: 0.12, metalness: 0.38 });
    this._mat('ceramicWhite', { color: 0xf8fafc, roughness: 0.16, metalness: 0.08 });
    this._mat('tvScreen', { color: 0x0b1220, roughness: 0.14, metalness: 0.5 });
    this._mat('mirror', { color: 0xdbeafe, roughness: 0.04, metalness: 0.94 });
    this._mat('poojaGold', { color: 0xd99b26, roughness: 0.26, metalness: 0.78 });
    this._mat('carBody', { color: 0x3b4958, roughness: 0.28, metalness: 0.6 });
    this._mat('carGlass', { color: 0x94a3b8, roughness: 0.12, metalness: 0.7 });
    this._mat('carWheel', { color: 0x1e293b, roughness: 0.85, metalness: 0.1 });
    this._mat('waterTank', { color: 0x1e293b, roughness: 0.52, metalness: 0.08 });
  }

  setLightingPreset(preset = 'day') {
    const map = {
      day: { downlight: 0.15, lamp: 0.18, led: 0.2, pooja: 0.55 },
      evening: { downlight: 0.95, lamp: 1.25, led: 1.05, pooja: 1.4 },
      night: { downlight: 1.65, lamp: 2.1, led: 1.55, pooja: 2.2 },
    };
    const cfg = map[preset] || map.day;
    if (this.materials.downlightDisc) this.materials.downlightDisc.emissiveIntensity = cfg.downlight;
    if (this.materials.lampGlow) this.materials.lampGlow.emissiveIntensity = cfg.lamp;
    if (this.materials.ledStrip) this.materials.ledStrip.emissiveIntensity = cfg.led;
    if (this.materials.poojaGlow) this.materials.poojaGlow.emissiveIntensity = cfg.pooja;
  }

  get(key) {
    return this.materials[key] || this.materials.wallInterior;
  }

  getFloorMaterial(roomType) {
    switch (roomType) {
      case 'living':
      case 'family_lounge':
      case 'drawing':
        return this.get('floorLiving');
      case 'dining':
        return this.get('floorDining');
      case 'master_bedroom':
      case 'other_bedroom':
        return this.get('floorBedroom');
      case 'kitchen':
        return this.get('floorKitchen');
      case 'attached_bath':
      case 'common_bath':
        return this.get('floorBath');
      case 'pooja':
        return this.get('floorPooja');
      case 'open_terrace':
        return this.get('floorTerrace');
      case 'utility':
        return this.get('floorUtility');
      default:
        return this.get('floorPassage');
    }
  }

  dispose() {
    for (const t of this.textures) t.dispose();
    for (const m of Object.values(this.materials)) m.dispose();
    this.textures = [];
    this.materials = {};
  }
}
