/**
 * ModelGenerationJobManager — manages async background Blender generation jobs,
 * SHA-256 geometry-hash caching, live stage progress updates, timeouts, safe
 * Windows/POSIX subprocess cleanup, LRU cache pruning, and safe file access
 * inside `generated-houses/<hash>/`.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { BlenderExecutableManager } from './blenderExecutableManager.js';
import { validateSceneInputForBlender, validateExportedBundle } from './modelValidationService.js';

export const MODEL_CACHE_VERSION = 'b53_v30';

const HASH_RE = /^[a-f0-9]{16,64}$/;
const ALLOWED_REL_EXT = new Set(['.glb', '.json', '.png']);
const MAX_JOBS_RETAINED = 40;
const MAX_CACHED_MODELS = 25;

const STAGE_PROGRESS = Object.freeze({
  preparing: { label: 'Preparing floor plan', pct: 8 },
  textures: { label: 'Preparing PBR textures', pct: 18 },
  building: { label: 'Building architectural model', pct: 38 },
  materials: { label: 'Applying materials', pct: 54 },
  furnishing: { label: 'Furnishing rooms', pct: 68 },
  exporting: { label: 'Exporting 3D model', pct: 80 },
  rendering: { label: 'Rendering architectural preview', pct: 88 },
  rooms: { label: 'Exporting room views', pct: 94 },
  validating: { label: 'Preparing interactive viewer', pct: 98 },
  ready: { label: 'Ready', pct: 100 },
});

function safeRmDir(dirPath) {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 });
    }
  } catch {
    // Best-effort cleanup on Windows when a killed subprocess is releasing handles.
  }
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
      });
      killer.unref?.();
    } catch {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }
    return;
  }

  try {
    // Detached POSIX process group kill ensures child helpers never orphan.
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

function sanitizePublicErrorMessage(raw, fallback = 'Export validation failed.') {
  const s = String(raw || '').replace(/[a-zA-Z]:\\[^\s'"]+|\/(?:Users|home|tmp|var|opt|usr)\/[^\s'"]+/g, '<path>');
  return s.slice(0, 240) || fallback;
}

/**
 * Compute deterministic SHA-256 geometry hash from the canonical scene data
 * so identical floor plans reuse cached Blender models immediately.
 */
