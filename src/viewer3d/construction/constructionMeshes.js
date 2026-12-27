/**
 * Draws the construction model with one instanced draw call for every solid part and one for all
 * outline edges. Growth happens in the vertex shader from a single time uniform, so a frame costs
 * the same however many walls are moving.
 */

import * as THREE from '../../vendor/three/three.module.js';
import { TONE } from './constructionModel.js';

/** Shared by the box, edge and shadow shaders so they always move together. */
const GROW_GLSL = `
  uniform float uTime;
  vec3 growPart(vec3 p, vec2 mid, vec3 anim, vec2 grow, float appearsAt) {
    float k = clamp((uTime - anim.x) / anim.y, 0.0, 1.0);
    if (k <= 0.0) return vec3(mid.x, grow.x, mid.y);
    k = k * k * k * (k * (k * 6.0 - 15.0) + 10.0);
    if (anim.z < 0.5) {
      float top = grow.x + grow.y * k;
      if (appearsAt > top - 0.0005 && k < 1.0) return vec3(mid.x, grow.x, mid.y);
      p.y = min(p.y, top);
    } else if (anim.z < 1.5) {
      p.xz = mid + (p.xz - mid) * k;
      p.y += (1.0 - k) * 0.9;
    } else if (anim.z < 2.5) {
      p.x = mid.x + (p.x - mid.x) * k;
    } else {
      p.z = mid.y + (p.z - mid.y) * k;
    }
    return p;
  }
`;

/** True where the finished house has already taken over. */
const CUT_GLSL = `
  uniform float uCutY;
  uniform float uCutR;
  uniform vec2 uMid;
  bool taken(vec3 p) { return p.y < uCutY && distance(p.xz, uMid) < uCutR; }
`;

const BOX_ATTRIBUTES = `
  attribute vec3 iCentre;
  attribute vec3 iSize;
  attribute vec3 iAnim;
  attribute vec2 iGrow;
  attribute float iTone;
  varying vec3 vPart;
  varying float vTone;
  varying float vAbove;
`;

const BOX_BEGIN = `
  vec3 whole = iCentre + position * iSize;
  vec3 transformed = growPart(whole, iCentre.xz, iAnim, iGrow, iCentre.y - iSize.y * 0.5);
  vPart = transformed;
  vTone = iTone;
  vAbove = transformed.y - iGrow.x;
`;

