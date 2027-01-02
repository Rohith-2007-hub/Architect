/** Saved house projects and their plan versions. Ownership is enforced by the database. */

import { sendJson, readJson, readBytes, pipeFile } from './http.js';
import { cleanName, cleanPlan, cleanView, sniffImage, InputError } from './validate.js';
import { SupabaseError } from './supabaseApi.js';

const PLAN_MAX = 2 * 1024 * 1024;
const IMAGE_MAX = 1536 * 1024;
const FILES = 'project-files';
const SUMMARY = 'id,project_name,project_type,plot_width_ft,plot_length_ft,plot_unit,facing_direction,floors,bhk,project_status,latest_version,created_at,updated_at';
const MODEL = 'id,model_hash,generation_status,error_message,floor_plan_version,model_path,preview_path,updated_at';

const notFound = () => new SupabaseError(404, { message: 'Project not found.' });

function publicProject(p) {
  const plans = [...(p.floor_plans || [])].sort((a, b) => b.version - a.version);
  const model = [...(p.generated_models || [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0] || null;
  const image = plans.find((v) => v.plan_image_path);
  return {
    id: p.id,
    name: p.project_name,
    type: p.project_type,
    plotWidthFt: p.plot_width_ft === null ? null : Number(p.plot_width_ft),
    plotLengthFt: p.plot_length_ft === null ? null : Number(p.plot_length_ft),
    unit: p.plot_unit,
    facing: p.facing_direction,
    floors: p.floors,
    bhk: p.bhk,
    status: p.project_status,
    version: p.latest_version,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    planImageUrl: image ? `/api/projects/${p.id}/plans/${image.version}/image` : null,
    model: model && {
      status: model.generation_status,
      error: model.error_message,
      version: model.floor_plan_version,
      updatedAt: model.updated_at,
      previewUrl: model.preview_path ? `/api/projects/${p.id}/model/preview?v=${model.model_hash}` : null,
      fileUrl: model.model_path ? `/api/projects/${p.id}/model/file` : null,
    },
  };
}

export function createProjectRoutes({ api, limits, models }) {
  const eq = (id) => ({ id: `eq.${id}` });

  /** Store a file and note it down; the note is what lets us clean up later. */
  async function keepFile(session, projectId, type, path, bytes, mime) {
    await api.upload(FILES, path, session.token, bytes, mime);
    const at = { project_id: `eq.${projectId}`, asset_path: `eq.${path}` };
    const size = { size_bytes: bytes.size ?? bytes.length, mime_type: mime };
    const seen = await api.rows('project_assets', session.token, { method: 'PATCH', query: at, body: size });
    if (!seen.length) {
      await api.rows('project_assets', session.token, {
        method: 'POST', body: { project_id: projectId, asset_type: type, asset_path: path, ...size }, returning: false,
      });
    }
  }

  async function dropFiles(session, projectId, paths) {
    if (!paths.length) return;
    await api.removeFiles(FILES, paths, session.token);
    for (const path of paths) {
      await api.rows('project_assets', session.token, {
        method: 'DELETE', query: { project_id: `eq.${projectId}`, asset_path: `eq.${path}` }, returning: false,
      });
    }
  }

  const load = async (session, id, plans = 'version,plan_image_path,created_at') => {
    const rows = await api.rows('projects', session.token, {
      query: { select: `${SUMMARY},floor_plans(${plans}),generated_models(${MODEL})`, ...eq(id) },
    });
    if (!rows.length) throw notFound();
    return rows[0];
  };

  const routes = {
    'GET /api/projects': async (req, res, { session }) => {
      const rows = await api.rows('projects', session.token, {
        query: { select: `${SUMMARY},floor_plans(version,plan_image_path),generated_models(${MODEL})`, order: 'updated_at.desc' },
      });
      await models.settleInterrupted(session, rows);
      sendJson(res, 200, { ok: true, projects: rows.map(publicProject) });
    },

    'POST /api/projects': async (req, res, { session }) => {
      const name = cleanName((await readJson(req)).name, { field: 'name', what: 'a name for the plan' });
      if (!limits.take(res, 'create', session.user.id)) return;
      // An account has one plan: a new drawing becomes its newest version.
      const [own] = await api.rows('projects', session.token, { query: { select: SUMMARY, order: 'updated_at.desc', limit: 1 } });
      if (own) {
        sendJson(res, 200, { ok: true, project: publicProject(own) });
        return;
      }
      const [row] = await api.rows('projects', session.token, { method: 'POST', query: { select: SUMMARY }, body: { project_name: name } });
      sendJson(res, 201, { ok: true, project: publicProject(row) });
    },

    'GET /api/projects/:id': async (req, res, { session, id, query }) => {
      const row = await load(session, id);
      await models.settleInterrupted(session, [row]);
      const wanted = Number(query.get('version')) || row.latest_version;
      const [plan] = wanted
        ? await api.rows('floor_plans', session.token, {
            query: { select: 'version,plan_data,selected_option,selected_floor,created_at', project_id: `eq.${id}`, version: `eq.${wanted}` },
          })
        : [];
      if (query.get('version') && !plan) throw notFound();
      sendJson(res, 200, {
        ok: true,
        project: publicProject(row),
        plan: plan ? { version: plan.version, option: plan.selected_option, floor: plan.selected_floor, ...plan.plan_data } : null,
      });
    },

    'PATCH /api/projects/:id': async (req, res, { session, id }) => {
      const name = cleanName((await readJson(req)).name, { field: 'name', what: 'a name for the plan' });
      const rows = await api.rows('projects', session.token, { method: 'PATCH', query: { ...eq(id), select: 'id' }, body: { project_name: name } });
      if (!rows.length) throw notFound();
      sendJson(res, 200, { ok: true, name });
    },

    'DELETE /api/projects/:id': async (req, res, { session, id }) => {
      await load(session, id);
      const files = await api.rows('project_assets', session.token, { query: { select: 'asset_path', project_id: `eq.${id}` } });
      await api.removeFiles(FILES, files.map((f) => f.asset_path), session.token);
      const gone = await api.rows('projects', session.token, { method: 'DELETE', query: { ...eq(id), select: 'id' } });
      if (!gone.length) throw notFound();
      sendJson(res, 200, { ok: true });
    },

    'GET /api/projects/:id/plans': async (req, res, { session, id }) => {
      const row = await load(session, id);
      const versions = row.floor_plans
        .sort((a, b) => b.version - a.version)
        .map((v) => ({
          version: v.version,
          createdAt: v.created_at,
          imageUrl: v.plan_image_path ? `/api/projects/${id}/plans/${v.version}/image` : null,
        }));
      sendJson(res, 200, { ok: true, versions });
    },

    'POST /api/projects/:id/plans': async (req, res, { session, id }) => {
      if (!limits.take(res, 'save', session.user.id)) return;
      const b = await readJson(req, PLAN_MAX);
      const { plan, summary } = cleanPlan(b.plan);
      const view = cleanView(b);
      const out = await api.rpc('save_floor_plan', session.token, {
        p_project_id: id, p_plan_data: plan, p_summary: summary, p_option: view.selected_option, p_floor: view.selected_floor,
      });
      await dropFiles(session, id, out.dropped_images || []).catch(() => {});
      sendJson(res, 201, { ok: true, version: out.version });
    },

    'PATCH /api/projects/:id/plans/:version': async (req, res, { session, id, version }) => {
      const rows = await api.rows('floor_plans', session.token, {
        method: 'PATCH', query: { project_id: `eq.${id}`, version: `eq.${version}`, select: 'version' }, body: cleanView(await readJson(req)),
      });
      if (!rows.length) throw notFound();
      sendJson(res, 200, { ok: true });
    },

    'PUT /api/projects/:id/plans/:version/image': async (req, res, { session, id, version }) => {
      if (!limits.take(res, 'upload', session.user.id)) return;
      const bytes = await readBytes(req, IMAGE_MAX);
      const kind = sniffImage(bytes);
      if (!kind || kind.ext === 'webp') throw new InputError('The plan picture could not be read.');
      const at = { project_id: `eq.${id}`, version: `eq.${version}` };
      if (!(await api.rows('floor_plans', session.token, { query: { select: 'version', ...at } })).length) throw notFound();
      const path = `${session.user.id}/${id}/plan-v${version}.${kind.ext}`;
      await keepFile(session, id, 'plan_image', path, bytes, kind.mime);
      await api.rows('floor_plans', session.token, { method: 'PATCH', query: at, body: { plan_image_path: path }, returning: false });
      sendJson(res, 200, { ok: true });
    },

    'GET /api/projects/:id/plans/:version/image': async (req, res, { session, id, version }) => {
      const [row] = await api.rows('floor_plans', session.token, {
        query: { select: 'plan_image_path', project_id: `eq.${id}`, version: `eq.${version}` },
      });
      if (!row?.plan_image_path) throw notFound();
      pipeFile(res, await api.download(FILES, row.plan_image_path, session.token), {
        mime: row.plan_image_path.endsWith('.png') ? 'image/png' : 'image/jpeg',
      });
    },

    'GET /api/projects/:id/model/preview': async (req, res, { session, id }) => {
      const row = await models.latest(session, id, 'preview_path');
      if (!row) throw notFound();
      pipeFile(res, await api.download(FILES, row.preview_path, session.token), { mime: 'image/png' });
    },

    'GET /api/projects/:id/model/file': async (req, res, { session, id }) => {
      const row = await models.latest(session, id, 'model_path');
      if (!row) throw notFound();
      pipeFile(res, await api.download(FILES, row.model_path, session.token), { mime: 'model/gltf-binary', download: 'my-house.glb' });
    },
  };

  return { routes, keepFile, dropFiles };
}
