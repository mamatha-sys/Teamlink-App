// Empties the test database, loads the demo data and starts the app as it is served in production.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import shared from './env.js';

const { env, serverDir, SMS_PORT, smsFile } = shared;
Object.assign(process.env, env);
if (!fs.existsSync(new URL('../web/dist/index.html', import.meta.url))) throw new Error('Build the web app first: cd web && npm run build');

const run = (...args) => execFileSync(args[0], args.slice(1), { cwd: serverDir, stdio: ['ignore', 'inherit', 'inherit'] });
const { db } = await import('../server/src/db.js');
await db.$executeRawUnsafe('DROP SCHEMA IF EXISTS public CASCADE');
await db.$executeRawUnsafe('CREATE SCHEMA public');
await db.$disconnect();
fs.rmSync(env.STORAGE_DIR, { recursive: true, force: true });
run('npx', 'prisma', 'migrate', 'deploy');
run('node', 'prisma/seed-demo.js');

// Keeps every SMS in a file, where the tests read the codes and links.
fs.rmSync(smsFile, { force: true });
http.createServer((req, res) => {
  let body = '';
  req.on('data', (part) => { body += part; });
  req.on('end', () => { fs.appendFileSync(smsFile, `${body}\n`); res.end('{}'); });
}).listen(SMS_PORT);

// Partners are normally paid on the 10th from what is ready by the 5th. The tests must pass on
// any day of the month, so here both are the 1st. The real days are covered by the server tests.
const { policy } = await import('../server/src/config.js');
policy.cutoffDay = 1;
policy.payoutDay = 1;
await import('../server/src/index.js');
