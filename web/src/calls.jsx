import { useOutletContext } from 'react-router-dom';
import { day, post, useLoad, when } from './api.js';
import { Badge, Loaded, Page, Section, Table, Two, useFormDialog } from './ui.jsx';

const RESULTS = [
  ['CONFIRMED', 'Knows the partner', 'Candidate confirmed', (c) => `${c.partner.name} will own this candidate until ${day(c.until)}.`],
  ['UNKNOWN', 'Does not know them', 'Candidate does not know the partner', () => 'The referral is cancelled, the partner gets a warning, and a fraud alert is saved.'],
  ['KNOWN', 'Already ours', 'Already known to TeamLink', () => 'The partner will not be credited for this candidate.'],
];
function CallButtons({ call, open }) {
  const ask = ([result, , title, intro]) => open({
    title, danger: result !== 'CONFIRMED', label: 'Save', intro: <p>{intro(call)}</p>, submit: (v) => post(`/staff/claims/${call.id}/call`, { result, ...v }), fields: [
      { name: 'note', label: 'What did the candidate say? Did anyone ask for money?', type: 'textarea' },
      ...(call.mine ? [] : [{ name: 'reason', label: 'Why are you recording this and not the chosen recruiter?', type: 'textarea' }]),
    ] });
  return <div className="row">{RESULTS.map((r) => <button key={r[0]} className={`btn small ${call.mine && r[0] === 'CONFIRMED' ? 'primary' : ''}`} onClick={() => ask(r)}>{r[1]}</button>)}</div>;
}

// Inside a candidate's details.
export function CallToMake({ claim, phone, partner, open }) {
  const { me } = useOutletContext();
  const by = claim.caller ? `The system chose ${claim.mine ? 'you' : claim.caller} to call, by ${when(claim.callBy)}.` : 'Nobody is chosen yet. Add an active recruiter.';
  if (!claim.mine && me.role !== 'SUPER_ADMIN') return <p className="under">{by}</p>;
  return <><p className="under">{by} Call {phone ?? 'the candidate'}. Ask who contacted them, and whether anyone asked for money.</p><CallButtons call={{ ...claim, partner }} open={open} /></>;
}

const WHY = { LATE: 'was late', INACTIVE: 'left' };
function List({ all }) {
  const load = useLoad('/staff/calls');
  const [form, open] = useFormDialog(load.reload);
  return <>{form}<Loaded load={load}>{(rows) => <Table rows={rows} empty={all ? 'No calls are waiting.' : 'You have no calls to make.'} columns={[
    ['Call', (r) => <Two top={r.candidate.name} under={<a href={`tel:${r.candidate.phone}`}>{r.candidate.phone}</a>} />],
    ['Due', (r) => (r.dueAt ? <><Badge value={r.late ? 'BLOCKED' : 'PENDING'} text={r.late ? 'Late' : 'To call'} /><div className="under">{when(r.dueAt)}</div></> : <Badge value="BLOCKED" text="No recruiter" />)],
    ...(all ? [['Recruiter', (r) => <Two top={r.recruiter ?? 'Nobody'} under={r.before.map((b) => `${b.recruiter} ${WHY[b.why]}`).join(', ')} />]] : []),
    ['Referred by', (r) => <Two top={r.partner.name} under={r.partner.code} />], ['Job', (r) => r.jobs.join(', ')],
    ['What did they say?', (r) => <CallButtons call={r} open={open} />],
  ]} />}</Loaded></>;
}
const HOW = 'Ask who contacted them, and whether anyone asked for money. The system chooses who calls, at random.';

export const MyCalls = () => <Section title="My calls"><List /></Section>;
export function Calls() {
  const all = useOutletContext().me.role === 'SUPER_ADMIN';
  return <Page title={all ? 'Calls' : 'My calls'}><p className="muted">{HOW}</p><List all={all} /></Page>;
}
