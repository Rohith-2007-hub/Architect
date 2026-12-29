/**
 * Room names and sizes shown inside the open house and during the walkthrough.
 * Sizes come from the customer's plan. Each label is one flat sign that always faces the camera,
 * tied to a clear spot of its own room; labels only slide a little on screen to keep clear of each other.
 */

import * as THREE from '../vendor/three/three.module.js';
import { formatArea, formatDims } from '../engine/config/units.js';

export const LABEL_LAYER = 1; // the viewer's cameras see it; mirror captures of a room do not
const FT = 0.3048;
const DRAWN = 3; // canvas pixels per screen pixel
const LINE = 13; // text size in screen pixels
const WALK_HEIGHT_M = 2.2;

const SHORT_NAMES = [
  [/^Attached Bath \(Master\)$/, 'Master Bath'],
  [/^Attached Bath \(Bed (\d+)\)$/, 'Bath, Bed $1'],
  [/^Master Bedroom$/, 'Master Bedroom'],
];

const areaOf = (b) => b.wM * b.dM;
const mainPart = (room) => room.parts.reduce((a, p) => (areaOf(p.bounds) > areaOf(a.bounds) ? p : a));

/** The size printed on the plan. An L-shaped room gives its main rectangle and its full area. */
export function roomSizeText(room, unit) {
  if (room.type === 'open_terrace') return formatArea(room.areaSqFt, unit);
  if (!room.isMergedShape) return formatDims(room.bbox.wFt, room.bbox.dFt, unit);
  const b = mainPart(room).bounds;
  const ft = (m) => Math.round((m / FT) * 1000) / 1000;
  return `${formatDims(ft(b.wM), ft(b.dM), unit)} (${formatArea(room.areaSqFt, unit)})`;
}

export function roomLabelText(room, unit) {
  const [from, to] = SHORT_NAMES.find(([re]) => re.test(room.name)) || [];
  return { name: from ? room.name.replace(from, to) : room.name, size: roomSizeText(room, unit) };
}

/** A spot in the main part of the room, near its middle, with as little furniture under it as possible. */
export function clearSpot(room) {
  const b = mainPart(room).bounds;
  const w = Math.min(1.5, b.wM * 0.8);
  const d = Math.min(0.7, b.dM * 0.6);
  let best = { x: b.cxM, z: b.czM, cost: Infinity };
  for (let i = -3; i <= 3; i++) {
    for (let j = -3; j <= 3; j++) {
      const x = b.cxM + (i / 6) * (b.wM - w);
      const z = b.czM + (j / 6) * (b.dM - d);
      let cost = 0.06 * Math.hypot(i, j);
      for (const { kind, bounds: f } of room.furniture || []) {
        if (!f || /rug|carpet|mat$|fan/i.test(kind)) continue;
        const ox = Math.min(x + w / 2, f.maxXM) - Math.max(x - w / 2, f.minXM);
        const oz = Math.min(z + d / 2, f.maxZM) - Math.max(z - d / 2, f.minZM);
        if (ox > 0 && oz > 0) cost += (ox * oz) / (w * d);
      }
      if (cost < best.cost) best = { x, z, cost };
    }
  }
  return best;
}

function drawSign({ name, size }) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const face = '"Segoe UI", system-ui, sans-serif';
  const fonts = [`700 ${LINE * DRAWN}px ${face}`, `600 ${LINE * DRAWN}px ${face}`];
  const lines = [name, size];
  const wide = Math.max(...lines.map((t, i) => { g.font = fonts[i]; return g.measureText(t).width; }));
  c.width = Math.ceil(wide + 18 * DRAWN);
  c.height = Math.ceil((LINE * 2.5 + 9) * DRAWN);
  g.beginPath();
  g.roundRect(DRAWN, DRAWN, c.width - 2 * DRAWN, c.height - 2 * DRAWN, 6 * DRAWN);
  g.fillStyle = 'rgba(255,255,255,0.94)';
  g.fill();
  g.lineWidth = DRAWN;
  g.strokeStyle = 'rgba(74,66,60,0.35)';
  g.stroke();
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  ['#2d2926', '#2d5475'].forEach((color, i) => {
    g.font = fonts[i];
    g.fillStyle = color;
    g.fillText(lines[i], c.width / 2, c.height / 2 + (i ? 0.62 : -0.62) * LINE * DRAWN);
  });
  return c;
}

/** One sign. `disposeGltfTree` frees its picture together with the house or room it hangs in. */
export function createRoomLabel(room, unit) {
  const canvas = drawSign(roomLabelText(room, unit));
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, toneMapped: false, fog: false }));
  sprite.name = `room_label_${room.id}`;
  sprite.renderOrder = 50;
  sprite.layers.set(LABEL_LAYER);
  sprite.visible = false;
  sprite.raycast = () => {};
  sprite.userData.label = { w: canvas.width / DRAWN, h: canvas.height / DRAWN, dx: 0, dy: 0, fresh: true };
  return sprite;
}

const v = new THREE.Vector3();

