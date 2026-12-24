// "My calls": a recruiter sees their own, a Super Admin sees everyone's.
import { Router } from 'express';
import { change, db } from '../db.js';
import { allow, signedIn } from '../middleware/auth.js';
import { assignCalls, openCall } from '../services/calls.js';

export const callsRouter = Router();
callsRouter.use(signedIn('staff'), allow('SUPER_ADMIN', 'RECRUITER'));

callsRouter.get('/', async (req, res) => {
  await change((tx) => assignCalls(tx));
  const mine = req.user.role === 'RECRUITER' ? { calls: { some: openCall({ recruiterId: req.user.id }) } } : {};
  const claims = await db.ownershipClaim.findMany({ where: { status: 'PENDING', subjectType: 'CANDIDATE', ...mine }, include: { partner: true, calls: { orderBy: { assignedAt: 'asc' } } } });
  const candidates = await db.candidate.findMany({ where: { id: { in: claims.map((c) => c.subjectId) } }, include: { applications: { where: { stage: 'NEW' }, include: { requirement: true } } } });
  const users = await db.user.findMany({ where: { id: { in: claims.flatMap((c) => c.calls.map((k) => k.recruiterId)) } }, select: { id: true, name: true } });
  const name = (id) => users.find((u) => u.id === id)?.name;
  const rows = claims.map((c) => {
    const person = candidates.find((x) => x.id === c.subjectId);
    const call = c.calls.find((k) => !k.endedAt);
    return {
      id: c.id, candidate: { code: person.code, name: person.name, phone: person.phone }, partner: { code: c.partner.code, name: c.partner.name }, until: c.endsAt,
      jobs: person.applications.filter((a) => a.partnerId === c.partnerId).map((a) => a.requirement.title), recruiter: name(call?.recruiterId) ?? null, mine: call?.recruiterId === req.user.id, dueAt: call?.dueAt ?? null, late: !!call && call.dueAt <= new Date(),
      before: c.calls.filter((k) => k.endedAt).map((k) => ({ recruiter: name(k.recruiterId), why: k.endReason, at: k.endedAt })),
    };
  });
  res.json(rows.sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0)));
});
