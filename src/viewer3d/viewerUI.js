/**
 * ViewerUI — clean, adaptive 3D house viewer for phones, tablets and computers.
 *
 * Pipeline:
 *   Existing 2D Floor Plan → adaptFloorPlanTo3D
 *   → made by the server with Blender (house.glb, rooms/*.glb, preview.png, manifest.json),
 *     or, where it has no Blender, by this browser from the same rules (webhouse/)
 *   → interactive viewer
 *
 * Visitors never need anything but a browser.
 */

import * as THREE from '../vendor/three/three.module.js';
import { formatDims, formatArea, formatLength } from '../engine/config/units.js';
import { adaptFloorPlanTo3D } from './floorPlanDataAdapter.js';
import { validate3DSceneData } from './geometryValidator3d.js';
import { generateBlenderModel } from './blenderApiClient.js';
import { GltfHouseLoader, buildingBoxFor, disposeGltfTree } from './gltfHouseLoader.js';
import { CameraController, FOV, houseOutline, houseView } from './cameraController.js';
import { CinematicPreview } from './cinematicPreview.js';
import { FloorVisibilityController } from './floorVisibilityController.js';
import { RoomExplorer } from './roomExplorer.js';
import { RoomLabels, clearSpot, createRoomLabel, layoutLabels, roomLabelText, roomSizeText } from './roomLabels.js';
import { RoomReflections, setBakedLevels } from './bakedLight.js';
import { PictureLoad, readDevice } from './pictureLoad.js';
import { WalkthroughController } from './walkthroughController.js';
import { ConstructionShow } from './construction/constructionShow.js';
import { ConstructionPanel } from './construction/constructionPanel.js';
import { createSkyTexture } from './construction/skyBackdrop.js';

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function hasWebGL() {
  try {
    const c = document.createElement('canvas');
    return Boolean(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl')));
  } catch {
    return false;
  }
}

const whenQuiet = (f) => (window.requestIdleCallback ? window.requestIdleCallback(f, { timeout: 2500 }) : setTimeout(f, 600));

/** Lets the page show what it has and answer a tap before the next piece of work. */
const breathe = () => new Promise((done) => {
  const late = setTimeout(done, 80); // a hidden tab gets no frames
  requestAnimationFrame(() => setTimeout(() => { clearTimeout(late); done(); }));
});

function isMobileOrTouchDevice() {
  if (typeof window === 'undefined') return false;
  const coarse = window.matchMedia?.('(pointer: coarse)')?.matches;
  const narrow = Math.min(window.innerWidth || 1024, window.innerHeight || 768) < 640;
  return Boolean(coarse || narrow);
}

function formatRoomDims(room, unit) {
  if (room.isMergedShape) return `Open/L (${formatArea(room.areaSqFt, unit)})`;
  return formatDims(room.bbox.wFt, room.bbox.dFt, unit);
}

/** Pictures drawn by the processor instead of a graphics chip are too slow for a moving scene. */
function drawsWithoutGraphicsChip(renderer) {
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return /swiftshader|llvmpipe|software|basic render/i.test(String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : ''));
}

