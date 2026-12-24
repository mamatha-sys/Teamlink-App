import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { api, day, post, postForm, put, rupees, todayInput, useLoad, when } from './api.js';
import { Act, Badge, Copy, Dialog, Loaded, Page, ROLE, Section, Stat, Table, Tabs, Two, useFormDialog } from './ui.jsx';

const HIRING = ['SUPER_ADMIN', 'RECRUITER'];
const MONEY = ['SUPER_ADMIN', 'FINANCE'];
const FRAUD = ['SUPER_ADMIN', 'FRAUD_REVIEWER'];
export const staffMenu = [
  { to: '/staff', label: 'Dashboard', end: true }, { to: '/staff/applications', label: 'Candidates' }, { to: '/staff/jobs', label: 'Jobs' }, { to: '/staff/clients', label: 'Clients', roles: HIRING },
  { to: '/staff/partners', label: 'Partners' }, { to: '/staff/finance', label: 'Finance', roles: MONEY }, { to: '/staff/rules', label: 'Commission rules', roles: MONEY },
  { to: '/staff/disputes', label: 'Disputes' }, { to: '/staff/fraud', label: 'Fraud', roles: FRAUD }, { to: '/staff/reports', label: 'Reports', roles: MONEY },
  { to: '/staff/audit', label: 'Audit log', roles: FRAUD }, { to: '/staff/users', label: 'Staff', roles: ['SUPER_ADMIN'] }, { to: '/staff/account', label: 'My account' },
];
const useRole = () => { const { me } = useOutletContext(); return (list) => list.includes(me.role); };
const Who = ({ p }) => <Two top={p.name} under={`${p.code}, ${ROLE[p.role].toLowerCase()}`} />;
const FileLink = ({ id, children }) => <a href={`/api/staff/files/${id}`} download>{children}</a>;
const note = (label, hint) => ({ name: 'note', label, type: 'textarea', hint });

// ---- dashboard ----------------------------------------------------------------------
const STAGES = [['NEW', 'Received'], ['SCREENING', 'Screening'], ['INTERVIEW', 'Interview'], ['SELECTED', 'Selected'], ['JOINED', 'Joined'], ['LEFT', 'Left'], ['REJECTED', 'Rejected']];

function Pipeline({ stages }) {
  const max = Math.max(1, ...Object.values(stages));
  return (
    <div className="bars">{STAGES.map(([key, label]) => {
      const n = stages[key] ?? 0;
      return <div className="bar-row" key={key} title={`${label}: ${n}`}><span>{label}</span><div>{n > 0 && <i style={{ width: `${(n / max) * 100}%` }} />}<b>{n}</b></div></div>;
    })}</div>
  );
}

export function Dashboard() {
  const load = useLoad('/staff/dashboard');
  const can = useRole();
  return (
    <Page title="Dashboard">
      <Loaded load={load}>{(d) => {
        const q = d.queues;
        const todo = [
          [q.partners, 'partner to verify', 'partners to verify', '/staff/partners', MONEY], [q.banks, 'bank account to verify', 'bank accounts to verify', '/staff/partners', MONEY], [q.claims, 'candidate to check in TeamLink', 'candidates to check in TeamLink', '/staff/applications', HIRING],
          [q.leads, 'client lead to review', 'client leads to review', '/staff/clients', HIRING], [q.toApprove, 'payout to approve', 'payouts to approve', '/staff/finance', MONEY], [q.toPay, 'payout to pay', 'payouts to pay', '/staff/finance', MONEY], [q.disputes, 'open dispute', 'open disputes', '/staff/disputes', FRAUD], [q.cases, 'open fraud case', 'open fraud cases', '/staff/fraud', FRAUD],
        ].filter(([n, , , , roles]) => n > 0 && can(roles));
        const active = Object.keys({ CAP: 1, FR: 1, CR: 1 }).map((r) => [r, d.partners.find((p) => p.role === r && p.status === 'ACTIVE')?.count ?? 0]);
        return <>
          {d.money && <div className="stats">
            <Stat tone="lead" label="Clients owe TeamLink" value={rupees(d.money.clientDue)} note="Referral invoices, with GST" />
            <Stat label="Commission waiting" value={rupees(d.money.waiting)} note="Client payment or guarantee pending" />
            <Stat label="Ready to pay partners" value={rupees(d.money.ready)} note={d.money.toRecover > 0 ? `${rupees(d.money.toRecover)} to take back` : null} />
            <Stat label="Paid this month" value={rupees(d.money.paidThisMonth)} note="Before GST and TDS" />
          </div>}
          <div className="split">
            <Section title="Needs attention">{todo.length ? <ul className="todo">{todo.map(([n, one, text, to]) => <li key={text}><Link to={to}><strong>{n}</strong><span>{n === 1 ? one : text}</span></Link></li>)}</ul> : <div className="empty">Nothing is waiting for you.</div>}</Section>
            <Section title="Candidates by stage"><Pipeline stages={d.stages} /></Section>
          </div>
          <div className="split">
            <Section title="Latest fraud signals">{d.signals.length ? <ul className="signals">{d.signals.map((s) => <li key={s.id}><Badge value={s.severity} /><div><strong>{s.title}</strong><span className="under">{s.partner.name}. {s.evidence}</span></div></li>)}</ul> : <div className="empty">No signals.</div>}</Section>
            <Section title="Partners and joinings"><dl className="wide-dl"><dt>Joinings this month</dt><dd>{d.joiningsThisMonth}</dd>{active.map(([r, n]) => <FragmentRow key={r} k={`Active ${ROLE[r].toLowerCase()}s`} v={n} />)}</dl></Section>
          </div>
        </>;
      }}</Loaded>
    </Page>
  );
}
const FragmentRow = ({ k, v }) => <><dt>{k}</dt><dd>{v}</dd></>;

