/**
 * Optional GenPlan-inspired Pipeline Panel (connects to local FastAPI backend on :8766).
 * Keeps existing client-side HomePlanner generation 100% functional even when backend is offline.
 */

const DEFAULT_API_BASE = 'http://127.0.0.1:8766';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function initPipelinePanel({ getActiveCandidate, applyParsedInput }) {
  const host = document.getElementById('pipelinePanelHost');
  if (!host) return;

  let apiOnline = false;
  let lastVectorSvg = '';

  host.innerHTML = `
    <details class="pipeline-card">
      <summary class="pipeline-summary">
        <span>GenPlan Pipeline &amp; CAD Exports</span>
        <span id="plStatusBadge" class="pl-badge pl-badge-muted">Checking…</span>
      </summary>
      <div class="pipeline-body">
        <p id="plHwNote" class="pl-note">Checking optional Python service (${DEFAULT_API_BASE})…</p>

        <div class="pl-block">
          <label class="pl-label" for="plPromptInput">Natural Language → Structured JSON</label>
          <textarea id="plPromptInput" class="pl-textarea" rows="2" placeholder="e.g. 30x40 ft east-facing 2BHK with car parking and pooja room"></textarea>
          <div class="pl-actions">
            <button id="plBtnParse" type="button" class="btn btn-secondary btn-sm">Parse &amp; Apply</button>
          </div>
          <pre id="plParsedOut" class="pl-pre" hidden></pre>
        </div>

        <div class="pl-block">
          <label class="pl-label">Shapely Validation &amp; CAD / 3D Exports</label>
          <div class="pl-actions">
            <button id="plBtnExport" type="button" class="btn btn-primary btn-sm">Validate &amp; Export SVG/DXF/OBJ/glTF</button>
          </div>
          <div id="plJobProgress" class="pl-progress" hidden>
            <div class="pl-progress-bar"><div id="plJobFill" class="pl-progress-fill" style="width:0%"></div></div>
            <small id="plJobText">Queued…</small>
          </div>
          <div id="plValidationOut" class="pl-validation" hidden></div>
          <div id="plFilesOut" class="pl-files" hidden></div>
        </div>

        <div class="pl-block">
          <label class="pl-label" for="plVecFile">Raster-to-Vector (PNG/JPG → Editable SVG)</label>
          <input id="plVecFile" type="file" accept="image/png,image/jpeg,image/webp" class="pl-file" />
          <div class="pl-actions">
            <button id="plBtnVectorize" type="button" class="btn btn-secondary btn-sm">Vectorize Image</button>
            <button id="plBtnDlVecSvg" type="button" class="btn btn-secondary btn-sm" hidden>Download SVG</button>
          </div>
          <div id="plVecOut" class="pl-vec-out" hidden></div>
        </div>

        <p class="pl-disclaimer">
          <strong>Disclaimer:</strong> Generated layouts are conceptual only and are not structurally approved or construction-ready without licensed professional review.
        </p>
      </div>
    </details>
  `;

  const badge = document.getElementById('plStatusBadge');
  const hwNote = document.getElementById('plHwNote');
  const promptInput = document.getElementById('plPromptInput');
  const btnParse = document.getElementById('plBtnParse');
  const parsedOut = document.getElementById('plParsedOut');
  const btnExport = document.getElementById('plBtnExport');
  const jobProgress = document.getElementById('plJobProgress');
  const jobFill = document.getElementById('plJobFill');
  const jobText = document.getElementById('plJobText');
  const valOut = document.getElementById('plValidationOut');
  const filesOut = document.getElementById('plFilesOut');
  const vecFile = document.getElementById('plVecFile');
  const btnVectorize = document.getElementById('plBtnVectorize');
  const btnDlVecSvg = document.getElementById('plBtnDlVecSvg');
  const vecOut = document.getElementById('plVecOut');

  async function checkHealth() {
    try {
      const res = await fetch(`${DEFAULT_API_BASE}/api/health`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      apiOnline = true;
      const hw = data.hardware || {};
      badge.textContent = 'API Online';
      badge.className = 'pl-badge pl-badge-ok';
      hwNote.textContent = `Device: ${hw.gpu || hw.device} · ${hw.ram_gb ?? '?'} GB RAM · SDXL: ${hw.sdxl_recommended ? 'Ready' : 'Disabled (CPU/RAM guard)'}`;
    } catch {
      apiOnline = false;
      badge.textContent = 'API Offline';
      badge.className = 'pl-badge pl-badge-muted';
      hwNote.textContent = 'Start backend with: python -m uvicorn backend.server:app --host 127.0.0.1 --port 8766';
    }
  }

  btnParse.addEventListener('click', async () => {
    const text = promptInput.value.trim();
    if (!text) return;
    btnParse.disabled = true;
    try {
      const res = await fetch(`${DEFAULT_API_BASE}/api/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Parse failed');
      parsedOut.hidden = false;
      parsedOut.textContent = JSON.stringify(data.structured, null, 2);
      if (typeof applyParsedInput === 'function' && data.engine_input) {
        applyParsedInput(data.engine_input);
      }
    } catch (err) {
      parsedOut.hidden = false;
      parsedOut.textContent = `Error: ${err.message}. Is the Python backend running on :8766?`;
    } finally {
      btnParse.disabled = false;
    }
  });

  btnExport.addEventListener('click', async () => {
    const cand = typeof getActiveCandidate === 'function' ? getActiveCandidate() : null;
    if (!cand) {
      valOut.hidden = false;
      valOut.innerHTML = '<div class="pl-err">Generate a floor plan first.</div>';
      return;
    }
    btnExport.disabled = true;
    jobProgress.hidden = false;
    jobFill.style.width = '10%';
    jobText.textContent = 'Submitting job…';
    valOut.hidden = true;
    filesOut.hidden = true;

    try {
      const inp = cand.input || {};
      const payload = {
        plot: {
          width: Number(inp.plotWidthFt || inp.plotWidth || 30),
          length: Number(inp.plotLengthFt || inp.plotLength || 40),
          unit: 'feet',
          shape: 'rectangular',
        },
        floors: Math.max(1, (cand.floors || []).length),
        building_type: cand.buildingType === 'rental' ? 'rental' : 'individual',
        rooms: {
          bedrooms: Number(inp.bhk || 2),
          bathrooms: Math.max(1, Number(inp.bhk || 2)),
          kitchen: cand.buildingType === 'rental' ? Math.max(1, Number(inp.totalUnits || 2)) : 1,
          living_room: 1,
          dining_room: 1,
          pooja_room: inp.hasPooja ? 1 : 0,
          drawing_room: inp.hasDrawing ? 1 : 0,
        },
        features: {
          parking: true,
          parking_type: inp.parking || 'single_car',
          staircase: (cand.floors || []).length > 1,
        },
        preferences: {
          vastu: true,
          entrance: inp.facing || 'east',
        },
        use_sdxl: false,
        export_formats: ['svg', 'dxf', 'obj', 'gltf', 'json'],
        candidate_plan: cand,
      };

      const startRes = await fetch(`${DEFAULT_API_BASE}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const startData = await startRes.json();
      if (!startRes.ok) throw new Error(startData.detail || 'Could not start job');

      const jobId = startData.job_id;
      let done = false;
      for (let i = 0; i < 40 && !done; i++) {
        await new Promise((r) => setTimeout(r, 350));
        const jr = await fetch(`${DEFAULT_API_BASE}/api/jobs/${jobId}`);
        const jd = await jr.json();
        jobFill.style.width = `${jd.progress || 20}%`;
        jobText.textContent = `${jd.status} — ${jd.current_stage || ''}`;
        if (jd.status === 'completed' || jd.status === 'failed') {
          done = true;
          if (jd.status === 'failed') throw new Error(jd.error || 'Job failed');
          if (jd.validation) {
            const v = jd.validation;
            valOut.hidden = false;
            valOut.innerHTML = `
              <div class="pl-val-head">
                <strong>Shapely Score: ${esc(v.score)}/100</strong>
                <span class="pl-badge ${v.valid ? 'pl-badge-ok' : 'pl-badge-warn'}">${v.valid ? 'Valid' : 'Issues'}</span>
              </div>
              <ul class="pl-checks">
                ${(v.checks || []).map((c) => `<li>${c.passed ? '✓' : '✗'} ${esc(c.label)}: <span>${esc(c.details)}</span></li>`).join('')}
              </ul>
            `;
          }
          if ((jd.files || []).length > 0) {
            filesOut.hidden = false;
            filesOut.innerHTML = (jd.files || [])
              .map((f) => `<a class="pl-file-link" href="${DEFAULT_API_BASE}${esc(f.url)}" target="_blank" rel="noopener">${esc(f.name)}</a>`)
              .join('');
          }
        }
      }
    } catch (err) {
      valOut.hidden = false;
      valOut.innerHTML = `<div class="pl-err">${esc(err.message)}. Ensure the Python backend is running on :8766.</div>`;
    } finally {
      btnExport.disabled = false;
    }
  });

  btnVectorize.addEventListener('click', async () => {
    const file = vecFile.files?.[0];
    if (!file) {
      vecOut.hidden = false;
      vecOut.innerHTML = '<div class="pl-err">Select a PNG/JPG floor-plan image first.</div>';
      return;
    }
    btnVectorize.disabled = true;
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${DEFAULT_API_BASE}/api/vectorize`, { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Vectorization failed');
      lastVectorSvg = data.svg || '';
      btnDlVecSvg.hidden = !lastVectorSvg;
      vecOut.hidden = false;
      vecOut.innerHTML = `<div class="pl-note">Extracted <strong>${esc(data.wall_count)}</strong> walls, <strong>${esc(data.corner_count)}</strong> corners (${esc(data.width)}×${esc(data.height)} px).</div><div class="pl-vec-preview">${lastVectorSvg}</div>`;
    } catch (err) {
      vecOut.hidden = false;
      vecOut.innerHTML = `<div class="pl-err">${esc(err.message)}</div>`;
    } finally {
      btnVectorize.disabled = false;
    }
  });

  btnDlVecSvg.addEventListener('click', () => {
    if (!lastVectorSvg) return;
    const blob = new Blob([lastVectorSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vectorized-floor-plan.svg';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  checkHealth();
}
