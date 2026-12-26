// The daily clean-up: removes what the periods in policy.privacy say is no longer needed.
// Runs from the daily jobs; safe to run again at any time.
import { policy } from '../config.js';
import { change, db } from '../db.js';
import { audit } from '../lib/audit.js';
import { today } from '../lib/dates.js';
import { AppError } from '../lib/errors.js';
import { discardFile } from '../lib/files.js';
import { eraseCandidate, erasePartner, eraseSubmission, lastActivity, olderThan } from './erasure.js';

const WHY = 'the time to keep it is over';

// Files are deleted only after the database has agreed, so a failure never loses a file that is still in use.
export async function eraseAndDiscard(fn) {
  const { files, result } = await change(async (tx) => { const r = await fn(tx); return Array.isArray(r) ? { files: r } : r; });
  for (const f of files) await discardFile(f);
  return result;
}

export async function runRetention(ctx = { actorName: 'Daily clean-up' }) {
  const { privacy } = policy;
  const done = { resumes: 0, referrals: 0, candidates: 0, taxRecords: 0, requests: 0, sessions: 0, messages: 0, waiting: 0 };
  const each = async (key, rows, fn) => {
    for (const row of rows) {
      try {
        await eraseAndDiscard((tx) => fn(tx, row));
        done[key] += 1;
      } catch (err) {
        if (!(err instanceof AppError)) throw err; // an open dispute or fraud case: tried again tomorrow
        done.waiting += 1;
      }
    }
  };
  const people = await db.candidate.findMany({ where: { erasedAt: null, createdAt: { lt: olderThan(privacy.resumeDays) } }, include: { submissions: true, applications: { include: { events: true } } } });
  const idle = (days) => people.filter((c) => lastActivity(c) < olderThan(days));
  const old = idle(privacy.candidateDays);
  await each('candidates', old, (tx, c) => eraseCandidate(tx, ctx, c.id, WHY));
  await each('resumes', idle(privacy.resumeDays).filter((c) => !old.includes(c) && [...c.applications, ...c.submissions].some((x) => x.resumeId)), async (tx, c) => {
    const files = await tx.storedFile.findMany({ where: { id: { in: [...c.applications, ...c.submissions].map((x) => x.resumeId).filter(Boolean) } } });
    await tx.application.updateMany({ where: { candidateId: c.id }, data: { resumeId: null } });
    await tx.submission.updateMany({ where: { candidateId: c.id }, data: { resumeId: null } });
    await tx.storedFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
    await audit(tx, ctx, 'Resume erased', 'Candidate', c.id, `${c.code}: ${WHY}`);
    return files;
  });
  const referrals = await db.submission.findMany({ where: { candidateId: null, phone: { not: '' }, createdAt: { lt: olderThan(privacy.unansweredDays) } } });
  await each('referrals', referrals, (tx, s) => eraseSubmission(tx, ctx, s.id, WHY));

  // What was kept back for tax at an earlier erasure.
  const taxOver = { keepUntil: { lt: today() } };
  await each('taxRecords', await db.candidate.findMany({ where: taxOver }), (tx, c) => eraseCandidate(tx, ctx, c.id, 'the tax years are over'));
  await each('taxRecords', await db.partner.findMany({ where: taxOver }), (tx, p) => erasePartner(tx, ctx, p.id, 'the tax years are over'));

  await change(async (tx) => {
    const closed = { closedAt: { lt: olderThan(privacy.requestKeepDays) }, OR: [{ NOT: { phone: null } }, { NOT: { identityNote: null } }] };
    done.requests = (await tx.privacyRequest.updateMany({ where: closed, data: NO_CONTACT })).count;
    done.sessions = (await tx.session.deleteMany({ where: { expiresAt: { lt: olderThan(privacy.sessionKeepDays) } } })).count;
    const old = { createdAt: { lt: olderThan(privacy.sessionKeepDays) } };
    done.messages = (await tx.smsMessage.deleteMany({ where: old })).count + (await tx.emailOutbox.deleteMany({ where: { ...old, status: { not: 'QUEUED' } } })).count;
    done.requests += (await tx.problemReport.updateMany({ where: { handledAt: { lt: olderThan(privacy.requestKeepDays) }, NOT: { contactEnc: null } }, data: { contactEnc: null } })).count;
    const counts = Object.entries(done).filter(([k, n]) => n && k !== 'waiting').map(([k, n]) => `${k} ${n}`);
    if (counts.length) await audit(tx, ctx, 'Daily clean-up', 'Retention', null, counts.join(', '));
  });
  return done;
}
export const NO_CONTACT = { name: null, phone: null, phoneKey: null, email: null, emailKey: null, message: null, identityNote: null };
