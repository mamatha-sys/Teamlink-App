import { beforeEach, describe, expect, test } from 'vitest';
import { change } from '../src/db.js';
import { assignCall } from '../src/services/calls.js';
import { agreed, browser, claimOf, consentLink, db, forge, latest, partner, person, refer, staff, world } from './helpers.js';

let w;
beforeEach(async () => { w = await world(); });

const HOUR = 3_600_000;
const calls = (claimId) => db.candidateCall.findMany({ where: { claimId }, orderBy: { assignedAt: 'asc' } });
const says = (b, claim, body = {}) => b.post(`/staff/claims/${claim.id}/call`, { result: 'CONFIRMED', note: 'Knows the partner', ...body });
const makeLate = () => db.candidateCall.updateMany({ data: { dueAt: new Date(Date.now() - HOUR) } });
const idle = (days) => db.$executeRawUnsafe(`UPDATE "Application" SET "updatedAt" = now() - interval '${days} days'`);
const start = async (p, who) => claimOf(await agreed(w, p, who));

describe('the TeamLink call', () => {
  test('one recruiter gets the call, due in 48 hours, and sees it under My calls', async () => {
    const before = Date.now();
    const claim = await start(await partner('CR'));
    const [call, ...more] = await calls(claim.id);
    expect(more).toEqual([]);
    expect(call.recruiterId).toBe(w.recruiter.user.id);
    expect(Math.round((call.dueAt - before) / HOUR)).toBe(48);
    expect((await w.recruiter.get('/staff/calls').expect(200)).body).toMatchObject([{ id: claim.id, mine: true, late: false, dueAt: call.dueAt.toISOString(), jobs: ['Sales Manager'] }]);
    expect(await db.auditLog.findFirst({ where: { action: 'Call assigned' } })).toMatchObject({ actorName: 'System', entityId: claim.id });
    await w.fin1.get('/staff/calls').expect(403);
    await says(w.recruiter, claim).expect(200);
    expect((await calls(claim.id))[0]).toMatchObject({ endReason: 'RECORDED', result: 'CONFIRMED', recordedById: w.recruiter.user.id, overrideReason: null });
    expect((await w.recruiter.get('/staff/calls')).body).toEqual([]);
  });

  test('calls spread over the active recruiters, and nobody else', async () => {
    const [b, c] = [await staff('RECRUITER'), await staff('RECRUITER')];
    const gone = await staff('RECRUITER');
    await w.admin.post(`/staff/users/${gone.user.id}/status`, { status: 'DISABLED' }).expect(200);
    const p = await partner('CR');
    const claim = await start(p);
    const seen = new Set();
    for (let i = 0; i < 60; i += 1) {
      await db.candidateCall.deleteMany();
      await forge('ConsentRequest', () => db.consentRequest.updateMany({ data: { createdById: w.admin.user.id } })); // nobody handled this partner yet
      await change((tx) => assignCall(tx, claim));
      seen.add((await calls(claim.id))[0].recruiterId);
    }
    expect([...seen].sort()).toEqual([w.recruiter, b, c].map((x) => x.user.id).sort());
  });

  test('the recruiter who handles the partner most is avoided', async () => {
    const [b, c] = [await staff('RECRUITER'), await staff('RECRUITER')];
    const p = await partner('CR'); // w.recruiter sends every consent link
    for (let i = 0; i < 5; i += 1) {
      const [call] = await calls((await start(p)).id);
      expect([b.user.id, c.user.id]).toContain(call.recruiterId);
    }
  });

  test('only the chosen recruiter records it, or a Super Admin who says why', async () => {
    const other = await staff('RECRUITER');
    const p = await partner('CR');
    const claim = await start(p); // w.recruiter sent the link, so it goes to the other one
    await says(w.recruiter, claim).expect(403);
    expect((await w.recruiter.get('/staff/calls')).body).toEqual([]);
    expect((await w.recruiter.get('/staff/dashboard')).body.queues.calls).toBe(0);
    expect((await other.get('/staff/dashboard')).body.queues.calls).toBe(1);
    expect((await w.recruiter.get('/staff/applications')).body[0].claim).toMatchObject({ mine: false, caller: other.user.name });
    expect((await says(w.admin, claim).expect(400)).body.field).toBe('reason');
    await says(w.admin, claim, { reason: 'The recruiter is in hospital' }).expect(200);
    expect(await calls(claim.id)).toMatchObject([{ recruiterId: other.user.id, recordedById: w.admin.user.id, overrideReason: 'The recruiter is in hospital' }]);
    expect((await db.auditLog.findFirst({ where: { action: 'Call: candidate confirmed' } })).detail).toMatch(/in hospital/);
    await says(other, claim).expect(409);
  });

  test('a recruiter who is switched off loses the call at once, and the history stays', async () => {
    const other = await staff('RECRUITER');
    const claim = await start(await partner('CR'));
    await w.admin.post(`/staff/users/${other.user.id}/status`, { status: 'DISABLED' }).expect(200);
    const [first, second] = await calls(claim.id);
    expect(first).toMatchObject({ recruiterId: other.user.id, endReason: 'INACTIVE' });
    expect(second).toMatchObject({ recruiterId: w.recruiter.user.id, endedAt: null, dueAt: first.dueAt });
    expect((await w.admin.get('/staff/calls')).body).toMatchObject([{ recruiter: w.recruiter.user.name, before: [{ recruiter: other.user.name, why: 'INACTIVE' }] }]);
    await says(w.recruiter, claim).expect(200);
  });

  test('a late call moves to someone else with 24 hours more', async () => {
    const other = await staff('RECRUITER');
    const claim = await start(await partner('CR'));
    await makeLate();
    expect((await other.get('/staff/calls').expect(200)).body).toEqual([]);
    const [first, second] = await calls(claim.id);
    expect(first).toMatchObject({ recruiterId: other.user.id, endReason: 'LATE' });
    expect(second.recruiterId).toBe(w.recruiter.user.id);
    expect(Math.round((second.dueAt - Date.now()) / HOUR)).toBe(24);
    await says(other, claim).expect(403);
    await says(w.recruiter, claim).expect(200);
  });

  test('the only recruiter keeps a late call and can still make it', async () => {
    const claim = await start(await partner('CR'));
    await makeLate();
    expect((await w.recruiter.get('/staff/calls')).body).toMatchObject([{ late: true, mine: true }]);
    expect(await calls(claim.id)).toHaveLength(1);
    await says(w.recruiter, claim).expect(200);
  });

  test('with no recruiter the call waits, and goes to the first one who joins', async () => {
    const p = await partner('CR');
    await refer(w, p).expect(201);
    const link = await consentLink(w, (await latest()).id);
    await w.admin.post(`/staff/users/${w.recruiter.user.id}/status`, { status: 'DISABLED' }).expect(200);
    await browser().post(link, { agree: true }).expect(200);
    expect((await w.admin.get('/staff/calls')).body).toMatchObject([{ recruiter: null, dueAt: null }]);
    const fresh = await staff('RECRUITER');
    expect((await fresh.get('/staff/calls')).body).toMatchObject([{ mine: true }]);
  });

  test('a dispute won before the call gives the new partner a call of their own', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    const claim = await start(a, who);
    await refer(w, b, who).expect(409);
    await b.post('/partner/disputes', { submissionId: (await latest()).id, reason: 'I spoke to this person first' }).expect(201);
    const d = await db.dispute.findFirst();
    await w.fraud.post(`/staff/disputes/${d.id}/resolve`, { uphold: true, resolution: 'Messages prove it' }).expect(200);
    const moved = await db.ownershipClaim.findFirst({ where: { partnerId: b.partner.id } });
    expect(moved.status).toBe('PENDING');
    expect((await w.recruiter.get('/staff/calls')).body.map((c) => c.id)).toEqual([moved.id]);
    await says(w.recruiter, claim).expect(409);
  });
});

