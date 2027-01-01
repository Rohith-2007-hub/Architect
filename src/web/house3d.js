/**
 * The live 3D house on the website: an architect's scale model that is drawn, built, pulled apart
 * and lit, all from one real plan (assets/site/house.json, made by scripts/make-home-model.mjs).
 *
 * Every wall moves inside the graphics card from a single time value, so building the house costs
 * the same as showing it. The picture is drawn only while it is on screen.
 */
import * as THREE from '../vendor/three/three.module.js';
import { PictureLoad, readDevice } from '../viewer3d/pictureLoad.js';

const BOX = 13;
const EDGE = 15;
const [GLASS, RAIL_GLASS] = [4, 13];
const COLOURS = [
  0xf4f2ec, 0xd3ccc2, 0x4f4339, 0x8a5f40, 0xa9b4b6, 0xe6e2dc, 0x4a3b30,
  0xe3cba6, 0x8e5a34, 0x8c7f74, 0xfdfdfb, 0xa49b91, 0x8a9078, 0xb9c4c6,
];

const GROW = `
  uniform float uTime;
  uniform float uLift;
  uniform vec3 uSlab;
  float ease5(float k) { return k * k * k * (k * (k * 6.0 - 15.0) + 10.0); }
  vec3 growPart(vec3 p, vec2 mid, vec4 anim, vec2 grow, float appearsAt) {
    float k = clamp((uTime - anim.x) / anim.y, 0.0, 1.0);
    if (k <= 0.0) return vec3(mid.x, -9.0, mid.y);
    k = ease5(k);
    if (anim.z < 0.5) {
      float top = grow.x + grow.y * k;
      if (appearsAt > top - 0.0005 && k < 1.0) return vec3(mid.x, -9.0, mid.y);
      p.y = min(p.y, top);
    } else if (anim.z < 1.5) {
      p.xz = mid + (p.xz - mid) * k;
      p.y += (1.0 - k) * 1.4;
    } else if (anim.z < 2.5) { p.x = mid.x + (p.x - mid.x) * k; }
    else { p.z = mid.y + (p.z - mid.y) * k; }
    p.y += uLift * anim.w;
    return p;
  }`;

const BOX_IN = `
  attribute vec3 iCentre;
  attribute vec3 iSize;
  attribute vec4 iAnim;
  attribute vec2 iGrow;
  attribute vec3 iTint;
  attribute float iTone;
  varying vec3 vTint;
  varying float vTone;
  varying float vAbove;
  varying float vSeed;
  varying float vUp;`;

const BOX_MOVE = `
  vec3 whole = iCentre + position * iSize;
  vec3 transformed = growPart(whole, iCentre.xz, iAnim, iGrow, iCentre.y - iSize.y * 0.5);
  // Strokes of the plan ride up on the floor slab and darken once it is cast.
  vUp = iGrow.y > 0.025 ? 0.0 : ease5(clamp((uTime - uSlab.x) / uSlab.y, 0.0, 1.0));
  if (iTone > 5.5 && iTone < 6.5) transformed.y += uSlab.z * vUp;
  vTint = iTint;
  vTone = iTone;
  vAbove = whole.y - iGrow.x;
  vSeed = fract(sin(dot(iCentre.xz, vec2(12.9898, 78.233)) + iCentre.y) * 43758.5453);`;

/** Glass is drawn last, so that what stands behind it shows through. */
const isClear = (tone) => tone === GLASS || tone === RAIL_GLASS;

