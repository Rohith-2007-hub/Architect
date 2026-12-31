/**
 * The ground of the construction animation: the user's own 2D drawing laid out at true size, first
 * on white paper, then developed into a blueprint. A light traces each room once.
 */

import * as THREE from '../../vendor/three/three.module.js';
import { renderFloorPlanSvg, PLAN_SHEET } from '../../renderer/svgPlanRenderer.js';

const FT = 0.3048;

/** World x/z in metres -> texture u/v of the drawing, which always has the road at its foot. */
function planTransform(sceneData, vbW, vbH) {
  const W = sceneData.plot.worldWFt;
  const H = sceneData.plot.worldDFt;
  // drawing x = a·X + b·Z + c and drawing y = d·X + e·Z + f, with X/Z in feet from the plot corner
  const [a, b, c, d, e, f] = {
    north: [-1, 0, W, 0, -1, H],
    east: [0, -1, H, 1, 0, 0],
    west: [0, 1, 0, -1, 0, W],
  }[sceneData.facing] || [1, 0, 0, 0, 1, 0];
  const { scale: S, padLeft, padTop } = PLAN_SHEET;
  const ox = W / 2;
  const oz = H / 2;
  const u = [(a * S) / FT / vbW, (b * S) / FT / vbW, (padLeft + S * (a * ox + b * oz + c)) / vbW];
  const v = [-(d * S) / FT / vbH, -(e * S) / FT / vbH, 1 - (padTop + S * (d * ox + e * oz + f)) / vbH];
  return new THREE.Matrix3().set(...u, ...v, 0, 0, 1);
}

async function rasterise(svg, vbW, vbH, maxSize) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = maxSize / Math.max(vbW, vbH);
    const c = document.createElement('canvas');
    c.width = Math.round(vbW * k);
    c.height = Math.round(vbH * k);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    // Handed over as a finished picture, already the right way up, it reaches the graphics chip much faster.
    return await createImageBitmap(c, { imageOrientation: 'flipY' }).catch(() => c);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function traceGeometry(rooms) {
  const pos = [];
  const along = [];
  const start = [];
  const index = [];
  const half = 0.035;
  rooms.forEach((r, i) => {
    const w = r.x1 - r.x0;
    const d = r.z1 - r.z0;
    const loop = 2 * (w + d);
    let s = 0;
    for (const [x0, z0, x1, z1] of [[r.x0, r.z0, r.x1, r.z0], [r.x1, r.z0, r.x1, r.z1], [r.x1, r.z1, r.x0, r.z1], [r.x0, r.z1, r.x0, r.z0]]) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const nx = (-(z1 - z0) / len) * half;
      const nz = ((x1 - x0) / len) * half;
      const base = pos.length / 3;
      pos.push(x0 - nx, 0, z0 - nz, x0 + nx, 0, z0 + nz, x1 - nx, 0, z1 - nz, x1 + nx, 0, z1 + nz);
      along.push(s / loop, s / loop, (s + len) / loop, (s + len) / loop);
      for (let k = 0; k < 4; k++) start.push(i / Math.max(1, rooms.length));
      index.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      s += len;
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 1));
  geo.setAttribute('aStart', new THREE.Float32BufferAttribute(start, 1));
  geo.setIndex(index);
  return geo;
}

/**
 * @param {object} args { candidate, sceneData, rooms, fx, unit, maxSize, anisotropy }
 */
