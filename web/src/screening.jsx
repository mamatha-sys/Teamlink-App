// The recruiter's screening form, and TeamLink's checks and score.
import { day, post, rupees, useLoad, when } from './api.js';
import { t } from './lang/index.jsx';
import { Badge, Loaded, Page, percent, Section, Table, Two, useFormDialog } from './ui.jsx';

const Line = ({ k, v }) => <><dt>{k}</dt><dd>{v}</dd></>;
const TIER = { SOURCING: 'Sourcing', FULL_CYCLE: 'Full cycle' };
const TierBadge = ({ tier }) => <Badge value={tier === 'FULL_CYCLE' ? 'APPROVED' : 'SCREENING'} text={TIER[tier]} />;

// ---- partner ---------------------------------------------------------------------------
const formFields = [
  { name: 'spokeOn', label: 'Day you spoke to them', type: 'date', half: true }, { name: 'noticeDays', label: 'Notice period (days)', type: 'number', half: true },
  { name: 'currentCtc', label: 'Present yearly CTC (₹)', inputMode: 'decimal', half: true, optional: true }, { name: 'expectedCtc', label: 'Expected yearly CTC (₹)', inputMode: 'decimal', half: true },
  { name: 'work', label: 'What past work fits this job?', type: 'textarea' }, { name: 'skills', label: 'Which skills did you check, and how?', type: 'textarea' },
  { name: 'reason', label: 'Why do they want this job?', type: 'textarea' }, { name: 'concerns', label: 'What could stop them from joining?', type: 'textarea' },
];

export function PartnerScreening() {
  const load = useLoad('/partner/screening');
  const [dialog, open] = useFormDialog(load.reload);
  const send = (r) => open({ title: t('Screening form for {name}', { name: r.name }), label: 'Send', fields: formFields, submit: (v) => post(`/partner/screening/${r.id}`, v), done: (x) => x.message,
    intro: <p>{t('Write it in your own words. You can send it once. Answers copied from earlier forms get the sourcing share.')}</p> });
  return (
    <Page title="Full-cycle work">{dialog}
      <Loaded load={load}>{(d) => <>
        <p className="muted">{t('Sourcing pays {sourcing} of our fee, and full cycle pays {full}. For full cycle, send the screening form and score {needs} of {total}. TeamLink scores each part of the work:', { sourcing: percent(d.sourcingBp), full: percent(d.fullCycleBp), needs: d.needs, total: d.parts.length * 2 })}</p>
        <ul className="points">{d.parts.map((p) => <li key={p}>{t(p)}</li>)}</ul>
        <Section title="Your candidates"><Table rows={d.rows} empty="No candidate has agreed yet." columns={[
          ['Candidate', (r) => <Two top={r.name} under={r.job} />], ['Stage', (r) => <Badge value={r.stage} text={r.stage === 'NEW' ? 'Agreed' : undefined} />],
          ['Screening form', (r) => (r.form ? <Two top={t('Sent {date}', { date: day(r.form.sentAt) })} under={r.form.copied && t('{percent}% the same as earlier forms', { percent: r.form.percent })} /> : r.canSend ? <button className="btn small" onClick={() => send(r)}>{t('Fill the form')}</button> : t('Not sent'))],
          ['TeamLink decision', (r) => (r.score ? <><TierBadge tier={r.score.tier} /><div className="under">{t(r.score.result)} {r.score.reason}</div></> : t(r.form?.copied ? 'Sourcing will apply' : 'Not scored yet'))],
        ]} /></Section>
      </>}</Loaded>
    </Page>
  );
}

// ---- staff --------------------------------------------------------------------------------
const RESULT = { PASSED: ['VERIFIED', 'Passed'], FAILED: ['REJECTED', 'Did not pass'], NOT_NEEDED: ['CLOSED', 'Not needed'] };
const REFERENCE = {
  COUNCIL: { label: 'Registration number on the register', when: (v) => v.result === 'PASSED' },
  EXPERIENCE: { label: 'Employer phone or email you used', hint: 'Find it yourself. Never use one from the partner or the candidate.', when: (v) => v.how === 'EMPLOYER' && v.result !== 'NOT_NEEDED' },
};
const HINT = { PHOTO_ID: 'Say which ID you saw. Do not write its number.', COUNCIL: 'Match the name, photo and qualification.', DEGREE: 'A photocopy is not enough.' };