function boxGeometry(data) {
  const n = data.length / BOX;
  const order = [...Array(n).keys()].sort((a, b) => isClear(data[a * BOX + 10]) - isClear(data[b * BOX + 10]));
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = unit.index;
  geo.setAttribute('position', unit.getAttribute('position'));
  geo.setAttribute('normal', unit.getAttribute('normal'));
  const centre = new Float32Array(n * 3);
  const size = new Float32Array(n * 3);
  const anim = new Float32Array(n * 4);
  const grow = new Float32Array(n * 2);
  const tint = new Float32Array(n * 3);
  const tone = new Float32Array(n);
  const colour = new THREE.Color();
  order.forEach((from, i) => {
    const [x0, x1, y0, y1, z0, z1, start, dur, base, height] = data.slice(from * BOX, from * BOX + 10).map((v) => v / 100);
    const [kind, motion, level] = data.slice(from * BOX + 10, from * BOX + 13);
    centre.set([(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2], i * 3);
    size.set([x1 - x0, y1 - y0, z1 - z0], i * 3);
    anim.set([start, Math.max(0.01, dur), motion, level], i * 4);
    grow.set([base, height], i * 2);
    colour.setHex(COLOURS[kind] ?? 0xffffff).toArray(tint, i * 3);
    tone[i] = kind;
  });
  const put = (name, array, k) => geo.setAttribute(name, new THREE.InstancedBufferAttribute(array, k));
  put('iCentre', centre, 3);
  put('iSize', size, 3);
  put('iAnim', anim, 4);
  put('iGrow', grow, 2);
  put('iTint', tint, 3);
  put('iTone', tone, 1);
  geo.instanceCount = n;
  return geo;
}

function edgeGeometry(data) {
  const n = data.length / EDGE;
  const pos = new Float32Array(n * 6);
  const mid = new Float32Array(n * 4);
  const anim = new Float32Array(n * 8);
  const grow = new Float32Array(n * 4);
  const from = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const v = data.slice(i * EDGE, i * EDGE + 13).map((x) => x / 100);
    const [motion, level] = data.slice(i * EDGE + 13, i * EDGE + 15);
    pos.set(v.slice(0, 6), i * 6);
    for (const j of [0, 1]) {
      mid.set([v[11], v[12]], i * 4 + j * 2);
      anim.set([v[7], Math.max(0.01, v[8]), motion, level], i * 8 + j * 4);
      grow.set([v[9], v[10]], i * 4 + j * 2);
      from[i * 2 + j] = v[6];
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aMid', new THREE.BufferAttribute(mid, 2));
  geo.setAttribute('aAnim', new THREE.BufferAttribute(anim, 4));
  geo.setAttribute('aGrow', new THREE.BufferAttribute(grow, 2));
  geo.setAttribute('aFrom', new THREE.BufferAttribute(from, 1));
  return geo;
}

function makeParts(house, fx) {
  const move = (shader) => {
    Object.assign(shader.uniforms, fx);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GROW}\n${BOX_IN}`)
      .replace('#include <begin_vertex>', BOX_MOVE);
  };
  const solid = new THREE.MeshStandardMaterial({ roughness: 0.86, transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  solid.onBeforeCompile = (shader) => {
    move(shader);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uDusk;
        varying vec3 vTint;
        varying float vTone;
        varying float vAbove;
        varying float vSeed;
        varying float vUp;`)
      .replace('#include <color_fragment>', `
        bool glass = vTone > 3.5 && vTone < 4.5;
        bool railGlass = vTone > 12.5;
        diffuseColor = vec4(vTint, glass ? mix(0.55, 0.94, uDusk) : railGlass ? 0.4 : 1.0);
        if (vTone < 0.5) diffuseColor.rgb *= mix(0.84, 1.0, smoothstep(0.0, 1.2, vAbove));`)
      .replace('#include <emissivemap_fragment>', `
        if (glass) totalEmissiveRadiance += vec3(1.0, 0.56, 0.17) * 2.1 * smoothstep(vSeed * 0.6, vSeed * 0.6 + 0.35, uDusk);
        else if (vTone > 5.5 && vTone < 6.5) {
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.045, 0.03), smoothstep(0.0, 0.3, vUp));
        }
        else if (vTone > 6.5 && !railGlass) totalEmissiveRadiance += vTint * vec3(1.0, 0.7, 0.4) * 0.35 * uDusk;`);
  };
  const depth = new THREE.MeshDepthMaterial();
  depth.onBeforeCompile = move;
  const mesh = new THREE.Mesh(boxGeometry(house.boxes), solid);
  mesh.customDepthMaterial = depth;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;

  const lines = new THREE.LineSegments(
    edgeGeometry(house.edges),
    new THREE.ShaderMaterial({
      uniforms: fx,
      transparent: true,
      depthWrite: false,
      vertexShader: `${GROW}
        attribute vec2 aMid; attribute vec4 aAnim; attribute vec2 aGrow; attribute float aFrom;
        void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(growPart(position, aMid, aAnim, aGrow, aFrom), 1.0); }`,
      fragmentShader: 'uniform float uDusk; void main() { gl_FragColor = vec4(0.25, 0.20, 0.16, mix(0.55, 0.25, uDusk)); }',
    })
  );
  lines.frustumCulled = false;
  lines.renderOrder = 2;
  return [mesh, lines];
}