function boxGeometry(boxes) {
  // Glass last, so what stands behind it is already drawn.
  const list = [...boxes].sort((a, b) => (a.tone === TONE.GLASS) - (b.tone === TONE.GLASS));
  const unit = new THREE.BoxGeometry(1, 1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = unit.index;
  geo.setAttribute('position', unit.getAttribute('position'));
  geo.setAttribute('normal', unit.getAttribute('normal'));
  const n = list.length;
  const centre = new Float32Array(n * 3);
  const size = new Float32Array(n * 3);
  const anim = new Float32Array(n * 3);
  const grow = new Float32Array(n * 2);
  const tone = new Float32Array(n);
  list.forEach((b, i) => {
    centre.set([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2], i * 3);
    size.set([b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0], i * 3);
    anim.set([b.start, b.dur, b.motion], i * 3);
    grow.set([b.base, b.height], i * 2);
    tone[i] = b.tone;
  });
  geo.setAttribute('iCentre', new THREE.InstancedBufferAttribute(centre, 3));
  geo.setAttribute('iSize', new THREE.InstancedBufferAttribute(size, 3));
  geo.setAttribute('iAnim', new THREE.InstancedBufferAttribute(anim, 3));
  geo.setAttribute('iGrow', new THREE.InstancedBufferAttribute(grow, 2));
  geo.setAttribute('iTone', new THREE.InstancedBufferAttribute(tone, 1));
  geo.instanceCount = n;
  return geo;
}

function edgeGeometry(edges) {
  const n = edges.length * 2;
  const pos = new Float32Array(n * 3);
  const mid = new Float32Array(n * 2);
  const anim = new Float32Array(n * 3);
  const grow = new Float32Array(n * 2);
  const appears = new Float32Array(n);
  edges.forEach((e, i) => {
    [e.a, e.b].forEach((p, j) => {
      const v = i * 2 + j;
      pos.set(p, v * 3);
      mid.set([e.cx, e.cz], v * 2);
      anim.set([e.start, e.dur, e.motion], v * 3);
      grow.set([e.base, e.height], v * 2);
      appears[v] = e.minY;
    });
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aMid', new THREE.BufferAttribute(mid, 2));
  geo.setAttribute('aAnim', new THREE.BufferAttribute(anim, 3));
  geo.setAttribute('aGrow', new THREE.BufferAttribute(grow, 2));
  geo.setAttribute('aAppears', new THREE.BufferAttribute(appears, 1));
  return geo;
}

/**
 * @param {{boxes: object[], edges: object[]}} model
 * @param {object} fx uniforms shared by the whole show
 */
export function createConstructionMeshes(model, fx) {
  const group = new THREE.Group();
  group.name = 'construction_model';

  const solid = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 0.94, metalness: 0, envMapIntensity: 0.75,
    transparent: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  });
  solid.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, fx);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GROW_GLSL}\n${BOX_ATTRIBUTES}`)
      .replace('#include <begin_vertex>', BOX_BEGIN);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        ${CUT_GLSL}
        uniform float uSolid;
        uniform float uPrint;
        uniform sampler2D uPlan;
        uniform mat3 uPlanXf;
        varying vec3 vPart;
        varying float vTone;
        varying float vAbove;`)
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\n if (taken(vPart)) discard;')
      .replace('#include <color_fragment>', `
        vec3 tint = vec3(0.86, 0.87, 0.87);
        float see = uSolid;
        if (vTone > 4.5) {
          tint = vec3(0.74, 0.77, 0.78);
          // The plan stays printed on the slab, so each wall is seen to rise from its own line.
          vec3 upFace = normalize(cross(dFdx(vPart), dFdy(vPart)));
          if (abs(upFace.y) > 0.9) {
            vec2 uv = (uPlanXf * vec3(vPart.xz, 1.0)).xy;
            float ink = 1.0 - dot(texture2D(uPlan, uv).rgb, vec3(0.299, 0.587, 0.114));
            tint = mix(tint, vec3(0.045, 0.16, 0.27), clamp(ink * 1.15, 0.0, 0.9) * uPrint);
          }
        } else if (vTone > 3.5) { tint = vec3(0.42, 0.66, 0.82); see *= 0.5; }
        else if (vTone > 2.5) { tint = vec3(0.50, 0.33, 0.20); }
        else if (vTone > 1.5) { tint = vec3(0.20, 0.27, 0.32); }
        else if (vTone > 0.5) { tint = vec3(0.66, 0.69, 0.70); }
        else { tint *= mix(0.80, 1.0, smoothstep(0.0, 1.1, vAbove)); }
        diffuseColor = vec4(tint, see);`);
  };

  const depth = new THREE.MeshDepthMaterial();
  depth.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, fx);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${GROW_GLSL}\n${BOX_ATTRIBUTES}`)
      .replace('#include <begin_vertex>', BOX_BEGIN);
  };

  const parts = new THREE.Mesh(boxGeometry(model.boxes), solid);
  parts.customDepthMaterial = depth;
  parts.castShadow = true;
  parts.receiveShadow = true;
  parts.frustumCulled = false; // bounds are those of a unit cube; the real size lives in the shader
  group.add(parts);

  const ink = new THREE.ShaderMaterial({
    uniforms: { ...fx, uInkColour: { value: new THREE.Color(0x2a6190).convertLinearToSRGB() } },
    transparent: true,
    depthWrite: false,
    vertexShader: `
      ${GROW_GLSL}
      attribute vec2 aMid;
      attribute vec3 aAnim;
      attribute vec2 aGrow;
      attribute float aAppears;
      varying vec3 vPart;
      void main() {
        vPart = growPart(position, aMid, aAnim, aGrow, aAppears);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(vPart, 1.0);
      }`,
    fragmentShader: `
      ${CUT_GLSL}
      uniform vec3 uInkColour;
      uniform float uEdges;
      varying vec3 vPart;
      void main() {
        if (taken(vPart)) discard;
        gl_FragColor = vec4(uInkColour, uEdges);
      }`,
  });
  const lines = new THREE.LineSegments(edgeGeometry(model.edges), ink);
  lines.frustumCulled = false;
  lines.renderOrder = 2;
  group.add(lines);

  return {
    group,
    parts,
    lines,
    dispose() {
      parts.geometry.dispose();
      lines.geometry.dispose();
      solid.dispose();
      depth.dispose();
      ink.dispose();
    },
  };
}
