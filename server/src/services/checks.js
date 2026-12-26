// What TeamLink checks itself before the client sees a candidate, and before an offer (R-22).
import { audit } from '../lib/audit.js';
import { bad, conflict, notFound } from '../lib/errors.js';
import { emailKey } from '../lib/normalize.js';

export const CHECKS = {
  PHOTO_ID: { label: 'Photo ID', before: 'INTERVIEW', how: { VIDEO_CALL: 'On a video call', IN_PERSON: 'In person' } },
  COUNCIL: { label: 'Council registration', before: 'INTERVIEW', how: { REGISTER: 'On the council register' } },
  EXPERIENCE: { label: 'Experience', before: 'SELECTED', how: { UAN: 'UAN service history', EMPLOYER: 'The past employer' } },
  DEGREE: { label: 'Degree', before: 'SELECTED', how: { UNIVERSITY: 'The university', DIGILOCKER: 'DigiLocker' } },
};
const MEDICAL = /\b(nurses?|nursing (officer|sister|superintendent|tutor)|doctors?|physicians?|surgeons?|medical officer|midwife|an(a)?esthetist|p(a)?ediatrician|psychiatrist|rmo|(cardi|neur|gyn(a)?ec|radi|dermat|onc|path|ur|nephr|pulmon|gastroenter|ophthalm|an(a)?esthesi)ologist)\b/i;

// A nurse or doctor needs the council check, whether the partner gave a number or not.
const councilNeeded = (app) => !!app.candidate.councilNo || MEDICAL.test(app.requirement.title);
const withPeople = { candidate: true, requirement: true, partner: true, submission: true, screening: true, checks: true };

export function checksView(app) {
  return Object.entries(CHECKS).map(([kind, c]) => {
    const done = app.checks.find((x) => x.kind === kind);
    return { kind, label: c.label, before: c.before, how: Object.entries(c.how), mustPass: kind === 'PHOTO_ID' || (kind === 'COUNCIL' && councilNeeded(app)), done: done ?? null };
  });
}

export async function requireChecks(tx, { id }, to) {
  const app = await tx.application.findUnique({ where: { id }, include: withPeople });
  const open = checksView(app).filter((c) => (to !== 'INTERVIEW' || c.before === 'INTERVIEW') && !['PASSED', 'NOT_NEEDED'].includes(c.done?.result));
  if (open.length) throw bad(`Not checked yet, or did not pass: ${open.map((c) => c.label.toLowerCase()).join(', ')}.`, 'checks');
}

const digits = (v) => String(v ?? '').replace(/\D/g, '').slice(-10);
// Every phone and email this partner gave us, and those of any other partner.
async function fromPartner(tx, app, contact) {
  const email = emailKey(contact);
  if (await tx.partner.findFirst({ where: email ? { emailKey: email } : { phoneKey: digits(contact) } })) return true;
  const own = app.screening.flatMap((f) => [f.work, f.skills, f.reason, f.concerns]);
  const said = [app.submission?.note, app.candidate.phone, app.candidate.email, ...own].filter(Boolean).join('\n');
  if (email) return (said.match(/[^\s@,;:()<>]+@[^\s@,;:()<>]+\w/g) ?? []).some((x) => emailKey(x) === email);
  return (said.match(/\+?\d[\d\s().-]{6,}\d/g) ?? []).some((x) => digits(x) === digits(contact));
}

export async function recordCheck(tx, ctx, applicationId, { kind, result, how, reference, note }) {
  const app = await tx.application.findUnique({ where: { id: applicationId }, include: withPeople });
  if (!app) throw notFound();
  if (!['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'].includes(app.stage)) throw conflict('Checks can be recorded only until the candidate joins.');
  if (app.frozen) throw conflict(`This application is frozen: ${app.frozenReason}.`);
  const check = checksView(app).find((c) => c.kind === kind);
  if (result === 'NOT_NEEDED') {
    if (kind === 'PHOTO_ID') throw bad('Every candidate needs this check.', 'result');
    // A title such as "Sales to doctors" looks medical but is not.
    if (check.mustPass && ctx.user.role !== 'SUPER_ADMIN') throw bad('Nurses and doctors need this check. Only a Super Admin can skip it.', 'result');
    how = reference = undefined;
  } else if (!Object.hasOwn(CHECKS[kind].how, how ?? '')) throw bad('Choose how you checked.', 'how');
  if (kind === 'PHOTO_ID' && /(\d[\s-]*){12}/.test(note)) throw bad('Do not write the ID number. Say which ID you saw.', 'note');
  if (kind === 'COUNCIL' && result === 'PASSED' && !reference) throw bad('Enter the registration number shown on the register.', 'reference');
  if (how === 'EMPLOYER') {
    if (!emailKey(reference) && (digits(reference).length < 8 || /[a-z@]/i.test(reference))) throw bad('Enter the phone or email you used to reach the employer.', 'reference');
    if (await fromPartner(tx, app, reference)) throw bad('This contact came from the partner or the candidate. Find the employer yourself and use that contact.', 'reference');
  } else if (kind !== 'COUNCIL') reference = undefined;
  const data = { result, how: how ?? null, reference: reference ?? null, note, checkedById: ctx.user.id, checkedAt: new Date() };
  await tx.candidateCheck.upsert({ where: { applicationId_kind: { applicationId, kind } }, create: { applicationId, kind, ...data }, update: data });
  const word = { PASSED: 'passed', FAILED: 'did not pass', NOT_NEEDED: 'not needed' }[result];
  await audit(tx, ctx, `Check: ${check.label.toLowerCase()} ${word}`, 'Application', app.id, `${app.code}${how ? `, ${CHECKS[kind].how[how].toLowerCase()}` : ''}: ${note}`);
}