/** Size the visible signs for the screen and slide overlapping ones apart. True while they still move. */
export function layoutLabels(sprites, camera, screenW, screenH, dt, scale = 1) {
  const list = [];
  for (const s of sprites) {
    const L = s.userData.label;
    if (!s.visible) {
      L.fresh = true;
      continue;
    }
    s.getWorldPosition(v);
    const depth = v.clone().applyMatrix4(camera.matrixWorldInverse).z * -1;
    v.project(camera);
    if (camera.isPerspectiveCamera && depth < camera.near) continue;
    const perPx = (camera.isPerspectiveCamera ? (2 * depth) / camera.projectionMatrix.elements[5] : 2 / camera.projectionMatrix.elements[5]) / screenH;
    const w = L.w * scale;
    const h = L.h * scale;
    s.scale.set(w * perPx, h * perPx, 1);
    list.push({ s, L, w, h, x: (v.x * screenW) / 2, y: (v.y * screenH) / 2, ox: 0, oy: 0 });
  }
  for (let round = 0; round < 12; round++) {
    let clear = true;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i], list[j]];
        const dx = b.x + b.ox - a.x - a.ox;
        const dy = b.y + b.oy - a.y - a.oy;
        const px = (a.w + b.w) / 2 + 3 - Math.abs(dx);
        const py = (a.h + b.h) / 2 + 3 - Math.abs(dy);
        if (px <= 0 || py <= 0) continue;
        clear = false;
        if (py <= px) {
          const push = (py / 2) * (dy < 0 ? -1 : 1);
          a.oy -= push;
          b.oy += push;
        } else {
          const push = (px / 2) * (dx < 0 ? -1 : 1);
          a.ox -= push;
          b.ox += push;
        }
      }
    }
    if (clear) break;
  }
  let moving = false;
  for (const { s, L, w, h, ox, oy } of list) {
    const k = L.fresh ? 1 : Math.min(1, dt * 9);
    L.fresh = false;
    L.dx += (ox - L.dx) * k;
    L.dy += (oy - L.dy) * k;
    if (Math.abs(ox - L.dx) + Math.abs(oy - L.dy) > 0.3) moving = true;
    s.center.set(0.5 - L.dx / w, 0.5 - L.dy / h);
  }
  return moving;
}

export class RoomLabels {
  /** Hangs one sign in every room of the finished house. */
  constructor(sceneData, houseBuild, unit) {
    this.house = houseBuild;
    this.items = [];
    const floors = sceneData.floors;
    for (const fl of floors) {
      const handle = houseBuild.floorHandles.find((h) => h.floorIndex === fl.floorIndex);
      if (!handle) continue;
      for (const room of fl.rooms) {
        const at = clearSpot(room);
        const sprite = createRoomLabel(room, unit);
        sprite.position.set(at.x, 0, at.z);
        handle.group.add(sprite);
        this.items.push({
          sprite,
          handle,
          openY: fl.baseElevM + room.wallHeightM / 2,
          walkY: fl.baseElevM + WALK_HEIGHT_M,
          covered: !fl.isTopFloor,
        });
      }
    }
    this.sprites = this.items.map((i) => i.sprite);
    this.slabs = floors.map((fl) => ({ floorIndex: fl.floorIndex, y: fl.baseElevM, parts: fl.rooms.flatMap((r) => r.parts.map((p) => p.bounds)) }));
  }

  hide() {
    for (const s of this.sprites) s.visible = false;
  }

  /** House seen from outside: only rooms whose roof is off, and never through an upper floor. */
  showOpenRooms(floorVis, eye) {
    const apart = floorVis.exploded;
    for (const { sprite, handle, openY, covered } of this.items) {
      const open = handle.group.visible && !handle.ceilingGroup.visible;
      sprite.position.y = openY;
      sprite.material.depthTest = false;
      sprite.material.opacity = 1;
      if (floorVis.selectedFloor !== 'all') sprite.visible = open;
      else if (apart) sprite.visible = open && this._inSight(sprite.position, handle, eye);
      else sprite.visible = open && !covered;
    }
  }

  /** With the floors lifted apart: does the line from the eye to this room pass above it unbroken? */
  _inSight(at, handle, eye) {
    const y = at.y + handle.group.position.y;
    for (const slab of this.slabs) {
      if (slab.floorIndex <= handle.floorIndex) continue;
      const top = slab.y + this.house.floorHandles.find((h) => h.floorIndex === slab.floorIndex).group.position.y;
      const k = (top - y) / (eye.y - y);
      if (!(k > 0 && k < 1)) continue;
      const x = at.x + (eye.x - at.x) * k;
      const z = at.z + (eye.z - at.z) * k;
      if (slab.parts.some((b) => x > b.minXM && x < b.maxXM && z > b.minZM && z < b.maxZM)) return false;
    }
    return true;
  }

  /** Walking inside: signs hang in the air of this floor's rooms, and walls hide the ones behind them. */
  showAround(position, floorIndex) {
    for (const { sprite, handle, walkY } of this.items) {
      sprite.position.y = walkY;
      const d = Math.hypot(sprite.position.x - position.x, sprite.position.z - position.z);
      const fade = Math.min(1, Math.max(0, (d - 0.7) / 0.6), Math.max(0, (9 - d) / 1.5));
      sprite.visible = handle.floorIndex === floorIndex && fade > 0.01;
      sprite.material.opacity = fade;
      sprite.material.depthTest = true;
    }
  }
}