export function createPlanSheet({ candidate, sceneData, rooms, fx, unit, maxSize, anisotropy }) {
  const svg = renderFloorPlanSvg(candidate, 0, { unit });
  const [, vbW, vbH] = svg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/).map(Number);
  fx.uPlanXf.value.copy(planTransform(sceneData, vbW, vbH));

  const blank = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  blank.needsUpdate = true;
  fx.uPlan.value = blank;

  const group = new THREE.Group();
  group.name = 'construction_plan';

  const paper = new THREE.ShaderMaterial({
    uniforms: fx,
    depthWrite: false,
    vertexShader: `
      varying vec3 vAt;
      void main() {
        vAt = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(vAt, 1.0);
      }`,
    fragmentShader: `
      uniform sampler2D uPlan;
      uniform mat3 uPlanXf;
      uniform vec2 uMid;
      uniform float uDevelop;
      uniform vec4 uPlot;
      uniform float uQuiet;
      uniform vec3 uBlue;
      uniform vec3 uHorizon;
      varying vec3 vAt;
      float ruled(vec2 p, float step) {
        vec2 q = p / step;
        vec2 w = fwidth(q) * 1.2;
        vec2 g = 1.0 - smoothstep(vec2(0.0), w, abs(fract(q - 0.5) - 0.5));
        return max(g.x, g.y) * (1.0 - smoothstep(0.15, 0.6, max(w.x, w.y)));
      }
      void main() {
        vec2 uv = (uPlanXf * vec3(vAt.xz, 1.0)).xy;
        vec3 drawn = texture2D(uPlan, uv).rgb;
        vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
        drawn = mix(vec3(1.0), drawn, inside.x * inside.y);
        float r = distance(vAt.xz, uMid);
        float ink = clamp((1.0 - dot(drawn, vec3(0.299, 0.587, 0.114))) * 1.25, 0.0, 1.0);
        // Once building starts, only the plot and its measurements stay on the ground.
        vec2 off = max(max(uPlot.xy - vAt.xz, vAt.xz - uPlot.zw), 0.0);
        ink *= 1.0 - uQuiet * smoothstep(1.4, 2.4, length(off));
        float grid = ruled(vAt.xz, 1.524) * 0.10 + ruled(vAt.xz, 0.3048) * 0.045;
        vec3 blue = mix(uBlue + grid * (1.0 - smoothstep(10.0, 34.0, r)), vec3(0.90, 0.95, 0.98), ink * 0.92);
        // The blueprint develops outwards from the middle of the plan.
        float developed = smoothstep(r - 1.0, r + 2.5, uDevelop);
        vec3 col = mix(drawn, blue, developed);
        col = mix(col, uHorizon, smoothstep(24.0, 95.0, r) * developed);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(420, 420), paper);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(sceneData.plot.bounds.cxM, 0, sceneData.plot.bounds.czM);
  ground.renderOrder = -3;
  group.add(ground);

  const shadowMat = new THREE.ShadowMaterial({ color: 0x03101c, opacity: 0.34, depthWrite: false });
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(90, 90), shadowMat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.copy(ground.position).setY(0.003);
  shadow.receiveShadow = true;
  shadow.renderOrder = -2;
  group.add(shadow);

  const light = new THREE.ShaderMaterial({
    uniforms: fx,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      attribute float aAlong;
      attribute float aStart;
      varying float vAlong;
      varying float vStart;
      void main() {
        vAlong = aAlong;
        vStart = aStart;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uTrace;
      uniform float uTraceFade;
      varying float vAlong;
      varying float vStart;
      void main() {
        float p = clamp((uTrace - vStart * 0.55) / 0.45, 0.0, 1.0);
        float drawn = step(vAlong, p) * step(0.0001, p);
        float head = exp(-pow((p - vAlong) * 14.0, 2.0)) * (1.0 - smoothstep(0.92, 1.0, p));
        vec3 col = mix(vec3(0.93, 0.97, 1.0), vec3(0.98, 0.80, 0.36), head);
        gl_FragColor = vec4(col, (drawn * 0.55 + head * 0.45) * uTraceFade);
      }`,
  });
  const trace = new THREE.Mesh(traceGeometry(rooms), light);
  trace.position.y = 0.006;
  trace.renderOrder = -1;
  group.add(trace);

  let disposed = false;
  let texture = null;
  const ready = rasterise(svg, vbW, vbH, maxSize).then((picture) => {
    if (disposed) return;
    texture = new THREE.CanvasTexture(picture);
    if (!picture.getContext) texture.flipY = false;
    texture.anisotropy = anisotropy;
    fx.uPlan.value = texture;
  }).catch((err) => {
    // Without the drawing the show still runs on plain ruled paper.
    console.warn('Plan drawing could not be laid out:', err);
  });

  return {
    group,
    ready,
    trace,
    shadowMat,
    /** Half the drawing's size on the ground, for framing it. */
    halfM: { across: (vbW / PLAN_SHEET.scale / 2) * FT, down: (vbH / PLAN_SHEET.scale / 2) * FT },
    dispose() {
      disposed = true;
      texture?.dispose();
      blank.dispose();
      for (const m of [ground, shadow, trace]) {
        m.geometry.dispose();
        m.material.dispose();
      }
    },
  };
}