// ---- candidates ----------------------------------------------------------------------------
const WORD = { SCREENING: 'Screening', INTERVIEW: 'Interview', SELECTED: 'Selected' };

export function Applications() {
  const load = useLoad('/staff/applications');
  const [tab, setTab] = useState('active');
  const [openId, setOpen] = useState(null);
  const groups = { active: ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'], joined: ['JOINED', 'LEFT'], rejected: ['REJECTED'] };
  return (
    <Page title="Candidates">
      <Loaded load={load}>{(rows) => <>
        <Tabs value={tab} onChange={setTab} items={Object.entries({ active: 'In progress', joined: 'Joined', rejected: 'Rejected' }).map(([k, l]) => [k, l, rows.filter((r) => groups[k].includes(r.stage)).length])} />
        <Table rows={rows.filter((r) => groups[tab].includes(r.stage))} empty="No candidates here." columns={[
          ['Candidate', (r) => <><button className="link strong" onClick={() => setOpen(r.id)}>{r.candidate.name}</button><div className="under">{r.code}</div></>],
          ['Job', (r) => <Two top={r.job.title} under={r.job.client} />], ['Referred by', (r) => <Who p={r.partner} />],
          ['Consent', (r) => <Badge value={r.consent} />], ['Ownership', (r) => (r.claim ? <Badge value={r.claim.status} text={r.claim.status === 'PENDING' ? 'Check TeamLink' : 'Confirmed'} /> : '–')],
          ['Stage', (r) => (r.frozen ? <Badge value="DENIED" text="Frozen" /> : <Badge value={r.stage} />)],
        ]} />
        {openId && <Application key={openId} a={rows.find((r) => r.id === openId)} reload={load.reload} onClose={() => setOpen(null)} />}
      </>}</Loaded>
    </Page>
  );
}

function Application({ a, reload: reloadList, onClose }) {
  const can = useRole();
  const history = useLoad(`/staff/applications/${a.id}/history`);
  const reload = () => Promise.all([reloadList(), history.reload()]);
  const [form, open] = useFormDialog(reload);
  const [link, setLink] = useState(null);
  const live = ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'].includes(a.stage);
  const hiring = can(HIRING);
  const move = (to, body) => post(`/staff/applications/${a.id}/stage`, { to, ...body });
  return (
    <Dialog title={a.candidate.name} onClose={onClose} wide>{form}
      <p className="muted">{a.job.title}, {a.job.client}. Referred by {a.partner.name} ({a.partner.code}).</p>
      {a.frozen && <div className="notice bad">Frozen: {a.frozen}.</div>}
      <dl><dt>Phone</dt><dd>{a.candidate.phone}</dd><dt>Email</dt><dd>{a.candidate.email}</dd>{a.candidate.city && <><dt>City</dt><dd>{a.candidate.city}</dd></>}{a.candidate.experience && <><dt>Experience</dt><dd>{a.candidate.experience}</dd></>}
        {a.joiningDate && <><dt>Joined</dt><dd>{day(a.joiningDate)}</dd></>}{a.leftOn && <><dt>Left</dt><dd>{day(a.leftOn)}</dd></>}
        <dt>Files</dt><dd>{a.resumeId ? <FileLink id={a.resumeId}>Resume</FileLink> : 'No resume'}{a.joiningProofId && <>, <FileLink id={a.joiningProofId}>joining proof</FileLink></>}</dd></dl>
      {hiring && live && !a.frozen && <div className="checks">
        <div><Badge value={a.consent} /><div><strong>Candidate's consent</strong><p className="under">Send the link yourself, not through the partner.</p>
          {link && <div className="linkbox"><code>{link.url}</code><Copy text={link.url} /><a className="btn small" href={link.whatsapp} target="_blank" rel="noopener noreferrer">Open WhatsApp</a></div>}
          {a.consent !== 'GIVEN' && !link && <Act run={async () => setLink(await post(`/staff/applications/${a.id}/consent-link`))} reload={reload}>{a.consent === 'SENT' ? 'Make a new link' : 'Make consent link'}</Act>}</div></div>
        {a.claim && <div><Badge value={a.claim.status} text={a.claim.status === 'PENDING' ? 'To check' : 'Confirmed'} /><div><strong>Ownership</strong>{a.claim.status === 'PENDING' ? <><p className="under">Look up {a.candidate.phone} and the email in TeamLink. Is this person new?</p><div className="row">
          <Act run={() => post(`/staff/claims/${a.claim.id}/decide`, { isNew: true })} done="Ownership confirmed." reload={reload}>New to TeamLink</Act>
          <button className="btn small" onClick={() => open({ title: 'Already known to TeamLink', intro: <p>The partner will not be credited for this candidate.</p>, fields: [note('What did you find?')], label: 'Confirm', danger: true, submit: (v) => post(`/staff/claims/${a.claim.id}/decide`, { isNew: false, ...v }) })}>Already known</button></div></> : <p className="under">Belongs to {a.partner.name} until {day(a.claim.until)}.</p>}</div></div>}
      </div>}
      {hiring && live && <div className="row">
        {!a.frozen && a.next.filter((s) => s !== 'REJECTED').map((s) => <Act key={s} className={`btn small ${a.stage === 'INTERVIEW' && s === 'SCREENING' ? '' : 'primary'}`} run={() => move(s)} done={`Moved to ${WORD[s].toLowerCase()}.`} reload={reload}>{a.stage === 'INTERVIEW' && s === 'SCREENING' ? 'Back to screening' : `Move to ${WORD[s].toLowerCase()}`}</Act>)}
        {!a.frozen && a.stage === 'SELECTED' && <button className="btn small primary" onClick={() => open({ title: 'Record joining', submit: (v) => postForm(`/staff/applications/${a.id}/join`, v), done: 'Joining recorded. Finance can now invoice the client.', fields: [{ name: 'joiningDate', label: 'Joining date', type: 'date', half: true }, { name: 'offeredCtc', label: 'Yearly CTC (₹)', inputMode: 'decimal', half: true }, { name: 'file', label: 'Proof from the client (PDF or photo)', type: 'file', accept: '.pdf,.jpg,.jpeg,.png' }] })}>Record joining</button>}
        <button className="btn small" onClick={() => open({ title: 'Reject candidate', fields: [note('Why?')], label: 'Reject', danger: true, submit: (v) => move('REJECTED', v) })}>Reject</button>
      </div>}
      {hiring && a.stage === 'JOINED' && <button className="btn small" onClick={() => open({ title: 'Record leaving', intro: <p>If they left inside the guarantee, the commission is taken back automatically.</p>, submit: (v) => post(`/staff/applications/${a.id}/leave`, v), label: 'Record', danger: true, fields: [{ name: 'leftOn', label: 'Last working day', type: 'date' }, note('Why did they leave?')] })}>Record leaving</button>}
      <h3>History</h3>
      <Loaded load={history}>{(rows) => <ol className="history">{rows.map((h) => <li key={h.at + h.to}><Badge value={h.to} /> <span>{h.note}</span><span className="under">{h.by}, {when(h.at)}</span></li>)}</ol>}</Loaded>
    </Dialog>
  );
}

// ---- jobs ------------------------------------------------------------------------------------------
export function Jobs() {
  const load = useLoad('/staff/jobs');
  const can = useRole();
  const [form, open] = useFormDialog(load.reload);
  const [sharing, setSharing] = useState(null);
  const add = async () => {
    const clients = await api('/staff/clients');
    open({ title: 'Add job', submit: (v) => post('/staff/jobs', v), done: (r) => `Job ${r.code} added. Share it with partners next.`, initial: { openings: 1 }, fields: [
      { name: 'clientId', label: 'Client', type: 'select', options: clients.map((c) => [c.id, c.name]) }, { name: 'title', label: 'Job title' }, { name: 'location', label: 'Location', half: true, optional: true }, { name: 'openings', label: 'Openings', type: 'number', half: true },
      { name: 'experience', label: 'Experience', half: true, optional: true }, { name: 'salaryText', label: 'Salary shown to partners', half: true, optional: true }, { name: 'description', label: 'Description', type: 'textarea', optional: true, hint: 'Partners see this. Leave out the client name.' }] });
  };
  return (
    <Page title="Jobs" action={can(HIRING) && <button className="btn primary" onClick={add}>Add job</button>}>{form}
      {sharing && <Sharing job={sharing} onClose={() => setSharing(null)} reload={load.reload} />}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="No jobs yet." columns={[
        ['Job', (j) => <Two top={j.title} under={j.code} />], ['Client', (j) => j.client.name], ['Shared with', (j) => [j.openToAll && 'All referrers', ...j.sharedWith.map((p) => p.name)].filter(Boolean).join(', ') || 'Nobody yet'],
        ['Candidates', (j) => j.applications, 'num'], ['Status', (j) => <Badge value={j.status === 'OPEN' ? 'ACTIVE' : 'CLOSED'} text={j.status === 'OPEN' ? 'Open' : 'Closed'} />], ['', (j) => can(HIRING) && <button className="btn small" onClick={() => setSharing(j)}>Share</button>],
      ]} />}</Loaded>
    </Page>
  );
}
function Sharing({ job, onClose, reload }) {
  const load = useLoad('/staff/partners');
  const [v, set] = useState({ partnerIds: job.sharedWith.map((p) => p.id), openToAll: job.openToAll, showClientName: job.showClientName, status: job.status });
  const toggle = (id) => set({ ...v, partnerIds: v.partnerIds.includes(id) ? v.partnerIds.filter((x) => x !== id) : [...v.partnerIds, id] });
  const Check = ({ name, children, on, change }) => <label className="check-row" key={name}><input type="checkbox" checked={on} onChange={change} />{children}</label>;
  return (
    <Dialog title={`Share ${job.title}`} onClose={onClose}>
      <Loaded load={load}>{(partners) => <>
        <h3>Partners who see this job</h3>
        {partners.filter((p) => p.status === 'ACTIVE' && p.role !== 'CAP').map((p) => Check({ name: p.id, on: v.partnerIds.includes(p.id), change: () => toggle(p.id), children: `${p.name} (${ROLE[p.role].toLowerCase()})` }))}
        <h3>Options</h3>
        {Check({ name: 'all', on: v.openToAll, change: () => set({ ...v, openToAll: !v.openToAll }), children: 'All candidate referrers, and their referral pages' })}
        {Check({ name: 'client', on: v.showClientName, change: () => set({ ...v, showClientName: !v.showClientName }), children: 'Show the client name to partners' })}
        {Check({ name: 'open', on: v.status === 'OPEN', change: () => set({ ...v, status: v.status === 'OPEN' ? 'CLOSED' : 'OPEN' }), children: 'Accepting candidates' })}
        <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><Act className="btn primary" run={async () => { await put(`/staff/jobs/${job.id}/sharing`, v); onClose(); }} done="Sharing saved." reload={reload}>Save</Act></div>
      </>}</Loaded>
    </Dialog>
  );
}

