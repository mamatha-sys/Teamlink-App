// R-18, FR-21 and R-22: the recruiter's screening form, the score that decides their share, and TeamLink's own checks.
import { afterAll, beforeEach, describe, expect, test } from 'vitest';
import { compareForms } from '../src/services/screening.js';
import { agreed, checked, claimOf, daysAgo, db, job, latest, partner, pdf, person, refer, consent, score, screeningForm, selected, share, wipe, world } from './helpers.js';

let w;
beforeEach(async () => { w = await world(); });
afterAll(async () => { await wipe(); await db.$disconnect(); });

const answers = {
  work: 'She ran the night shift of a forty bed ward for three years and trained the new joiners.', skills: 'I asked her to walk me through a medicine error report and she explained every step.',
  reason: 'Her parents moved to Warangal and she wants to live near them.', concerns: 'Her present employer holds her certificates until the notice period ends.',
};
const freelancer = async (jobId = w.job.id) => { const p = await partner('FR'); await share(w, p, jobId); return p; };
const pick = async (p, who, jobId) => { const a = await agreed(w, p, who, jobId); await selected(w, a); return a; };
const send = (p, a, extra) => p.post(`/partner/screening/${a.id}`, screeningForm(extra));
const join = (a, extra = {}) => w.recruiter.post(`/staff/applications/${a.id}/join`, { joiningDate: daysAgo(0), offeredCtc: 1_200_000, ...extra }, pdf);
const check = (a, body, who = w.recruiter) => who.post(`/staff/screening/${a.id}/checks`, { result: 'PASSED', note: 'Name and photo match', ...body });
const move = (a, to) => w.recruiter.post(`/staff/applications/${a.id}/stage`, { to, checked: true, note: 'All fine' });
const row = (a) => db.application.findUnique({ where: { id: a.id } });

