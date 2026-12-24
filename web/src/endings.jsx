// The end of a partner's agreement, and the nominee (R-13).
import { day, post, put, useLoad } from './api.js';
import { t } from './lang/index.jsx';
import { Loaded, ROLE, Section, Table, Two, useFormDialog } from './ui.jsx';

const KIND = { NO_CAUSE: 'TeamLink ends it, no cause', CAUSE: 'TeamLink ends it for a cause', PARTNER_LEFT: 'The partner is leaving', DEATH: 'The partner died' };
const nomineeText = (n) => (n ? `${n.name} (${n.relation}), ${n.phone}` : 'Not recorded');

// ---- the partner's own profile
export function NomineeCard() {
  const load = useLoad('/partner/nominee');
  const [form, open] = useFormDialog(load.reload);
  const edit = (n) => open({
    title: 'Your nominee', intro: <p>{t('The person who receives your commission if you die. Tell them that you gave TeamLink their name and number.')}</p>, initial: n ? { name: n.name, relation: n.relation, phone: n.phone } : {}, submit: (v) => put('/partner/nominee', v), done: 'Nominee saved.',
    fields: [{ name: 'name', label: 'Full name', hint: 'The same as on their bank account.' }, { name: 'relation', label: 'How are they related to you?', half: true }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true }, { name: 'password', label: 'Your portal password', type: 'password', autoComplete: 'current-password' }],
  });
  return (
    <div className="card">{form}<h2>{t('Nominee')}</h2>
      <Loaded load={load}>{({ nominee: n }) => <>
        {n ? <dl><dt>{t('Name')}</dt><dd>{n.name}</dd><dt>{t('Relation')}</dt><dd>{n.relation}</dd><dt>{t('Phone')}</dt><dd>{n.phone}</dd></dl> : <p className="muted">{t('Not added. Choose who receives your commission if you die.')}</p>}
        <button className="btn small" onClick={() => edit(n)}>{t(n ? 'Change' : 'Add nominee')}</button>
      </>}</Loaded>
    </div>
  );
}

// ---- staff: requests that need the second Super Admin
export function EndingsWaiting({ reload }) {
  const load = useLoad('/staff/endings');
  const [form, open] = useFormDialog(() => Promise.all([load.reload(), reload()]));
  const decide = (e, approve) => open({
    title: approve ? `End the agreement of ${e.partner.name}` : 'Refuse this request', danger: approve, label: approve ? 'Approve' : 'Refuse', submit: (v) => post(`/staff/endings/${e.id}/decide`, { approve, ...v }), done: approve ? 'The agreement has ended.' : 'Refused. Nothing changed.',
    intro: approve && <p>This cannot be undone.{e.kind === 'DEATH' && ` Their login is switched off. Nominee: ${nomineeText(e.nominee)}.`}</p>, fields: [{ name: 'note', label: approve ? 'What did you check?' : 'Why?', type: 'textarea' }],
  });
  if (!load.data?.length) return null;
  return (
    <Section title="Agreements to end">{form}
      <Table rows={load.data} empty="" columns={[
        ['Partner', (e) => <Two top={e.partner.name} under={`${e.partner.code}, ${ROLE[e.partner.role].toLowerCase()}`} />], ['Why', (e) => <Two top={`${KIND[e.kind]}${e.endedOn ? ` on ${day(e.endedOn)}` : ''}`} under={e.reason} />],
        ['', (e) => (e.mine ? <span className="under">Another Super Admin must approve</span> : <div className="row"><button className="btn small primary" onClick={() => decide(e, true)}>Approve</button><button className="btn small" onClick={() => decide(e, false)}>Refuse</button></div>)],
      ]} />
    </Section>
  );
}

// ---- staff: inside the partner's window
export function EndingPanel({ p, money, founder, reload }) {
  const load = useLoad(`/staff/partners/${p.id}/ending`);
  const [form, open] = useFormDialog(() => Promise.all([load.reload(), reload()]));
  const kinds = Object.entries(KIND).filter(([k]) => p.role === 'CAP' || k === 'DEATH');
  const end = () => open({
    title: `End the agreement of ${p.name}`, danger: true, label: 'Ask for approval', submit: (v) => post(`/staff/partners/${p.id}/ending`, v), done: 'Saved. Another Super Admin must approve it.',
    intro: <p>Commission already earned is still paid after the usual checks. {p.role === 'CAP' && 'Only an ending without cause continues: level 1 for up to 12 months. '}After a death, the nominee is paid{p.role === 'CAP' && ', with 6 more months at level 1'}.</p>,
    fields: [{ name: 'kind', label: 'Why does it end?', type: 'select', options: kinds }, { name: 'diedOn', label: 'Date of death', type: 'date', when: (v) => v.kind === 'DEATH' }, { name: 'reason', label: 'What happened?', type: 'textarea', hint: 'A cause is no activity, false claims, or breaking the agreement. Name the letter or certificate you saw.' }],
  });
  const bank = (n) => open({
    title: "Nominee's bank account", intro: <p>{nomineeText(n)}. The name at the bank must be the same.</p>, submit: (v) => post(`/staff/partners/${p.id}/nominee-bank`, v), done: 'Saved. Check the name at the bank next. A Super Admin who did not enter it must approve it.',
    fields: [{ name: 'holder', label: 'Account holder name' }, { name: 'account', label: 'Account number', inputMode: 'numeric', half: true }, { name: 'accountAgain', label: 'Account number again', inputMode: 'numeric', half: true }, { name: 'ifsc', label: 'IFSC' }],
  });
  return <>{form}
    <h3>Nominee and end of agreement</h3>
    <Loaded load={load}>{({ nominee: n, ending: e, continues }) => <>
      <dl><dt>Nominee</dt><dd>{nomineeText(n)}{n && `, saved ${day(n.savedOn)}`}</dd>
        {e && <><dt>{e.status === 'DRAFT' ? 'Waiting for approval' : 'Ended'}</dt><dd>{KIND[e.kind]}{e.endedOn && ` on ${day(e.endedOn)}`}. {e.reason}</dd></>}
        {continues.map((c) => <div key={c.client} style={{ display: 'contents' }}><dt>{c.client}</dt><dd>Level 1 on people who join until {day(c.until)}</dd></div>)}</dl>
      <div className="row">
        {founder && !e && p.status === 'ACTIVE' && <button className="btn small" onClick={end}>End agreement</button>}
        {money && n && e?.kind === 'DEATH' && e.status === 'APPROVED' && <button className="btn small" onClick={() => bank(n)}>Enter nominee's bank account</button>}
      </div>
    </>}</Loaded>
  </>;
}