// ---- clients ----------------------------------------------------------------------------------------
export function Clients() {
  const load = useLoad('/staff/clients');
  const leads = useLoad('/staff/leads');
  const [tab, setTab] = useState('leads');
  const [form, open] = useFormDialog(() => Promise.all([load.reload(), leads.reload()]));
  const add = () => open({ title: 'Add client', submit: (v) => post('/staff/clients', v), done: (r) => `Client ${r.code} added.`, fields: [
    { name: 'name', label: 'Company name' }, { name: 'gstin', label: 'GSTIN', half: true, optional: true }, { name: 'domain', label: 'Website', half: true, optional: true }, { name: 'contactName', label: 'Contact person', half: true, optional: true }, { name: 'phone', label: 'Phone', half: true, optional: true },
    { name: 'city', label: 'City', half: true, optional: true }, { name: 'teamlinkRef', label: 'Client number in TeamLink', half: true, optional: true }, { name: 'confirmNew', type: 'checkbox', label: 'I checked: this is a different company from any similar name' }] });
  const accept = (l) => open({
    title: `Accept ${l.companyName}`, label: 'Accept', submit: (v) => post(`/staff/leads/${l.id}/accept`, { ...v, clientId: v.clientId === 'new' ? undefined : v.clientId }), done: (r) => `Accepted as ${r.client}.`, initial: { clientId: l.matches[0]?.id ?? 'new' },
    intro: <p>{l.partner.name} will own this client for 12 months and earn on its joinings.</p>,
    fields: [...(l.matches.length ? [{ name: 'clientId', label: 'Save as', type: 'select', options: [...l.matches.map((m) => [m.id, `Existing: ${m.name} (${m.code})`]), ['new', 'A new client']] }] : []), note('What did you check in TeamLink?')],
  });
  const reject = (l) => open({ title: `Reject ${l.companyName}`, label: 'Reject', danger: true, submit: (v) => post(`/staff/leads/${l.id}/reject`, { ...v, clientId: l.matches[0]?.id }), fields: [note('Why?', 'The partner sees only that it was not credited.')] });
  return (
    <Page title="Clients" action={<button className="btn primary" onClick={add}>Add client</button>}>{form}
      <Tabs value={tab} onChange={setTab} items={[['leads', 'Introduced by partners', leads.data?.filter((l) => l.status === 'SUBMITTED').length], ['clients', 'All clients']]} />
      {tab === 'leads' ? <Loaded load={leads}>{(rows) => <Table rows={rows} empty="No partner has introduced a company yet." columns={[
        ['Company', (l) => <Two top={l.companyName} under={[l.code, l.city].filter(Boolean).join(', ')} />], ['Contact', (l) => <Two top={l.contactName} under={l.phone} />], ['Partner', (l) => <Who p={l.partner} />],
        ['Looks like', (l) => (l.status === 'SUBMITTED' ? l.matches.map((m) => m.name).join(', ') || 'Nothing similar' : l.reviewNote)], ['Status', (l) => <Badge value={l.status} />],
        ['', (l) => l.status === 'SUBMITTED' && <div className="row"><button className="btn small primary" onClick={() => accept(l)}>Accept</button><button className="btn small" onClick={() => reject(l)}>Reject</button></div>],
      ]} />}</Loaded> : <Loaded load={load}>{(rows) => <Table rows={rows} empty="No clients yet." columns={[
        ['Client', (c) => <Two top={c.name} under={c.code} />], ['Contact', (c) => <Two top={c.contactName} under={c.phone} />], ['City', (c) => c.city], ['Jobs', (c) => c.jobs, 'num'], ['Introduced by', (c) => (c.owner ? <Two top={c.owner.name} under={`Until ${day(c.owner.until)}`} /> : 'TeamLink')],
      ]} />}</Loaded>}
    </Page>
  );
}

