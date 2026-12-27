/**
 * BlenderExecutableManager — safely detects, configures, and verifies the local
 * Blender installation (executable, version, bpy API, glTF exporter).
 *
 * Security:
 *   - Uses `execFile` / `spawn` with explicit argv arrays (never shell concatenation).
 *   - Never exposes raw filesystem paths to unauthenticated web callers.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const WINDOWS_COMMON_ROOTS = [
  'C:\\Program Files\\Blender Foundation',
  'C:\\Program Files (x86)\\Blender Foundation',
  'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender',
];

const UNIX_COMMON_PATHS = [
  '/usr/bin/blender',
  '/usr/local/bin/blender',
  '/snap/bin/blender',
  '/Applications/Blender.app/Contents/MacOS/Blender',
];

function isExistingFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findNewestWindowsBlender() {
  const found = [];
  const roots = [...WINDOWS_COMMON_ROOTS];
  if (process.env.LOCALAPPDATA) {
    roots.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Blender Foundation'));
  }
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const ent of entries) {
        if (ent.isFile() && ent.name.toLowerCase() === 'blender.exe') {
          found.push(path.join(root, ent.name));
        } else if (ent.isDirectory()) {
          const direct = path.join(root, ent.name, 'blender.exe');
          if (isExistingFile(direct)) found.push(direct);
        }
      }
    } catch {
      // ignore unreadable dirs
    }
  }
  found.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return found[0] || null;
}

export class BlenderExecutableManager {
  constructor(env = process.env) {
    this.env = env;
    this._cachedInfo = null;
    this._detectPromise = null;
  }

  resolveExecutable() {
    const configured = String(this.env.BLENDER_EXECUTABLE || '').trim();
    if (configured) {
      const resolved = path.resolve(configured);
      if (isExistingFile(resolved)) return resolved;
      return null;
    }

    if (process.platform === 'win32') {
      const pathDirs = String(this.env.PATH || '').split(path.delimiter).filter(Boolean);
      for (const dir of pathDirs) {
        const candidate = path.join(dir, 'blender.exe');
        if (isExistingFile(candidate)) return candidate;
      }
      return findNewestWindowsBlender();
    }

    const pathDirs = String(this.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const dir of pathDirs) {
      const candidate = path.join(dir, 'blender');
      if (isExistingFile(candidate)) return candidate;
    }
    for (const p of UNIX_COMMON_PATHS) {
      if (isExistingFile(p)) return p;
    }
    return null;
  }

  async detect({ force = false } = {}) {
    if (this._cachedInfo && !force) return this._cachedInfo;
    if (this._detectPromise && !force) return this._detectPromise;

    const run = this._runDetect();
    this._detectPromise = run;
    try {
      return await run;
    } finally {
      if (this._detectPromise === run) this._detectPromise = null;
    }
  }

  async _runDetect() {
    const exe = this.resolveExecutable();
    if (!exe) {
      this._cachedInfo = {
        available: false,
        executable: null,
        version: null,
        pythonVersion: null,
        gltfExport: false,
        cyclesAvailable: false,
        eeveeAvailable: false,
        error: 'Blender executable is not installed or configured on this server.',
      };
      return this._cachedInfo;
    }

    try {
      const probeExpr = [
        'import bpy, json, sys',
        'engines = list(bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items.keys())',
        'info = {"version": bpy.app.version_string, "pythonVersion": sys.version.split()[0], "gltfExport": bool(hasattr(bpy.ops.export_scene, "gltf")), "cyclesAvailable": "cycles" in bpy.context.preferences.addons, "eeveeAvailable": any("EEVEE" in e for e in engines)}',
        'print("PROBE_JSON:" + json.dumps(info))',
      ].join('; ');

      const { stdout } = await execFileAsync(exe, ['--background', '--factory-startup', '--python-expr', probeExpr], {
        timeout: 25000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      });

      const line = String(stdout || '')
        .split(/\r?\n/)
        .find((l) => l.startsWith('PROBE_JSON:'));
      if (!line) {
        throw new Error('Blender launched but failed to report bpy capabilities.');
      }
      const parsed = JSON.parse(line.slice('PROBE_JSON:'.length));
      this._cachedInfo = {
        available: Boolean(parsed.gltfExport),
        executable: exe,
        version: parsed.version || null,
        pythonVersion: parsed.pythonVersion || null,
        gltfExport: Boolean(parsed.gltfExport),
        cyclesAvailable: Boolean(parsed.cyclesAvailable),
        eeveeAvailable: Boolean(parsed.eeveeAvailable),
        error: parsed.gltfExport ? null : 'Blender glTF 2.0 exporter addon is not enabled.',
      };
    } catch (err) {
      // Log raw detail server-side only; never leak local paths/argv to HTTP callers.
      console.error('[Blender] Capability probe failed:', err?.code || 'ERR', String(err?.message || '').slice(0, 300));
      this._cachedInfo = {
        available: false,
        executable: exe,
        version: null,
        pythonVersion: null,
        gltfExport: false,
        cyclesAvailable: false,
        eeveeAvailable: false,
        error: 'Failed to verify Blender capabilities on this server.',
      };
    }

    return this._cachedInfo;
  }

  getPublicStatus(info = this._cachedInfo) {
    if (!info) {
      return { available: false, version: null, gltfExport: false };
    }
    return {
      available: Boolean(info.available),
      version: info.version || null,
      gltfExport: Boolean(info.gltfExport),
      eeveeAvailable: Boolean(info.eeveeAvailable),
    };
  }
}
