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
      ctx.fillStyle = '#f4efe6';
      ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 900; i++) {
        ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.08)' : 'rgba(120,105,85,0.035)';
        ctx.fillRect((i * 61) % w, (i * 103) % h, 3, 2);
      }
    }, 2, 2));

    // Architectural walls & structure (modern Indian residential palette)
    this._mat('wallExterior', { color: 0xf4efe6, map: plasterTex, roughness: 0.88, metalness: 0.0 });
    this._mat('wallInterior', { color: 0xfaf7f2, roughness: 0.9, metalness: 0.0 });
    this._mat('wallTrim', { color: 0x525d68, roughness: 0.65, metalness: 0.08 });
    this._mat('wallAccent', { color: 0x9f6b4b, roughness: 0.82, metalness: 0.0 });
    this._mat('parapet', { color: 0xe7e0d4, roughness: 0.86, metalness: 0.0 });
    this._mat('compoundWall', { color: 0xdcd6cb, roughness: 0.9, metalness: 0.0 });
    this._mat('compoundCap', { color: 0x64748b, roughness: 0.72, metalness: 0.05 });
    this._mat('plinth', { color: 0x98948c, roughness: 0.9, metalness: 0.0 });
    this._mat('slab', { color: 0xd4cfc7, roughness: 0.88, metalness: 0.0 });
    this._mat('ceiling', { color: 0xfcfbf8, roughness: 0.95, metalness: 0.0, side: THREE.DoubleSide });
    this._mat('roof', { color: 0xc9c2b8, map: terraceTile, roughness: 0.86, metalness: 0.0 });

    // Ground, road & parking
    this._mat('groundOutside', { color: 0xdfe4d8, roughness: 0.98, metalness: 0.0 });
    this._mat('lawn', { color: 0xa5be8f, map: lawnTex, roughness: 0.96, metalness: 0.0 });
    this._mat('road', { color: 0x475569, roughness: 0.92, metalness: 0.02 });
    this._mat('roadLine', { color: 0xf8fafc, roughness: 0.85, metalness: 0.0 });
    this._mat('paving', { color: 0xd7d5ce, map: pavingTex, roughness: 0.88, metalness: 0.0 });
    this._mat('pedestrianPath', { color: 0xe6d9b8, roughness: 0.9, metalness: 0.0 });

    // Room floors
    this._mat('floorLiving', { color: 0xf2eee6, map: livingTile, roughness: 0.35, metalness: 0.03 });
    this._mat('floorDining', { color: 0xefe8dc, map: diningTile, roughness: 0.38, metalness: 0.02 });
    this._mat('floorBedroom', { color: 0xc9a47a, map: woodFloor, roughness: 0.55, metalness: 0.02 });
    this._mat('floorKitchen', { color: 0xe8e4dc, map: kitchenTile, roughness: 0.45, metalness: 0.03 });
    this._mat('floorBath', { color: 0xdde6eb, map: bathTile, roughness: 0.62, metalness: 0.02 });
    this._mat('floorPooja', { color: 0xf6e7cb, map: poojaFloor, roughness: 0.32, metalness: 0.05 });
    this._mat('floorTerrace', { color: 0xcfc9be, map: terraceTile, roughness: 0.82, metalness: 0.0 });
    this._mat('floorUtility', { color: 0xdcd9d1, map: kitchenTile, roughness: 0.72, metalness: 0.0 });
    this._mat('floorPassage', { color: 0xebe6dc, map: livingTile, roughness: 0.4, metalness: 0.02 });

    // Doors, windows & metal
    this._mat('doorFrame', { color: 0x4b2e19, roughness: 0.65, metalness: 0.05 });
    this._mat('doorPanel', { color: 0x8c5a34, map: doorWood, roughness: 0.58, metalness: 0.03 });
    this._mat('mainDoorPanel', { color: 0x6f3e20, map: mainDoorWood, roughness: 0.5, metalness: 0.05 });
    this._mat('brass', { color: 0xd4a438, roughness: 0.3, metalness: 0.8 });
    this._mat('windowFrame', { color: 0x334155, roughness: 0.45, metalness: 0.45 });
    this._mat('windowSill', { color: 0xbcb6ac, roughness: 0.65, metalness: 0.05 });
    this._mat('glass', {
      color: 0xaad4eb,
      roughness: 0.08,
      metalness: 0.1,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
    });
    this._mat('showerGlass', {
      color: 0xc8e4f0,
      roughness: 0.1,
      metalness: 0.05,
      transparent: true,
      opacity: 0.32,
      side: THREE.DoubleSide,
    });
    this._mat('metalRailing', { color: 0x334155, roughness: 0.4, metalness: 0.65 });
    this._mat('gateMetal', { color: 0x1e293b, roughness: 0.42, metalness: 0.7 });

    // Staircase
    this._mat('stairConcrete', { color: 0xdcd6cc, roughness: 0.82, metalness: 0.0 });
    this._mat('stairTread', { color: 0xb8afa3, roughness: 0.62, metalness: 0.05 });

    // Furniture & fixtures
    this._mat('furnWood', { color: 0x7a5130, roughness: 0.58, metalness: 0.03 });
    this._mat('furnWoodLight', { color: 0xb98d62, roughness: 0.56, metalness: 0.02 });
    this._mat('sofaFabric', { color: 0x627386, roughness: 0.88, metalness: 0.0 });
    this._mat('sofaCushion', { color: 0xd6a66a, roughness: 0.85, metalness: 0.0 });
    this._mat('bedSheet', { color: 0xedeff2, roughness: 0.9, metalness: 0.0 });
    this._mat('bedDuvet', { color: 0x4c6a85, roughness: 0.86, metalness: 0.0 });
    this._mat('pillow', { color: 0xf8fafc, roughness: 0.9, metalness: 0.0 });
    this._mat('kitchenCabinet', { color: 0xe6dfd3, roughness: 0.48, metalness: 0.04 });
    this._mat('kitchenCounter', { color: 0x2d3339, roughness: 0.25, metalness: 0.15 });
    this._mat('applianceSteel', { color: 0xc8cfd6, roughness: 0.3, metalness: 0.75 });
    this._mat('applianceWhite', { color: 0xf1f5f9, roughness: 0.32, metalness: 0.12 });
    this._mat('stoveGlass', { color: 0x111827, roughness: 0.15, metalness: 0.35 });
    this._mat('ceramicWhite', { color: 0xf8fafc, roughness: 0.2, metalness: 0.08 });
    this._mat('tvScreen', { color: 0x0f172a, roughness: 0.18, metalness: 0.45 });
    this._mat('mirror', { color: 0xdbeafe, roughness: 0.05, metalness: 0.92 });
    this._mat('poojaGold', { color: 0xd99b26, roughness: 0.28, metalness: 0.75 });
    this._mat('carBody', { color: 0x475569, roughness: 0.32, metalness: 0.55 });
    this._mat('carGlass', { color: 0x94a3b8, roughness: 0.15, metalness: 0.65 });
    this._mat('carWheel', { color: 0x1e293b, roughness: 0.85, metalness: 0.1 });
    this._mat('waterTank', { color: 0x1e293b, roughness: 0.55, metalness: 0.08 });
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