// ---- partners -------------------------------------------------------------------------------------------
export function Partners() {
  const load = useLoad('/staff/partners');
  const can = useRole();
  const [id, setId] = useState(null);
  return (
    <Page title="Partners">
      <Loaded load={load}>{(rows) => <>
        <Table rows={rows} empty="No partners have registered yet." columns={[
          ['Partner', (p) => <><button className="link strong" onClick={() => setId(p.id)}>{p.name}</button><div className="under">{p.code}</div></>], ['Type', (p) => ROLE[p.role]], ['City', (p) => p.city],
          ['Referrals', (p) => p.referrals + p.leads, 'num'], ['Bank', (p) => (p.bank.some((b) => b.status === 'PENDING') ? <Badge value="PENDING" text="To verify" /> : p.bank.length ? <Badge value="VERIFIED" /> : 'None')],
          ['Status', (p) => <div className="row"><Badge value={p.status} />{p.openCase && <Badge value="HIGH" text={`Case ${p.openCase}`} />}</div>],
        ]} />
        {id && <Partner p={rows.find((r) => r.id === id)} money={can(MONEY)} founder={can(['SUPER_ADMIN'])} reload={load.reload} onClose={() => setId(null)} />}
      </>}</Loaded>
    </Page>
  );
}
function Partner({ p, money, founder, reload, onClose }) {
  const [form, open] = useFormDialog(reload);
  const [seen, setSeen] = useState({});
  const show = (key, path) => async () => { const r = await post(path); setSeen((s) => ({ ...s, [key]: r.pan ?? `${r.account} (${r.ifsc})` })); };
  const status = (to, title, danger) => open({ title, danger, label: title, fields: [note(danger ? 'Why?' : 'Note')], submit: (v) => post(`/staff/partners/${p.id}/status`, { status: to, ...v }) });
  return (
    <Dialog title={p.name} onClose={onClose} wide>{form}
      <dl><dt>Code</dt><dd>{p.code}, {ROLE[p.role].toLowerCase()}</dd><dt>Phone</dt><dd>{p.phone}</dd><dt>Email</dt><dd>{p.email}</dd><dt>Status</dt><dd><Badge value={p.status} /> {p.statusNote}</dd>
        <dt>PAN</dt><dd>{seen.pan ?? (p.panLast4 ? `Ending ${p.panLast4}` : 'Not added')} {money && p.panLast4 && !seen.pan && <Act className="link" run={show('pan', `/staff/partners/${p.id}/pan`)}>Show</Act>}</dd><dt>GSTIN</dt><dd>{p.gstin ?? 'Not registered'}</dd><dt>TDS</dt><dd>{p.tdsBp / 100}% {founder && <button className="link" onClick={() => open({ title: 'TDS rate', initial: { percent: p.tdsBp / 100 }, fields: [{ name: 'percent', label: 'TDS percent', inputMode: 'decimal', hint: 'Confirm the rate with your accountant.' }], submit: (v) => post(`/staff/partners/${p.id}/tds`, v) })}>Change</button>}</dd></dl>
      <h3>Bank accounts</h3>
      {p.bank.length ? p.bank.map((b) => <div className="bank" key={b.id}><div><strong>{b.holder}</strong><div className="under">{seen[b.id] ?? `Ending ${b.last4}, ${b.ifsc}`}</div></div><Badge value={b.status} text={b.status === 'PENDING' ? 'To verify' : 'Verified'} />
        {money && !seen[b.id] && <Act className="btn small" run={show(b.id, `/staff/bank-accounts/${b.id}/account`)}>Show number</Act>}
        {money && b.status === 'PENDING' && <><Act className="btn small primary" run={() => post(`/staff/bank-accounts/${b.id}/decide`, { verified: true })} done="Bank account verified." reload={reload}>Verified</Act><button className="btn small" onClick={() => open({ title: 'Refuse bank account', danger: true, label: 'Refuse', fields: [note('Why?')], submit: (v) => post(`/staff/bank-accounts/${b.id}/decide`, { verified: false, ...v }) })}>Refuse</button></>}</div>) : <p className="muted">None added.</p>}
      {money && <p className="hint">Opening a PAN or account number is written to the audit log.</p>}
      {money && <div className="actions">
        {p.status === 'PENDING' && <><button className="btn" onClick={() => status('REJECTED', 'Reject partner', true)}>Reject</button><Act className="btn primary" run={() => post(`/staff/partners/${p.id}/status`, { status: 'ACTIVE' })} done="Partner is active." reload={reload}>Approve partner</Act></>}
        {p.status === 'ACTIVE' && <button className="btn" onClick={() => status('SUSPENDED', 'Suspend partner', true)}>Suspend</button>}
        {p.status === 'SUSPENDED' && <button className="btn" onClick={() => status('ACTIVE', 'Make active again')}>Make active again</button>}
      </div>}
    </Dialog>
  );
}

