/**
 * Ties 3D houses to the project and person they were made for: who may open the files,
 * how far a build has got, and a stored copy that survives this computer's cache.
 */

import fs from 'node:fs';
import { SupabaseError } from './supabaseApi.js';
import { safeLogError } from '../securityGuard.js';

const FILES = 'project-files';
const WATCH_MS = 1500;

export function createModelTracker({ api, jobs, storeFiles }) {
  const seenBy = new Map(); // "user hash" -> until; saves a database look-up for every file of a house
  const watching = new Set(); // "project hash" being built right now
  const newest = new Map(); // project -> hash of the house asked for last
  let files = null; // { keepFile, dropFiles }, given by the project routes

  const allow = (userId, hash) => {
    if (seenBy.size > 5000) seenBy.clear();
    seenBy.set(`${userId} ${hash}`, Date.now() + 6 * 3600 * 1000);
  };

  async function mayOpen({ user, token }, hash) {
    if (!/^[a-f0-9]{16,64}$/.test(hash)) return false;
    if ((seenBy.get(`${user.id} ${hash}`) || 0) > Date.now()) return true;
    const rows = await api.rows('generated_models', token, { query: { select: 'id', model_hash: `eq.${hash}`, limit: '1' } });
    if (rows.length) allow(user.id, hash);
    return rows.length > 0;
  }

  const setModel = (token, projectId, hash, body) =>
    api.rows('generated_models', token, {
      method: 'PATCH', query: { project_id: `eq.${projectId}`, model_hash: `eq.${hash}`, select: 'id' }, body,
    });
  const setProject = (token, projectId, status) =>
    api.rows('projects', token, { method: 'PATCH', query: { id: `eq.${projectId}` }, body: { project_status: status }, returning: false });

  const COPIES = {
    preview_path: ['model_preview', 'preview.png', 'png', 'image/png'],
    model_path: ['model_file', 'house.glb', 'glb', 'model/gltf-binary'],
  };
  async function storeCopy(session, projectId, hash, column) {
    const [type, name, ext, mime] = COPIES[column];
    const local = jobs.resolveModelFilePath(hash, name);
    if (!local || !fs.existsSync(local)) return;
    const [mine] = await api.rows('generated_models', session.token, {
      query: { select: column, project_id: `eq.${projectId}`, model_hash: `eq.${hash}` },
    });
    if (!mine || mine[column]) return;
    const path = `${session.user.id}/${projectId}/model-${hash}.${ext}`;
    await files.keepFile(session, projectId, type, path, await fs.openAsBlob(local, { type: mime }), mime);
    await setModel(session.token, projectId, hash, { [column]: path });
  }

  /** Big files are kept for the newest house of a project only. */
  async function dropOlder(session, projectId, hash) {
    const all = await api.rows('generated_models', session.token, {
      query: { select: 'model_hash,model_path,preview_path', project_id: `eq.${projectId}` },
    });
    for (const m of all) {
      if (m.model_hash === hash) continue;
      await dropModel(session, projectId, m);
    }
  }

  async function dropModel(session, projectId, m) {
    await files.dropFiles(session, projectId, [m.model_path, m.preview_path].filter(Boolean));
    await api.rows('generated_models', session.token, {
      method: 'DELETE', query: { project_id: `eq.${projectId}`, model_hash: `eq.${m.model_hash}` }, returning: false,
    });
  }

  async function settle(session, projectId, hash, job) {
    // Another house was asked for meanwhile: this one must not take its place.
    if ((newest.get(projectId) || hash) !== hash) {
      await dropModel(session, projectId, { model_hash: hash });
      return;
    }
    const ok = job?.status === 'ready';
    // The picture is small and goes first, so that "ready" always comes with something to see.
    if (ok) await storeCopy(session, projectId, hash, 'preview_path').catch((err) => safeLogError('3D picture', err));
    await setModel(session.token, projectId, hash, {
      generation_status: ok ? 'ready' : 'failed', error_message: ok ? null : String(job?.error || 'The 3D build stopped.').slice(0, 300),
    });
    await setProject(session.token, projectId, ok ? 'model_ready' : 'model_failed');
    if (!ok) return;
    if (storeFiles) await storeCopy(session, projectId, hash, 'model_path');
    await dropOlder(session, projectId, hash);
  }

  function watch(session, projectId, hash, jobId) {
    const key = `${projectId} ${hash}`;
    if (watching.has(key)) return;
    watching.add(key);
    const look = async () => {
      const job = jobs.getJob(jobId);
      if (job && job.status !== 'ready' && job.status !== 'failed') {
        setTimeout(look, WATCH_MS).unref?.();
        return;
      }
      try {
        await settle(session, projectId, hash, job);
      } catch (err) {
        safeLogError('3D project status', err);
      } finally {
        watching.delete(key);
      }
    };
    look();
  }

  return {
    useFiles: (f) => { files = f; },
    allow,
    mayOpen,

    /** The project must be the caller's own before any 3D work starts for it. */
    async checkProject({ token }, projectId) {
      const rows = await api.rows('projects', token, { query: { select: 'id,latest_version', id: `eq.${projectId}` } });
      if (!rows.length) throw new SupabaseError(404, { message: 'Project not found.' });
      return rows[0];
    },

    async started(session, project, job) {
      allow(session.user.id, job.hash);
      if (!project) return;
      if (newest.size > 5000) newest.clear();
      newest.set(project.id, job.hash);
      const fresh = { generation_status: 'generating', error_message: null, floor_plan_version: project.latest_version };
      const known = await setModel(session.token, project.id, job.hash, fresh);
      if (!known.length) {
        await api.rows('generated_models', session.token, {
          method: 'POST',
          body: { project_id: project.id, model_hash: job.hash, floor_plan_version: project.latest_version },
          returning: false,
        });
      }
      await setProject(session.token, project.id, 'generating');
      watch(session, project.id, job.hash, job.jobId);
    },

    /** A build that was under way when the server stopped would otherwise say "building" for ever. */
    async settleInterrupted(session, projects) {
      for (const p of projects) {
        // Only the newest build counts; settling it also clears away older ones.
        const [m] = [...(p.generated_models || [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        const key = m && `${p.id} ${m.model_hash}`;
        if (m) {
          if (m.generation_status !== 'generating' || watching.has(key)) continue;
          if (Date.now() - Date.parse(m.updated_at) < 15000) continue;
          const manifest = jobs.resolveModelFilePath(m.model_hash, 'manifest.json');
          const ready = Boolean(manifest && fs.existsSync(manifest));
          const job = ready ? { status: 'ready' } : { status: 'failed', error: 'The 3D build was interrupted. Open the project to build it again.' };
          m.generation_status = job.status;
          m.error_message = job.error || null;
          p.project_status = ready ? 'model_ready' : 'model_failed';
          // Storing the house can take a while, so the list does not wait for it.
          watching.add(key);
          settle(session, p.id, m.model_hash, job)
            .catch((err) => safeLogError('3D project status', err))
            .finally(() => watching.delete(key));
        }
      }
    },

    async latest({ token }, projectId, column) {
      const [row] = await api.rows('generated_models', token, {
        query: { select: column, project_id: `eq.${projectId}`, [column]: 'not.is.null', order: 'updated_at.desc', limit: '1' },
      });
      return row || null;
    },
  };
}
