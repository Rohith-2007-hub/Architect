/**
 * Vastu Floor Plan Studio — Unified Web & Secure AI Backend Server (§2, §3, §5, §12).
 *
 * Serves static frontend assets (strictly blocking secrets/server files)
 * and runs all Gemini/Groq AI requests exclusively on the server side.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { loadEnvFile, scrubSecrets } from './src/server/envLoader.js';
import { getAiConfig } from './src/server/aiConfig.js';
import {
  classifyUserRequest,
  sanitizePlanContext,
  sanitizeHistory,
  RateLimiter,
  DuplicateRequestGuard,
  PUBLIC_UNAVAILABLE_REPLY,
  safeLogError,
} from './src/server/securityGuard.js';
import { AI_TOOL_DECLARATIONS, buildAssistantSystemPrompt, buildAssistantUserPrompt } from './src/server/aiPromptBuilder.js';
import { buildStubCandidateFromContext } from './src/server/aiResponseValidator.js';
import { tryFastPathResponse } from './src/server/fastPathResponder.js';
import { costReply, costRequest } from './src/engine/costEstimator.js';
import { createProviderManager } from './src/server/providerManager.js';
import {
  evaluateModificationProposal,
  applyModificationProposal,
} from './src/engine/modificationPlanner.js';
import { generateFloorPlans } from './src/engine/floorPlanEngine.js';
import { BlenderExecutableManager } from './src/server/blender/blenderExecutableManager.js';
import { ModelGenerationJobManager } from './src/server/blender/modelGenerationJobManager.js';
import { createPlatform } from './src/server/platform/index.js';

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.glb': 'model/gltf-binary',
  '.bin': 'application/octet-stream',
});

const ALLOWED_STATIC_ROOT_FILES = new Set(['/index.html', '/styles.css', '/src/main.js']);
const ALLOWED_STATIC_PREFIXES = ['/src/ui/', '/src/engine/', '/src/renderer/', '/src/viewer3d/', '/src/vendor/', '/src/web/', '/assets/site/'];
// What a house built in the browser is made of. Source files kept beside these (.blend, .png, .npz) stay private.
const HOUSE_FILE_RE = /^\/assets\/(textures\/(hd\/)?|models\/web\/)[a-z0-9_]+\.(jpg|bin)$/;

function isAllowedStaticPath(urlPath) {
  if (!urlPath || typeof urlPath !== 'string') return false;
  if (urlPath.includes('..') || urlPath.includes('\0') || urlPath.includes('\\')) return false;
  if (urlPath === '/') return true;
  if (ALLOWED_STATIC_ROOT_FILES.has(urlPath)) return true;
  return HOUSE_FILE_RE.test(urlPath) || ALLOWED_STATIC_PREFIXES.some((pfx) => urlPath.startsWith(pfx));
}

const EDIT_INTENT_HINT_RE =
  /\b(change|move|shift|flip|swap|switch|rotate|resize|widen|narrow|shrink|expand|enlarge|bigger|larger|smaller|reduce|increase|decrease|add|remove|delete|attach|detach|setback|rear\s+gap|side\s+gap|ventilat|option\s*[1-4]|door|window|furniture|equaliz|modify|adjust|replace|relocate|ok|yes|confirm)\b/i;

const PACKABLE = new Set(['.html', '.css', '.js', '.svg', '.json', '.bin']);
const packedFiles = new Map();

/** Text files go out compressed, and carry a fingerprint so a browser that has them need not fetch again. */
function packStatic(filePath, data, ext, accepts = '') {
  let known = packedFiles.get(filePath);
  const print = crypto.createHash('sha1').update(data).digest('base64url').slice(0, 20);
  if (known?.print !== print) {
    known = { print, gz: PACKABLE.has(ext) && data.length > 1024 ? zlib.gzipSync(data) : null };
    packedFiles.set(filePath, known);
  }
  const packed = Boolean(known.gz) && /\bgzip\b/.test(accepts);
  return { packed, data: packed ? known.gz : data, tag: `"${print}${packed ? '-gz' : ''}"` };
}