// ---- finance ------------------------------------------------------------------------------------------------
const REASON = { CLIENT_NOT_PAID: () => 'client has not paid', GUARANTEE: (e) => `guarantee until ${day(e.holdUntil)}`, FROZEN: () => 'application frozen', DISPUTE: () => 'dispute open' };
const paidFields = [{ name: 'paidOn', label: 'Payment date', type: 'date', half: true }, { name: 'reference', label: 'Bank reference (UTR)', half: true }];

export function Finance() {
  const load = useLoad('/staff/finance');
  const [tab, setTab] = useState('payouts');
  const [form, open] = useFormDialog(load.reload);
  const invoice = (a) => open({ title: `Invoice for ${a.candidate}`, label: 'Record invoice', initial: { invoiceDate: todayInput() }, submit: (v) => post(`/staff/applications/${a.id}/invoice`, v), done: (r) => `${r.number} recorded, and commission added.`,
    intro: <p>{a.client}. Joined {day(a.joiningDate)}, yearly CTC {rupees(a.offeredCtc)}. <FileLink id={a.joiningProofId}>Joining proof</FileLink></p>, fields: [{ name: 'fee', label: "TeamLink's fee before GST (₹)", inputMode: 'decimal', half: true }, { name: 'invoiceDate', label: 'Invoice date', type: 'date', half: true }] });
  return (
    <Page title="Finance">{form}
      <Loaded load={load}>{(d) => <>
        <Tabs value={tab} onChange={setTab} items={[['payouts', 'Payouts', d.payouts.filter((p) => ['PREPARED', 'APPROVED'].includes(p.status)).length], ['invoices', 'Client invoices', d.toInvoice.length], ['commission', 'Commission']]} />
        {tab === 'payouts' && <>
          <Section title="Partner balances"><Table rows={d.balances} rowKey={(b) => b.partner.id} empty="No commission yet." columns={[
            ['Partner', (b) => <Who p={b.partner} />], ['Waiting', (b) => rupees(b.waiting), 'num'], ['Ready', (b) => <strong>{rupees(b.ready)}</strong>, 'num'], ['Paid', (b) => rupees(b.paid), 'num'],
            ['', (b) => (b.blocks.length ? <span className="blocked">{b.blocks.join('. ')}</span> : b.ready > 0 && <Act className="btn small primary" run={() => post(`/staff/partners/${b.partner.id}/payouts`)} done="Payout prepared. Another person must approve it." reload={load.reload}>Prepare payout</Act>)],
          ]} /></Section>
          <Section title="Payouts"><Table rows={d.payouts} empty="No payouts yet." columns={[
            ['Payout', (p) => <Two top={<span className="nowrap">{p.number}</span>} under={p.lines.map((l) => l.candidate).join(', ')} />], ['Partner', (p) => <Two top={p.partner.name} under={`Account ending ${p.bank.last4}`} />], ['Commission', (p) => rupees(p.gross), 'num'], ['GST', (p) => rupees(p.gst), 'num'], ['TDS', (p) => rupees(-p.tds), 'num'], ['To pay', (p) => <strong>{rupees(p.net)}</strong>, 'num'],
            ['Status', (p) => <><Badge value={p.status} text={p.status === 'APPROVED' ? 'To pay' : undefined} /><div className="under">{[p.preparedBy && `Prepared by ${p.preparedBy}`, p.approvedBy && `approved by ${p.approvedBy}`, p.paidBy && `paid by ${p.paidBy}`].filter(Boolean).join(', ')}{p.cancelReason && `. ${p.cancelReason}`}</div></>],
            ['', (p) => <div className="row">
              {p.status === 'PREPARED' && (p.iPrepared ? <span className="under">Another person must approve</span> : <Act className="btn small primary" run={() => post(`/staff/payouts/${p.id}/approve`)} done="Approved. A third person must pay it." reload={load.reload}>Approve</Act>)}
              {p.status === 'APPROVED' && (p.iPrepared || p.iApproved ? <span className="under">A third person must pay</span> : <button className="btn small primary" onClick={() => open({ title: `Pay ${p.number}`, intro: <p>Transfer {rupees(p.net)} to {p.partner.name} from your bank, then enter the reference here. The portal does not move money.</p>, label: 'Mark as paid', initial: { paidOn: todayInput() }, fields: paidFields, submit: (v) => post(`/staff/payouts/${p.id}/pay`, v) })}>Mark as paid</button>)}
              {['PREPARED', 'APPROVED'].includes(p.status) && <button className="btn small" onClick={() => open({ title: `Cancel ${p.number}`, danger: true, label: 'Cancel payout', fields: [{ name: 'reason', label: 'Why?', type: 'textarea' }], submit: (v) => post(`/staff/payouts/${p.id}/cancel`, v) })}>Cancel</button>}
            </div>],
          ]} /></Section></>}
        {tab === 'invoices' && <>
          <Section title="Joined, not invoiced yet"><Table rows={d.toInvoice} empty="Every joining is invoiced." columns={[['Candidate', (a) => <Two top={a.candidate} under={a.job} />], ['Client', (a) => a.client], ['Joined', (a) => day(a.joiningDate)], ['Yearly CTC', (a) => rupees(a.offeredCtc), 'num'], ['', (a) => <button className="btn small primary" onClick={() => invoice(a)}>Record invoice</button>]]} /></Section>
          <Section title="Invoices"><Table rows={d.invoices} empty="No invoices yet." columns={[
            ['Invoice', (i) => <Two top={i.number} under={day(i.invoiceDate)} />], ['Client', (i) => <Two top={i.client} under={`${i.candidate}, ${i.job}`} />], ['Fee', (i) => rupees(i.fee), 'num'], ['With GST', (i) => rupees(i.total), 'num'], ['Received', (i) => rupees(i.paid), 'num'], ['Due', (i) => <strong>{rupees(i.due)}</strong>, 'num'],
            ['', (i) => (i.due > 0 ? <button className="btn small" onClick={() => open({ title: `Payment for ${i.number}`, initial: { receivedOn: todayInput() }, submit: (v) => post(`/staff/invoices/${i.id}/payments`, v), done: 'Payment recorded.', fields: [{ name: 'amount', label: 'Amount received (₹)', inputMode: 'decimal', half: true, hint: `${rupees(i.due)} is due.` }, { name: 'receivedOn', label: 'Date received', type: 'date', half: true }, { name: 'reference', label: 'Bank reference (UTR)' }] })}>Record payment</button> : <Badge value="PAID" />)],
          ]} /></Section></>}
        {tab === 'commission' && <Table rows={d.entries} empty="No commission yet." columns={[
          ['Partner', (e) => <Who p={e.partner} />], ['Candidate', (e) => <Two top={e.candidate} under={e.application} />], ['Rule', (e) => e.rule], ['Status', (e) => <><Badge value={e.state} /><div className="under cap">{e.reasons.map((r) => REASON[r](e)).join(', ')}</div></>], ['Amount', (e) => rupees(e.amount), 'num'],
        ]} />}
      </>}</Loaded>
    </Page>
  );
}

