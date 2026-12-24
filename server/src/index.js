import { createApp } from './app.js';
import { config } from './config.js';
import { db } from './db.js';
import { startMailer } from './mailer.js';
import { startJobs } from './jobs.js';

const server = createApp().listen(config.port, () => console.log(`TeamLink Referral Portal is running on port ${config.port}`));
const stopMailer = startMailer();
startJobs();

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => server.close(async () => { await stopMailer(); await db.$disconnect(); process.exit(0); }));
}