export function Checks({ a, canEdit }) {
  const load = useLoad(`/staff/screening/${a.id}`);
  const [dialog, open] = useFormDialog(load.reload);
  const editable = canEdit && !a.frozen;
  const check = (c) => open({ title: c.label, initial: { result: c.done?.result }, submit: (v) => post(`/staff/screening/${a.id}/checks`, { ...v, kind: c.kind }), fields: [
    { name: 'result', label: 'Result', type: 'select', half: true, options: [['PASSED', 'Passed'], ['FAILED', 'Did not pass'], ...(c.kind === 'PHOTO_ID' ? [] : [['NOT_NEEDED', 'Not needed']])] },
    { name: 'how', label: 'How did you check?', type: 'select', half: true, options: c.how, when: (v) => v.result !== 'NOT_NEEDED' },
    ...(REFERENCE[c.kind] ? [{ name: 'reference', ...REFERENCE[c.kind] }] : []), { name: 'note', label: 'What did you see?', type: 'textarea', hint: HINT[c.kind] }] });
  const score = (w) => open({ title: "Score the recruiter's work", label: 'Save score', initial: w.score ? { ...w.score.scores, reason: w.score.reason } : {}, submit: (v) => post(`/staff/screening/${a.id}/score`, v), done: (r) => `${TIER[r.tier]}. ${r.result}`,
    intro: <p>{w.needs} of {w.parts.length * 2} or more is full cycle.{!w.form ? ' No screening form was sent, so this will be sourcing.' : w.form.copied ? ' The screening form looks copied, so this will be sourcing.' : ''}</p>,
    fields: [...w.parts.map(([name, label]) => ({ name, label, type: 'select', options: [[2, 'Done well'], [1, 'Partly'], [0, 'Not done']] })), { name: 'reason', label: 'Why?', type: 'textarea', hint: 'The partner reads this.' }] });
  return <>{dialog}<Loaded load={load}>{({ checks, work }) => <>
    <div className="checks">{checks.map((c) => <div key={c.kind}><Badge value={c.done ? RESULT[c.done.result][0] : 'PENDING'} text={c.done ? RESULT[c.done.result][1] : 'To check'} /><div>
      <strong>{c.label}</strong> {editable && <button className="link" onClick={() => check(c)}>{c.done ? 'Change' : 'Record'}</button>}
      <p className="under">{c.done ? `${[c.done.how, c.done.reference, c.done.note].filter(Boolean).join('. ')}. ${c.done.by}, ${when(c.done.at)}` : c.before === 'INTERVIEW' ? 'Before the client sees the candidate' : 'Before an offer'}</p></div></div>)}</div>
    {work && <><h3>Recruiter's work</h3>
      {work.form ? <>{work.form.copied && <div className="notice bad">{work.form.percent}% the same as earlier forms. The closest is {work.form.similarTo}. Sourcing applies.</div>}
        <dl>{[['Spoke on', day(work.form.spokeOn)], ['Past work', work.form.work], ['Skills', work.form.skills], ['Why this job', work.form.reason], ['Concerns', work.form.concerns], ['CTC', `${work.form.currentCtc ? `${rupees(work.form.currentCtc)} now, ` : ''}${rupees(work.form.expectedCtc)} expected`], ['Notice', `${work.form.noticeDays} days`]].map(([k, v]) => <Line key={k} k={k} v={v} />)}</dl></>
        : <p className="muted">No screening form was sent.</p>}
      {work.score && <p><TierBadge tier={work.score.tier} /> <span className="under">{work.score.result} {work.score.reason} ({work.score.by}, {when(work.score.at)})</span></p>}
      {editable && a.stage === 'SELECTED' && <div className="row" style={{ margin: '10px 0' }}><button className={`btn small ${work.score ? '' : 'primary'}`} onClick={() => score(work)}>{work.score ? 'Change the score' : 'Score the work'}</button></div>}</>}
  </>}</Loaded></>;
}