describe('the share of a freelance recruiter (R-18, FR-21)', () => {
  test('a good score with an own form gives full cycle, and the partner reads the reason', async () => {
    const p = await freelancer();
    const a = await pick(p);
    await send(p, a, answers).expect(201);
    await join(a).expect(409); // not scored yet
    await score(w, a).expect(200);
    await join(a).expect(200);
    expect(await row(a)).toMatchObject({ tier: 'FULL_CYCLE', referralBp: 3500 });
    const { body } = await p.get('/partner/screening').expect(200);
    expect(body.rows[0].score).toMatchObject({ tier: 'FULL_CYCLE', result: 'Score 10 of 10. Full cycle needs 8.', reason: 'Seen in the call notes' });
    expect(await db.auditLog.count({ where: { action: "Recruiter's work scored: full cycle", entityId: a.id } })).toBe(1);
  });

  test('the tier in a request is ignored, and a low score gives sourcing', async () => {
    const p = await freelancer();
    const a = await pick(p);
    await send(p, a, { tier: 'FULL_CYCLE', similarityBp: 0 }).expect(201);
    await score(w, a, 1).expect(200);
    await join(a, { tier: 'FULL_CYCLE' }).expect(200);
    expect(await row(a)).toMatchObject({ tier: 'SOURCING', referralBp: 2000 });
  });

  test("a form copied from another partner's falls to sourcing, whatever the score", async () => {
    const [p, q] = [await freelancer(), await freelancer()];
    const [a, b] = [await pick(p), await pick(q)];
    await send(p, a, answers).expect(201);
    const { body } = await send(q, b, { ...answers, work: answers.work.replace('forty', 'fifty').toUpperCase(), reason: `${answers.reason} Yes!` }).expect(201);
    expect(body.message).toContain('sourcing');
    await score(w, b).expect(200);
    await join(b).expect(200);
    expect(await row(b)).toMatchObject({ tier: 'SOURCING', referralBp: 2000 });
    const seen = (await w.recruiter.get(`/staff/screening/${b.id}`).expect(200)).body.work;
    expect(seen.form).toMatchObject({ copied: true, similarTo: a.code });
    const mine = JSON.stringify((await q.get('/partner/screening').expect(200)).body);
    expect(mine).toContain('the same as earlier forms');
    expect(mine).not.toContain(a.code); // another partner's candidate is not named
  });

  test('copying your own earlier form is found, but one candidate for two jobs is not a copy', async () => {
    const p = await freelancer();
    const who = person();
    const second = await job(w);
    await share(w, p, second.id);
    const [a, b, c] = [await agreed(w, p, who), await agreed(w, p, who, second.id), await agreed(w, p)];
    for (const x of [a, b, c]) await send(p, x, answers).expect(201);
    const forms = await db.screeningForm.findMany({ orderBy: { createdAt: 'asc' } });
    expect(forms.map((f) => f.similarityBp > 8000)).toEqual([false, false, true]);
  });

  test('no form means sourcing, and nothing can be sent after the score', async () => {
    const p = await freelancer();
    const a = await pick(p);
    expect((await score(w, a).expect(200)).body).toMatchObject({ tier: 'SOURCING', result: 'Score 10 of 10. No screening form was sent, so this is sourcing.' });
    await send(p, a).expect(409);
  });

  test('only the owner sends a form, once, and only TeamLink recruiters score', async () => {
    const [p, q, cr] = [await freelancer(), await freelancer(), await partner('CR')];
    const a = await agreed(w, p);
    await send(q, a).expect(404);
    await send(cr, a).expect(403);
    await send(p, a, { work: 'Good' }).expect(400);
    await score(w, a).expect(409); // not selected yet
    await send(p, a).expect(201);
    await send(p, a).expect(409);
    await selected(w, a);
    for (const who of [p, w.fin1]) expect([401, 403]).toContain((await score({ recruiter: who }, a)).status);
    await w.recruiter.post(`/staff/screening/${a.id}/score`, { SCREENING: 2, reason: 'Left the rest empty' }).expect(400);
    await score(w, a, 3).expect(400);
  });

  test('a changed score counts until the joining, and never after it', async () => {
    const p = await freelancer();
    const a = await pick(p);
    await send(p, a).expect(201);
    await score(w, a, 0).expect(200);
    await score(w, a, 2).expect(200);
    await join(a).expect(200);
    await score(w, a, 0).expect(409);
    expect(await row(a)).toMatchObject({ tier: 'FULL_CYCLE' });
  });

  test('a form pieced together from two others is a copy, and unlike ones are not', () => {
    const other = { work: 'He sold tractors to dealers in four districts and doubled the orders.', skills: 'We did a sample sales pitch and I checked his Excel reports.', reason: 'The company closed its Hyderabad branch in October.', concerns: 'He is waiting for one more offer from a bank.' };
    expect(compareForms({ ...other, work: answers.work, skills: answers.skills }, [answers, other]).similarityBp).toBe(10_000);
    expect(compareForms(other, [answers]).similarityBp).toBeLessThan(6000);
    expect(compareForms(other, [])).toEqual({ similarityBp: 0, closest: null });
    const telugu = { work: 'మూడేళ్లు ఆసుపత్రిలో పనిచేశారు', skills: 'రోగుల సంరక్షణ బాగా తెలుసు', reason: 'ఇంటికి దగ్గరగా ఉండాలి', concerns: 'నోటీసు కాలం ఎక్కువ' };
    expect(compareForms(telugu, [telugu]).similarityBp).toBe(10_000);
  });
});