describe('when the hold on a candidate ends (R-14, R-15)', () => {
  test.each(['KNOWN', 'UNKNOWN'])('%s on the call frees the candidate for another partner', async (result) => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    const claim = await start(a, who);
    const other = await db.requirement.create({ data: { code: 'JOB-B', clientId: w.client.id, title: 'Buyer', ctcFrom: 1_000_000, ctcTo: 2_000_000, openToAll: true, createdById: w.admin.user.id } });
    await refer(w, b, who, other.id).expect(409);
    await says(w.recruiter, claim, { result }).expect(200);
    await refer(w, b, who, other.id).expect(201);
  });

  test('30 idle days without the call end the hold, and the old referral cannot skip the call', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    const first = await agreed(w, a, who);
    const other = await db.requirement.create({ data: { code: 'JOB-B', clientId: w.client.id, title: 'Buyer', ctcFrom: 1_000_000, ctcTo: 2_000_000, openToAll: true, createdById: w.admin.user.id } });
    await idle(29);
    await refer(w, b, who, other.id).expect(409);
    await idle(31);
    await refer(w, b, who, other.id).expect(201);
    expect((await claimOf(first)).status).toBe('REVOKED');
    expect((await w.recruiter.get('/staff/calls')).body).toEqual([]);
    await w.recruiter.post(`/staff/applications/${first.id}/stage`, { to: 'SCREENING' }).expect(409);
    await w.recruiter.post(`/staff/applications/${first.id}/stage`, { to: 'REJECTED', note: 'Not called in time' }).expect(200);
  });
});
