/**
 * ViewerUI — clean, adaptive, mobile + laptop 3D House & Individual Room Viewer.
 *
 * Strictly consumes validated 2D candidate data produced by the existing engine.
 * Essential controls only:
 *   - Complete House (drag/touch rotate, scroll/pinch zoom, Reset View, Floor selector when multi-floor)
 *   - Individual Rooms gallery + Cutaway / Complete / Interior / Top inspection
 *   - Walkthrough (fixed 75° FOV, automatic proximity doors, WASD+mouse on laptop, joystick+look-pad on mobile)
 *   - Adaptive rendering quality (pixelRatio & shadow map tuned to device capability; identical geometry!)
 */

import * as THREE from '../vendor/three/three.module.js';
import { formatDims, formatArea } from '../engine/config/units.js';
import { adaptFloorPlanTo3D } from './floorPlanDataAdapter.js';
import { validate3DSceneData } from './geometryValidator3d.js';
import { MaterialManager } from './materialManager.js';
import { buildHouseScene, disposeObject3D } from './builders/sceneBuilder.js';
import { CameraController } from './cameraController.js';
import { FloorVisibilityController } from './floorVisibilityController.js';
import { RoomExplorer } from './roomExplorer.js';
import { WalkthroughController } from './walkthroughController.js';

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

