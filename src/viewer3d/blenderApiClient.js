/**
 * Asks the server to make the 3D house (`/api/3d/generate`, `/api/3d/jobs/:jobId`) and waits for it.
 *
 * Not every server can: Blender may not be there, or may be busy. That is never the visitor's
 * problem — viewerUI.js then builds the house in the browser (webhouse/webHouse.js).
 */

export async function checkBlenderStatus(signal) {
  const res = await fetch('/api/3d/status', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!res.ok) {
    throw new Error(`3D service status check failed (HTTP ${res.status}).`);
  }
  return res.json();
}

function serializeSceneDataForTransport(sceneData) {
  const clean = { ...sceneData };
  delete clean.roomsById;
  delete clean.allRooms;
  return clean;
}

function delayWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Cancelled', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Request Blender generation of the given validated `sceneData` (reusing cached
 * GLB bundles automatically on the server) and poll live progress until ready.
 */
export async function generateBlenderModel(sceneData, { onProgress, signal, pollMs = 550, projectId = null, patienceMs = 120000 } = {}) {
  onProgress?.({ stage: 'preparing', status: 'running' });

  const payload = serializeSceneDataForTransport(sceneData);
  const submitRes = await fetch('/api/3d/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ sceneData: payload, ...(projectId ? { projectId } : {}) }),
    signal,
  });

  let job = null;
  try {
    job = await submitRes.json();
  } catch {
    throw new Error(`Unexpected response from 3D generation service (HTTP ${submitRes.status}).`);
  }

  if (!submitRes.ok || !job?.ok) {
    const err = new Error(job?.error || job?.message || `3D generation service unavailable (HTTP ${submitRes.status}).`);
    err.status = job?.status || 'failed';
    throw err;
  }

  onProgress?.({
    stage: job.stage || 'preparing',
    status: job.status,
  });

  if (job.status === 'ready' && job.manifest) {
    return job;
  }

  const jobId = job.jobId;
  if (!jobId) {
    throw new Error('3D generation job did not return a job identifier.');
  }

  const giveUpAt = Date.now() + patienceMs;
  while (true) {
    await delayWithSignal(pollMs, signal);
    if (Date.now() > giveUpAt) throw new Error('The server is taking too long to make the 3D house.');
    const pollRes = await fetch(`/api/3d/jobs/${encodeURIComponent(jobId)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!pollRes.ok) {
      throw new Error(`Failed to check 3D generation progress (HTTP ${pollRes.status}).`);
    }
    const next = await pollRes.json();
    if (!next?.ok) {
      throw new Error(next?.error || '3D generation job failed.');
    }
    onProgress?.({
      stage: next.stage || 'building',
      status: next.status,
    });
    if (next.status === 'ready' && next.manifest) {
      return next;
    }
    if (next.status === 'failed') {
      const err = new Error(next.error || 'Blender failed to generate the 3D house model.');
      err.status = 'failed';
      throw err;
    }
  }
}
