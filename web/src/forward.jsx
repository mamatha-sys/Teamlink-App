// Putting a candidate forward to another client, and second commissions on one position.
import { day, post, rupees, useLoad } from './api.js';
import { percent, Section, Table, Two, useFormDialog } from './ui.jsx';

// Inside the candidate's dialog.
export function Forward({ a, reload }) {
  const load = useLoad(`/staff/applications/${a.id}/forward`);
  const [form, open] = useFormDialog(() => Promise.all([load.reload(), reload()]));
  if (!load.data) return null;
  const { credit, blocked, jobs } = load.data;
  const add = () => open({
    title: `Put ${a.candidate.name} forward`, label: 'Put forward', submit: (v) => post(`/staff/applications/${a.id}/forward`, v), done: 'Saved. Now make the consent link under “Waiting for their yes”.',
    intro: <p>The candidate must say yes to this client too. The system decides by itself whether a recruiter earns on it.</p>,
    fields: [{ name: 'jobId', label: 'Job', type: 'select', options: jobs.map((j) => [j.id, `${j.title}, ${j.client}`]) }, { name: 'note', label: 'Why does this job suit them?', type: 'textarea' }],
  });
  return <>{form}
    {credit && <><h3>Referral commission</h3><p className="under">{credit.decided ? '' : 'If they join today: '}{credit.bp > 0 ? `${percent(credit.bp)} of the fee the client pays, to ${credit.partner?.name} (${credit.partner?.code}).` : `none. ${credit.reason ?? ''}.`}</p></>}
    <h3>Another client</h3>
    {blocked ? <p className="under">{blocked}</p> : jobs.length ? <div className="row"><button className="btn small" onClick={add}>Put forward to another client</button></div> : <p className="under">No open job at another client.</p>}
  </>;
}

// On the Finance page, for the Super Admin. Hidden when nothing waits.
export function PositionReviews({ reload }) {
  const load = useLoad('/staff/position-reviews');
  const [form, open] = useFormDialog(() => Promise.all([load.reload(), reload()]));
  const decide = (r, approve) => open({
    title: approve ? 'Allow this commission' : 'Refuse this commission', label: approve ? 'Allow' : 'Refuse', danger: !approve, submit: (v) => post(`/staff/applications/${r.id}/position-review`, { approve, ...v }),
    intro: <p>{r.candidate}, {r.job}.{!approve && ' All commission on this joining is cancelled.'}</p>, fields: [{ name: 'note', label: 'What did you check?', type: 'textarea' }],
  });
  if (!load.data?.length) return form;
  return <Section title="Second commission on one position">{form}
    <p className="muted">Someone else joined this position in the last 6 months. Nothing is paid until you decide.</p>
    <Table rows={load.data} empty="" columns={[
      ['Joined', (r) => <Two top={r.candidate} under={`${r.code}, ${day(r.joiningDate)}`} />], ['Job', (r) => <Two top={r.job} under={r.client} />],
      ['Before them', (r) => <Two top={r.earlier.candidate} under={`Joined ${day(r.earlier.joiningDate)}${r.earlier.leftOn ? `, left ${day(r.earlier.leftOn)}` : ''}`} />], ['Commission so far', (r) => rupees(r.commission), 'num'],
      ['', (r) => (r.mine ? <span className="under">You recorded this joining, so another Super Admin decides</span> : <div className="row"><button className="btn small primary" onClick={() => decide(r, true)}>Allow</button><button className="btn small" onClick={() => decide(r, false)}>Refuse</button></div>)],
    ]} />
  </Section>;
}
