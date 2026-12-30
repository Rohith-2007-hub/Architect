/**
 * The whole website against the stand-in Supabase, for trying it in a browser with
 * made-up people: node tests/support/runLocal.js  ->  http://localhost:3100
 * Emails are not sent. Open /__outbox to see their links.
 * Uploaded drawings are not sent anywhere either: a stand-in always answers with the same small plan.
 * /__reader?empty, ?fail and ?good choose what it answers; ?turn=1, ?nosize and ?trim=x,y,w,h change the
 * small plan: turned to the right, without any sizes, and as seen in a cut picture (parts of 0 to 1).
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../../server.js';
import { startFakeSupabase } from './fakeSupabase.js';
import { sampleReading, trimmedReading, turnedReading } from './sampleReading.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.env.PORT) || 3100;
const fake = await startFakeSupabase({ port: port + 1 });
let answer = 'good';
function plan() {
  if (answer === 'empty') return { rooms: [] };
  const q = new URLSearchParams(answer);
  let r = turnedReading(sampleReading(), Number(q.get('turn') || 0));
  if (q.has('nosize')) r = { ...r, printed: null, floors: [], rooms: r.rooms.map((o) => ({ ...o, size: null })) };
  return q.has('trim') ? trimmedReading(r, q.get('trim').split(',').map(Number)) : r;
}
const readerFetch = async () => {
  await new Promise((ok) => setTimeout(ok, 1500));
  if (answer === 'fail') return new Response('{}', { status: 500 });
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(plan()) }] } }] });
};
const env = { GEMINI_API_KEY: 'made-up-gemini-key-000000', VISION_USER_DAILY_LIMIT: '50', SUPABASE_URL: fake.url, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_test', SITE_URL: `http://localhost:${port}` };
const app = createAppServer({ rootDir, withPlatform: true, platformOptions: { env, readerFetch } });
const [serveApp] = app.listeners('request');
http
  .createServer((req, res) => {
    if (req.url.startsWith('/__reader')) {
      answer = req.url.split('?')[1] || 'good';
      res.end(answer);
      return;
    }
    if (req.url === '/__outbox') {
      const links = fake.state.outbox.map((m) => `<li>${m.type} for ${m.to}: <a href="${m.link}">open</a></li>`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<ul>${links}</ul>`);
      return;
    }
    serveApp(req, res);
  })
  .listen(port, '127.0.0.1', () => console.log(`Local test website: http://localhost:${port}`));