function roundedRect(w, h, r) {
  const s = new THREE.Shape();
  s.moveTo(-w / 2 + r, -h / 2);
  s.lineTo(w / 2 - r, -h / 2).absarc(w / 2 - r, -h / 2 + r, r, -Math.PI / 2, 0);
  s.lineTo(w / 2, h / 2 - r).absarc(w / 2 - r, h / 2 - r, r, 0, Math.PI / 2);
  s.lineTo(-w / 2 + r, h / 2).absarc(-w / 2 + r, h / 2 - r, r, Math.PI / 2, Math.PI);
  s.lineTo(-w / 2, -h / 2 + r).absarc(-w / 2 + r, -h / 2 + r, r, Math.PI, Math.PI * 1.5);
  return s;
}

/** The baseboard the model stands on, ruled like drawing paper, with the road along the front. */
function makeBoard(plot) {
  const group = new THREE.Group();
  const [w, d] = [24.6, 17.4];
  const cx = 1.6;
  const slab = new THREE.ExtrudeGeometry(roundedRect(w, d, 1.6), { depth: 0.5, bevelEnabled: true, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 4, curveSegments: 20 });
  const paper = document.createElement('canvas');
  paper.width = paper.height = 256;
  const c = paper.getContext('2d');
  c.fillStyle = '#cbc8c3';
  c.fillRect(0, 0, 256, 256);
  c.strokeStyle = 'rgba(70,62,55,.17)';
  for (let i = 0; i <= 4; i++) {
    c.lineWidth = i % 4 ? 1.5 : 4;
    c.beginPath();
    c.moveTo(i * 64, 0);
    c.lineTo(i * 64, 256);
    c.moveTo(0, i * 64);
    c.lineTo(256, i * 64);
    c.stroke();
  }
  const map = new THREE.CanvasTexture(paper);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(0.328, 0.328); // one bold square is ten feet
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const board = new THREE.Mesh(slab, [new THREE.MeshStandardMaterial({ map, roughness: 0.95 }), new THREE.MeshStandardMaterial({ color: 0x8b6b50, roughness: 0.8 })]);
  board.rotation.x = -Math.PI / 2;
  board.position.set(cx, -0.632, 0);
  board.receiveShadow = true;
  group.add(board);

  const road = new THREE.Mesh(new THREE.PlaneGeometry(2.7, d - 0.2), new THREE.MeshStandardMaterial({ color: 0x8d8780, roughness: 1 }));
  road.rotation.x = -Math.PI / 2;
  road.position.set(plot[1] + 2.45, 0.004, 0);
  road.receiveShadow = true;
  group.add(road);
  for (let i = 0; i < 7; i++) {
    const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 1.3), new THREE.MeshBasicMaterial({ color: 0xf0ebe4 }));
    dash.rotation.x = -Math.PI / 2;
    dash.position.set(plot[1] + 2.45, 0.01, -6.9 + i * 2.3);
    group.add(dash);
  }
  return group;
}