describe('checks made by TeamLink (R-22)', () => {
  const called = async (p, who, jobId) => {
    const a = await agreed(w, p, who, jobId);
    await w.recruiter.post(`/staff/claims/${(await claimOf(a)).id}/call`, { result: 'CONFIRMED', note: 'All fine' }).expect(200);
    await move(a, 'SCREENING').expect(200);
    return a;
  };

  test('each step waits for its own checks', async () => {
    const a = await called(await partner('CR'));
    expect((await move(a, 'INTERVIEW').expect(400)).body.error).toContain('photo id, council registration');
    await check(a, { kind: 'PHOTO_ID', how: 'VIDEO_CALL' }).expect(200);
    await move(a, 'INTERVIEW').expect(400);
    await check(a, { kind: 'COUNCIL', result: 'NOT_NEEDED', note: 'Sales job' }).expect(200);
    await move(a, 'INTERVIEW').expect(200);
    await check(a, { kind: 'EXPERIENCE', how: 'UAN' }).expect(200);
    await check(a, { kind: 'DEGREE', how: 'UNIVERSITY', result: 'FAILED', note: 'The university has no such student' }).expect(200);
    expect((await move(a, 'SELECTED').expect(400)).body.error).toContain('degree');
    await check(a, { kind: 'DEGREE', how: 'UNIVERSITY' }).expect(200);
    await move(a, 'SELECTED').expect(200);
    expect(await db.auditLog.count({ where: { action: { startsWith: 'Check: ' }, entityId: a.id } })).toBe(5);
    await check(a, { kind: 'EXPERIENCE', how: 'UAN', result: 'FAILED' }).expect(200);
    await join(a).expect(400);
  });

  test('nurses and doctors need the council register', async () => {
    const p = await partner('CR');
    const nurse = await agreed(w, p, person(), (await job(w, { title: 'Staff Nurse, ICU' })).id);
    await check(nurse, { kind: 'COUNCIL', result: 'NOT_NEEDED', note: 'Says not needed' }).expect(400);
    await check(nurse, { kind: 'COUNCIL', how: 'REGISTER' }).expect(400); // no number
    await check(nurse, { kind: 'COUNCIL', how: 'REGISTER', reference: 'TS-4521' }).expect(200);
    await refer(w, p, person({ councilNo: 'TS-99' })).expect(201);
    await consent(w, (await latest()).id);
    const known = (await latest()).application;
    await check(known, { kind: 'COUNCIL', result: 'NOT_NEEDED', note: 'Says not needed' }).expect(400);
    await check(known, { kind: 'COUNCIL', result: 'NOT_NEEDED', note: 'Works in the office' }, w.admin).expect(200);
    await check(nurse, { kind: 'PHOTO_ID', result: 'NOT_NEEDED' }, w.admin).expect(400);
  });

  test('a reference from the partner or the candidate is refused', async () => {
    const p = await freelancer();
    const who = person({ note: 'Old manager Ravi: +91 98480 22338, ravi.k@oldmill.test.' });
    const a = await agreed(w, p, who);
    await send(p, a, { ...answers, work: `${answers.work} HR is 040-2345 6789.` }).expect(201);
    const employer = (reference) => check(a, { kind: 'EXPERIENCE', how: 'EMPLOYER', reference });
    for (const from of ['9848022338', 'Ravi.K@oldmill.test', '040 23456789', who.phone, who.email, p.partner.phone, p.partner.email]) {
      expect((await employer(from).expect(400)).body).toMatchObject({ field: 'reference', error: expect.stringContaining('came from the partner') });
    }
    await employer('').expect(400);
    await employer('call him').expect(400);
    await employer('hr@oldmill.test').expect(200);
    await employer('040 66778899').expect(200);
  });

  test('ID numbers are not kept, and only hiring staff record checks', async () => {
    const a = await agreed(w, await partner('CR'));
    await check(a, { kind: 'PHOTO_ID', how: 'IN_PERSON', note: 'Aadhaar 1234 5678 9012' }).expect(400);
    await check(a, { kind: 'PHOTO_ID', how: 'UAN' }).expect(400);
    await check(a, { kind: 'PHOTO_ID', how: 'IN_PERSON' }, w.fin1).expect(403);
    await checked(w, a);
    await db.application.update({ where: { id: a.id }, data: { frozen: true, frozenReason: 'Candidate withdrew consent' } });
    await check(a, { kind: 'PHOTO_ID', how: 'IN_PERSON' }).expect(409);
  });
});