// ---- rules ------------------------------------------------------------------------------------------------------
const BASIS = { FIXED: 'Fixed amount per joining', PERCENT_FEE: "Percent of TeamLink's fee", PERCENT_CTC: "Percent of the candidate's yearly CTC" };
export function Rules() {
  const load = useLoad('/staff/rules');
  const [form, open] = useFormDialog(load.reload);
  const add = () => open({ title: 'Propose a rule', label: 'Propose', submit: (v) => post('/staff/rules', v), done: 'Proposed. Another person must approve it.', initial: { effectiveFrom: todayInput() }, fields: [
    { name: 'role', label: 'Partner type', type: 'select', options: ['CAP', 'FR', 'CR'].map((r) => [r, ROLE[r]]) }, { name: 'basis', label: 'Calculated as', type: 'select', options: Object.entries(BASIS) },
    { name: 'percent', label: 'Percent', inputMode: 'decimal', when: (v) => v.basis && v.basis !== 'FIXED' }, { name: 'amount', label: 'Amount (₹)', inputMode: 'decimal', when: (v) => v.basis === 'FIXED' }, { name: 'guaranteeDays', label: 'Guarantee (days)', type: 'number', half: true }, { name: 'effectiveFrom', label: 'For joinings from', type: 'date', half: true }] });
  return (
    <Page title="Commission rules" action={<button className="btn primary" onClick={add}>Propose a rule</button>}>{form}
      <p className="muted">A new rule applies to joinings from its start date. Commission already earned never changes.</p>
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="No rules yet. Commission cannot be calculated until one is approved for each partner type." columns={[
        ['For', (r) => <Two top={ROLE[r.role]} under={`Version ${r.version}`} />], ['Commission', (r) => <Two top={r.basis === 'FIXED' ? rupees(r.fixedAmount) : `${r.percentBp / 100}%`} under={BASIS[r.basis]} />], ['Guarantee', (r) => `${r.guaranteeDays} days`], ['From', (r) => day(r.effectiveFrom)],
        ['Status', (r) => <><Badge value={r.status} /><div className="under">Proposed by {r.createdBy}{r.decidedBy && `, decided by ${r.decidedBy}`}</div></>],
        ['', (r) => r.status === 'DRAFT' && (r.mine ? <span className="under">Another person must approve</span> : <div className="row"><Act className="btn small primary" run={() => post(`/staff/rules/${r.id}/decide`, { approve: true })} done="Rule approved." reload={load.reload}>Approve</Act><Act run={() => post(`/staff/rules/${r.id}/decide`, { approve: false })} done="Rule rejected." reload={load.reload}>Reject</Act></div>)],
      ]} />}</Loaded>
    </Page>
  );
}