const TREES = [[-9.9, -7.3, 1.1], [-10.1, 0.6, 0.85], [-9.6, 7.4, 1.2], [-3.2, 7.4, 0.85], [3.4, 7.4, 1], [9.9, 7.5, 0.7], [-2.6, -7.4, 0.9], [4.6, -7.4, 0.75]];

function makeTrees() {
  const leaf = new THREE.MeshStandardMaterial({ color: 0x98a083, roughness: 1 });
  const bark = new THREE.MeshStandardMaterial({ color: 0x8a6a4c, roughness: 1 });
  const ball = new THREE.IcosahedronGeometry(1, 3);
  const trunk = new THREE.CylinderGeometry(0.07, 0.11, 1.6, 8);
  return TREES.map(([x, z, s], i) => {
    const tree = new THREE.Group();
    const stem = new THREE.Mesh(trunk, bark);
    stem.position.y = 0.8;
    tree.add(stem);
    for (const [bx, by, bz, r] of [[0, 2.3, 0, 1], [0.62, 1.95, 0.25, 0.66], [-0.5, 1.9, -0.35, 0.7], [0.05, 3, 0.12, 0.62]]) {
      const b = new THREE.Mesh(ball, leaf);
      b.position.set(bx, by, bz);
      b.scale.setScalar(r);
      tree.add(b);
    }
    tree.traverse((o) => (o.castShadow = o.receiveShadow = true));
    tree.position.set(x, 0, z);
    tree.rotation.y = i * 1.7;
    tree.userData.size = s * 0.82;
    tree.userData.at = i * 0.35;
    return tree;
  });
}

function makeCar() {
  const car = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color: 0xb9b2a8, roughness: 0.35, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x35302c, roughness: 0.25 });
  const slice = (points, width, material, bevel) => {
    const s = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
    const g = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 4 });
    g.translate(0, 0, -(width - bevel * 2) / 2);
    return new THREE.Mesh(g, material);
  };
  car.add(slice([[-1.85, 0.38], [1.85, 0.38], [1.88, 0.72], [0.95, 0.86], [-1.75, 0.88], [-1.9, 0.7]], 1.62, paint, 0.1));
  car.add(slice([[-1.5, 0.9], [0.85, 0.9], [0.2, 1.36], [-1.2, 1.38]], 1.42, dark, 0.08));
  car.add(slice([[-1.12, 1.4], [0.16, 1.38], [0.1, 1.44], [-1.06, 1.46]], 1.36, paint, 0.05));
  const tyre = new THREE.CylinderGeometry(0.33, 0.33, 0.2, 24);
  for (const x of [-1.15, 1.15]) {
    for (const z of [-0.72, 0.72]) {
      const wheel = new THREE.Mesh(tyre, dark);
      wheel.rotation.x = Math.PI / 2;
      wheel.position.set(x, 0.33, z);
      car.add(wheel);
    }
  }
  car.traverse((o) => (o.castShadow = o.receiveShadow = true));
  return car;
}

/** How long the house goes on swaying after the last movement. */
const SWAY_MS = 6000;

const ease = (k) => k * k * (3 - 2 * k);
const clamp01 = (v) => Math.min(1, Math.max(0, v));

/**
 * Puts the house in `host`. Resolves once the first picture is on screen.
 * `goal` is what the house moves towards: how much is built (t, in construction seconds), how far the
 * floors are pulled apart (lift, 0 to 1), how dark it is (dusk, 0 to 1), and where the camera stands.
 */