function constantTimeTokenMatch(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = raw.trim() ? JSON.parse(raw) : {};
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(Object.assign(err, { statusCode: 400 }));
    });
  });
}

function sendJson(res, statusCode, data, extraHeaders = {}, isHead = false) {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(data), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  });
  res.end(isHead ? undefined : body);
}

export function createAppServer({
  rootDir = process.cwd(),
  getConfig = () => getAiConfig(process.env),
  providerManager = createProviderManager({ getConfig }),
  rateLimiter = null,
  duplicateGuard = new DuplicateRequestGuard(),
  engineFn = generateFloorPlans,
  blenderManager = new BlenderExecutableManager(process.env),
  blenderJobManager = null,
  // Accounts and saved projects. The real server always turns this on; without it the bare engine is served.
  withPlatform = false,
  platformOptions = {},
} = {}) {
  const cfgInit = getConfig();
  const limiter = rateLimiter || new RateLimiter({
    windowMs: cfgInit.rateLimitWindowMs,
    maxRequests: cfgInit.rateLimitMaxRequests,
  });
  const modelJobs = blenderJobManager || new ModelGenerationJobManager({
    rootDir,
    env: process.env,
    blenderManager,
  });
  const platform = withPlatform ? createPlatform({ rootDir, jobs: modelJobs, ...platformOptions }) : null;
  const systemPrompt = buildAssistantSystemPrompt();

  // Periodic housekeeping to prevent unbounded growth in rate-limiter & duplicate cache maps
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    limiter.prune?.(now);
    platform?.prune();
    if (duplicateGuard?.cache instanceof Map) {
      const ttl = duplicateGuard.ttlMs || 45000;
      for (const [k, v] of duplicateGuard.cache.entries()) {
        if (!v || now - v.ts > ttl) duplicateGuard.cache.delete(k);
      }
    }
  }, 5 * 60 * 1000);
  cleanupTimer.unref?.();

  const server = http.createServer(async (req, res) => {
    const rawUrl = String(req.url || '/');
    const isHead = req.method === 'HEAD';

    // Raw traversal / null / backslash / protocol-relative guard BEFORE URL parsing
    if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) {
      sendJson(res, 400, { ok: false, error: 'Invalid request path.' }, {}, isHead);
      return;
    }
    const rawPathPart = rawUrl.split('?')[0];
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)|%2e%2e|%5c|%00|[\0\\]/i.test(rawPathPart)) {
      sendJson(res, 400, { ok: false, error: 'Invalid request path.' }, {}, isHead);
      return;
    }

    let pathname;
    let query;
    try {
      const reqUrl = new URL(rawUrl, 'http://localhost');
      pathname = decodeURIComponent(reqUrl.pathname);
      query = reqUrl.searchParams;
    } catch {
      sendJson(res, 400, { ok: false, error: 'Malformed request URI.' }, {}, isHead);
      return;
    }

    if (/(?:^|[\\/])\.\.(?:[\\/]|$)|[\0\\]/.test(pathname)) {
      sendJson(res, 400, { ok: false, error: 'Invalid request path.' }, {}, isHead);
      return;
    }

    try {
      // Accounts, pages and saved projects; also refuses private interfaces to visitors.
      let session = null;
      if (platform) {
        const gate = await platform.handle(req, res, { pathname, query });
        if (gate.done) return;
        session = gate.session;
      }
      const clientId = session ? `user:${session.user.id}` : req.socket?.remoteAddress || 'unknown';

      // Health check (contains zero secrets or internal config)
      if ((req.method === 'GET' || isHead) && pathname === '/api/health') {
        sendJson(res, 200, { ok: true }, {}, isHead);
        return;
      }

      // Blender 3D Generation Service — public capability check (no local paths exposed)
      if ((req.method === 'GET' || isHead) && pathname === '/api/3d/status') {
        const info = await blenderManager.detect();
        sendJson(res, 200, { ok: true, ...blenderManager.getPublicStatus(info) }, {}, isHead);
        return;
      }

      // Blender 3D Generation Service — submit floor plan geometry job
      if (req.method === 'POST' && pathname === '/api/3d/generate') {
        const body = await readJsonBody(req, 1024 * 1024);
        const result = platform ? await platform.submitModel(session, body, res) : await modelJobs.submit(body?.sceneData);
        if (!result) return;
        if (!result.ok) {
          const code = result.status === 'unavailable' ? 503 : 400;
          sendJson(res, code, result);
          return;
        }
        sendJson(res, result.status === 'ready' ? 200 : 202, result);
        return;
      }

      // Blender 3D Generation Service — poll job stage & manifest
      if ((req.method === 'GET' || isHead) && pathname.startsWith('/api/3d/jobs/')) {
        const jobId = pathname.slice('/api/3d/jobs/'.length).trim();
        if (!jobId || !/^[a-zA-Z0-9_-]{4,80}$/.test(jobId)) {
          sendJson(res, 400, { ok: false, error: 'Invalid job identifier.' }, {}, isHead);
          return;
        }
        const job = modelJobs.getJob(jobId);
        if (!job) {
          sendJson(res, 404, { ok: false, error: '3D generation job not found.' }, {}, isHead);
          return;
        }
        sendJson(res, 200, job, {}, isHead);
        return;
      }

      // Blender 3D Generation Service — strictly serve .glb / .json / .png (blocks .blend & traversal)
      if ((req.method === 'GET' || isHead) && pathname.startsWith('/api/3d/models/')) {
        const rest = pathname.slice('/api/3d/models/'.length);
        const slashIdx = rest.indexOf('/');
        if (slashIdx <= 0) {
          sendJson(res, 400, { ok: false, error: 'Invalid model path.' }, {}, isHead);
          return;
        }
        const hash = rest.slice(0, slashIdx);
        const relFile = rest.slice(slashIdx + 1);
        const filePath = modelJobs.resolveModelFilePath(hash, relFile);
        let stat = null;
        if (filePath) {
          try {
            const st = fs.statSync(filePath);
            if (st.isFile()) stat = st;
          } catch {
            stat = null;
          }
        }
        if (!filePath || !stat) {
          const nf = Buffer.from('Not found', 'utf8');
          res.writeHead(404, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': nf.length,
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(isHead ? undefined : nf);
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const isManifest = path.basename(filePath).toLowerCase() === 'manifest.json'
          && path.dirname(filePath) === path.resolve(modelJobs.modelsRoot, hash);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Content-Length': stat.size,
          'Cache-Control': isManifest ? 'no-cache' : `${platform ? 'private' : 'public'}, max-age=3600, immutable`,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          'Referrer-Policy': 'no-referrer',
        });
        if (isHead) {
          res.end();
          return;
        }
        const stream = fs.createReadStream(filePath);
        stream.on('error', (err) => {
          safeLogError('Model stream', err);
          if (!res.writableEnded) res.destroy(err);
        });
        res.on('close', () => {
          if (!stream.destroyed) stream.destroy();
        });
        stream.pipe(res);
        return;
      }

      // Admin-only key connectivity status endpoint (§3)
      if (req.method === 'POST' && pathname === '/api/ai/admin/status') {
        const cfg = getConfig();
        const headerToken = req.headers['x-admin-token']
          || (String(req.headers.authorization || '').startsWith('Bearer ')
            ? String(req.headers.authorization).slice(7).trim()
            : '');

        if (!cfg.keys.adminToken || !constantTimeTokenMatch(headerToken, cfg.keys.adminToken)) {
          sendJson(res, 401, { ok: false, message: 'Administrator authorization required.' });
          return;
        }

        const statuses = await providerManager.checkStatuses();
        sendJson(res, 200, {
          ok: true,
          statuses: {
            gemini: statuses.gemini,
            groq: statuses.groq,
          },
          usage: statuses.usage,
        });
        return;
      }

      // AI Assistant Chat & Modification Planning Endpoint (§1–§7, §10, §12)
      if (req.method === 'POST' && pathname === '/api/ai/chat') {
        const cfg = getConfig();
        const clientIp = clientId;
        const rl = limiter.check(clientIp);
        if (!rl.allowed) {
          providerManager.usage.blockedRateLimit += 1;
          sendJson(
            res,
            429,
            { ok: false, errorCode: 'RATE_LIMITED', reply: rl.reason },
            { 'Retry-After': String(rl.retryAfterSec || 10) }
          );
          return;
        }

        const body = await readJsonBody(req, cfg.maxBodyBytes);
        const planContext = sanitizePlanContext(body?.planContext);
        const history = sanitizeHistory(body?.history, cfg.maxHistoryTurns);

        const classification = classifyUserRequest({
          message: body?.message,
          history,
          planContext,
          maxInputChars: cfg.maxInputChars,
        });

        providerManager.usage.totalRequests += 1;

        if (!classification.allowed) {
          if (classification.category !== 'greeting') {
            providerManager.usage.blockedPolicy += 1;
          }
          if (classification.category === 'prompt_injection' || classification.category === 'secret_extraction') {
            limiter.recordStrike(clientIp);
          }
          sendJson(res, 200, {
            ok: true,
            intent: classification.category === 'greeting' ? 'answer_question' : 'out_of_scope',
            reply: classification.reply,
            modifications: [],
            preview: null,
            requires_clarification: false,
            clarification_question: null,
          });
          return;
        }

        const historyTag = history.slice(-2).map((h) => `${h.role}:${h.content.slice(0, 40)}`).join('|');
        const planTag = crypto.createHash('sha256').update(JSON.stringify(planContext)).digest('hex').slice(0, 16);
        const dedupeKey = duplicateGuard.makeKey(clientIp, planContext.planVersion, `${planTag}|${historyTag}|${classification.cleanMessage}`);
        const cached = duplicateGuard.getCached(dedupeKey);
        if (cached) {
          providerManager.usage.cacheHits += 1;
          sendJson(res, 200, cached);
          return;
        }

        const fastReply = tryFastPathResponse({
          message: classification.cleanMessage,
          planContext,
        });
        if (fastReply) {
          providerManager.usage.fastPathHits = (providerManager.usage.fastPathHits || 0) + 1;
          duplicateGuard.setCached(dedupeKey, fastReply);
          sendJson(res, 200, fastReply);
          return;
        }

        // Cost figures are calculated here, never guessed by the language model.
        const costReq = costRequest({ message: classification.cleanMessage, history, planContext });
        const costAnswer = () => ({
          ok: true,
          intent: 'answer_question',
          reply: costReply(costReq.topic, costReq.measure, costReq.options, costReq.subject),
          modifications: [],
          preview: null,
          requires_clarification: false,
          clarification_question: null,
        });
        if (costReq?.direct) {
          providerManager.usage.fastPathHits = (providerManager.usage.fastPathHits || 0) + 1;
          const payload = costAnswer();
          duplicateGuard.setCached(dedupeKey, payload);
          sendJson(res, 200, payload);
          return;
        }

        const buildFinalPayload = (aiRes) => {
          let responsePayload = {
            ok: true,
            intent: aiRes.data.intent,
            reply: aiRes.data.reply,
            modifications: [],
            preview: null,
            requires_clarification: Boolean(aiRes.data.requires_clarification),
            clarification_question: aiRes.data.clarification_question || null,
          };

          if (aiRes.data.intent === 'modify_floor_plan') {
            const stubCandidate = buildStubCandidateFromContext(planContext);
            const evalRes = evaluateModificationProposal({
              currentInput: planContext.input,
              currentCandidate: stubCandidate,
              modifications: aiRes.data.modifications,
              explanation: aiRes.data.explanation || aiRes.data.reply,
            });

            if (!evalRes.ok) {
              responsePayload = {
                ok: true,
                intent: 'reject_constraint',
                reply: evalRes.reason,
                modifications: [],
                preview: null,
                requires_clarification: false,
                clarification_question: null,
              };
            } else {
              const reqList = (evalRes.preview.requestedChanges || []).filter(Boolean);
              const detSummary = reqList.length > 0
                ? `I can apply these changes once you confirm: ${reqList.join('; ')}. Review the preview below and click Confirm Changes or Cancel.`
                : 'I can apply the proposed changes shown in the preview below once you click Confirm Changes.';
              responsePayload.reply = detSummary;
              responsePayload.modifications = evalRes.preview.validatedModifications;
              responsePayload.preview = evalRes.preview;
            }
          }
          return responsePayload;
        };

        const wantStream = Boolean(body?.stream) || String(req.headers.accept || '').includes('text/event-stream');
        const userPrompt = buildAssistantUserPrompt(planContext, classification.cleanMessage, history, costReq);
        const thinkingLevel = EDIT_INTENT_HINT_RE.test(classification.cleanMessage) ? 'medium' : 'low';

        if (wantStream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'SAMEORIGIN',
            'Referrer-Policy': 'no-referrer',
          });
          const sendEvent = (evt, data) => {
            if (res.writableEnded || res.destroyed) return;
            res.write(`event: ${evt}\ndata: ${JSON.stringify(data)}\n\n`);
          };
          const secretEnv = {
            GEMINI_API_KEY: cfg.keys.gemini,
            GROQ_API_KEY: cfg.keys.groq,
            ADMIN_STATUS_TOKEN: cfg.keys.adminToken,
          };
          const aiRes = await providerManager.completeWithFallback({
            systemPrompt,
            userPrompt,
            userMessage: classification.cleanMessage,
            history,
            planContext,
            tools: AI_TOOL_DECLARATIONS,
            thinkingLevel,
            onDelta: (chunk) => {
              const safeChunk = scrubSecrets(chunk, secretEnv);
              if (safeChunk) sendEvent('delta', { text: safeChunk });
            },
          });
          if (!aiRes.ok && costReq) {
            sendEvent('done', costAnswer());
            res.end();
            return;
          }
          if (!aiRes.ok) {
            sendEvent('error', {
              ok: false,
              errorCode: 'AI_UNAVAILABLE',
              reply: PUBLIC_UNAVAILABLE_REPLY,
              modifications: [],
              preview: null,
            });
            res.end();
            return;
          }
          const finalPayload = buildFinalPayload(aiRes);
          duplicateGuard.setCached(dedupeKey, finalPayload);
          sendEvent('done', finalPayload);
          res.end();
          return;
        }

        let pending = duplicateGuard.getInFlight(dedupeKey);
        if (!pending) {
          pending = providerManager
            .completeWithFallback({
              systemPrompt,
              userPrompt,
              userMessage: classification.cleanMessage,
              history,
              planContext,
              tools: AI_TOOL_DECLARATIONS,
              thinkingLevel,
            })
            .finally(() => {
              duplicateGuard.clearInFlight(dedupeKey);
            });
          duplicateGuard.setInFlight(dedupeKey, pending);
        }

        const aiRes = await pending;
        if (!aiRes.ok && costReq) {
          sendJson(res, 200, costAnswer());
          return;
        }
        if (!aiRes.ok) {
          sendJson(res, 503, {
            ok: false,
            errorCode: 'AI_UNAVAILABLE',
            reply: PUBLIC_UNAVAILABLE_REPLY,
            modifications: [],
            preview: null,
          });
          return;
        }

        const responsePayload = buildFinalPayload(aiRes);
        duplicateGuard.setCached(dedupeKey, responsePayload);
        sendJson(res, 200, responsePayload);
        return;
      }

      // Deterministic Confirmed Modification Application Endpoint (§6, §8, §9)
      if (req.method === 'POST' && pathname === '/api/ai/apply') {
        const cfg = getConfig();
        const clientIp = clientId;
        const rl = limiter.check(clientIp);
        if (!rl.allowed) {
          sendJson(
            res,
            429,
            { ok: false, applied: false, reason: rl.reason },
            { 'Retry-After': String(rl.retryAfterSec || 10) }
          );
          return;
        }

        const body = await readJsonBody(req, cfg.maxBodyBytes * 2);
        const currentInput = body?.currentInput;
        const planContext = sanitizePlanContext(body?.planContext);
        const modifications = body?.modifications;

        if (!currentInput || typeof currentInput !== 'object') {
          sendJson(res, 400, { ok: false, applied: false, reason: 'Missing current floor-plan input parameters.' });
          return;
        }

        const stubCandidate = planContext.hasPlan ? buildStubCandidateFromContext(planContext) : null;

        const appliedRes = applyModificationProposal({
          currentInput,
          currentCandidate: stubCandidate,
          modifications,
          engineFn,
        });

        sendJson(res, 200, appliedRes);
        return;
      }

      // Block API verbs that don't match
      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { ok: false, message: 'API endpoint not found.' });
        return;
      }

      // Static frontend asset serving (strict allowlist!)
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end('Method not allowed');
        return;
      }

      const relPath = pathname === '/' ? '/index.html' : pathname;
      if (!isAllowedStaticPath(relPath)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      const resolvedRoot = path.resolve(rootDir);
      const filePath = path.resolve(resolvedRoot, `.${relPath}`);
      if (!filePath.startsWith(`${resolvedRoot}${path.sep}`) && filePath !== resolvedRoot) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      fs.readFile(filePath, (err, data) => {
        if (err) {
          const nf = Buffer.from('Not found', 'utf8');
          res.writeHead(404, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Content-Length': nf.length,
            'X-Content-Type-Options': 'nosniff',
          });
          res.end(isHead ? undefined : nf);
          return;
        }
        const ext = path.extname(filePath).toLowerCase();
        const file = packStatic(filePath, data, ext, req.headers['accept-encoding']);
        // Textures and models hardly ever change. Pages, code and the site's own house are always checked, so an update is seen at once.
        const isKept = relPath.startsWith('/assets/') && (!relPath.startsWith('/assets/site/') || relPath.startsWith('/assets/site/fonts/'));
        const caching = isKept ? 'public, max-age=3600, stale-while-revalidate=604800' : 'no-cache';
        if (req.headers['if-none-match'] === file.tag) {
          res.writeHead(304, { ETag: file.tag, 'Cache-Control': caching, Vary: 'Accept-Encoding' });
          res.end();
          return;
        }
        data = file.data;
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Content-Length': data.length,
          ...(file.packed ? { 'Content-Encoding': 'gzip' } : {}),
          ETag: file.tag,
          Vary: 'Accept-Encoding',
          'Cache-Control': caching,
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'SAMEORIGIN',
          'Referrer-Policy': 'no-referrer',
        });
        if (isHead) {
          res.end();
        } else {
          res.end(data);
        }
      });
    } catch (err) {
      const code = err?.statusCode || 500;
      if (code >= 500) safeLogError('HTTP handler', err);
      if (res.headersSent || res.writableEnded || res.destroyed) {
        res.end();
        return;
      }
      sendJson(res, code, {
        ok: false,
        reply: code === 413 ? 'Request payload is too large.' : code === 400 ? 'Invalid request payload.' : PUBLIC_UNAVAILABLE_REPLY,
      }, {}, isHead);
    }
  });

  server.on('close', () => {
    clearInterval(cleanupTimer);
  });
  server.dispose = () => {
    clearInterval(cleanupTimer);
    modelJobs.dispose?.();
  };

  return server;
}

// Start HTTP listener when run directly as CLI entry (`node server.js`)
const isDirectMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isDirectMain) {
  const rootDir = process.cwd();
  loadEnvFile(rootDir);
  const cfg = getAiConfig(process.env);
  const server = createAppServer({ rootDir, withPlatform: true });

  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}; shutting down gracefully...`);
    server.dispose?.();
    const forceExit = setTimeout(() => process.exit(0), 3000);
    forceExit.unref?.();
    server.close(() => {
      clearTimeout(forceExit);
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  server.listen(cfg.port, cfg.host, () => {
    console.log(`PlanMyHome running at http://${cfg.host}:${cfg.port}`);
  });
}