// ---- disputes, fraud -----------------------------------------------------------------------------------------------
export function Disputes() {
  const load = useLoad('/staff/disputes');
  const can = useRole();
  const [form, open] = useFormDialog(load.reload);
  const decide = (d, uphold) => open({ title: uphold ? `Move ownership to ${d.raisedBy.name}` : 'Reject dispute', danger: !uphold, label: uphold ? 'Move ownership' : 'Reject', fields: [{ name: 'resolution', label: 'Reason for your decision', type: 'textarea' }], submit: (v) => post(`/staff/disputes/${d.id}/resolve`, { uphold, ...v }) });
  return (
    <Page title="Disputes">{form}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="No partner has raised a dispute." columns={[
        ['About', (d) => <Two top={d.about?.name} under={`${d.code}, ${d.about?.type.toLowerCase()}`} />], ['Raised by', (d) => <Who p={d.raisedBy} />], ['Owner now', (d) => (d.owner ? <Who p={d.owner} /> : 'TeamLink')], ['Their reason', (d) => d.reason], ['What the system found', (d) => d.about?.found],
        ['Status', (d) => <><Badge value={d.status} /><div className="under">{d.resolution}</div></>], ['', (d) => d.status === 'OPEN' && can(FRAUD) && <div className="row">{d.canUphold && <button className="btn small primary" onClick={() => decide(d, true)}>Uphold</button>}<button className="btn small" onClick={() => decide(d, false)}>Reject</button></div>],
      ]} />}</Loaded>
    </Page>
  );
}

const Signals = ({ rows }) => <ul className="signals">{rows.map((s) => <li key={s.id}><Badge value={s.severity} /><div><strong>{s.title}</strong><span className="under">{s.partner && `${s.partner.name}. `}{s.evidence}. {when(s.createdAt)}</span></div></li>)}</ul>;
export function Fraud() {
  const load = useLoad('/staff/fraud');
  const [form, open] = useFormDialog(load.reload);
  const decide = (c, confirmed) => open({ title: confirmed ? `Confirm fraud by ${c.partner.name}` : 'Clear this case', danger: confirmed, label: confirmed ? 'Confirm and suspend' : 'Clear', intro: <p>{confirmed ? 'The partner is suspended and stays unpaid.' : 'Payouts to this partner can continue.'}</p>, fields: [{ name: 'decision', label: 'What did you check, and why?', type: 'textarea' }], submit: (v) => post(`/staff/fraud/${c.id}/decide`, { confirmed, ...v }) });
  return (
    <Page title="Fraud">{form}
      <Loaded load={load}>{(d) => <>
        <Section title="Cases">{d.cases.length ? d.cases.map((c) => <article className="card case" key={c.id}>
          <div className="section-head"><h3>{c.partner.name} <span className="under">{c.code}, {ROLE[c.partner.role].toLowerCase()}</span></h3><Badge value={c.status} text={c.status === 'OPEN' ? 'Open, payouts on hold' : undefined} /></div>
          <Signals rows={c.signals} />
          {c.status === 'OPEN' ? <div className="actions"><button className="btn" onClick={() => decide(c, false)}>Clear</button><button className="btn danger" onClick={() => decide(c, true)}>Confirm fraud</button></div> : <p className="under">{c.decidedBy}, {when(c.decidedAt)}: {c.decision}</p>}
        </article>) : <div className="empty">No fraud cases.</div>}</Section>
        <Section title="Other signals">{d.signals.length ? <Signals rows={d.signals} /> : <div className="empty">No other signals.</div>}</Section>
      </>}</Loaded>
    </Page>
  );
}