export async function createHouse(host, { goal: first = {}, start = {}, sway = 0.5, drag = null } = {}) {
  const house = await fetch('/assets/site/house.json', { cache: 'no-cache' }).then((r) => {
    if (!r.ok) throw new Error('The model did not load.');
    return r.json();
  });
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.debug.checkShaderErrors = false; // asking for them makes the page wait for the graphics chip
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.append(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 200);
  const fx = { uTime: { value: 0 }, uLift: { value: 0 }, uDusk: { value: 0 }, uSlab: { value: new THREE.Vector3(...house.slabAt, house.slab) } };
  scene.add(...makeParts(house, fx), makeBoard(house.plot));
  const trees = makeTrees();
  const car = makeCar();
  scene.add(...trees, car);

  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.position.set(16, 24, -13);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 17, bottom: -17, near: 5, far: 70 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  sun.shadow.radius = 5;
  const sky = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
  const lamps = [[6.4, 2.2, -1.4, 26], [2, 5.8, -0.4, 20], [-1, 1.7, -3, 10]].map(([x, y, z, power]) => {
    const lamp = new THREE.PointLight(0xffa64d, 0, 12, 1.8);
    lamp.position.set(x, y, z);
    lamp.userData.power = power;
    return lamp;
  });
  scene.add(sun, sky, ...lamps);
  const dayTo = (a, b) => [new THREE.Color(a), new THREE.Color(b)];
  const [sunDay, sunDusk] = dayTo(0xfff6ea, 0xc9b6a6);
  const [skyDay, skyDusk] = dayTo(0xf3efe9, 0x9a8c82);
  const [groundDay, groundDusk] = dayTo(0xaca8a2, 0x45413d);

  const goal = { t: house.total, lift: 0, dusk: 0, az: 0.62, el: 0.4, dist: 36, y: 2.4, shift: 0, rise: 0, ...first };
  const now = { ...goal, ...(still ? {} : start) };
  let turn = 0;
  let clock = 0;
  let pull = 0;
  let seen = true;
  let before = 0;
  let shadowOf = '';
  let resting = false;
  let swing = 1;
  let awakeUntil = performance.now() + SWAY_MS;
  const load = new PictureLoad(
    readDevice(renderer, { width: host.clientWidth, height: host.clientHeight }),
    () => resize(),
  );
  const target = new THREE.Vector3();
  const mix = (into, a, b, k) => into.copy(a).lerp(b, k);

  function resize() {
    const { clientWidth: w, clientHeight: h } = host;
    if (!w || !h) return;
    renderer.setPixelRatio(resting ? load.full : load.ratio);
    renderer.setSize(w, h);
    camera.aspect = w / h;
  }

  function draw() {
    fx.uTime.value = now.t;
    fx.uLift.value = now.lift * 5.4;
    fx.uDusk.value = now.dusk;
    const done = clamp01((now.t - house.total + 4) / 4);
    for (const tree of trees) {
      const k = ease(clamp01((now.t - 24 - tree.userData.at) / 2.4));
      tree.scale.setScalar(Math.max(0.001, k * tree.userData.size));
    }
    const drive = 1 - (1 - done) ** 3;
    car.visible = done > 0.01;
    car.position.set(THREE.MathUtils.lerp(house.plot[1] + 3, house.car.cxM, drive), 0.02, house.car.czM);
    car.rotation.y = Math.PI;

    sun.intensity = THREE.MathUtils.lerp(3.3, 0.75, now.dusk);
    sky.intensity = THREE.MathUtils.lerp(1.9, 1.15, now.dusk);
    mix(sun.color, sunDay, sunDusk, now.dusk);
    mix(sky.color, skyDay, skyDusk, now.dusk);
    mix(sky.groundColor, groundDay, groundDusk, now.dusk);
    for (const lamp of lamps) lamp.intensity = lamp.userData.power * now.dusk * done * (1 - now.lift);

    // A tall, narrow window needs the camera further back to fit the same board.
    const dist = now.dist * Math.max(1, 1.22 / Math.max(0.4, camera.aspect * (1 - Math.abs(now.shift))));
    const az = now.az + turn + pull;
    target.set(0.9, now.y + now.lift * 4.4, 0);
    camera.position.set(target.x + Math.cos(az) * Math.cos(now.el) * dist, target.y + Math.sin(now.el) * dist, -Math.sin(az) * Math.cos(now.el) * dist);
    camera.lookAt(target);
    const { clientWidth: w, clientHeight: h } = host;
    camera.setViewOffset(w, h, -w * now.shift * 0.5, -h * now.rise * 0.5, w, h);

    const key = `${now.t.toFixed(2)} ${now.lift.toFixed(3)}`;
    if (key !== shadowOf) {
      shadowOf = key;
      renderer.shadowMap.needsUpdate = true;
    }
    renderer.render(scene, camera);
  }

  /** Still on the way to where it should stand? */
  const moving = () => held || Math.abs(pull) > 0.004 || Object.keys(goal).some((k) => Math.abs(goal[k] - now[k]) > (k === 't' ? 0.01 : 0.002));

  /** One last picture, as sharp as the screen, and then nothing is drawn until something changes. */
  function rest() {
    resting = true;
    resize();
    draw();
    run();
  }

  function wake() {
    awakeUntil = performance.now() + SWAY_MS;
    if (!resting) return;
    resting = false;
    before = 0;
    resize();
    draw();
    run();
  }

  function frame(ms) {
    const gone = before ? ms - before : 16;
    before = ms;
    if (load.asking) load.hear(gone);
    else load.measure(gone);
    if (load.asking) return;
    const dt = Math.min(0.1, gone / 1000);
    for (const key of Object.keys(goal)) {
      if (key === 't') continue;
      now[key] += (goal[key] - now[key]) * (1 - Math.exp(-dt * 4.2));
    }
    const gap = goal.t - now.t;
    const pace = api.pace ? Math.min(Math.abs(gap), api.pace * dt) * Math.sign(gap) : gap * (1 - Math.exp(-dt * 6));
    now.t += pace;
    if (!held) {
      // Swings slowly from side to side, so the front of the house is always in view.
      swing += ((ms < awakeUntil ? 1 : 0) - swing) * (1 - Math.exp(-dt * 1.6));
      clock += dt * 0.24 * swing;
      turn += (Math.sin(clock) * sway * api.sway * swing - turn) * (1 - Math.exp(-dt * 2.4));
      pull *= Math.exp(-dt * 0.35);
    }
    if (moving()) awakeUntil = ms + SWAY_MS;
    else if (swing < 0.02 && Math.abs(turn) < 0.004) return rest(); // facing the front again
    return draw();
  }

  const run = () => renderer.setAnimationLoop(seen && !document.hidden && !still && !resting ? frame : null);
  let held = false;
  if (drag) {
    let from = 0;
    drag.addEventListener('pointerdown', (e) => {
      if (e.button || e.target.closest('a, button, input, label, h1, h2, p')) return;
      held = true;
      wake();
      from = e.clientX;
      drag.classList.add('is-held');
    });
    addEventListener('pointermove', (e) => {
      if (!held) return;
      pull -= (e.clientX - from) * 0.006;
      from = e.clientX;
      if (still) draw();
    });
    for (const end of ['pointerup', 'pointercancel']) {
      addEventListener(end, () => {
        held = false;
        drag.classList.remove('is-held');
      });
    }
  }

  const api = {
    total: house.total,
    goal,
    now,
    /** Goes straight to a view and draws it once. */
    jump(next) {
      Object.assign(goal, next);
      Object.assign(now, goal);
      draw();
    },
    /** Construction seconds per second, or 0 to follow the goal closely. */
    pace: 0,
    /** 1 to swing gently, 0 to hold the exact angle asked for. */
    sway: 1,
    set(next) {
      if (still) this.jump(next);
      else {
        Object.assign(goal, next);
        if (moving()) wake();
      }
    },
  };

  new ResizeObserver(() => {
    resize();
    if (host.clientWidth) draw();
  }).observe(host);
  new IntersectionObserver(([e]) => {
    seen = e.isIntersecting;
    run();
  }).observe(host);
  document.addEventListener('visibilitychange', run);
  resize();
  await renderer.compileAsync(scene, camera);
  if (still) Object.assign(now, goal);
  draw();
  load.listen();
  run();
  return api;
}