/** Dimension line painted on the ground along one plot edge, e.g. |<--- 30' --->|. */
function createPlotDimension(lengthM, label, labelAt = 0.5) {
  const depthM = 1.25;
  const pxPerM = Math.min(110, 2048 / lengthM);
  const c = document.createElement('canvas');
  c.width = Math.round(lengthM * pxPerM);
  c.height = Math.round(depthM * pxPerM);
  const g = c.getContext('2d');
  const mid = c.height / 2;
  const cap = c.height * 0.3;
  g.font = `700 ${Math.round(c.height * 0.8)}px "Segoe UI", system-ui, sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const half = g.measureText(label).width / 2 + c.height * 0.3;
  const cx = c.width * labelAt;
  const paint = () => {
    g.beginPath();
    for (const [x0, x1] of [[4, cx - half], [c.width - 4, cx + half]]) {
      const s = Math.sign(x1 - x0);
      g.moveTo(x0, mid - cap);
      g.lineTo(x0, mid + cap);
      g.moveTo(x1, mid);
      g.lineTo(x0, mid);
      g.moveTo(x0 + s * cap, mid - cap * 0.6);
      g.lineTo(x0, mid);
      g.lineTo(x0 + s * cap, mid + cap * 0.6);
    }
    g.stroke();
  };
  g.strokeStyle = 'rgba(20,28,32,0.55)';
  g.lineWidth = c.height * 0.13;
  paint();
  g.lineWidth = c.height * 0.16;
  g.strokeText(label, cx, mid);
  g.strokeStyle = '#ffffff';
  g.fillStyle = '#ffffff';
  g.lineWidth = c.height * 0.07;
  paint();
  g.fillText(label, cx, mid);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(lengthM, depthM),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false })
  );
  mesh.rotation.x = -Math.PI / 2;
  const holder = new THREE.Group();
  holder.add(mesh);
  return holder;
}

const icon = (d) => `<svg class="v3d-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">${d}</svg>`;
const ICONS = {
  play: icon('<path d="M4.5 2.8v10.4a.6.6 0 0 0 .9.5l8.2-5.2a.6.6 0 0 0 0-1L5.4 2.3a.6.6 0 0 0-.9.5z" fill="currentColor"/>'),
  pause: icon('<path d="M4 2.5h2.6v11H4zM9.4 2.5H12v11H9.4z" fill="currentColor"/>'),
  replay: icon('<path d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5M4.6 1.9v2.8h2.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'),
};

/** Light settings for a house whose soft light was computed in Blender. */
const LOOKS = {
  day: {
    sun: 2.7, sunColor: 0xfff0d8, hemi: 0.66, day: 1, dayTint: [1, 1, 1], lamps: 0.45, dusk: 0,
    fog: 0xdfe8ec, roomBackground: 0xeef3f8, exposure: { house: 0.98, room: 1.05, walkthrough: 1.15 },
  },
  evening: {
    sun: 0.42, sunColor: 0xd2cfe0, hemi: 0.2, day: 0.13, dayTint: [0.86, 0.93, 1.16], lamps: 1.35, dusk: 1,
    outside: 0.34, outsideTint: [0.95, 0.96, 1.12], // blue hour: the sky still lights the street when the rooms already need lamps
    fog: 0x3d4a66, roomBackground: 0x232b3b, exposure: { house: 2.1, room: 1.45, walkthrough: 1.45 },
  },
};

/** A house that the server has stored arrives sooner than this. */
const STORED_WITHIN_MS = 1200;

/** The field of view last used, kept in memory for as long as the same project is being viewed. */
const lastView = { project: null, candidate: null, fov: FOV.initial };

export class Viewer3DModal {
  constructor() {
    this.el = null;
    this.mode = 'house'; // 'house' | 'gallery' | 'room' | 'walkthrough'
    this.unit = 'ft';
    this.candidate = null;
    this.sceneData = null;
    this.manifest = null;
    this.gltfLoader = null;
    this.houseScene = null;
    this.houseBuild = null;
    this.renderer = null;
    this.camCtrl = null;
    this.floorVis = null;
    this.roomExplorer = null;
    this.walkCtrl = null;
    this.preview = null;           // the walkthrough that plays by itself
    this.labels = null;            // room names and sizes
    this._roomLabel = null;
    this.rafId = null;
    this._lastTime = 0;
    this._isMobile = false;
    this._sidebarOpen = false;
    this._abortCtrl = null;
    this._disposed = false;
    this._contextLost = false;
    this._envRT = null;
    this._sunLight = null;
    this._hemi = null;
    this._extraLights = [];
    this._reflections = null;
    this.timeOfDay = 'day';
    this._roomLoadSeq = 0;
    this._raycaster = new THREE.Raycaster();
    this._ndc = new THREE.Vector2();
    this._ptrDownPos = null;
    this._resizeObserver = null;
    this._canvasEl = null;
    this.show = null;              // the construction animation, while it plays
    this.handover = null;          // how the user ended it early, if they did
    this._buildPanel = null;
    this._shownPlans = new WeakSet();
    // Touching the finished house during its last turn hands it over at once.
    this._onGrab = () => {
      if (this.show?.houseShown) this._skipConstruction('keep');
      this._yieldPreview();
    };
    this._onCanvasPointerDown = (e) => {
      this._ptrDownPos = { x: e.clientX, y: e.clientY };
    };
    this._onCanvasPointerUp = (e) => {
      if (!this._ptrDownPos) return;
      const dist = Math.hypot(e.clientX - this._ptrDownPos.x, e.clientY - this._ptrDownPos.y);
      this._ptrDownPos = null;
      if (dist > 6) return;
      this._handleWindowToggleClick(e.clientX, e.clientY);
    };
    this._onContextLost = (e) => {
      e.preventDefault();
      this._contextLost = true;
      this._stopLoop();
      if (this.isOpen) {
        this._showStatus(
          '3D Display Interrupted',
          'WebGL graphics context was lost. Waiting for your device to restore it automatically…',
          { showClose: true, loading: true }
        );
      }
    };
    this._onContextRestored = () => {
      this._contextLost = false;
      if (!this.isOpen || !this.renderer || this._disposed) return;
      this._envDusk = null; // lost with the context
      this._rebuildEnvironment();
      this._applyLook(); // captured reflections were lost with the context
      this._hideStatus();
      this._startLoop();
    };
    this._onVisibilityChange = () => {
      if (document.hidden) {
        this._stopLoop();
      } else if (this.isOpen && this.renderer && !this._disposed && !this._contextLost) {
        this._startLoop();
      }
    };
    this._onEsc = (e) => {
      if (e.key === 'Escape' && this.el && !this.el.hidden) {
        if (this.mode === 'walkthrough') this._switchMode('house');
      }
    };
    if (typeof window !== 'undefined') {
      try {
        Object.defineProperty(window, '__V3D_STATS__', {
          configurable: true,
          get: () => this.getDiagnostics(),
        });
      } catch { /* ignore non-configurable host */ }
    }
  }

  getDiagnostics() {
    const info = this.renderer?.info;
    return {
      isOpen: this.isOpen,
      rafActive: this.rafId !== null,
      contextLost: this._contextLost,
      mode: this.mode,
      floorCount: this.sceneData?.floorCount ?? 0,
      roomsLoaded: this.roomExplorer?.currentRoomModel ? 1 : 0,
      thumbnailsCached: this.roomExplorer?._thumbnails?.size ?? 0,
      rendererInfo: {
        calls: info?.render?.calls ?? 0,
        triangles: info?.render?.triangles ?? 0,
        geometries: info?.memory?.geometries ?? 0,
        textures: info?.memory?.textures ?? 0,
      },
    };
  }

  get isOpen() {
    return Boolean(this.el && !this.el.hidden);
  }

  _ensureDOM() {
    if (this.el) return;
    const div = document.createElement('div');
    div.id = 'viewer3dOverlay';
    div.className = 'viewer3d-overlay';
    div.hidden = true;
    div.innerHTML = `
      <header class="v3d-topbar">
        <div class="v3d-brand">
          <button id="v3dBack2d" class="v3d-btn" type="button">Back<span class="v3d-hide-xs"> to plan</span></button>
          <button id="v3dMenuBtn" class="v3d-btn v3d-mobile-only" type="button" aria-expanded="false">Rooms</button>
          <div class="v3d-title-wrap">
            <div id="v3dTitle" class="v3d-title">3D House Studio</div>
            <div id="v3dSubtitle" class="v3d-subtitle"></div>
          </div>
        </div>
        <div class="v3d-nav-group v3d-mode-tabs" role="tablist">
          <button id="v3dModeHouse" class="v3d-btn active" type="button">House</button>
          <button id="v3dModeGallery" class="v3d-btn" type="button">Rooms one by one</button>
          <button id="v3dModeWalk" class="v3d-btn" type="button">Walkthrough</button>
        </div>
      </header>

      <div class="v3d-body">
        <div id="v3dSidebarBackdrop" class="v3d-sidebar-backdrop" hidden></div>
        <aside id="v3dSidebar" class="v3d-sidebar">
          <div id="v3dFloorsSection">
            <h4 class="v3d-section-title">Floors</h4>
            <div id="v3dFloorBtns" class="v3d-pill-grid"></div>
          </div>
          <div>
            <h4 class="v3d-section-title">Display</h4>
            <div class="v3d-toggle-list">
              <label class="v3d-toggle"><input id="v3dChkRoof" type="checkbox" checked /><span>Roof</span></label>
              <label class="v3d-toggle"><input id="v3dChkFurn" type="checkbox" checked /><span>Furniture</span></label>
              <label id="v3dExplodeWrap" class="v3d-toggle"><input id="v3dChkExplode" type="checkbox" /><span>Lift floors apart</span></label>
            </div>
          </div>
          <div id="v3dTimeSection">
            <h4 class="v3d-section-title">Time of day</h4>
            <div class="v3d-choice" role="group" aria-label="Time of day">
              <button class="v3d-btn" data-time="day" type="button">Day</button>
              <button class="v3d-btn" data-time="evening" type="button">Evening</button>
            </div>
          </div>
          <div id="v3dFovSection" class="v3d-fov">
            <div class="v3d-fov-hdr">
              <label class="v3d-section-title" for="v3dFov">Field of View (FOV)</label>
              <output id="v3dFovValue" for="v3dFov">${FOV.initial}°</output>
            </div>
            <input id="v3dFov" class="v3d-slider" type="range" min="${FOV.min}" max="${FOV.max}" step="0.5" value="${FOV.initial}" />
            <div class="v3d-fov-ends" aria-hidden="true"><span>${FOV.min}°</span><span>${FOV.max}°</span></div>
          </div>
          <div>
            <h4 class="v3d-section-title">Rooms</h4>
            <div id="v3dSidebarRooms"></div>
          </div>
        </aside>

        <main class="v3d-stage">
          <div id="v3dCanvasHost" class="v3d-canvas-host"></div>

          <div class="v3d-compass" title="True North indicator">
            <div id="v3dCompassArrow" class="v3d-compass-arrow">
              <svg viewBox="0 0 40 40" width="44" height="44">
                <polygon points="20,4 25,21 20,17 15,21" fill="#a8243b"/>
                <polygon points="20,36 25,21 20,24 15,21" fill="#9fb0a8"/>
                <text x="20" y="13" text-anchor="middle" font-size="6.5" font-weight="800" fill="#ffffff">N</text>
              </svg>
            </div>
          </div>

          <div id="v3dRoomBanner" class="v3d-room-banner" hidden>
            <div class="v3d-room-banner-top">
              <strong id="v3dRoomName">Room</strong>
              <span id="v3dRoomMeta" class="v3d-room-meta"></span>
            </div>
            <div class="v3d-nav-group">
              <button class="v3d-btn" data-rmode="cutaway" type="button">Cutaway</button>
              <button class="v3d-btn" data-rmode="complete" type="button">Complete Room</button>
              <button class="v3d-btn" data-rmode="interior" type="button">Interior View</button>
              <button class="v3d-btn" data-rmode="top" type="button">Top View</button>
              <span class="v3d-divider"></span>
              <button id="v3dPrevRoom" class="v3d-btn" type="button">Previous</button>
              <button id="v3dNextRoom" class="v3d-btn" type="button">Next</button>
              <button id="v3dBackGallery" class="v3d-btn" type="button">All Rooms</button>
              <button id="v3dBackHouse" class="v3d-btn v3d-btn-primary" type="button">Complete House</button>
            </div>
          </div>

          <div id="v3dWalkHud" class="v3d-walk-hud" hidden>
            <span class="v3d-walk-where"><span id="v3dWalkFloor">Ground Floor</span><strong id="v3dWalkRoom"></strong></span>
            <button id="v3dWalkHelpBtn" class="v3d-help-btn" type="button" title="Show controls" aria-label="Show walkthrough controls">?</button>
            <button id="v3dExitWalk" class="v3d-btn v3d-btn-danger" type="button">Exit<span class="v3d-hide-xs"> Walkthrough</span></button>
          </div>

          <div id="v3dWalkIntro" class="v3d-walk-intro" hidden>
            <p class="v3d-walk-hint-desktop">Walk with W, A, S and D. Drag the mouse to look around. Doors open as you reach them, and a click opens or closes a window.</p>
            <p class="v3d-walk-hint-touch">Walk with the left stick. Drag on the right to look around. Doors open as you reach them, and a tap opens or closes a window.</p>
            <button id="v3dWalkIntroDismiss" class="v3d-btn v3d-btn-primary" type="button">Got it</button>
          </div>

          <div id="v3dWalkLookZone" class="v3d-walk-look-zone" aria-label="Touch look area" hidden>
            <span class="v3d-look-label">Drag to look</span>
          </div>

          <div id="v3dWalkStickWrap" class="v3d-walk-stick-wrap" hidden>
            <div id="v3dWalkStick" class="v3d-walk-stick" title="Drag to walk" aria-label="Movement joystick">
              <span class="v3d-stick-dir v3d-stick-n">▲</span>
              <span class="v3d-stick-dir v3d-stick-s">▼</span>
              <span class="v3d-stick-dir v3d-stick-w">◀</span>
              <span class="v3d-stick-dir v3d-stick-e">▶</span>
              <div id="v3dWalkKnob" class="v3d-walk-knob"></div>
            </div>
          </div>

          <div id="v3dCineFade" class="v3d-cine-fade" aria-hidden="true"></div>
          <div id="v3dCineCaption" class="v3d-cine-caption" hidden>
            <strong id="v3dCineRoom"></strong>
            <span id="v3dCineSize"></span>
          </div>

          <div id="v3dBottomBar" class="v3d-bottom-bar">
            <button id="v3dZoomOut" class="v3d-btn" type="button" aria-label="Zoom out">−</button>
            <button id="v3dZoomIn" class="v3d-btn" type="button" aria-label="Zoom in">+</button>
            <span class="v3d-divider"></span>
            <div class="v3d-cine" role="group" aria-labelledby="v3dCineTitle">
              <span id="v3dCineTitle" class="v3d-cine-title">House walkthrough</span>
              <button id="v3dCinePlay" class="v3d-btn v3d-btn-primary" type="button">${ICONS.play}<span>Play Walkthrough</span></button>
              <button id="v3dCinePause" class="v3d-btn v3d-btn-primary" type="button" hidden>${ICONS.pause}<span>Pause Walkthrough</span></button>
              <button id="v3dCineReplay" class="v3d-btn" type="button" hidden>${ICONS.replay}<span>Replay Walkthrough</span></button>
            </div>
            <div id="v3dCineBar" class="v3d-cine-bar" aria-hidden="true"></div>
          </div>

          <div id="v3dGallery" class="v3d-gallery" hidden></div>

          <div id="v3dStatus" class="v3d-status-overlay" hidden>
            <div class="v3d-status-card">
              <div id="v3dStatusSpinner" class="v3d-spinner" aria-hidden="true" hidden></div>
              <strong id="v3dStatusTitle" style="font-size:17px;">Building your house in 3D…</strong>
              <p id="v3dStatusMsg" style="font-size:14px;color:#52635c;margin:8px 0 12px;"></p>
              <button id="v3dStatusRetry" class="v3d-btn v3d-btn-primary" type="button" hidden>Try again</button>
              <button id="v3dStatusClose" class="v3d-btn" type="button" hidden>Back to plan</button>
            </div>
          </div>
        </main>
      </div>
    `;
    document.body.appendChild(div);
    this.el = div;
    this._buildPanel = new ConstructionPanel(div, { onSkip: () => this._skipConstruction('glide') });
    this._bindEvents();
  }

  _bindEvents() {
    const q = (id) => this.el.querySelector(id);
    q('#v3dBack2d').addEventListener('click', () => this.close());
    q('#v3dMenuBtn').addEventListener('click', () => this._setSidebarOpen(!this._sidebarOpen));
    q('#v3dSidebarBackdrop').addEventListener('click', () => this._setSidebarOpen(false));
    q('#v3dStatusClose').addEventListener('click', () => this.close());
    q('#v3dStatusRetry').addEventListener('click', () => this.open(this.candidate, this.unit));
    for (const type of ['pointerdown', 'wheel']) {
      q('#v3dCanvasHost').addEventListener(type, this._onGrab, { capture: true, passive: true });
    }
    q('#v3dModeHouse').addEventListener('click', () => { this._setSidebarOpen(false); this._switchMode('house'); });
    q('#v3dModeGallery').addEventListener('click', () => { this._setSidebarOpen(false); this._switchMode('gallery'); });
    q('#v3dModeWalk').addEventListener('click', () => { this._setSidebarOpen(false); this._switchMode('walkthrough'); });
    q('#v3dExitWalk').addEventListener('click', () => this._switchMode('house'));
    q('#v3dBackGallery').addEventListener('click', () => this._switchMode('gallery'));
    q('#v3dBackHouse').addEventListener('click', () => this._switchMode('house'));

    q('#v3dWalkHelpBtn').addEventListener('click', () => {
      const intro = q('#v3dWalkIntro');
      if (intro) intro.hidden = !intro.hidden;
    });
    q('#v3dWalkIntroDismiss').addEventListener('click', () => {
      const intro = q('#v3dWalkIntro');
      if (intro) intro.hidden = true;
    });

    this._bindWalkStick();

    q('#v3dCinePlay').addEventListener('click', () => this._playPreview(false));
    q('#v3dCineReplay').addEventListener('click', () => this._playPreview(true));
    q('#v3dCinePause').addEventListener('click', () => this.preview?.pause());
    q('#v3dFov').addEventListener('input', (e) => this._setFov(e.target.value));

    q('#v3dChkRoof').addEventListener('change', (e) => {
      this.floorVis?.setShowRoof(e.target.checked);
      if (!e.target.checked) this._lookInside();
    });
    q('#v3dChkFurn').addEventListener('change', (e) => {
      this.floorVis?.setShowFurniture(e.target.checked);
      this.roomExplorer?.setShowFurniture(e.target.checked);
    });
    q('#v3dChkExplode').addEventListener('change', (e) => {
      this._leavePreviewRoom();
      this.floorVis?.setExploded(e.target.checked);
      if (this.mode === 'house' && this.houseBuild) {
        this._yieldPreview();
        this._frameHouse(false);
      }
    });

    for (const btn of this.el.querySelectorAll('[data-time]')) {
      btn.addEventListener('click', () => {
        this.timeOfDay = btn.dataset.time;
        this._applyLook();
      });
    }
    const zoom = (factor) => {
      this._yieldPreview();
      this.camCtrl?.zoomBy(factor);
    };
    q('#v3dZoomIn').addEventListener('click', () => zoom(0.8));
    q('#v3dZoomOut').addEventListener('click', () => zoom(1.25));

    for (const btn of this.el.querySelectorAll('[data-rmode]')) {
      btn.addEventListener('click', () => {
        if (!this.roomExplorer || !this.camCtrl) return;
        this.roomExplorer.setRoomViewMode(btn.dataset.rmode, this.camCtrl, false);
        this._syncRoomModeButtons();
      });
    }

    q('#v3dPrevRoom').addEventListener('click', () => {
      const id = this.roomExplorer?.getAdjacentRoomId(-1);
      if (id) this._openRoom(id);
    });
    q('#v3dNextRoom').addEventListener('click', () => {
      const id = this.roomExplorer?.getAdjacentRoomId(1);
      if (id) this._openRoom(id);
    });

    const lookZone = q('#v3dWalkLookZone');
    let lzDown = null;
    lookZone.addEventListener('pointerdown', (e) => {
      lzDown = { x: e.clientX, y: e.clientY };
    });
    lookZone.addEventListener('pointerup', (e) => {
      if (!lzDown) return;
      const dist = Math.hypot(e.clientX - lzDown.x, e.clientY - lzDown.y);
      lzDown = null;
      if (dist <= 6) this._handleWindowToggleClick(e.clientX, e.clientY);
    });

    window.addEventListener('keydown', this._onEsc);
    for (const type of ['pointerdown', 'wheel', 'keydown', 'input', 'click']) {
      this.el.addEventListener(type, () => this._wake(), { passive: true, capture: true });
    }
  }

  _showStatus(title, msg, { showClose = false, retry = false, loading = false } = {}) {
    const st = this.el.querySelector('#v3dStatus');
    this.el.querySelector('#v3dStatusTitle').textContent = title;
    this.el.querySelector('#v3dStatusMsg').textContent = msg;
    this.el.querySelector('#v3dStatusClose').hidden = !showClose;
    const spinner = this.el.querySelector('#v3dStatusSpinner');
    if (spinner) spinner.hidden = !loading;
    this.el.querySelector('#v3dStatusRetry').hidden = !retry;
    st.hidden = false;
  }

  _hideStatus() {
    this.el.querySelector('#v3dStatus').hidden = true;
    const spinner = this.el.querySelector('#v3dStatusSpinner');
    if (spinner) spinner.hidden = true;
  }

  _clearStaleMedia() {
    if (!this.el) return;
    const gal = this.el.querySelector('#v3dGallery');
    if (gal) gal.innerHTML = '';
  }

  async open(candidate, unit = 'ft') {
    this._ensureDOM();
    this._disposed = false;
    this._contextLost = false;
    this.unit = unit;
    this._isMobile = isMobileOrTouchDevice();
    this.el.hidden = false;
    document.documentElement.classList.add('v3d-open');
    this._clearStaleMedia();

    this._abortCtrl?.abort();
    this._abortCtrl = new AbortController();
    const signal = this._abortCtrl.signal;

    this._disposeThree();
    this._disposed = false;

    if (!hasWebGL()) {
      this._showStatus(
        'WebGL Not Available',
        'Your browser or device does not appear to support WebGL 3D rendering. Please enable hardware acceleration or try a modern browser.',
        { showClose: true }
      );
      return;
    }

    const left = () => signal.aborted || !this.isOpen || this._disposed;
    let show = null;
    try {
      await breathe();
      if (left()) return;
      this.candidate = candidate;
      this.sceneData = adaptFloorPlanTo3D(candidate);
      const check = validate3DSceneData(this.sceneData, candidate);
      if (!check.valid) {
        this._showStatus(
          '3D Geometry Validation Failed',
          `Cannot generate an inaccurate model: ${check.errors.join(' ')}`,
          { showClose: true }
        );
        return;
      }

      const inp = this.sceneData.input;
      const ob = this.sceneData.envelope?.outerBounds;
      const bldgDims = ob ? ` · Bldg ${formatDims(ob.wFt, ob.dFt, unit)}` : '';
      this.el.querySelector('#v3dTitle').textContent = `${inp.facing.charAt(0).toUpperCase() + inp.facing.slice(1)}-facing ${inp.floors}${inp.bhk ? ` ${inp.bhk} BHK` : ''}`;
      this.el.querySelector('#v3dSubtitle').textContent =
        `Plot ${formatDims(inp.plotWidth, inp.plotLength, unit)}${bldgDims} · ${check.stats.rooms} rooms`;

      this.mode = 'house';
      this._hideStatus();
      await breathe();
      if (left()) return;
      this._initRendererAndScene();
      await breathe();
      if (left()) return;
      this._rebuildEnvironment();
      await breathe();
      if (left()) return;
      this.gltfLoader = new GltfHouseLoader(this.renderer);
      const houseBox = buildingBoxFor(this.sceneData);
      this._fitSunShadowToBounds(houseBox);

      // Each plan is built up once; opening the same plan again goes straight to the house.
      if (!this._shownPlans.has(candidate)) {
        show = this._startConstruction(houseBox);
      } else {
        this._showStatus('Opening your house in 3D…', '', { showClose: true, loading: true });
      }

      const { manifest, webHouse } = await this._makeHouse(signal, ({ stage, status }) => {
        if (!signal.aborted) show?.setServerStage(stage, status);
      });
      if (signal.aborted || !this.isOpen) {
        webHouse?.dispose();
        return;
      }

      this.manifest = manifest;
      this._webHouse = webHouse;
      this.gltfLoader.webHouse = webHouse;
      const build = await this.gltfLoader.loadCompleteHouse(this.manifest, this.sceneData);
      if (signal.aborted || !this.isOpen || this._disposed) {
        disposeGltfTree(build.root);
        return;
      }
      this.houseBuild = build;
      this._addPlotDimensions();
      this._setBakedLevels(); // the reveal must not start with the last house's evening light
      build.root.visible = !show;
      this.houseScene.add(build.root);
      if (show) {
        await show.presentHouse(build.root);
        if (signal.aborted || !this.isOpen || this._disposed) return;
        this._shownPlans.add(candidate);
      }

      const { handover } = this;
      this._stopConstruction();
      this._bindControllersAfterLoad();
      this._applyLook();
      this._applyRendering();
      this._populateFloorAndRoomControls();
      this._switchMode('house', { instant: handover !== 'glide', keepView: handover === 'keep' });
      this._hideStatus();
      this._startLoop();
      const { preview, _reflections: reflections } = this;
      whenQuiet(async () => {
        const still = () => !left() && this.preview === preview;
        if (still() && preview.state === 'idle') await preview.getReadySlowly(breathe, () => still() && preview.state === 'idle');
        if (still() && this._reflections === reflections) await reflections?.warmUp(this.houseScene, this.camCtrl.persp, breathe, () => still() && this._reflections === reflections);
      });
    } catch (err) {
      if (err?.name === 'AbortError' || signal.aborted) return;
      console.error('3D viewer error:', err);
      this._disposeThree();
      this._showStatus(
        'The 3D house could not be built',
        'Please check your internet connection and try again. Your floor plan is safe.',
        { showClose: true, retry: true }
      );
    }
  }

  /**
   * A house the server has stored is there at once. Otherwise the server and this device both make it, and the
   * first one to finish is shown; the server goes on and stores its own for the next time.
   */
  async _makeHouse(signal, onProgress) {
    const waiting = new AbortController(); // for the server
    const building = new AbortController(); // here
    const stopBoth = () => {
      waiting.abort();
      building.abort();
    };
    signal.addEventListener('abort', stopBoth, { once: true });
    let here = false;
    const fromServer = generateBlenderModel(this.sceneData, {
      signal: waiting.signal,
      projectId: this.projectId,
      onProgress: (p) => { if (!here) onProgress(p); },
    }).then(({ manifest }) => ({ manifest, webHouse: null }));
    const buildHere = async () => {
      await Promise.race([fromServer.then(() => {}, () => {}), new Promise((done) => { setTimeout(done, STORED_WITHIN_MS); })]);
      if (building.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      here = true;
      try {
        const { WebHouse } = await import('./webhouse/webHouse.js');
        const webHouse = await WebHouse.build(this.sceneData, {
          signal: building.signal, mobile: this._isMobile, smallPictures: this._quality.weak, onProgress,
        });
        return { manifest: webHouse.manifest, webHouse };
      } finally {
        here = false;
      }
    };
    try {
      const done = await Promise.any([
        fromServer.then((house) => {
          building.abort();
          return house;
        }),
        buildHere(),
      ]);
      waiting.abort();
      return done;
    } catch (err) {
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      throw err.errors?.at(-1) || err;
    } finally {
      signal.removeEventListener('abort', stopBoth);
    }
  }

  /** Play the construction of this exact plan while the real house is being generated. */
  _startConstruction(houseBox) {
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    this.show = new ConstructionShow({
      candidate: this.candidate,
      sceneData: this.sceneData,
      renderer: this.renderer,
      scene: this.houseScene,
      sun: this._sunLight,
      camera: this.camCtrl,
      houseBox,
      unit: this.unit,
      mobile: this._isMobile,
      still: Boolean(calm) || drawsWithoutGraphicsChip(this.renderer),
      finalView: () => {
        const v = this._houseView();
        return { ...v, polar: Math.atan2(Math.hypot(v.sideFactor, v.frontFactor), v.elevFactor) };
      },
      // The baked house has its sky and lamps in it, so the extra lights go out with the building site.
      houseLights: () => {
        const lit = this._extraLights.map((l) => l.visible);
        if (this.gltfLoader?.baked) for (const l of this._extraLights) l.visible = false;
        return () => this._extraLights.forEach((l, i) => { l.visible = lit[i]; });
      },
      onState: (state) => this._buildPanel.set(state),
    });
    this.handover = null;
    this._showFrame = 0;
    this._showMs = 16;
    this._quality.listen();
    this.camCtrl.controls.enabled = false;
    this._setSidebarOpen(false);
    this._buildPanel.show();
    this._startLoop();
    return this.show;
  }

  _stopConstruction() {
    if (this.show) {
      this.show.dispose();
      this.show = null;
      // What the building work slowed down says nothing about the finished house.
      this._startLevel();
    }
    this._buildPanel?.hide();
    if (this.camCtrl) this.camCtrl.controls.enabled = true;
  }

  /** `how`: 'glide' moves on to the usual view, 'keep' leaves the camera to the user's hand. */
  _skipConstruction(how) {
    if (!this.show?.canSkip) return;
    this.handover = how;
    this.show.skip();
    this.camCtrl.controls.enabled = true;
  }

  /** Begin with the picture that suits the device; its measured speed corrects that later. */
  _startLevel() {
    if (!this.renderer) return;
    const size = this.renderer.getSize(new THREE.Vector2());
    const beat = this._quality?.beat;
    this._quality = new PictureLoad(
      readDevice(this.renderer, { mobile: this._isMobile, noChip: drawsWithoutGraphicsChip(this.renderer), width: size.x, height: size.y }),
      () => this._applyRendering(),
    );
    if (beat) this._quality.beat = beat;
  }

  /** Sharpness, shadow detail and room reflections. */
  _applyRendering() {
    if (!this.renderer) return;
    const cfg = this._quality.settings();
    this.renderer.setPixelRatio(cfg.ratio);
    const { shadow } = this._sunLight;
    if (shadow.mapSize.x !== cfg.shadow) {
      shadow.mapSize.set(cfg.shadow, cfg.shadow);
      shadow.map?.dispose();
      shadow.map = null;
    }
    const baked = Boolean(this.gltfLoader?.baked);
    if ((this._reflections?.size || 0) !== (baked ? cfg.reflections : 0) || !this._reflections) {
      this._reflections?.dispose(this.houseScene);
      this._reflections = baked && cfg.reflections ? new RoomReflections(this.renderer, { size: cfg.reflections }) : null;
      if (this._reflections) this._reflections.sky = this._envRT?.texture;
      else if (this.houseScene && this._envRT) this.houseScene.environment = this._envRT.texture;
      if (baked) this.roomExplorer?.setLook(LOOKS[this.timeOfDay], this._reflections, this.mode === 'room');
    }
    this._sharpShown = false;
    this._requestShadows();
    this._wake();
  }

  /** The walk through the whole finished house, which plays by itself. */
  _playPreview(fromStart) {
    if (this.mode !== 'house' || !this.houseBuild || !this.preview || this.show) return;
    const q = (id) => this.el.querySelector(id);
    if (fromStart || this.preview.state !== 'paused') {
      // The tour shows the finished house, whatever was hidden or lifted before.
      this.floorVis.setExploded(false);
      this.floorVis.setSelectedFloor('all');
      this.floorVis.setShowRoof(true);
      q('#v3dChkExplode').checked = false;
      q('#v3dChkRoof').checked = true;
      for (const b of this.el.querySelectorAll('[data-floor-key]')) b.classList.toggle('active', b.dataset.floorKey === 'all');
      this._setSidebarOpen(false);
    }
    if (fromStart) this.preview.replay();
    else this.preview.play();
    this._wake();
  }

  /** The user reached for the camera: stop the preview where it is and hand over. */
  _yieldPreview() {
    if (this.preview?.playing) this.preview.pause(true);
  }

  /** The walkthrough looks into another room: say which. */
  _showPreviewPlace(room) {
    const text = room ? roomLabelText(room, this.unit) : null;
    const where = room && this.sceneData.floorCount > 1 ? `, ${this.sceneData.floors.find((f) => f.rooms.includes(room))?.floorName || ''}` : '';
    this.el.querySelector('#v3dCineRoom').textContent = text ? text.name + where : '';
    this.el.querySelector('#v3dCineSize').textContent = text?.size || '';
    this.el.querySelector('#v3dCineCaption').hidden = !room;
  }

  /** The walkthrough rises over the house: its roof comes off, as the switch then says too. */
  _openForTour() {
    const floor = this.sceneData.floorCount > 1 ? 'all' : '0';
    this.floorVis.setSelectedFloor(floor);
    this.floorVis.setShowRoof(false);
    this.el.querySelector('#v3dChkRoof').checked = false;
    for (const b of this.el.querySelectorAll('[data-floor-key]')) b.classList.toggle('active', b.dataset.floorKey === floor);
  }

  /** Light and lens change gently with the walkthrough, on its way in and out of the house. */
  _followTour() {
    const { preview } = this;
    const near = preview.standing || preview.indoors > 0.02 ? 0.08 : 0.35;
    const cam = this.camCtrl.persp;
    if (cam.near !== near) {
      cam.near = near;
      cam.updateProjectionMatrix();
    }
    this._setExposure();
    if (preview.standing) this._trackReflections(this._roomHere());
    else this._reflections?.leave(this.houseScene);
  }

  /** Something about the whole house was changed while the preview stood in a room: go back outside. */
  _leavePreviewRoom() {
    if (!this.preview?.standing) return;
    this.preview.stop();
    this.camCtrl.setInteriorLimits(false);
    this._frameHouse(true);
  }

  /** The roof just came off: show the rooms and their sizes, not only the tops of the walls. */
  _lookInside() {
    if (this.mode !== 'house' || !this.camCtrl) return;
    this._leavePreviewRoom();
    this._yieldPreview();
    if (!this.floorVis.exploded) this.camCtrl.lookInside(); // lifted floors are seen from the side
    this._wake();
  }

  _showPreviewState(state) {
    const q = (id) => this.el.querySelector(id);
    const playing = state === 'playing';
    q('#v3dCinePlay').hidden = playing || state === 'ended';
    q('#v3dCinePause').hidden = !playing;
    q('#v3dCineReplay').hidden = state === 'idle';
    q('#v3dBottomBar').classList.toggle('is-touring', state === 'playing' || state === 'paused');
    if (state === 'idle') q('#v3dCineBar').style.transform = 'scaleX(0)';
    if (this.camCtrl) {
      const { controls, active } = this.camCtrl;
      controls.enabled = !playing;
      // Paused in a room, dragging looks around from that spot; outside it turns the house as usual.
      const standing = state === 'paused' && Boolean(this.preview?.standing);
      if (standing) controls.target.sub(active.position).setLength(0.2).add(active.position);
      this.camCtrl.setInteriorLimits(standing);
    }
    if (!playing) this._showFade(0);
    if (this._plotDims) this._plotDims.visible = this.mode === 'house' && !playing;
  }

  _showFade(amount) {
    if (amount === this._fadeShown) return;
    this._fadeShown = amount;
    this.el.querySelector('#v3dCineFade').style.opacity = amount.toFixed(3);
  }

  _setFov(value) {
    if (!this.camCtrl) return;
    this.camCtrl.setFov(value);
    lastView.fov = this.camCtrl.persp.fov;
    this._showFov();
  }

  _showFov() {
    if (!this.camCtrl) return;
    const slider = this.el.querySelector('#v3dFov');
    slider.disabled = this.mode === 'gallery' || this.camCtrl.mode === 'orthographic'; // no lens in a flat view
    const { fov } = this.camCtrl.persp;
    slider.value = String(fov);
    slider.style.setProperty('--fill', `${((fov - FOV.min) / (FOV.max - FOV.min)) * 100}%`);
    slider.setAttribute('aria-valuetext', `${fov} degrees`);
    this.el.querySelector('#v3dFovValue').textContent = `${fov}°`;
  }

  /** Names and sizes of the rooms: in the open house, an open room and the walkthrough. */
  _updateLabels(dt) {
    if (!this.labels) return;
    let list = this.labels.sprites;
    let scale = 1;
    if (this.mode === 'walkthrough') this.labels.showAround(this.camCtrl.persp.position, this.walkCtrl.currentFloorIndex());
    else if (this.mode === 'house') {
      this.labels.showOpenRooms(this.floorVis, this.camCtrl.active.position);
      if (this._isMobile) scale = 0.8;
    } else if (this.mode === 'room' && this._roomLabel) {
      const view = this.roomExplorer.roomViewMode;
      this._roomLabel.visible = view === 'cutaway' || view === 'top';
      list = [this._roomLabel];
    } else return;
    const cam = this.camCtrl.active;
    cam.updateMatrixWorld();
    if (layoutLabels(list, cam, this._lastHostW, this._lastHostH, dt, scale)) this._wake(250);
  }

  /** Day or evening. Only houses with baked light can switch; older ones keep their fixed daylight. */
  _applyLook() {
    const baked = Boolean(this.gltfLoader?.baked);
    this.el.querySelector('#v3dTimeSection').hidden = !baked;
    for (const b of this.el.querySelectorAll('[data-time]')) b.classList.toggle('active', b.dataset.time === this.timeOfDay);
    if (!baked || !this.houseScene) return;
    const look = LOOKS[this.timeOfDay];
    this._sunLight.intensity = look.sun;
    this._sunLight.color.set(look.sunColor);
    this._hemi.intensity = look.hemi;
    for (const l of this._extraLights) l.visible = false; // their work is in the baked light now
    this.houseScene.fog.color.set(look.fog);
    this.houseScene.background?.dispose?.();
    this.houseScene.background = createSkyTexture(look.dusk);
    this._reflections?.clear(this.houseScene);
    this._rebuildEnvironment(look.dusk);
    this.houseScene.environmentIntensity = 1;
    if (this._reflections) this._reflections.sky = this._envRT.texture;
    this.roomExplorer?.setEnvironment(this._envRT.texture, 1);
    this.roomExplorer?.setLook(look, this._reflections, this.mode === 'room');
    this._setExposure();
    if (this.mode === 'gallery') this._renderGallery();
    this._requestShadows();
    this._wake();
  }

  /** 0 outside, 1 inside, and in between while the walkthrough passes the door. */
  _indoors() {
    if (this.mode !== 'house') return 1;
    return this.preview && this.preview.state !== 'idle' ? this.preview.indoors : 0;
  }

  /** How strong the stored daylight and lamps are for this time of day, outdoors or indoors. */
  _setBakedLevels() {
    const look = LOOKS[this.timeOfDay];
    const k = this._indoors();
    const mix = (outside, inside) => (outside ?? inside) + (inside - (outside ?? inside)) * k;
    setBakedLevels(mix(look.outside, look.day), look.lamps, look.dayTint.map((v, i) => mix(look.outsideTint?.[i], v)));
  }

  _setExposure() {
    if (!this.renderer) return;
    const k = this.mode === 'house' ? this._indoors() : 0;
    if (this.gltfLoader?.baked && !this.show) {
      const look = LOOKS[this.timeOfDay];
      const own = look.exposure[this.mode] ?? look.exposure.room;
      this.renderer.toneMappingExposure = own + (look.exposure.walkthrough - own) * k;
      // The sun fades while the roof comes off, instead of falling into every room at once.
      this._sunLight.intensity = look.sun * (this.preview?.sunlight ?? 1);
      this._setBakedLevels();
    } else {
      // Eyes adapt indoors: lift the exposure a little for the walkthrough.
      this.renderer.toneMappingExposure = this.mode === 'walkthrough' ? 1.18 : 0.98 + 0.2 * k;
    }
  }

  /** The room the visitor is standing in, and which rectangle of it. */
  _roomHere() {
    const p = this.camCtrl.persp.position;
    for (const floor of this.sceneData.floors) {
      if (p.y < floor.baseElevM || p.y > floor.baseElevM + floor.clearWallHeightM) continue;
      for (const room of floor.rooms) {
        const part = room.parts.findIndex(({ bounds: b }) => p.x > b.minXM && p.x < b.maxXM && p.z > b.minZM && p.z < b.maxZM);
        if (part >= 0) return { floor, room, part };
      }
    }
    return null;
  }

  /** Reflections follow the visitor from room to room. */
  _trackReflections(here) {
    if (!this._reflections) return;
    let found = null;
    if (here && here.room.type !== 'open_terrace') {
      const { floor, room, part } = here;
      const b = room.parts[part].bounds;
      found = {
        id: `${room.id}:${part}`,
        min: { x: b.minXM, y: floor.baseElevM, z: b.minZM },
        max: { x: b.maxXM, y: floor.baseElevM + floor.clearWallHeightM, z: b.maxZM },
      };
    }
    this._reflections.enter(this.houseScene, found);
    this._reflections.step(this.houseScene);
  }

  _rebuildEnvironment(dusk = this.gltfLoader?.baked ? LOOKS[this.timeOfDay].dusk : 0) {
    if (!this.renderer || !this.houseScene) return;
    if (this._envRT && this._envDusk === dusk && this._envFor === this.renderer) {
      this.houseScene.environment = this._envRT.texture;
      return;
    }
    this._envDusk = dusk;
    this._envFor = this.renderer;
    if (this._envRT) {
      this._envRT.dispose();
      this._envRT = null;
    }
    const envScene = new THREE.Scene();
    const domeGeo = new THREE.SphereGeometry(20, 24, 16);
    const domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      toneMapped: false,
      uniforms: { uDusk: { value: dusk } },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        varying vec3 vWorldDir;
        uniform float uDusk;
        void main() {
          float h = clamp(vWorldDir.y, -1.0, 1.0);
          vec3 ground = vec3(0.50, 0.50, 0.42);
          vec3 horizon = vec3(0.95, 0.94, 0.92);
          vec3 skyMid = vec3(0.56, 0.74, 0.94);
          vec3 zenith = vec3(0.32, 0.56, 0.85);
          vec3 col = h < 0.0
            ? mix(horizon, ground, smoothstep(0.0, -0.45, h))
            : mix(horizon, mix(skyMid, zenith, smoothstep(0.28, 1.0, h)), smoothstep(0.0, 0.42, h));
          vec3 sunDir = normalize(vec3(0.56, 0.70, 0.44));
          float sunDot = max(dot(normalize(vWorldDir), sunDir), 0.0);
          col += vec3(1.0, 0.96, 0.88) * (pow(sunDot, 48.0) * 1.15 + pow(sunDot, 8.0) * 0.18);
          vec3 duskCol = mix(vec3(0.20, 0.13, 0.12), vec3(0.018, 0.035, 0.085), smoothstep(-0.02, 0.5, h));
          if (h < 0.0) duskCol = mix(vec3(0.10, 0.07, 0.07), vec3(0.02, 0.02, 0.025), smoothstep(0.0, -0.4, h));
          gl_FragColor = vec4(mix(col, duskCol, uDusk), 1.0);
        }
      `,
    });
    const dome = new THREE.Mesh(domeGeo, domeMat);
    envScene.add(dome);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    try {
      this._envRT = pmrem.fromScene(envScene, 0.035, 0.1, 80);
      this.houseScene.environment = this._envRT.texture;
      if ('environmentIntensity' in this.houseScene) {
        this.houseScene.environmentIntensity = 0.58;
      }
      this.roomExplorer?.setEnvironment(this._envRT.texture, 0.6);
    } finally {
      pmrem.dispose();
      envScene.clear();
      domeGeo.dispose();
      domeMat.dispose();
    }
  }

  _fitSunShadowToBounds(box) {
    if (!this._sunLight || !box) return;
    const center = new THREE.Vector3();
    const size = new THREE.Vector3();
    box.getCenter(center);
    box.getSize(size);

    const facing = this.sceneData?.facing || 'south';
    const fVec = facing === 'north' ? new THREE.Vector3(0, 0, -1)
      : facing === 'east' ? new THREE.Vector3(1, 0, 0)
      : facing === 'west' ? new THREE.Vector3(-1, 0, 0)
      : new THREE.Vector3(0, 0, 1);
    const rightVec = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), fVec).normalize();

    const sunDir = new THREE.Vector3()
      .addScaledVector(fVec, 0.68)
      .addScaledVector(rightVec, 0.82)
      .add(new THREE.Vector3(0, 1.12, 0))
      .normalize();
    const halfSpan = Math.max(size.x, size.z) * 0.76 + 2.5;
    const dist = Math.max(24, halfSpan * 2.1 + size.y);

    this._sunLight.target.position.copy(center);
    this._sunLight.position.copy(center).addScaledVector(sunDir, dist);
    this._sunLight.target.updateMatrixWorld();

    const sc = this._sunLight.shadow.camera;
    sc.left = -halfSpan;
    sc.right = halfSpan;
    sc.top = halfSpan;
    sc.bottom = -halfSpan;
    sc.near = 2;
    sc.far = dist + halfSpan * 2.4 + size.y * 1.5;
    sc.updateProjectionMatrix();
  }

  _initRendererAndScene() {
    const host = this.el.querySelector('#v3dCanvasHost');
    host.innerHTML = '';
    const w = Math.max(280, host.clientWidth || window.innerWidth);
    const h = Math.max(220, host.clientHeight || window.innerHeight - 60);

    const mobile = isMobileOrTouchDevice();
    this._isMobile = mobile;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    this.renderer.debug.checkShaderErrors = false; // asking for them makes the page wait for the graphics chip
    this._wakeUntil = 0;
    this._sharpShown = false;
    this.renderer.setSize(w, h);
    this._startLevel();
    this.renderer.setPixelRatio(this._quality.ratio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    // Shadows are redrawn only when something moves (see _requestShadows).
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0xffffff, 1);
    this.renderer.clear(); // white paper until the first picture is ready
    host.appendChild(this.renderer.domElement);

    this.houseScene = new THREE.Scene();
    this.houseScene.background = createSkyTexture();
    this.houseScene.fog = new THREE.Fog(0xdfe8ec, 55, 150);

    // Balanced daylight rig illuminating PBR textures & crisp acne-free shadows
    const hemi = new THREE.HemisphereLight(0xfaf6ee, 0xc4b8a4, 0.66);
    this.houseScene.add(hemi);
    this._hemi = hemi;

    const sun = new THREE.DirectionalLight(0xfff0d8, 2.7);
    sun.position.set(22, 30, 20);
    sun.castShadow = true;
    sun.shadow.mapSize.setScalar(this._quality.settings().shadow);
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 100;
    const sc = Math.max(this.sceneData.plot.bounds.wM, this.sceneData.plot.bounds.dM) * 0.9 + 2.5;
    sun.shadow.camera.left = -sc;
    sun.shadow.camera.right = sc;
    sun.shadow.camera.top = sc;
    sun.shadow.camera.bottom = -sc;
    sun.shadow.bias = -0.0008;
    sun.shadow.normalBias = 0.045;
    sun.shadow.radius = 2.0;
    this.houseScene.add(sun);
    this.houseScene.add(sun.target);
    this._sunLight = sun;

    const fill = new THREE.DirectionalLight(0xfff1de, 0.3);
    fill.position.set(-18, 14, -18);
    this.houseScene.add(fill);

    const obCenter = this.sceneData.envelope.outerBounds;
    const interiorWarm = new THREE.PointLight(0xffdfb0, 0.25, 28, 1.25);
    interiorWarm.position.set(obCenter.cxM, this.sceneData.envelope.plinthHeightM + 2.5, obCenter.czM);
    this.houseScene.add(interiorWarm);
    this._extraLights = [fill, interiorWarm];

    this._canvasEl = this.renderer.domElement;
    this._canvasEl.addEventListener('pointerdown', this._onCanvasPointerDown);
    this._canvasEl.addEventListener('pointerup', this._onCanvasPointerUp);
    this._canvasEl.addEventListener('webglcontextlost', this._onContextLost, false);
    this._canvasEl.addEventListener('webglcontextrestored', this._onContextRestored, false);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    document.addEventListener('visibilitychange', this._onVisibilityChange);

    const sameProject = lastView.candidate === this.candidate || (this.projectId && lastView.project === this.projectId);
    Object.assign(lastView, { project: this.projectId || null, candidate: this.candidate, fov: sameProject ? lastView.fov : FOV.initial });
    this.camCtrl = new CameraController(this.renderer.domElement, w, h, lastView.fov);
    this._showFov();

    this._lastHostW = w;
    this._lastHostH = h;
    this._resizeObserver?.disconnect();
    this._resizeObserver = new ResizeObserver(() => {
      if (!this.renderer || !this.camCtrl || !host || this._disposed) return;
      const nw = Math.max(100, host.clientWidth);
      const nh = Math.max(100, host.clientHeight);
      if (nw === this._lastHostW && nh === this._lastHostH) return;
      this._lastHostW = nw;
      this._lastHostH = nh;
      this.renderer.setSize(nw, nh);
      this._wake(); // resizing clears the canvas
      this.camCtrl.resize(nw, nh);
      // Rotating the phone or resizing the window must not leave the house cropped.
      if (this.mode === 'house' && !this.preview?.playing && !this.preview?.standing && this.houseBuild && this.sceneData && !this.show) this._frameHouse(true);
    });
    this._resizeObserver.observe(host);
  }

  _bindControllersAfterLoad() {
    this.floorVis = new FloorVisibilityController(this.houseBuild);
    this.roomExplorer = new RoomExplorer(this.sceneData, this.manifest, this.gltfLoader);
    this.labels = new RoomLabels(this.sceneData, this.houseBuild, this.unit);
    this.preview = new CinematicPreview(this.camCtrl, this.houseBuild.buildingBox, this.sceneData, {
      doors: this.houseBuild.doorInteractables,
      house: this.houseBuild,
      onState: (state) => this._showPreviewState(state),
      onPlace: (room) => this._showPreviewPlace(room),
      onOpen: () => this._openForTour(),
    });
    this._showPreviewState('idle');
    if (this._envRT?.texture) {
      this.roomExplorer.setEnvironment(this._envRT.texture, 0.72);
    }
    const lookZone = this.el.querySelector('#v3dWalkLookZone');
    this.walkCtrl = new WalkthroughController(this.camCtrl.persp, this.renderer.domElement, this.sceneData, this.houseBuild, {
      lookSurface: lookZone,
      onUserNavigate: () => {
        const intro = this.el?.querySelector('#v3dWalkIntro');
        if (intro) intro.hidden = true;
      },
    });

    this.el.querySelector('#v3dChkRoof').checked = true;
    this.el.querySelector('#v3dChkFurn').checked = true;
    this.el.querySelector('#v3dChkExplode').checked = false;
    const multi = this.sceneData.floorCount > 1;
    this.el.querySelector('#v3dFloorsSection').hidden = !multi;
    this.el.querySelector('#v3dExplodeWrap').hidden = !multi;
  }

  _populateFloorAndRoomControls() {
    const fWrap = this.el.querySelector('#v3dFloorBtns');
    fWrap.innerHTML = '';

    const addFloorBtn = (label, key) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `v3d-btn${key === 'all' ? ' active' : ''}`;
      b.textContent = label;
      b.dataset.floorKey = String(key);
      b.addEventListener('click', () => {
        for (const x of fWrap.querySelectorAll('button')) x.classList.remove('active');
        b.classList.add('active');
        this.floorVis?.setSelectedFloor(key);
        if (this.mode !== 'house') this._switchMode('house', { instant: true });
        if (key !== 'all') this._lookInside();
      });
      fWrap.appendChild(b);
    };

    if (this.sceneData.floorCount > 1) {
      addFloorBtn('All Floors', 'all');
      for (const fl of this.sceneData.floors) {
        addFloorBtn(fl.floorName, fl.floorIndex);
      }
    }

    const rWrap = this.el.querySelector('#v3dSidebarRooms');
    rWrap.innerHTML = '';
    for (const fg of this.roomExplorer.getRoomListByFloor()) {
      const grp = document.createElement('div');
      grp.className = 'v3d-room-group';
      grp.innerHTML = `<div class="v3d-room-group-hdr">${esc(fg.floorName)}</div>`;
      for (const rm of fg.rooms) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'v3d-room-item';
        btn.dataset.roomId = rm.id;
        btn.innerHTML = `
          <div>
            <strong>${esc(rm.name)}</strong>
            <small>${esc(formatRoomDims(rm, this.unit))}</small>
          </div>
          <span class="v3d-zone-tag">${esc(rm.zone)}</span>`;
        btn.addEventListener('click', () => this._openRoom(rm.id));
        grp.appendChild(btn);
      }
      rWrap.appendChild(grp);
    }
  }

  _renderGallery() {
    const gal = this.el.querySelector('#v3dGallery');
    gal.innerHTML = `
      <div class="v3d-gallery-header">
        <div>
          <h2>Rooms one by one</h2>
          <p>Open any room to look around it in 3D.</p>
        </div>
        <button id="v3dGalBackHouse" class="v3d-btn v3d-btn-primary" type="button">Complete House</button>
      </div>`;

    gal.querySelector('#v3dGalBackHouse').addEventListener('click', () => this._switchMode('house'));

    const thumbQueue = [];
    const seq = (this._gallerySeq = (this._gallerySeq || 0) + 1);
    for (const fg of this.roomExplorer.getRoomListByFloor()) {
      const sec = document.createElement('section');
      sec.className = 'v3d-gallery-floor';
      sec.innerHTML = `<h3>${esc(fg.floorName)} (${fg.rooms.length})</h3>`;
      const grid = document.createElement('div');
      grid.className = 'v3d-card-grid';

      for (const rm of fg.rooms) {
        const card = document.createElement('article');
        card.className = 'v3d-room-card';
        const thumbId = `thumb_${rm.id}`;
        card.innerHTML = `
          <div id="${esc(thumbId)}" class="v3d-thumb loading">Loading 3D preview…</div>
          <div class="v3d-card-body">
            <strong>${esc(rm.name)}</strong>
            <small>${esc(fg.floorName)} · ${esc(formatRoomDims(rm, this.unit))}</small>
            <button type="button" class="v3d-btn v3d-btn-primary">View Room</button>
          </div>`;
        card.querySelector('button').addEventListener('click', () => this._openRoom(rm.id));
        grid.appendChild(card);
        thumbQueue.push({ roomId: rm.id, el: card.querySelector(`#${thumbId}`) });
      }
      sec.appendChild(grid);
      gal.appendChild(sec);
    }

    const activeExplorer = this.roomExplorer;
    const activeRenderer = this.renderer;
    (async () => {
      for (const item of thumbQueue) {
        if (seq !== this._gallerySeq || this.mode !== 'gallery' || this.roomExplorer !== activeExplorer || !activeRenderer || this._disposed || this._contextLost) return;
        try {
          const url = await activeExplorer.getThumbnail(item.roomId, activeRenderer);
          if (item.el) {
            item.el.classList.remove('loading');
            if (url && this.mode === 'gallery' && !this._disposed) {
              item.el.innerHTML = `<img src="${url}" alt="3D preview" />`;
            }
          }
        } catch {
          if (item.el) {
            item.el.classList.remove('loading');
            item.el.textContent = '3D Cutaway Ready';
          }
        }
      }
    })();
  }

  _setSidebarOpen(open) {
    this._sidebarOpen = Boolean(open);
    const sb = this.el?.querySelector('#v3dSidebar');
    const bd = this.el?.querySelector('#v3dSidebarBackdrop');
    const btn = this.el?.querySelector('#v3dMenuBtn');
    if (sb) sb.classList.toggle('open', this._sidebarOpen);
    if (bd) bd.hidden = !this._sidebarOpen;
    if (btn) btn.setAttribute('aria-expanded', this._sidebarOpen ? 'true' : 'false');
  }

  _bindWalkStick() {
    const pad = this.el.querySelector('#v3dWalkStick');
    const knob = this.el.querySelector('#v3dWalkKnob');
    if (!pad || !knob) return;
    let stickPtr = null;
    const maxR = 28;

    const resetStick = () => {
      stickPtr = null;
      knob.style.transform = 'translate(0px, 0px)';
      this.walkCtrl?.setMoveVector(0, 0);
    };

    const updateStick = (clientX, clientY) => {
      const rect = pad.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      this.walkCtrl?.setMoveVector(dx / maxR, -dy / maxR);
    };

    pad.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' && e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      stickPtr = e.pointerId;
      pad.setPointerCapture?.(e.pointerId);
      updateStick(e.clientX, e.clientY);
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== stickPtr) return;
      e.stopPropagation();
      updateStick(e.clientX, e.clientY);
    });
    const endStick = (e) => {
      if (e.pointerId !== stickPtr) return;
      e.stopPropagation();
      if (pad.hasPointerCapture?.(e.pointerId)) pad.releasePointerCapture?.(e.pointerId);
      resetStick();
    };
    pad.addEventListener('pointerup', endStick);
    pad.addEventListener('pointercancel', endStick);
  }

  async _openRoom(roomId) {
    if (!this.roomExplorer || !this.camCtrl) return;
    const seq = ++this._roomLoadSeq;
    this._setSidebarOpen(false);
    this._showStatus('Opening the room…', '', { showClose: false, loading: true });
    try {
      const rm = await this.roomExplorer.openRoom(roomId, this.camCtrl, 'cutaway');
      if (seq !== this._roomLoadSeq || this._disposed || !this.isOpen) return;
      this._hideStatus();
      if (!rm) return;
      this._hangRoomLabel(roomId);
      this._switchMode('room');
      this.el.querySelector('#v3dRoomName').textContent = rm.name;
      this.el.querySelector('#v3dRoomMeta').textContent =
        `${rm.floorName} · ${formatRoomDims(rm, this.unit)} · ${formatArea(rm.areaSqFt, this.unit)}`;
      this._syncRoomModeButtons();

      for (const b of this.el.querySelectorAll('.v3d-room-item')) {
        b.classList.toggle('active', b.dataset.roomId === roomId);
      }
    } catch (err) {
      if (seq !== this._roomLoadSeq || this._disposed || !this.isOpen) return;
      this._showStatus('This room could not be opened', String(err?.message || err), { showClose: true });
    }
  }

  _hangRoomLabel(roomId) {
    const room = this.sceneData.floors.flatMap((f) => f.rooms).find((r) => r.id === roomId);
    this._roomLabel = null;
    if (!room) return;
    const at = clearSpot(room);
    this._roomLabel = createRoomLabel(room, this.unit);
    this._roomLabel.material.depthTest = false;
    this._roomLabel.position.set(at.x - room.bbox.cxM, 0.3, at.z - room.bbox.czM);
    this.roomExplorer.currentRoomModel.root.add(this._roomLabel);
  }

  _syncRoomModeButtons() {
    this._showFov();
    const cur = this.roomExplorer?.roomViewMode || 'cutaway';
    for (const b of this.el.querySelectorAll('[data-rmode]')) {
      b.classList.toggle('active', b.dataset.rmode === cur);
    }
  }

  /** Mark the entered plot width and length on the ground, so the model reads at its true size. */
  _addPlotDimensions() {
    const plot = this.sceneData?.plot;
    const b = plot?.bounds;
    if (!b || !this.houseBuild) return;
    const front = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[this.sceneData.facing] || [0, 1];
    const side = [front[1], -front[0]];
    const group = new THREE.Group();
    group.name = 'plot_dimensions';
    for (const [[nx, nz], ft] of [[front, plot.widthFt], [side, plot.lengthFt]]) {
      const lenM = nx ? b.maxZM - b.minZM : b.maxXM - b.minXM;
      const isFront = nx === front[0] && nz === front[1];
      // The side label sits towards the back, clear of the tree by the front corner.
      const line = createPlotDimension(lenM, formatLength(ft, this.unit), isFront ? 0.5 : 0.7);
      const gap = isFront ? 1.0 : 0.72;
      line.position.set(
        nx ? (nx > 0 ? b.maxXM : b.minXM) + nx * gap : (b.minXM + b.maxXM) / 2,
        0.03,
        nz ? (nz > 0 ? b.maxZM : b.minZM) + nz * gap : (b.minZM + b.maxZM) / 2
      );
      line.rotation.y = Math.atan2(nx, nz);
      group.add(line);
    }
    this.houseBuild.root.add(group);
    this._plotDims = group;
  }

  /** The usual three-quarter view of the house for this plot and screen shape. */
  _houseView() {
    const lifted = this.floorVis?.liftM || 0;
    const box = this.houseBuild?.buildingBox || buildingBoxFor(this.sceneData);
    return { ...houseView(this.sceneData, this.camCtrl.aspect), points: lifted ? null : houseOutline(this.sceneData, box) };
  }

  /** Show the whole plot at its true size: a larger plot looks larger. */
  _frameHouse(instant) {
    const box = this.houseBuild.buildingBox.clone();
    box.max.y += this.floorVis?.liftM || 0;
    this.camCtrl.goToPreset('iso', box, this.sceneData.facing, instant, 1.0, this._houseView());
  }

  _switchMode(nextMode, { instant = false, keepView = false } = {}) {
    if (this.mode === 'walkthrough' && nextMode !== 'walkthrough') {
      this.walkCtrl?.exit();
      const knob = this.el?.querySelector('#v3dWalkKnob');
      if (knob) knob.style.transform = 'translate(0px, 0px)';
      if (this.camCtrl?.controls) this.camCtrl.controls.enabled = true;
    }
    const wasInside = Boolean(this.preview?.standing);
    if (this.preview && this.preview.state !== 'idle') this.preview.stop();
    if (this.camCtrl) this.camCtrl.controls.enabled = true;
    this.mode = nextMode;
    this._showFov();
    if (this._plotDims) this._plotDims.visible = nextMode === 'house';
    this._setExposure();
    if (nextMode !== 'walkthrough') this._reflections?.leave(this.houseScene);

    const q = (id) => this.el.querySelector(id);
    q('#v3dModeHouse').classList.toggle('active', nextMode === 'house');
    q('#v3dModeGallery').classList.toggle('active', nextMode === 'gallery');
    q('#v3dModeWalk').classList.toggle('active', nextMode === 'walkthrough');

    q('#v3dGallery').hidden = nextMode !== 'gallery';
    q('#v3dRoomBanner').hidden = nextMode !== 'room';
    q('#v3dWalkHud').hidden = nextMode !== 'walkthrough';
    q('#v3dWalkStickWrap').hidden = nextMode !== 'walkthrough';
    q('#v3dWalkLookZone').hidden = nextMode !== 'walkthrough';
    q('#v3dWalkIntro').hidden = nextMode !== 'walkthrough';
    q('#v3dBottomBar').hidden = nextMode !== 'house';

    if (nextMode !== 'room') {
      for (const b of this.el.querySelectorAll('.v3d-room-item')) b.classList.remove('active');
    }

    if (nextMode === 'house' && this.camCtrl && this.houseBuild) {
      this.camCtrl.setInteriorLimits(false);
      this.camCtrl.setAutoRotate(false);
      this.camCtrl.controls.enabled = true;
      if (!keepView) this._frameHouse(instant || wasInside);
    } else if (nextMode === 'gallery') {
      this.camCtrl?.setAutoRotate(false);
      this._renderGallery();
    } else if (nextMode === 'walkthrough' && this.walkCtrl && this.camCtrl) {
      this.camCtrl.setAutoRotate(false);
      this.camCtrl.setProjection('perspective');
      this.camCtrl.controls.enabled = false;
      this.floorVis?.setExploded(false);
      this.el.querySelector('#v3dChkExplode').checked = false;
      this.floorVis?.setSelectedFloor('all');
      this.floorVis?.setShowRoof(true);
      this.el.querySelector('#v3dChkRoof').checked = true;
      this.walkCtrl.enter();
    }
  }

  _handleWindowToggleClick(clientX, clientY) {
    if (!this.renderer || !this.camCtrl || this.mode === 'gallery') return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this._ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    const cam = this.mode === 'walkthrough' ? this.camCtrl.persp : this.camCtrl.active;
    const targetObj = this.mode === 'room' && this.roomExplorer?.currentRoomModel
      ? this.roomExplorer.currentRoomModel
      : this.houseBuild;
    if (!targetObj) return;

    this._raycaster.setFromCamera(this._ndc, cam);
    const sceneRoot = this.mode === 'room' && this.roomExplorer?.currentRoomModel
      ? this.roomExplorer.currentRoomModel.root
      : this.houseBuild.root;
    const hits = this._raycaster.intersectObject(sceneRoot, true);
    for (const hit of hits) {
      if (hit.object?.userData?.interactableKind !== 'window') continue;
      if (this.mode === 'walkthrough' && hit.distance > 4.5) return;
      const item = (targetObj.windowInteractables || []).find((x) => x.id === hit.object.userData.interactableId);
      if (item) {
        item.isOpen = !item.isOpen;
        item.targetOffset = item.isOpen ? item.slideDist : 0;
        return;
      }
    }
  }

  _stepArchitecturalAnimations(target, dt, now) {
    if (!target) return;
    const doorBlend = Math.min(1, dt * 6.0);
    for (const d of target.doorInteractables || []) {
      if (Math.abs(d.currentAngle - d.targetAngle) > 0.001) {
        this._requestShadows();
        d.currentAngle += (d.targetAngle - d.currentAngle) * doorBlend;
        d.pivot.rotation.y = d.currentAngle;
      }
    }
    const winBlend = Math.min(1, dt * 7.5);
    for (const w of target.windowInteractables || []) {
      if (Math.abs(w.currentOffset - w.targetOffset) > 0.001) {
        this._requestShadows();
        w.currentOffset += (w.targetOffset - w.currentOffset) * winBlend;
        w.sashGroup.position[w.axis] = w.basePos + w.currentOffset;
      }
    }
    for (const r of target.fanRotors || []) {
      r.rotation.y += dt * 1.6;
    }
    const tSec = now * 0.001;
    for (const c of target.curtainMeshes || []) {
      c.mesh.rotation[c.axis] = Math.sin(tSec * 0.65 + c.phase) * 0.008;
    }
  }

  _requestShadows() {
    if (this.renderer) this.renderer.shadowMap.needsUpdate = true;
  }

  /** Redraw shadows when floors, roof, furniture, cutaway walls or the active view change. */
  _trackShadowState() {
    let sig = this.mode;
    if (this.mode === 'room') {
      const m = this.roomExplorer?.currentRoomModel;
      sig += `:${this.roomExplorer?.currentRoomId}:${m?.ceilingGroup.visible}:${m?.furnitureGroup.visible}`;
      for (const we of m?.wallEntries || []) sig += we.group.visible ? '1' : '0';
    } else {
      for (const fh of this.houseBuild?.floorHandles || []) {
        sig += `:${fh.group.visible}${fh.ceilingGroup.visible}${fh.roofGroup.visible}${fh.furnitureGroup.visible}${fh.group.position.y.toFixed(3)}`;
      }
      sig += `:${this.floorVis?.selectedFloor}`;
    }
    if (sig !== this._shadowSig) {
      this._shadowSig = sig;
      this._requestShadows();
    }
  }

  /** Tell the picture level how long a moving picture took; it makes the drawing lighter, never the model. */
  _adaptQuality(ms) {
    if (this.renderer) this._quality?.measure(ms, !this.preview?.playing && this.mode !== 'walkthrough');
  }

  /** Keep drawing for a moment after any input, so animations it starts are shown. */
  _wake(ms = 1500) {
    this._wakeUntil = performance.now() + ms;
  }

  /**
   * House view: draw freely while something moves, then one frame at full screen resolution
   * and stop. The still picture is crisp and the device can rest.
   */
  _renderHouse(now) {
    const cam = this.camCtrl.active;
    const e = cam.matrixWorld.elements;
    const last = this._lastCam || (this._lastCam = new Float64Array(17));
    let moved = Math.abs(last[16] - cam.projectionMatrix.elements[5]) > 1e-6;
    last[16] = cam.projectionMatrix.elements[5];
    for (let i = 0; i < 16; i++) {
      if (Math.abs(last[i] - e[i]) > 1e-5) moved = true;
      last[i] = e[i];
    }
    if (moved || this.renderer.shadowMap.needsUpdate) this._wakeUntil = Math.max(this._wakeUntil, now + 220);
    const q = this._quality;
    if (now < this._wakeUntil) {
      if (this._sharpShown) {
        this._sharpShown = false;
        this.renderer.setPixelRatio(q.ratio);
      }
      this._adaptQuality(now - this._prevHouseFrame);
      this._prevHouseFrame = now;
      this.renderer.render(this.houseScene, cam);
      return;
    }
    if (this._sharpShown) return;
    this._sharpShown = true;
    if (q.full > q.ratio) this.renderer.setPixelRatio(q.full);
    this.renderer.render(this.houseScene, cam);
  }

  _drawConstruction(frameMs, dt, compassEl) {
    const { show } = this;
    show.update(dt);
    // On a struggling device the picture gets a little coarser and shadows follow less often.
    this._adaptQuality(frameMs);
    this._showFrame += 1;
    this._showMs += (Math.min(frameMs, 200) - this._showMs) * 0.08;
    const { beat } = this._quality;
    const shadowEvery = this._showMs < beat * 1.45 ? 1 : this._showMs < beat * 2.2 ? 2 : 3;
    if (show.shadowsMoving && this._showFrame % shadowEvery === 0) this._requestShadows();
    this.renderer.render(this.houseScene, this.camCtrl.active);
    if (compassEl) compassEl.style.transform = `rotate(${-this.camCtrl.getHeadingDegrees().toFixed(1)}deg)`;
  }

  _stopLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _startLoop() {
    this._stopLoop();
    if (!this.renderer || this._disposed || this._contextLost || !this.el || this.el.hidden || document.hidden) return;
    this._lastTime = performance.now();
    this._prevHouseFrame = this._lastTime;
    this._sharpShown = false;
    this._wake();

    const walkFloorEl = this.el.querySelector('#v3dWalkFloor');
    const compassEl = this.el.querySelector('#v3dCompassArrow');
    const walkRoomEl = this.el.querySelector('#v3dWalkRoom');
    const cineBarEl = this.el.querySelector('#v3dCineBar');
    let lastWalkLabel = '';
    let lastRoom = null;
    walkRoomEl.textContent = '';
    let lastCompassDeg = NaN;

    const tick = (now) => {
      if (!this.renderer || this._disposed || this._contextLost || !this.el || this.el.hidden || document.hidden) {
        this.rafId = null;
        return;
      }
      const quality = this._quality;
      if (quality.asking || this.show?.preparing) {
        if (quality.asking) quality.hear(now - this._lastTime);
        if (quality.asking || this.show?.preparing) {
          this._lastTime = now;
          this._prevHouseFrame = now;
          this.rafId = requestAnimationFrame(tick);
          return;
        }
      }
      if (this.mode !== 'house' || this.show) {
        if (!this.show) this._adaptQuality(now - this._lastTime);
        if (this._sharpShown) {
          this._sharpShown = false;
          this.renderer.setPixelRatio(this._quality.ratio);
        }
      }
      const frameMs = now - this._lastTime;
      const dt = Math.min(0.08, Math.max(0.001, frameMs / 1000));
      this._lastTime = now;

      if (this.show) {
        this._drawConstruction(frameMs, dt, compassEl);
        this.rafId = requestAnimationFrame(tick);
        return;
      }

      this.floorVis?.update(dt);
      this._stepArchitecturalAnimations(this.houseBuild, dt, now);
      if (this.roomExplorer?.currentRoomModel) {
        this._stepArchitecturalAnimations(this.roomExplorer.currentRoomModel, dt, now);
      }

      if (this.mode !== 'gallery') this._trackShadowState();

      if (this.mode === 'walkthrough') {
        this.walkCtrl?.update(dt);
        const wLbl = this.walkCtrl?.getCurrentFloorLabel() || 'Ground Floor';
        if (walkFloorEl && wLbl !== lastWalkLabel) {
          lastWalkLabel = wLbl;
          walkFloorEl.textContent = wLbl;
        }
        const here = this._roomHere();
        this._trackReflections(here);
        if (here?.room !== lastRoom) {
          lastRoom = here?.room;
          walkRoomEl.textContent = lastRoom ? `${lastRoom.name}, ${roomSizeText(lastRoom, this.unit)}` : '';
        }
        this._updateLabels(dt);
        this.renderer.render(this.houseScene, this.camCtrl.persp);
      } else if (this.mode === 'room' && this.roomExplorer) {
        this.camCtrl?.update();
        this.roomExplorer.updateCutawayWalls(this.camCtrl.active);
        this._updateLabels(dt);
        this.renderer.render(this.roomExplorer.roomScene, this.camCtrl.active);
      } else if (this.mode === 'house') {
        if (this.preview?.playing) cineBarEl.style.transform = `scaleX(${this.preview.progress.toFixed(4)})`;
        this.preview?.update(Math.min(0.3, Math.max(0.001, frameMs / 1000))); // keeps its length on slow devices too
        if (this.preview) this._showFade(this.preview.fade);
        this.camCtrl?.update();
        if (this.preview?.playing || this.preview?.standing) this._followTour();
        if (this.camCtrl) {
          if (now < this._wakeUntil || !this._sharpShown) this._updateLabels(dt);
          this._renderHouse(now);
        }
      }

      if (this.camCtrl && compassEl) {
        const deg = this.camCtrl.getHeadingDegrees();
        if (Math.abs(deg - lastCompassDeg) > 0.08) {
          lastCompassDeg = deg;
          compassEl.style.transform = `rotate(${-deg.toFixed(1)}deg)`;
        }
      }

      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _disposeThree() {
    this._disposed = true;
    this._roomLoadSeq += 1;
    this._stopLoop();
    this._stopConstruction();
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    if (this._canvasEl) {
      this._canvasEl.removeEventListener('pointerdown', this._onCanvasPointerDown);
      this._canvasEl.removeEventListener('pointerup', this._onCanvasPointerUp);
      this._canvasEl.removeEventListener('webglcontextlost', this._onContextLost, false);
      this._canvasEl.removeEventListener('webglcontextrestored', this._onContextRestored, false);
      this._canvasEl = null;
    }
    this.preview = null;
    this.labels = null;
    this._roomLabel = null;
    this.walkCtrl?.dispose();
    this.walkCtrl = null;
    this.floorVis?.dispose();
    this.floorVis = null;
    this.roomExplorer?.dispose();
    this.roomExplorer = null;
    this.camCtrl?.dispose();
    this.camCtrl = null;
    if (this.houseBuild?.root) {
      disposeGltfTree(this.houseBuild.root);
    }
    if (this.houseScene) {
      this.houseScene.environment = null;
      this.houseScene.background?.dispose?.();
      this.houseScene.clear();
      this.houseScene = null;
    }
    this._reflections?.dispose(null);
    this._reflections = null;
    this._sunLight = null;
    this._hemi = null;
    this._extraLights = [];
    if (this._envRT) {
      this._envRT.dispose();
      this._envRT = null;
    }
    this.houseBuild = null;
    this.gltfLoader = null;
    this._webHouse?.dispose();
    this._webHouse = null;
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement?.remove();
      this.renderer = null;
    }
  }

  close() {
    this._abortCtrl?.abort();
    this._abortCtrl = null;
    this._setSidebarOpen(false);
    this._clearStaleMedia();
    this._disposeThree();
    this.mode = 'house';
    this.manifest = null;
    this.sceneData = null;
    this.candidate = null;
    this.timeOfDay = 'day';
    if (this.el) {
      this.el.querySelector('#v3dFloorBtns').innerHTML = '';
      this.el.querySelector('#v3dSidebarRooms').innerHTML = '';
      this.el.hidden = true;
      document.documentElement.classList.remove('v3d-open');
    }
  }
}