// ---- reports, audit, staff ---------------------------------------------------------------------------------------------
const REPORTS = [['partners', 'Partner performance'], ['joinings', 'Joinings'], ['client-dues', 'Client dues'], ['payouts', 'Payouts']];
export function Reports() {
  const [tab, setTab] = useState('partners');
  return (
    <Page title="Reports" action={<a className="btn" href={`/api/staff/reports/${tab}?format=csv`} download>Download for Excel</a>}>
      <Tabs value={tab} onChange={setTab} items={REPORTS} /><Report key={tab} name={tab} />
    </Page>
  );
}
function Report({ name }) {
  const load = useLoad(`/staff/reports/${name}`);
  const show = (h, v) => (v == null ? '–' : h.includes('₹') ? rupees(v * 100) : /^\d{4}-\d{2}-\d{2}$/.test(v) ? day(v) : /^[A-Z]+-[\d-]+$/.test(v) ? <span className="nowrap">{v}</span> : v);
  return <Loaded load={load}>{(rows) => <Table rows={rows.map((r, i) => ({ ...r, id: i }))} empty="Nothing to show yet." columns={Object.keys(rows[0] ?? {}).map((h) => [h, (r) => (h === 'Role' ? ROLE[r[h]] : h === 'Status' ? <Badge value={r[h]} /> : show(h, r[h])), typeof rows[0][h] === 'number' ? 'num' : undefined])} />}</Loaded>;
}

export function Audit() {
  const [q, setQ] = useState('');
  const [check, setCheck] = useState(null);
  const load = useLoad(`/staff/audit${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  return (
    <Page title="Audit log" action={<Act className="btn" run={async () => setCheck(await post('/staff/audit/verify'))}>Check for tampering</Act>}>
      {check && <div className={`notice ${check.ok ? 'good' : 'bad'}`}>{check.ok ? `All ${check.checked} records are intact.` : `Record ${check.brokenAt} was changed or removed outside the portal.`}</div>}
      <form className="search" onSubmit={(e) => { e.preventDefault(); setQ(new FormData(e.target).get('q')); }}><input name="q" aria-label="Search the audit log" placeholder="Search by person, action or detail" /><button className="btn">Search</button></form>
      <Loaded load={load}>{(rows) => <Table rows={rows} rowKey={(r) => r.seq} empty="No records match." columns={[['No.', (r) => r.seq, 'num'], ['When', (r) => when(r.at)], ['Who', (r) => <Two top={r.actorName} under={r.ip} />], ['What', (r) => <Two top={r.action} under={r.detail} />]]} />}</Loaded>
    </Page>
  );
}

export function Users() {
  const load = useLoad('/staff/users');
  const { me } = useOutletContext();
  const [form, open] = useFormDialog(load.reload);
  const [temp, setTemp] = useState(null);
  const add = () => open({ title: 'Add staff', label: 'Create login', submit: (v) => post('/staff/users', v), after: (r) => setTemp(r.temporaryPassword), fields: [
    { name: 'name', label: 'Full name' }, { name: 'email', label: 'Work email', type: 'email', half: true }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true }, { name: 'role', label: 'Role', type: 'select', options: ['RECRUITER', 'FINANCE', 'FRAUD_REVIEWER', 'SUPER_ADMIN'].map((r) => [r, ROLE[r]]) },
    { name: 'salaryAccount', label: 'Salary account number', optional: true, hint: 'Kept only as a fingerprint, to catch a partner being paid into an employee account.' }] });
  return (
    <Page title="Staff" action={<button className="btn primary" onClick={add}>Add staff</button>}>{form}
      {temp && <Dialog title="Temporary password" onClose={() => setTemp(null)}><p>Give this to the person yourself. It is shown only once, and they choose a new one when they sign in.</p><div className="linkbox"><code>{temp}</code><Copy text={temp} label="Copy" /></div></Dialog>}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="" columns={[
        ['Name', (u) => <Two top={u.name} under={u.email} />], ['Role', (u) => ROLE[u.role]], ['Two-step', (u) => (u.twoStep ? 'On' : 'Off')], ['Last sign-in', (u) => when(u.lastLoginAt) || 'Never'], ['Status', (u) => <Badge value={u.status} />],
        ['', (u) => u.id !== me.id && <div className="row"><button className="btn small" onClick={() => open({ title: `Reset ${u.name}'s sign-in`, label: 'Reset', danger: true, intro: <p>This signs them out and clears their password and two-step sign-in.</p>, submit: () => post(`/staff/users/${u.id}/reset`), after: (r) => setTemp(r.temporaryPassword) })}>Reset sign-in</button>
          <Act run={() => post(`/staff/users/${u.id}/status`, { status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })} done="Saved." reload={load.reload}>{u.status === 'ACTIVE' ? 'Switch off' : 'Switch on'}</Act></div>],
      ]} />}</Loaded>
    </Page>
  );
}