export function computeSceneGeometryHash(sceneData, scriptVersion = MODEL_CACHE_VERSION) {
  const payload = JSON.stringify({
    v: scriptVersion,
    facing: sceneData.facing,
    includeWaterTank: Boolean(sceneData.includeWaterTank),
    plot: sceneData.plot,
    envelope: sceneData.envelope,
    externalStair: sceneData.externalStair,
    roofSteps: sceneData.roofSteps,
    parking: sceneData.parking,
    rearCornerBath: sceneData.rearCornerBath,
    floors: (sceneData.floors || []).map((f) => ({
      floorIndex: f.floorIndex,
      baseElevM: f.baseElevM,
      clearWallHeightM: f.clearWallHeightM,
      parts: f.parts?.map((p) => ({ id: p.id, type: p.type, bounds: p.bounds, mergeGroup: p.mergeGroup, isFrontSlabTerrace: p.isFrontSlabTerrace })),
      walls: f.walls?.map((w) => ({ id: w.id, kind: w.kind, isParapet: w.isParapet, bounds: w.bounds, heightM: w.heightM, openings: w.openings })),
      cornerPillars: f.cornerPillars,
      parapetCornerPillars: f.parapetCornerPillars,
      terraceBridges: f.terraceBridges,
      passageSlabs: f.passageSlabs,
      passageColumns: f.passageColumns,
      upperCompoundWalls: f.upperCompoundWalls,
      roofPlates: f.roofPlates,
      roofGate: f.roofGate,
      rooms: f.rooms?.map((r) => ({ id: r.id, type: r.type, name: r.name, bbox: r.bbox, furniture: r.furniture })),
    })),
  });
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

/**
 * Prepare JSON-serializable payload from normalized `sceneData` (stripping Map instances).
 */
export function serializeSceneDataForBlender(sceneData) {
  const clean = { ...sceneData };
  delete clean.roomsById;
  delete clean.allRooms;
  return clean;
}

export class ModelGenerationJobManager {
  constructor({
    rootDir = process.cwd(),
    env = process.env,
    blenderManager = new BlenderExecutableManager(env),
    maxCachedModels = MAX_CACHED_MODELS,
    maxJobsRetained = MAX_JOBS_RETAINED,
  } = {}) {
    this.rootDir = path.resolve(rootDir);
    this.env = env;
    this.blenderManager = blenderManager;
    this.modelsRoot = path.join(this.rootDir, 'generated-houses');
    this.blenderScript = path.join(this.rootDir, 'blender', 'generate_house.py');
    this.texturesDir = path.join(this.rootDir, 'assets', 'textures');
    this.timeoutMs = Math.max(30000, Number(env.BLENDER_TIMEOUT_MS) || 300000);
    this.maxConcurrent = Math.max(1, Number(env.BLENDER_MAX_CONCURRENT) || 1);
    this.renderPreview = String(env.BLENDER_PREVIEW_RENDER ?? 'true').toLowerCase() !== 'false';
    this.maxCachedModels = Math.max(5, Number(maxCachedModels) || MAX_CACHED_MODELS);
    this.maxJobsRetained = Math.max(10, Number(maxJobsRetained) || MAX_JOBS_RETAINED);

    this.jobs = new Map();           // jobId -> job object
    this.activeByHash = new Map();   // hash -> jobId
    this._activeChildren = new Map(); // jobId -> { child, timer, tmpDir, aborted, markAborted }
    this.queue = [];
    this.runningCount = 0;
    this._disposed = false;

    fs.mkdirSync(this.modelsRoot, { recursive: true });
    fs.mkdirSync(this.texturesDir, { recursive: true });
  }

  _buildPublicUrls(hash, manifest) {
    const base = `/api/3d/models/${hash}`;
    return {
      ...manifest,
      modelHash: hash,
      houseUrl: `${base}/house.glb`,
      previewUrl: manifest.previewFile ? `${base}/${manifest.previewFile}` : null,
      floors: (manifest.floors || []).map((f) => ({
        ...f,
        url: `${base}/${f.file}`,
      })),
      rooms: (manifest.rooms || []).map((r) => ({
        ...r,
        url: `${base}/${r.file}`,
      })),
    };
  }

  _touchCacheEntry(manifestPath) {
    try {
      const now = new Date();
      fs.utimesSync(manifestPath, now, now);
    } catch {
      // ignore if read-only or removed concurrently
    }
  }

  _tryLoadCachedManifest(hash, sceneData) {
    const outDir = path.join(this.modelsRoot, hash);
    const manifestPath = path.join(outDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) return null;
    const check = validateExportedBundle(outDir, sceneData);
    if (!check.valid || !check.manifest) return null;
    this._touchCacheEntry(manifestPath);
    return this._buildPublicUrls(hash, check.manifest);
  }

  _pruneOldCachedModels(protectHash = null) {
    try {
      const entries = fs.readdirSync(this.modelsRoot, { withFileTypes: true });
      const candidates = [];
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        if (!HASH_RE.test(ent.name)) continue;
        const dirPath = path.join(this.modelsRoot, ent.name);
        let mtimeMs = 0;
        try {
          const mp = path.join(dirPath, 'manifest.json');
          mtimeMs = fs.existsSync(mp) ? fs.statSync(mp).mtimeMs : fs.statSync(dirPath).mtimeMs;
        } catch {
          mtimeMs = 0;
        }
        candidates.push({ hash: ent.name, dirPath, mtimeMs });
      }
      if (candidates.length <= this.maxCachedModels) return;

      candidates.sort((a, b) => a.mtimeMs - b.mtimeMs);
      let remaining = candidates.length;
      for (const c of candidates) {
        if (remaining <= this.maxCachedModels) break;
        if (c.hash === protectHash || this.activeByHash.has(c.hash)) continue;
        safeRmDir(c.dirPath);
        remaining -= 1;
      }
    } catch {
      // Non-fatal cache housekeeping failure
    }
  }

  getJob(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    return {
      ok: true,
      jobId: job.jobId,
      hash: job.hash,
      status: job.status,
      stage: job.stage,
      stageLabel: job.stageLabel,
      progress: job.progress,
      cached: Boolean(job.cached),
      manifest: job.manifest || null,
      error: job.error || null,
      elapsedMs: job.finishedAt ? job.finishedAt - job.startedAt : Date.now() - job.startedAt,
    };
  }

  resolveModelFilePath(hash, relPath) {
    if (!HASH_RE.test(String(hash || ''))) return null;
    if (!relPath || typeof relPath !== 'string') return null;
    if (relPath.includes('..') || relPath.includes('\0') || relPath.includes('\\') || relPath.startsWith('/')) {
      return null;
    }
    if (/%2e%2e|%5c|%00/i.test(relPath)) return null;
    const ext = path.extname(relPath).toLowerCase();
    if (!ALLOWED_REL_EXT.has(ext)) return null;

    const hashDir = path.resolve(this.modelsRoot, hash);
    const full = path.resolve(hashDir, relPath);
    if (!full.startsWith(`${hashDir}${path.sep}`)) return null;

    // Symlink escape guard when target already exists on disk
    try {
      if (fs.existsSync(full) && fs.existsSync(hashDir)) {
        const realBase = fs.realpathSync(hashDir);
        const realTarget = fs.realpathSync(full);
        if (!realTarget.startsWith(`${realBase}${path.sep}`)) return null;
      }
    } catch {
      return null;
    }
    return full;
  }

  async submit(sceneData) {
    if (this._disposed) {
      return {
        ok: false,
        status: 'unavailable',
        error: '3D generation service is shutting down.',
      };
    }

    const val = validateSceneInputForBlender(sceneData);
    if (!val.valid) {
      return {
        ok: false,
        status: 'invalid',
        error: `Invalid floor-plan geometry: ${sanitizePublicErrorMessage(val.errors.join(' '), 'Invalid input.')}`,
      };
    }

    const hash = computeSceneGeometryHash(sceneData, MODEL_CACHE_VERSION);

    // Reuse valid cached model immediately without invoking Blender
    const cachedManifest = this._tryLoadCachedManifest(hash, sceneData);
    if (cachedManifest) {
      const jobId = `cached_${hash}`;
      const now = Date.now();
      const job = {
        jobId,
        hash,
        status: 'ready',
        stage: 'ready',
        stageLabel: STAGE_PROGRESS.ready.label,
        progress: 100,
        cached: true,
        manifest: cachedManifest,
        error: null,
        startedAt: now,
        finishedAt: now,
      };
      this.jobs.set(jobId, job);
      this._pruneOldJobs();
      return this.getJob(jobId);
    }

    // Deduplicate identical in-flight generation job
    const existingId = this.activeByHash.get(hash);
    if (existingId && this.jobs.has(existingId)) {
      return this.getJob(existingId);
    }

    const info = await this.blenderManager.detect();
    if (this._disposed) {
      return {
        ok: false,
        status: 'unavailable',
        error: '3D generation service is shutting down.',
      };
    }
    if (!info.available) {
      return {
        ok: false,
        status: 'unavailable',
        error: 'This server does not make 3D files. The house is built in the browser instead.',
      };
    }

    const jobId = `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const job = {
      jobId,
      hash,
      status: 'queued',
      stage: 'preparing',
      stageLabel: STAGE_PROGRESS.preparing.label,
      progress: STAGE_PROGRESS.preparing.pct,
      cached: false,
      manifest: null,
      error: null,
      startedAt: Date.now(),
      finishedAt: null,
      _sceneData: serializeSceneDataForBlender(sceneData),
      _exe: info.executable,
    };
    this.jobs.set(jobId, job);
    this.activeByHash.set(hash, jobId);
    this.queue.push(jobId);
    this._pruneOldJobs();
    this._drainQueue();
    return this.getJob(jobId);
  }

  _pruneOldJobs() {
    if (this.jobs.size <= this.maxJobsRetained) return;
    const entries = Array.from(this.jobs.entries())
      .filter(([, j]) => j.status === 'ready' || j.status === 'failed')
      .sort((a, b) => (a[1].finishedAt || 0) - (b[1].finishedAt || 0));
    while (this.jobs.size > this.maxJobsRetained && entries.length > 0) {
      const [id] = entries.shift();
      this.jobs.delete(id);
    }
  }

  _drainQueue() {
    if (this._disposed) return;
    while (this.runningCount < this.maxConcurrent && this.queue.length > 0) {
      const jobId = this.queue.shift();
      const job = this.jobs.get(jobId);
      if (!job) continue;
      this.runningCount += 1;
      this._runBlenderJob(job).finally(() => {
        this.runningCount -= 1;
        this.activeByHash.delete(job.hash);
        delete job._sceneData;
        delete job._exe;
        this._pruneOldJobs();
        if (!this._disposed) this._drainQueue();
      });
    }
  }

  _setStage(job, stage) {
    const meta = STAGE_PROGRESS[stage];
    if (!meta) return;
    // Strictly monotonic progress: never jump backwards.
    if (meta.pct < (job.progress || 0)) return;
    job.stage = stage;
    job.stageLabel = meta.label;
    job.progress = meta.pct;
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;

    while (this.queue.length > 0) {
      const jobId = this.queue.shift();
      const job = this.jobs.get(jobId);
      if (!job) continue;
      job.status = 'failed';
      job.error = 'Server shutting down before 3D generation started.';
      job.finishedAt = Date.now();
      this.activeByHash.delete(job.hash);
      delete job._sceneData;
      delete job._exe;
    }

    for (const entry of this._activeChildren.values()) {
      entry.aborted = true;
      clearTimeout(entry.timer);
      killProcessTree(entry.child);
      if (entry.job && entry.job.status === 'running') {
        entry.job.status = 'failed';
        entry.job.error = '3D generation cancelled during server shutdown.';
        entry.job.finishedAt = Date.now();
      }
      safeRmDir(entry.tmpDir);
    }
    this._activeChildren.clear();
  }

  _runBlenderJob(job) {
    return new Promise((resolve) => {
      job.status = 'running';
      const outDir = path.join(this.modelsRoot, job.hash);
      const tmpDir = path.join(this.modelsRoot, `.tmp_${job.jobId}`);
      const inputJsonPath = path.join(tmpDir, 'plan.json');
      const stageOutDir = path.join(tmpDir, 'out');
      let settled = false;
      let timer = null;
      let child = null;

      const finish = (status, errorMsg = null) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this._activeChildren.delete(job.jobId);
        if (job.status !== 'failed' || status === 'failed') {
          job.status = status;
          if (errorMsg) job.error = errorMsg;
          if (!job.finishedAt) job.finishedAt = Date.now();
        }
        safeRmDir(tmpDir);
        resolve();
      };

      try {
        fs.mkdirSync(stageOutDir, { recursive: true });
        fs.writeFileSync(inputJsonPath, JSON.stringify(job._sceneData), 'utf8');
      } catch {
        finish('failed', 'Failed to stage plan geometry for Blender.');
        return;
      }

      if (this._disposed) {
        finish('failed', '3D generation cancelled during server shutdown.');
        return;
      }

      const args = [
        '--background',
        '--factory-startup',
        '--python', this.blenderScript,
        '--',
        '--input', inputJsonPath,
        '--output', stageOutDir,
        '--textures', this.texturesDir,
        '--preview', this.renderPreview ? '1' : '0',
      ];

      let stdoutBuf = '';
      let stderrTail = '';
      let timedOut = false;

      try {
        child = spawn(job._exe, args, {
          windowsHide: true,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        console.error('[Blender] Spawn threw:', job.jobId, String(err?.message || '').slice(0, 300));
        finish('failed', 'Failed to launch Blender worker.');
        return;
      }

      const entry = { child, timer: null, tmpDir, job, aborted: false };
      this._activeChildren.set(job.jobId, entry);

      timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
      }, this.timeoutMs);
      timer.unref?.();
      entry.timer = timer;

      child.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() || '';
        for (const line of lines) {
          if (line.startsWith('STAGE:')) {
            const st = line.slice('STAGE:'.length).trim();
            if (STAGE_PROGRESS[st]) this._setStage(job, st);
          }
        }
      });

      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
      });

      child.on('error', (err) => {
        console.error('[Blender] Worker error:', job.jobId, err?.code || 'ERR', String(err?.message || '').slice(0, 300));
        finish('failed', 'Failed to launch Blender worker.');
      });

      child.on('close', (code) => {
        if (settled) return;
        if (entry.aborted) {
          finish('failed', '3D generation cancelled during server shutdown.');
          return;
        }
        if (timedOut) {
          finish('failed', 'Blender model generation timed out. Please try again.');
          return;
        }
        if (code !== 0) {
          console.error('[Blender] Job failed:', job.jobId, 'code:', code, stderrTail.slice(-1200));
          finish('failed', 'Blender failed to generate the 3D architectural model.');
          return;
        }

        try {
          this._setStage(job, 'validating');
          const val = validateExportedBundle(stageOutDir, job._sceneData);
          if (!val.valid) {
            console.error('[Blender] Export validation failed:', job.jobId, val.errors);
            finish('failed', `Export validation failed: ${sanitizePublicErrorMessage(val.errors[0], 'Invalid model output.')}`);
            return;
          }

          if (fs.existsSync(outDir)) safeRmDir(outDir);
          fs.renameSync(stageOutDir, outDir);

          job.manifest = this._buildPublicUrls(job.hash, val.manifest);
          this._setStage(job, 'ready');
          this._pruneOldCachedModels(job.hash);
          finish('ready');
        } catch (err) {
          console.error('[Blender] Finalization failed:', job.jobId, String(err?.message || '').slice(0, 300));
          finish('failed', 'Failed to validate or store exported 3D model bundle.');
        }
      });
    });
  }
}
