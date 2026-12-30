/**
 * Reads one page of an uploaded drawing. One read at a time for the whole website; the others wait
 * in line. Pictures are held in memory only until they are read, and never stored or logged.
 */

import crypto from 'node:crypto';
import { safeLogError } from '../securityGuard.js';
import { InputError, sniffImage } from '../platform/validate.js';
import { readBytes, sendJson } from '../platform/http.js';
import { checkReading } from './check.js';
import { getVisionConfig } from './config.js';
import { READERS } from './readers.js';

const KEEP_MS = 24 * 60 * 60 * 1000;
const JOB_MS = 30 * 60 * 1000;
const MOST_WAITING = 20;
const today = (now) => new Date(now + 5.5 * 3600 * 1000).toISOString().slice(0, 10); // days as in India
const FAILED = 'We could not read this drawing just now. You can draw over your picture by hand.';

export function createPlanReader({ env = process.env, fetchImpl = (...a) => fetch(...a), now = Date.now, limits = null } = {}) {
  const config = getVisionConfig(env);
  const jobs = new Map(); // id -> { owner, status, reading, message, at }
  const known = new Map(); // owner and picture -> { reading, at }
  const line = [];
  let isBusy = false;
  let day = '';
  let used = new Map();
  let usedBySite = 0;
  let returned = new Map(); // failed reads given back today, so that bad files cannot use up everybody's readings

  function turnDay() {
    const d = today(now());
    if (d === day) return;
    day = d;
    used = new Map();
    usedBySite = 0;
    returned = new Map();
  }
  const leftFor = (owner) => {
    turnDay();
    return Math.max(0, Math.min(config.perPerson - (used.get(owner) || 0), config.perSite - usedBySite - line.length));
  };
  const giveBack = (job) => {
    const n = returned.get(job.owner) || 0;
    if (job.day !== day || n >= config.perPerson) return false;
    returned.set(job.owner, n + 1);
    used.set(job.owner, Math.max(0, (used.get(job.owner) || 0) - 1));
    return true;
  };

  async function read(job) {
    for (const r of config.readers) {
      try {
        const reading = checkReading(await READERS[r.name]({ ...r, fetchImpl, image: job.image, mime: job.mime, timeoutMs: config.timeoutMs }));
        if (reading) return reading;
        safeLogError('Plan reader', new Error(`${r.name}: BAD_ANSWER`), env);
      } catch (err) {
        safeLogError('Plan reader', new Error(`${r.name}: ${err.code ? err.message : 'FAILED'}`), env);
      }
    }
    return null;
  }

  async function work() {
    if (isBusy) return;
    isBusy = true;
    while (line.length) {
      const job = line.shift();
      job.status = 'reading';
      turnDay();
      usedBySite += 1;
      const reading = await read(job);
      job.image = null;
      job.at = now();
      if (reading) {
        Object.assign(job, { status: 'ready', reading });
        if (known.size >= 200) known.delete(known.keys().next().value);
        known.set(job.print, { reading, at: now() });
      } else {
        Object.assign(job, { status: 'failed', message: giveBack(job) ? `${FAILED} This try is not counted.` : FAILED });
      }
    }
    isBusy = false;
  }

  const view = (id, job) => ({
    ok: true, id, status: job.status,
    ...(job.status === 'waiting' ? { ahead: line.indexOf(job) + 1 } : {}),
    ...(job.reading ? { reading: job.reading } : {}),
    ...(job.message ? { message: job.message } : {}),
  });

  const routes = {
    'GET /api/plans/read': (req, res, { session }) => sendJson(res, 200, { ok: true, isOn: config.readers.length > 0, left: leftFor(session.user.id), perDay: config.perPerson }),

    'POST /api/plans/read': async (req, res, { session }) => {
      const owner = session.user.id;
      if (!config.readers.length) return sendJson(res, 503, { ok: false, code: 'READER_OFF', message: 'Reading drawings is switched off just now. You can draw over your picture by hand.' });
      if (limits && !limits.take(res, 'upload', owner)) return undefined;
      const image = await readBytes(req, config.maxBytes);
      const kind = sniffImage(image);
      if (!kind) throw new InputError('Send the drawing as a JPG, PNG or WebP picture.');
      const print = `${owner}:${crypto.createHash('sha256').update(image).digest('hex')}`;
      const id = crypto.randomUUID();
      const old = known.get(print);
      if (old && now() - old.at < KEEP_MS) {
        jobs.set(id, { owner, status: 'ready', reading: old.reading, at: now() });
        return sendJson(res, 200, view(id, jobs.get(id)));
      }
      const same = [...jobs].find(([, j]) => j.print === print && (j.status === 'waiting' || j.status === 'reading'));
      if (same) return sendJson(res, 202, view(...same));
      if (!leftFor(owner)) {
        const isMine = (used.get(owner) || 0) >= config.perPerson;
        return sendJson(res, 429, { ok: false, code: isMine ? 'DAILY_LIMIT' : 'SITE_LIMIT', message: isMine ? `You have used your ${config.perPerson} readings for today. Draw over your picture by hand, or come back tomorrow.` : 'All readings for today are used up. Draw over your picture by hand, or come back tomorrow.' });
      }
      if (line.length >= MOST_WAITING) return sendJson(res, 503, { ok: false, code: 'BUSY', message: 'Many people are reading drawings just now. Try again in a few minutes, or draw over your picture by hand.' });
      const job = { owner, print, image, mime: kind.mime, status: 'waiting', at: now(), day };
      used.set(owner, (used.get(owner) || 0) + 1);
      jobs.set(id, job);
      line.push(job);
      work().catch((err) => {
        isBusy = false;
        safeLogError('Plan reader', err, env);
      });
      return sendJson(res, 202, view(id, job));
    },

    'GET /api/plans/read/:id': (req, res, { session, id }) => {
      const job = jobs.get(id);
      if (!job || job.owner !== session.user.id) return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'We could not find that in your account.' });
      return sendJson(res, 200, view(id, job));
    },
  };

  function prune() {
    for (const [id, j] of jobs) if ((j.status === 'ready' || j.status === 'failed') && now() - j.at > JOB_MS) jobs.delete(id);
    for (const [k, v] of known) if (now() - v.at > KEEP_MS) known.delete(k);
  }
  return { routes, prune };
}
