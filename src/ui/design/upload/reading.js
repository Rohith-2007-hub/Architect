/** Asks our server to read a page and waits for the answer. */

import { api } from '../../../web/kit.js';

export const readerState = () => api('/api/plans/read').catch(() => ({ isOn: false, left: 0, perDay: 0 }));

/** Resolves to { reading } or { message }; never throws. `tell(text)` hears about the waiting line. */
export async function readPage(blob, { signal, tell }) {
  try {
    let job = await api('/api/plans/read', { method: 'POST', body: blob, signal });
    const until = Date.now() + 10 * 60000;
    while (job.status === 'waiting' || job.status === 'reading') {
      tell(job.status === 'reading' ? 'Reading your drawing. This can take up to two minutes.' : job.ahead > 1 ? `Waiting in line. ${job.ahead} drawings are before yours.` : 'Waiting in line. You are next.');
      if (Date.now() > until) return { message: 'Reading took too long. You can place the rooms over your picture by hand.' };
      await new Promise((ok) => setTimeout(ok, 1500));
      job = await api(`/api/plans/read/${job.id}`, { signal });
    }
    if (job.status !== 'ready') return { message: job.message };
    if (!job.reading.rooms.length) return { message: 'No floor plan was found in this picture. Check that you chose the right page, or place the rooms over it by hand.' };
    return { reading: job.reading };
  } catch (err) {
    return { message: err.name === 'AbortError' ? '' : err.message };
  }
}
