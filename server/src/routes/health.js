// For the server's own watchdog: can the portal reach its database and its files?
import { access, constants, mkdir } from 'node:fs/promises';
import { config } from '../config.js';
import { db } from '../db.js';

const SECONDS = 5;
const works = (check) => Promise.race([
  check().then(() => true, () => false),
  new Promise((done) => { setTimeout(done, SECONDS * 1000, false).unref(); }),
]);

export async function health(req, res) {
  const [database, files] = await Promise.all([
    works(() => db.$queryRaw`SELECT 1`),
    works(async () => { await mkdir(config.storageDir, { recursive: true, mode: 0o700 }); await access(config.storageDir, constants.W_OK); }),
  ]);
  const ok = database && files;
  res.status(ok ? 200 : 503).set('Cache-Control', 'no-store').json({ ok, database, files });
}
