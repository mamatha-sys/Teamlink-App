// Work that runs once a day inside the server. To add a job, add a line to the list.
import { policy } from './config.js';
import { change, db } from './db.js';
import { today } from './lib/dates.js';
import { forLog } from './lib/errors.js';
import { assignCalls } from './services/calls.js';
import { expireLeads } from './services/clients.js';
import { liftSuspensions } from './services/penalties.js';
import { expireSubmissions } from './services/referrals.js';
import { runRetention } from './services/retention.js';
import { scanOutcomes } from './services/signals-outcome.js';

// Each runs once per India day, at or after its hour. A job that fails is tried again at the next check.
export const jobs = [
  { name: 'risk-scan', hour: policy.scan.hour, run: () => scanOutcomes() },
  { name: 'calls-and-dates', hour: policy.scan.hour, run: () => change(async (tx) => { await expireSubmissions(tx); await expireLeads(tx); await liftSuspensions(tx); await assignCalls(tx); }) },
  { name: 'clean-up', hour: policy.scan.hour, run: () => runRetention() },
];

const CHECK_EVERY = 15 * 60_000;
const JOB_LOCK = 7412;

// Several servers may call this together. The lock lets one run the job, and the saved
// day tells the others it is done. If that server stops half way, the lock opens by itself.
export async function runJob({ name, hour, run }) {
  const day = today();
  if (new Date(Date.now() + 330 * 60_000).getUTCHours() < hour) return false;
  return db.$transaction(async (tx) => {
    const [{ mine }] = await tx.$queryRaw`SELECT pg_try_advisory_xact_lock(${JOB_LOCK}::int, hashtext(${name})) AS mine`;
    if (!mine) return false;
    const last = await tx.jobRun.findUnique({ where: { name } });
    if (last && last.day >= day) return false;
    await run();
    const done = { day, finishedAt: new Date() };
    await tx.jobRun.upsert({ where: { name }, create: { name, ...done }, update: done });
    return true;
  }, { maxWait: 10_000, timeout: 30 * 60_000 });
}

export function startJobs(list = jobs) {
  const check = async () => {
    for (const job of list) await runJob(job).catch((err) => console.error('Daily job failed:', job.name, forLog(err)));
  };
  check();
  return setInterval(check, CHECK_EVERY);
}