export class Viewer3DModal {
  constructor() {
    this.el = null;
    this.mode = 'house'; // 'house' | 'gallery' | 'room' | 'walkthrough'
    this.unit = 'ft';
    this.candidate = null;
    this.sceneData = null;
    this.mats = null;
    this.houseScene = null;
    this.houseBuild = null;
    this.renderer = null;
    this.camCtrl = null;
    this.floorVis = null;
    this.roomExplorer = null;
    this.walkCtrl = null;
    this.rafId = null;
    this._lastTime = 0;
    this._isMobile = false;
    this._sidebarOpen = false;
    this._raycaster = new THREE.Raycaster();
    this._ptrDownPos = null;
    this._resizeObserver = null;
    this._onEsc = (e) => {
      if (e.key === 'Escape' && this.el && !this.el.hidden) {
        if (this.mode === 'walkthrough') this._switchMode('house');
      }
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
          <button id="v3dBack2d" class="v3d-btn" type="button">← Back<span class="v3d-hide-xs"> to 2D</span></button>
          <button id="v3dMenuBtn" class="v3d-btn v3d-mobile-only" type="button" aria-expanded="false">☰ Rooms</button>
          <div class="v3d-title-wrap">
            <div id="v3dTitle" class="v3d-title">3D House Studio</div>
            <div id="v3dSubtitle" class="v3d-subtitle">Exact geometry from generated 2D plan</div>
          </div>
        </div>
        <div class="v3d-nav-group v3d-mode-tabs" role="tablist">
          <button id="v3dModeHouse" class="v3d-btn active" type="button">Complete House</button>
          <button id="v3dModeGallery" class="v3d-btn" type="button">Individual Rooms</button>
          <button id="v3dModeWalk" class="v3d-btn" type="button">Walkthrough</button>
        </div>
        <div class="v3d-nav-group v3d-util-group">
          <button id="v3dReset" class="v3d-btn" type="button">Reset View</button>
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
              <label class="v3d-toggle"><input id="v3dChkRoof" type="checkbox" checked /><span>Roof / Ceiling</span></label>
              <label class="v3d-toggle"><input id="v3dChkFurn" type="checkbox" checked /><span>Furniture</span></label>
              <label id="v3dExplodeWrap" class="v3d-toggle"><input id="v3dChkExplode" type="checkbox" /><span>Exploded View</span></label>
            </div>
          </div>
          <div>
            <h4 class="v3d-section-title">Rooms</h4>
            <div id="v3dSidebarRooms"></div>
          </div>
        </aside>

        <main class="v3d-stage">
          <div id="v3dCanvasHost" class="v3d-canvas-host"></div>

          <!-- Live True-North Compass -->
          <div class="v3d-compass" title="True North indicator">
            <div id="v3dCompassArrow" class="v3d-compass-arrow">
              <svg viewBox="0 0 40 40" width="44" height="44">
                <polygon points="20,4 25,21 20,17 15,21" fill="#1d4ed8"/>
                <polygon points="20,36 25,21 20,24 15,21" fill="#94a3b8"/>
                <text x="20" y="13" text-anchor="middle" font-size="6.5" font-weight="800" fill="#ffffff">N</text>
              </svg>
            </div>
          </div>

          <!-- Independent Room Inspection Floating Controls -->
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
              <button id="v3dPrevRoom" class="v3d-btn" type="button">← Prev</button>
              <button id="v3dNextRoom" class="v3d-btn" type="button">Next →</button>
              <button id="v3dBackGallery" class="v3d-btn" type="button">All Rooms</button>
              <button id="v3dBackHouse" class="v3d-btn v3d-btn-primary" type="button">Complete House</button>
            </div>
          </div>

          <!-- Walkthrough Floating HUD (Minimal!) -->
          <div id="v3dWalkHud" class="v3d-walk-hud" hidden>
            <span id="v3dWalkFloor">Ground Floor</span>
            <button id="v3dWalkHelpBtn" class="v3d-help-btn" type="button" title="Show controls" aria-label="Show walkthrough controls">?</button>
            <button id="v3dExitWalk" class="v3d-btn v3d-btn-danger" type="button">Exit<span class="v3d-hide-xs"> Walkthrough</span></button>
          </div>

          <!-- Compact First-Walkthrough Instruction Overlay (auto-dismisses on navigation) -->
          <div id="v3dWalkIntro" class="v3d-walk-intro" hidden>
            <p class="v3d-walk-hint-desktop"><strong>Laptop:</strong> Use WASD to move and move/drag your mouse to look around. Doors open automatically; click sliding windows to open or close.</p>
            <p class="v3d-walk-hint-touch"><strong>Mobile:</strong> Use the joystick on the left to move and drag the right look area to look around. Doors open automatically; tap sliding windows to toggle.</p>
            <button id="v3dWalkIntroDismiss" class="v3d-btn v3d-btn-primary" type="button">Got it</button>
          </div>

          <!-- Dedicated Mobile Right-Side Touch-Look Zone (keeps rest of screen clean for tapping windows/UI) -->
          <div id="v3dWalkLookZone" class="v3d-walk-look-zone" aria-label="Touch look area" hidden>
            <span class="v3d-look-label">Drag to look</span>
          </div>

          <!-- Small Virtual Movement Joystick (Mobile lower-left) -->
          <div id="v3dWalkStickWrap" class="v3d-walk-stick-wrap" hidden>
            <div id="v3dWalkStick" class="v3d-walk-stick" title="Drag to walk" aria-label="Movement joystick">
              <span class="v3d-stick-dir v3d-stick-n">▲</span>
              <span class="v3d-stick-dir v3d-stick-s">▼</span>
              <span class="v3d-stick-dir v3d-stick-w">◀</span>
              <span class="v3d-stick-dir v3d-stick-e">▶</span>
              <div id="v3dWalkKnob" class="v3d-walk-knob"></div>
            </div>
          </div>

          <!-- Minimal Complete-House Zoom Bar (Rotate via drag / touch, Zoom via scroll / pinch or +/-) -->
          <div id="v3dBottomBar" class="v3d-bottom-bar">
            <button id="v3dZoomOut" class="v3d-btn" type="button" aria-label="Zoom out">−</button>
            <button id="v3dZoomIn" class="v3d-btn" type="button" aria-label="Zoom in">+</button>
            <button id="v3dFit" class="v3d-btn" type="button">Reset View</button>
          </div>

          <!-- Explore Individual Rooms Gallery -->
          <div id="v3dGallery" class="v3d-gallery" hidden></div>

          <!-- Loading / Fallback Status Overlay -->
          <div id="v3dStatus" class="v3d-status-overlay" hidden>
            <div class="v3d-status-card">
              <strong id="v3dStatusTitle" style="font-size:15px;">Building 3D House…</strong>
              <p id="v3dStatusMsg" style="font-size:12.5px;color:#475569;margin:8px 0 12px;"></p>
              <button id="v3dStatusClose" class="v3d-btn" type="button" hidden>Back to 2D Plan</button>
            </div>
          </div>
        </main>
      </div>
    `;
    document.body.appendChild(div);
    this.el = div;
    this._bindEvents();
  }

  _bindEvents() {
    const q = (id) => this.el.querySelector(id);
    q('#v3dBack2d').addEventListener('click', () => this.close());
    q('#v3dMenuBtn').addEventListener('click', () => this._setSidebarOpen(!this._sidebarOpen));
    q('#v3dSidebarBackdrop').addEventListener('click', () => this._setSidebarOpen(false));
    q('#v3dStatusClose').addEventListener('click', () => this.close());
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

    const resetAction = () => {
      if (!this.camCtrl || !this.sceneData) return;
      if (this.mode === 'room' && this.roomExplorer?.currentRoomModel) {
        this.roomExplorer.setRoomViewMode(this.roomExplorer.roomViewMode, this.camCtrl, false);
      } else if (this.mode === 'walkthrough') {
        this.walkCtrl?.enter();
      } else if (this.houseBuild) {
        this.camCtrl.setInteriorLimits(false);
        this.camCtrl.goToPreset('iso', this.houseBuild.buildingBox, this.sceneData.facing, false);
      }
    };
    q('#v3dReset').addEventListener('click', resetAction);
    q('#v3dFit').addEventListener('click', resetAction);

    q('#v3dChkRoof').addEventListener('change', (e) => {
      this.floorVis?.setShowRoof(e.target.checked);
    });
    q('#v3dChkFurn').addEventListener('change', (e) => {
      this.floorVis?.setShowFurniture(e.target.checked);
      this.roomExplorer?.setShowFurniture(e.target.checked);
    });
    q('#v3dChkExplode').addEventListener('change', (e) => {
      this.floorVis?.setExploded(e.target.checked);
    });

    q('#v3dZoomIn').addEventListener('click', () => this.camCtrl?.zoomBy(0.8));
    q('#v3dZoomOut').addEventListener('click', () => this.camCtrl?.zoomBy(1.25));

    // Room view mode buttons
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

    // Forward short taps on mobile look pad to sliding-window raycasting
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
  }

  _showStatus(title, msg, showClose = false) {
    const st = this.el.querySelector('#v3dStatus');
    this.el.querySelector('#v3dStatusTitle').textContent = title;
    this.el.querySelector('#v3dStatusMsg').textContent = msg;
    this.el.querySelector('#v3dStatusClose').hidden = !showClose;
    st.hidden = false;
  }

  _hideStatus() {
    this.el.querySelector('#v3dStatus').hidden = true;
  }

  open(candidate, unit = 'ft') {
    this._ensureDOM();
    this.unit = unit;
    this._isMobile = isMobileOrTouchDevice();
    this.el.hidden = false;

    if (!hasWebGL()) {
      this._showStatus(
        'WebGL Not Available',
        'Your browser or device does not appear to support WebGL 3D rendering. Please enable hardware acceleration or try a modern browser.',
        true
      );
      return;
    }

    this._showStatus('Building 3D House…', 'Preparing rooms, openings, stairs, and furniture directly from the generated 2D floor plan.', false);
    this._disposeThree();

    requestAnimationFrame(() => {
      try {
        this.candidate = candidate;
        this.sceneData = adaptFloorPlanTo3D(candidate);
        const check = validate3DSceneData(this.sceneData, candidate);
        if (!check.valid) {
          this._showStatus(
            '3D Geometry Validation Failed',
            `Cannot render an inaccurate model: ${check.errors.join(' ')}`,
            true
          );
          return;
        }

        const inp = this.sceneData.input;
        const ob = this.sceneData.envelope?.outerBounds;
        const bldgDims = ob ? ` · Bldg ${formatDims(ob.wFt, ob.dFt, unit)}` : '';
        this.el.querySelector('#v3dTitle').textContent = `${inp.facing.toUpperCase()}-Facing ${inp.floors} ${inp.bhk}BHK`;
        this.el.querySelector('#v3dSubtitle').textContent =
          `Plot ${formatDims(inp.plotWidth, inp.plotLength, unit)}${bldgDims} · ${check.stats.rooms} rooms`;

        this._initRendererAndScene();
        this._populateFloorAndRoomControls();
        this._switchMode('house', true);
        this._hideStatus();
        this._startLoop();
      } catch (err) {
        console.error('3D viewer build error:', err);
        this._showStatus('Unable to Build 3D Model', String(err?.message || err), true);
      }
    });
  }

  _initRendererAndScene() {
    const host = this.el.querySelector('#v3dCanvasHost');
    host.innerHTML = '';
    const w = Math.max(280, host.clientWidth || window.innerWidth);
    const h = Math.max(220, host.clientHeight || window.innerHeight - 60);

    // Adaptive rendering quality — lighter shadow map & pixel ratio on mobile without altering geometry!
    const mobile = isMobileOrTouchDevice();
    this._isMobile = mobile;
    const shadowSize = mobile ? 1024 : 2048;

    this.renderer = new THREE.WebGLRenderer({ antialias: !mobile, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));
    this.renderer.setSize(w, h);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = mobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.04;
    host.appendChild(this.renderer.domElement);

    this.mats = new MaterialManager();
    this.mats.setLightingPreset('day');
    this.houseScene = new THREE.Scene();
    this.houseScene.background = new THREE.Color(0xdce8f4);
    this.houseScene.fog = new THREE.Fog(0xdce8f4, 52, 130);

    // Clean balanced architectural daylight rig
    const hemi = new THREE.HemisphereLight(0xf8fbff, 0xc8c0b4, 0.96);
    this.houseScene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff6e5, 1.42);
    sun.position.set(22, 34, 20);
    sun.castShadow = true;
    sun.shadow.mapSize.set(shadowSize, shadowSize);
    sun.shadow.camera.near = 5;
    sun.shadow.camera.far = 95;
    const sc = Math.max(this.sceneData.plot.bounds.wM, this.sceneData.plot.bounds.dM) * 1.15;
    sun.shadow.camera.left = -sc;
    sun.shadow.camera.right = sc;
    sun.shadow.camera.top = sc;
    sun.shadow.camera.bottom = -sc;
    sun.shadow.bias = -0.0008;
    sun.shadow.normalBias = 0.03;
    this.houseScene.add(sun);

    const fill = new THREE.DirectionalLight(0xdbeafe, 0.42);
    fill.position.set(-18, 14, -18);
    this.houseScene.add(fill);

    const obCenter = this.sceneData.envelope.outerBounds;
    const interiorWarm = new THREE.PointLight(0xffdca0, 0.28, 28, 1.3);
    interiorWarm.position.set(obCenter.cxM, this.sceneData.envelope.plinthHeightM + 2.5, obCenter.czM);
    this.houseScene.add(interiorWarm);

    this.houseBuild = buildHouseScene(this.sceneData, this.mats);
    this.houseScene.add(this.houseBuild.root);

    // Short click/tap on canvas toggles operable sliding windows only (ordinary doors are automatic!)
    this.renderer.domElement.addEventListener('pointerdown', (e) => {
      this._ptrDownPos = { x: e.clientX, y: e.clientY };
    });
    this.renderer.domElement.addEventListener('pointerup', (e) => {
      if (!this._ptrDownPos) return;
      const dist = Math.hypot(e.clientX - this._ptrDownPos.x, e.clientY - this._ptrDownPos.y);
      this._ptrDownPos = null;
      if (dist > 6) return;
      this._handleWindowToggleClick(e.clientX, e.clientY);
    });

    this.camCtrl = new CameraController(this.renderer.domElement, w, h);
    this.floorVis = new FloorVisibilityController(this.houseBuild);
    this.roomExplorer = new RoomExplorer(this.sceneData, this.mats);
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

    this._lastHostW = w;
    this._lastHostH = h;
    this._resizeObserver?.disconnect();
    this._resizeObserver = new ResizeObserver(() => {
      if (!this.renderer || !this.camCtrl || !host) return;
      const nw = Math.max(100, host.clientWidth);
      const nh = Math.max(100, host.clientHeight);
      if (nw === this._lastHostW && nh === this._lastHostH) return;
      this._lastHostW = nw;
      this._lastHostH = nh;
      this.renderer.setSize(nw, nh);
      this.camCtrl.resize(nw, nh);
    });
    this._resizeObserver.observe(host);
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
        if (this.mode !== 'house') this._switchMode('house');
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
          <h2>Individual Rooms</h2>
          <p>Exact dimensions, openings, and furniture from the generated 2D house plan.</p>
        </div>
        <button id="v3dGalBackHouse" class="v3d-btn v3d-btn-primary" type="button">Complete House</button>
      </div>`;

    gal.querySelector('#v3dGalBackHouse').addEventListener('click', () => this._switchMode('house'));

    const thumbQueue = [];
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
          <div id="${esc(thumbId)}" class="v3d-thumb">Rendering preview…</div>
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

    let i = 0;
    const step = () => {
      if (this.mode !== 'gallery' || !this.roomExplorer || !this.renderer) return;
      const batch = Math.min(i + 2, thumbQueue.length);
      for (; i < batch; i++) {
        const item = thumbQueue[i];
        try {
          const url = this.roomExplorer.getThumbnail(item.roomId, this.renderer);
          if (url && item.el) item.el.innerHTML = `<img src="${url}" alt="3D preview" />`;
        } catch {
          if (item.el) item.el.textContent = '3D Cutaway Ready';
        }
      }
      if (i < thumbQueue.length) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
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

  _openRoom(roomId) {
    if (!this.roomExplorer || !this.camCtrl) return;
    this._setSidebarOpen(false);
    const rm = this.roomExplorer.openRoom(roomId, this.camCtrl, 'cutaway');
    this._switchMode('room', true);
    this.el.querySelector('#v3dRoomName').textContent = rm.name;
    this.el.querySelector('#v3dRoomMeta').textContent =
      `${rm.floorName} · ${formatRoomDims(rm, this.unit)} · ${formatArea(rm.areaSqFt, this.unit)}`;
    this._syncRoomModeButtons();

    for (const b of this.el.querySelectorAll('.v3d-room-item')) {
      b.classList.toggle('active', b.dataset.roomId === roomId);
    }
  }

  _syncRoomModeButtons() {
    const cur = this.roomExplorer?.roomViewMode || 'cutaway';
    for (const b of this.el.querySelectorAll('[data-rmode]')) {
      b.classList.toggle('active', b.dataset.rmode === cur);
    }
  }

  _switchMode(nextMode, instant = false) {
    if (this.mode === 'walkthrough' && nextMode !== 'walkthrough') {
      this.walkCtrl?.exit();
      const knob = this.el?.querySelector('#v3dWalkKnob');
      if (knob) knob.style.transform = 'translate(0px, 0px)';
      if (this.camCtrl?.controls) this.camCtrl.controls.enabled = true;
    }
    this.mode = nextMode;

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
      this.camCtrl.goToPreset('iso', this.houseBuild.buildingBox, this.sceneData.facing, instant);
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
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1
    );
    const cam = this.mode === 'walkthrough' ? this.camCtrl.persp : this.camCtrl.active;
    const targetObj = this.mode === 'room' && this.roomExplorer?.currentRoomModel
      ? this.roomExplorer.currentRoomModel
      : this.houseBuild;
    if (!targetObj) return;

    this._raycaster.setFromCamera(ndc, cam);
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
        d.currentAngle += (d.targetAngle - d.currentAngle) * doorBlend;
        d.pivot.rotation.y = d.currentAngle;
      }
    }
    const winBlend = Math.min(1, dt * 7.5);
    for (const w of target.windowInteractables || []) {
      if (Math.abs(w.currentOffset - w.targetOffset) > 0.001) {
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

  _startLoop() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this._lastTime = performance.now();

    const walkFloorEl = this.el.querySelector('#v3dWalkFloor');
    const compassEl = this.el.querySelector('#v3dCompassArrow');
    let lastWalkLabel = '';
    let lastCompassDeg = NaN;

    const tick = (now) => {
      if (!this.el || this.el.hidden || !this.renderer) return;
      const dt = Math.min(0.08, Math.max(0.001, (now - this._lastTime) / 1000));
      this._lastTime = now;

      this.floorVis?.update(dt);
      this._stepArchitecturalAnimations(this.houseBuild, dt, now);
      if (this.roomExplorer?.currentRoomModel) {
        this._stepArchitecturalAnimations(this.roomExplorer.currentRoomModel, dt, now);
      }

      if (this.mode === 'walkthrough') {
        this.walkCtrl?.update(dt);
        const wLbl = this.walkCtrl?.getCurrentFloorLabel() || 'Ground Floor';
        if (walkFloorEl && wLbl !== lastWalkLabel) {
          lastWalkLabel = wLbl;
          walkFloorEl.textContent = wLbl;
        }
        this.renderer.render(this.houseScene, this.camCtrl.persp);
      } else if (this.mode === 'room' && this.roomExplorer) {
        this.camCtrl?.update();
        this.roomExplorer.updateCutawayWalls(this.camCtrl.active);
        this.renderer.render(this.roomExplorer.roomScene, this.camCtrl.active);
      } else if (this.mode === 'house') {
        this.camCtrl?.update();
        this.renderer.render(this.houseScene, this.camCtrl.active);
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
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this._resizeObserver?.disconnect();
    this._resizeObserver = null;
    this.walkCtrl?.dispose();
    this.walkCtrl = null;
    this.floorVis?.dispose();
    this.floorVis = null;
    this.roomExplorer?.dispose();
    this.roomExplorer = null;
    this.camCtrl?.dispose();
    this.camCtrl = null;
    if (this.houseScene && this.mats) {
      disposeObject3D(this.houseScene, this.mats);
    }
    this.houseScene = null;
    this.houseBuild = null;
    this.mats?.dispose();
    this.mats = null;
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.domElement?.remove();
      this.renderer = null;
    }
  }

  close() {
    this._setSidebarOpen(false);
    this._disposeThree();
    if (this.el) this.el.hidden = true;
  }
}
