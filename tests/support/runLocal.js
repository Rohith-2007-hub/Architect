/**
 * The whole website against the stand-in Supabase, for trying it in a browser with
 * made-up people: node tests/support/runLocal.js  ->  http://localhost:3100
 * Emails are not sent. Open /__outbox to see their links.
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAppServer } from '../../server.js';
import { startFakeSupabase } from './fakeSupabase.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const port = Number(process.env.PORT) || 3100;
const fake = await startFakeSupabase({ port: port + 1 });
const env = { SUPABASE_URL: fake.url, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_test', SITE_URL: `http://localhost:${port}` };
const app = createAppServer({ rootDir, withPlatform: true, platformOptions: { env } });
const [serveApp] = app.listeners('request');
http
  .createServer((req, res) => {
    if (req.url === '/__outbox') {
      const links = fake.state.outbox.map((m) => `<li>${m.type} for ${m.to}: <a href="${m.link}">open</a></li>`).join('');
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<ul>${links}</ul>`);
      return;
    }
    serveApp(req, res);
  })
  .listen(port, '127.0.0.1', () => console.log(`Local test website: http://localhost:${port}`));
