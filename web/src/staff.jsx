import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { CaseOutcome, ConfirmCase, Connections, Employees } from './conduct.jsx';
import { api, day, post, postForm, put, rupees, todayInput, useLoad, when } from './api.js';
import { ScanButton, StaffAlerts } from './risk.jsx';
import { CallToMake, MyCalls } from './calls.jsx';
import { Checks } from './screening.jsx';
import { useNameChecks } from './name-checks.jsx';
import { ApproveRun } from './monthly.jsx';
import { EndingPanel, EndingsWaiting } from './endings.jsx';
import { Forward, PositionReviews } from './forward.jsx';
import { ClientCare } from './client-care.jsx';
import { MarkTest } from './controls.jsx';
import { Act, Badge, Copy, Dialog, Loaded, Page, percent, ROLE, Section, Stat, Table, Tabs, TRUST, Two, useFormDialog } from './ui.jsx';

const FOUNDER = ['SUPER_ADMIN'];
const HIRING = ['SUPER_ADMIN', 'RECRUITER'];
const MONEY = ['SUPER_ADMIN', 'FINANCE'];
const FRAUD = ['SUPER_ADMIN', 'FRAUD_REVIEWER'];
const RECRUITER = ['RECRUITER'];
const FINANCE = ['FINANCE'];
const REVIEWER = ['FRAUD_REVIEWER'];
// main: who sees the page in the menu itself. For everyone else it is under "More", in its group.
export const staffMenu = [
  { to: '/staff/calls', label: 'My calls', icon: 'phone', roles: RECRUITER, main: true },
  { to: '/staff', label: 'Dashboard', icon: 'home', end: true, main: true },
  { to: '/staff/applications', label: 'Candidates', icon: 'people', main: HIRING, group: 'Hiring' },
  { to: '/staff/jobs', label: 'Jobs', icon: 'case', main: HIRING, group: 'Hiring' },
  { to: '/staff/clients', label: 'Clients', icon: 'building', roles: HIRING, main: true },
  { to: '/staff/partners', label: 'Partners', icon: 'partner', main: true },
  { to: '/staff/finance', label: 'Finance', icon: 'rupee', roles: MONEY, main: true },
  { to: '/staff/calls', label: 'Calls', roles: FOUNDER, group: 'Hiring' },
  { to: '/staff/contacts', label: 'TeamLink contacts', roles: HIRING, group: 'Hiring' },
  { to: '/staff/money-checks', label: 'Money checks', icon: 'check', roles: MONEY, main: FINANCE, group: 'Money' },
  { to: '/staff/monthly-check', label: 'Monthly check', roles: FOUNDER, group: 'Money' },
  { to: '/staff/rates', label: 'Rates', roles: FOUNDER, group: 'Money' },
  { to: '/staff/reports', label: 'Reports', icon: 'paper', roles: MONEY, main: FINANCE, group: 'Money' },
  { to: '/staff/fraud', label: 'Fraud', icon: 'shield', roles: FRAUD, main: REVIEWER, group: 'Safety' },
  { to: '/staff/disputes', label: 'Disputes', icon: 'chat', main: REVIEWER, group: 'Safety' },
  { to: '/staff/problem-reports', label: 'Problem reports', icon: 'paper', roles: FRAUD, main: REVIEWER, group: 'Safety' },
  { to: '/staff/privacy', label: 'Privacy', roles: HIRING, group: 'Safety' },
  { to: '/staff/audit', label: 'Audit log', roles: FRAUD, group: 'Safety' },
  { to: '/staff/users', label: 'Staff', roles: FOUNDER, group: 'Settings' },
  { to: '/staff/account', label: 'My account', group: 'Settings' },
];
const useRole = () => { const { me } = useOutletContext(); return (list) => list.includes(me.role); };
const Who = ({ p }) => <Two top={p.name} under={p.code === 'TEAMLINK' ? 'Put forward by staff' : `${p.code}, ${ROLE[p.role].toLowerCase()}`} />;
const FileLink = ({ id, children }) => <a href={`/api/staff/files/${id}`} download>{children}</a>;
const note = (label, hint) => ({ name: 'note', label, type: 'textarea', hint });

// ---- dashboard ----------------------------------------------------------------------
const STAGES = [['WAITING', 'Waiting for yes'], ['NEW', 'Agreed'], ['SCREENING', 'Screening'], ['INTERVIEW', 'Interview'], ['SELECTED', 'Selected'], ['JOINED', 'Joined'], ['LEFT', 'Left'], ['REJECTED', 'Rejected']];

function Pipeline({ stages }) {
  const max = Math.max(1, ...Object.values(stages));
  return (
    <div className="bars">{STAGES.map(([key, label]) => {
      const n = stages[key] ?? 0;
      return <div className="bar-row" key={key} title={`${label}: ${n}`}><span>{label}</span><div>{n > 0 && <i style={{ width: `${(n / max) * 100}%` }} />}<b>{n}</b></div></div>;
    })}</div>
  );
}

// The first few, most urgent first. The rest open on one click, and the heading counts them all.
const TODO_SHOWN = 6;
function Todo({ rows }) {
  const [all, setAll] = useState(false);
  const fits = rows.length <= TODO_SHOWN + 1; // never hide a single row
  return (
    <Section title={<>To do {rows.length > 0 && <span className="count">{rows.length}</span>}</>}>
      {rows.length ? <ul className="todo">
        {(all || fits ? rows : rows.slice(0, TODO_SHOWN)).map(([n, one, text, to]) => <li key={text}><Link to={to}><strong>{n}</strong><span>{n === 1 ? one : text}</span></Link></li>)}
        {!fits && <li><button className="more-rows" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show ${rows.length - TODO_SHOWN} more`}</button></li>}
      </ul> : <div className="empty">Nothing is waiting for you.</div>}
    </Section>
  );
}

export function Dashboard() {
  const load = useLoad('/staff/dashboard');
  const can = useRole();
  const { me } = useOutletContext();
  return (
    <Page title={`Hello, ${me.name.split(' ')[0]}`}>
      {can(['RECRUITER']) && <MyCalls />}
      <Loaded load={load}>{(d) => {
        const q = d.queues;
        const check = d.monthlyCheck;
        const checkBy = check && `${check.late ? 'was due' : 'due'} before ${day(check.dueOn)}`;
        const todo = [
          [check?.left, `part of the monthly check left, ${checkBy}`, `parts of the monthly check left, ${checkBy}`, '/staff/monthly-check', FOUNDER],
          [q.cases, 'open fraud case', 'open fraud cases', '/staff/fraud', FRAUD], [q.staffAlerts, 'alert about an employee', 'alerts about employees', '/staff/fraud', FOUNDER], [q.calls, 'candidate to call', 'candidates to call', '/staff/calls', HIRING], [q.reviews, 'possible duplicate to check', 'possible duplicates to check', '/staff/applications?tab=waiting', HIRING],
          [q.guarantees, 'joining to confirm with the client', 'joinings to confirm with clients', '/staff/applications?tab=joined', HIRING], [q.leads, 'client lead to decide', 'client leads to decide', '/staff/clients', FOUNDER], [q.agreements, 'client agreement to check', 'client agreements to check', '/staff/clients?tab=clients', FOUNDER],
          [q.match, 'payment to match with the bank', 'payments to match with the bank', '/staff/finance?tab=invoices', FOUNDER], [q.credits, 'credit note to approve', 'credit notes to approve', '/staff/finance?tab=invoices', FOUNDER], [q.positions, 'second commission to decide', 'second commissions to decide', '/staff/finance', FOUNDER], [q.runs, 'payment run to approve', 'payment runs to approve', '/staff/finance', FOUNDER], [q.toPay, 'partner to pay', 'partners to pay', '/staff/finance', MONEY], [q.moneyChecks, 'money check to look at', 'money checks to look at', '/staff/money-checks', MONEY],
          [q.endings, 'end of an agreement to approve', 'ends of agreements to approve', '/staff/partners', FOUNDER], [q.partners, 'new partner to verify', 'new partners to verify', '/staff/partners', MONEY], [q.banksToCheck, 'bank account name to check', 'bank account names to check', '/staff/partners', MONEY], [q.banksToApprove, 'bank account to approve', 'bank accounts to approve', '/staff/partners', FOUNDER], [q.disputes, 'dispute to decide', 'disputes to decide', '/staff/disputes', FRAUD],
          [q.lateDisputes, 'dispute past its date', 'disputes past their date', '/staff/disputes', FRAUD], [q.reports, 'problem report to answer', 'problem reports to answer', '/staff/problem-reports', FRAUD], [q.appeals, 'fraud appeal to answer', 'fraud appeals to answer', '/staff/fraud', FOUNDER], [q.rates, 'rate change to approve', 'rate changes to approve', '/staff/rates', FOUNDER],
        ].filter(([n, , , , roles]) => n > 0 && can(roles));
        const active = Object.keys({ CAP: 1, FR: 1, CR: 1, CORP: 1 }).map((r) => [r, d.partners.find((p) => p.role === r && p.status === 'ACTIVE')?.count ?? 0]);
        return <>
          {d.virusScanOff && <div className="notice bad">Virus scanning is off. Files sent by partners and candidates are not checked for viruses. Ask your technical person to connect the scanner.</div>}
          {d.money && <div className="stats">
            <Stat tone="lead" label="Clients owe TeamLink" value={rupees(d.money.clientDue)} note="Referral invoices, with GST" />
            <Stat label="Commission waiting" value={rupees(d.money.waiting)} note="Replacement period or checks pending" />
            <Stat label="Ready to pay partners" value={rupees(d.money.ready)} note={d.money.toRecover > 0 ? `${rupees(d.money.toRecover)} to take back` : null} />
            <Stat label="Paid this month" value={rupees(d.money.paidThisMonth)} note="Before GST and TDS" />
          </div>}
          <div className="split">
            <Todo rows={todo} />
            <Section title="Candidates by stage"><Pipeline stages={d.stages} /></Section>
          </div>
          <div className="split">
            {d.signals && <Section title="Latest fraud alerts">{d.signals.length ? <Signals rows={d.signals} /> : <div className="empty">No alerts.</div>}</Section>}
            <Section title="Partners and joinings"><dl className="wide-dl"><dt>Joinings this month</dt><dd>{d.joiningsThisMonth}</dd>{active.map(([r, n]) => <FragmentRow key={r} k={`Active: ${ROLE[r].toLowerCase()}`} v={n} />)}</dl></Section>
          </div>
        </>;
      }}</Loaded>
    </Page>
  );
}
// ?tab=… lets the dashboard open the right list.
const useTab = (first) => useState(() => new URLSearchParams(window.location.search).get('tab') ?? first);
const FragmentRow = ({ k, v }) => <><dt>{k}</dt><dd>{v}</dd></>;

// ---- candidates ----------------------------------------------------------------------------
const WORD = { SCREENING: 'Screening', INTERVIEW: 'Interview', SELECTED: 'Selected' };

export function Applications() {
  const load = useLoad('/staff/applications');
  const can = useRole();
  const [tab, setTab] = useTab('active');
  const [openId, setOpen] = useState(null);
  const groups = { active: ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'], joined: ['JOINED', 'LEFT'], rejected: ['REJECTED'] };
  const count = (k) => load.data?.filter((x) => groups[k].includes(x.stage)).length;
  return (
    <Page title="Candidates">
      <Tabs value={tab} onChange={setTab} items={[...(can(HIRING) ? [['waiting', 'Waiting for their yes']] : []), ['active', 'In progress', count('active')], ['joined', 'Joined', count('joined')], ['rejected', 'Rejected']]} />
      {tab === 'waiting' ? <Submissions /> : <Loaded load={load}>{(rows) => <>
        <Table rows={rows.filter((r) => groups[tab].includes(r.stage))} empty="No candidates here." columns={[
          ['Candidate', (r) => <><button className="link strong" onClick={() => setOpen(r.id)}>{r.candidate.name}</button><div className="under">{r.code}</div></>],
          ['Job', (r) => <Two top={r.job.title} under={r.job.client} />], ['Referred by', (r) => <Who p={r.partner} />],
          ...(tab === 'joined' ? [['Joined', (r) => day(r.joiningDate)], ['Replacement period', (r) => <Two top={`Until ${day(r.guaranteeEnd)}`} under={r.guaranteeConfirmed ? 'Client confirmed' : r.canConfirm ? 'Ask the client now' : null} />]]
            : [['TeamLink call', (r) => (r.claim ? <Badge value={r.claim.status} text={r.claim.status === 'PENDING' ? (r.claim.callBy ? `Call by ${when(r.claim.callBy)}` : 'To call') : 'Confirmed'} /> : '–')]]),
          ['Stage', (r) => (r.frozen ? <Badge value="BLOCKED" text="Frozen" /> : <Badge value={r.stage} text={r.stage === 'NEW' ? 'Agreed' : undefined} />)],
        ]} />
        {openId && <Application key={openId} a={rows.find((r) => r.id === openId)} reload={load.reload} onClose={() => setOpen(null)} />}
      </>}</Loaded>}
    </Page>
  );
}

// Referrals the candidate has not agreed to yet. Nobody owns these people.
function Submissions() {
  const load = useLoad('/staff/submissions');
  const [form, open] = useFormDialog(load.reload);
  const [link, setLink] = useState(null);
  const review = (s, samePerson) => open({ title: samePerson ? 'Same person' : 'Different person', intro: <p>{s.name}. {s.reason}.</p>, fields: [note('How do you know?')], label: 'Save', submit: (v) => post(`/staff/submissions/${s.id}/review`, { samePerson, ...v }) });
  return <>{form}
    {link && <Dialog title={`Link for ${link.name}`} onClose={() => setLink(null)}>{link.sent ? <p>The link was sent by SMS to {link.phone}. It works for {link.hours} hours.</p> : <>{link.sent === false && <p className="error">The SMS could not be sent.</p>}<p>Send this to {link.phone} yourself, never through the partner. It works for {link.hours} hours.</p><div className="linkbox"><code>{link.url}</code><Copy text={link.url} /><a className="btn small primary" href={link.whatsapp} target="_blank" rel="noopener noreferrer">Open WhatsApp</a></div></>}</Dialog>}
    <Loaded load={load}>{(rows) => <Table rows={rows} empty="Every candidate has answered." columns={[
      ['Candidate', (s) => <Two top={s.name} under={`${s.code}, ${s.phone}`} />], ['Job', (s) => <Two top={s.job.title} under={s.job.client} />], ['Referred by', (s) => <Who p={s.partner} />], ['Resume', (s) => (s.resumeId ? <FileLink id={s.resumeId}>Open</FileLink> : 'None')],
      ['Status', (s) => <><Badge value={s.outcome} text={s.outcome === 'WAITING' ? (s.linkUntil ? 'Link sent' : 'Send the link') : undefined} /><div className="under">{s.outcome === 'WAITING' ? s.linkUntil && `Answer by ${when(s.linkUntil)}` : s.reason}</div></>],
      ['', (s) => <div className="row">
        {s.outcome === 'WAITING' && <Act className={`btn small ${s.linkUntil ? '' : 'primary'}`} run={async () => setLink({ ...await post(`/staff/submissions/${s.id}/consent-link`), name: s.name, phone: s.phone })} reload={load.reload}>{s.linkUntil ? 'New link' : 'Make consent link'}</Act>}
        {s.outcome === 'REVIEW' && <><button className="btn small" onClick={() => review(s, true)}>Same person</button><button className="btn small" onClick={() => review(s, false)}>Different</button></>}
      </div>],
    ]} />}</Loaded>
  </>;
}

const TIER = { SOURCING: 'Sourcing', FULL_CYCLE: 'Full cycle' };
function Application({ a, reload: reloadList, onClose }) {
  const can = useRole();
  const history = useLoad(`/staff/applications/${a.id}/history`);
  const reload = () => Promise.all([reloadList(), history.reload()]);
  const [form, open] = useFormDialog(reload);
  const live = ['NEW', 'SCREENING', 'INTERVIEW', 'SELECTED'].includes(a.stage);
  const hiring = can(HIRING);
  const move = (to, body) => post(`/staff/applications/${a.id}/stage`, { to, ...body });
  const join = () => open({
    title: 'Record joining', submit: (v) => postForm(`/staff/applications/${a.id}/join`, v), done: 'Joining recorded. Finance can now invoice the client.', fields: [
      { name: 'joiningDate', label: 'Joining date', type: 'date', half: true }, { name: 'offeredCtc', label: 'Yearly CTC (₹)', inputMode: 'decimal', half: true },
      ...(a.replaceable.length ? [{ name: 'replacementFor', label: 'Free replacement for', type: 'select', optional: true, options: a.replaceable.map((x) => [x.id, `${x.name} (${x.code})`]) }] : []),
      { name: 'file', label: "Proof: the client's email or joining letter (PDF or photo)", type: 'file', accept: '.pdf,.jpg,.jpeg,.png' }] });
  return (
    <Dialog title={a.candidate.name} onClose={onClose} wide>{form}
      <p className="muted">{a.job.title}, {a.job.client}. Referred by {a.partner.name} ({a.partner.code}).</p>
      {a.frozen && <div className="notice bad">Frozen: {a.frozen}.</div>}
      <dl>{a.candidate.phone && <><dt>Phone</dt><dd>{a.candidate.phone}</dd><dt>Email</dt><dd>{a.candidate.email}</dd><dt>Date of birth</dt><dd>{day(a.candidate.dob)}</dd></>}{a.candidate.city && <><dt>City</dt><dd>{a.candidate.city}</dd></>}{a.candidate.experience && <><dt>Experience</dt><dd>{a.candidate.experience}</dd></>}{a.candidate.councilNo && <><dt>Council number</dt><dd>{a.candidate.councilNo}</dd></>}
        <dt>Replacement</dt><dd>{a.replacementDays} days{a.guaranteeEnd && `, until ${day(a.guaranteeEnd)}`}</dd>
        {a.joiningDate && <><dt>Joined</dt><dd>{day(a.joiningDate)}{a.tier && `, ${TIER[a.tier].toLowerCase()}`}</dd></>}{a.leftOn && <><dt>Left</dt><dd>{day(a.leftOn)}</dd></>}
        <dt>Files</dt><dd>{a.resumeId ? <FileLink id={a.resumeId}>Resume</FileLink> : 'No resume'}{a.joiningProofId && <>, <FileLink id={a.joiningProofId}>joining proof</FileLink></>}</dd></dl>
      {hiring && live && a.claim && <div className="checks"><div><Badge value={a.claim.status} text={a.claim.status === 'PENDING' ? 'To call' : 'Confirmed'} /><div><strong>TeamLink call</strong>
        {a.claim.status === 'PENDING' ? <CallToMake claim={a.claim} phone={a.candidate.phone} partner={a.partner} open={open} /> : <p className="under">Belongs to {a.partner.name} until {day(a.claim.until)}.</p>}</div></div></div>}
      <Checks a={a} canEdit={hiring && live} />
      {hiring && live && <div className="row">
        {!a.frozen && a.claim?.status !== 'PENDING' && a.next.filter((s) => s !== 'REJECTED').map((s) => (
          <Act key={s} className={`btn small ${s === 'SCREENING' && a.stage === 'INTERVIEW' ? '' : 'primary'}`} run={() => move(s)} done={`Moved to ${WORD[s].toLowerCase()}.`} reload={reload}>{s === 'SCREENING' && a.stage === 'INTERVIEW' ? 'Back to screening' : `Move to ${WORD[s].toLowerCase()}`}</Act>))}
        {!a.frozen && a.stage === 'SELECTED' && <button className="btn small primary" onClick={join}>Record joining</button>}
        <button className="btn small" onClick={() => open({ title: 'Reject candidate', fields: [note('Why?')], label: 'Reject', danger: true, submit: (v) => move('REJECTED', v) })}>Reject</button>
      </div>}
      {hiring && a.stage === 'JOINED' && <div className="row">
        {a.canConfirm && <button className="btn small primary" onClick={() => open({ title: 'Still employed', intro: <p>The replacement period is over. Commission can be paid only after the client confirms.</p>, fields: [note('Who at the client confirmed, and how?')], label: 'Confirm', submit: (v) => post(`/staff/applications/${a.id}/guarantee`, v) })}>Client confirmed: still employed</button>}
        <button className="btn small" onClick={() => open({ title: 'Record leaving', intro: <p>If they left inside the replacement period, the commission is cancelled automatically.</p>, submit: (v) => post(`/staff/applications/${a.id}/leave`, v), label: 'Record', danger: true, fields: [{ name: 'leftOn', label: 'Last working day', type: 'date' }, note('Why did they leave?')] })}>Record leaving</button></div>}
      {hiring && <Forward a={a} reload={reloadList} />}
      {can(FOUNDER) && <MarkTest type="candidates" row={a.candidate} reload={reload} />}
      <h3>History</h3>
      <Loaded load={history}>{(rows) => <ol className="history">{rows.map((h) => <li key={h.at + h.to}><Badge value={h.to} text={h.to === 'NEW' ? 'Agreed' : undefined} /> <span>{h.note}</span><span className="under">{h.by}, {when(h.at)}</span></li>)}</ol>}</Loaded>
    </Dialog>
  );
}

// ---- jobs ------------------------------------------------------------------------------------------
const lakh = (paise) => `₹${Math.round(paise / 100_000) / 100} lakh`;
export function Jobs() {
  const load = useLoad('/staff/jobs');
  const can = useRole();
  const [form, open] = useFormDialog(load.reload);
  const [sharing, setSharing] = useState(null);
  const add = async () => {
    const clients = await api('/staff/clients');
    open({ title: 'Add job', submit: (v) => post('/staff/jobs', v), done: (r) => `Job ${r.code} added. Share it with partners next.`, initial: { openings: 1 }, fields: [
      { name: 'clientId', label: 'Client', type: 'select', options: clients.map((c) => [c.id, c.name]) }, { name: 'title', label: 'Job title' }, { name: 'location', label: 'Location', half: true, optional: true }, { name: 'openings', label: 'Openings', type: 'number', half: true },
      { name: 'ctcFrom', label: 'Yearly CTC from (₹)', inputMode: 'decimal', half: true, hint: 'The estimate for partners uses this.' }, { name: 'ctcTo', label: 'Yearly CTC to (₹)', inputMode: 'decimal', half: true }, { name: 'experience', label: 'Experience', optional: true }, { name: 'description', label: 'Description', type: 'textarea', optional: true, hint: 'Partners see this. Leave out the client name.' }] });
  };
  const rate = (j) => open({ title: `Referrer share for ${j.title}`, intro: <p>Applies to referrals sent from now on. All shares together can never be above 50% of the fee.</p>, initial: { percent: (j.referralShareBp ?? 0) / 100 }, fields: [{ name: 'percent', label: 'Percent of the fee', inputMode: 'decimal' }, { name: 'reason', label: 'Why?', type: 'textarea' }], submit: (v) => post(`/staff/jobs/${j.id}/share`, v), done: 'Saved. Another Super Admin must approve it on the Rates page.' });
  return (
    <Page title="Jobs" action={can(HIRING) && <button className="btn primary" onClick={add}>Add job</button>}>{form}
      {sharing && <Sharing job={sharing} onClose={() => setSharing(null)} reload={load.reload} />}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="No jobs yet." columns={[
        ['Job', (j) => <Two top={j.title} under={j.code} />], ['Client', (j) => j.client.name], ['Shared with', (j) => [j.openToAll && 'All referrers', ...j.sharedWith.map((p) => p.name)].filter(Boolean).join(', ') || 'Nobody yet'],
        ['Yearly CTC', (j) => <span className="nowrap">{lakh(j.ctcFrom)} to {lakh(j.ctcTo)}</span>], ['Referrer share', (j) => (j.referralShareBp == null ? '–' : percent(j.referralShareBp)), 'num'], ['Referrals', (j) => j.referrals, 'num'], ['Status', (j) => (j.status === 'OPEN' && !j.hasAgreement ? <Badge value="PENDING" text="Needs client agreement" /> : <Badge value={j.status === 'OPEN' ? 'ACTIVE' : 'CLOSED'} text={j.status === 'OPEN' ? 'Open' : 'Closed'} />)],
        ['', (j) => can(HIRING) && <div className="row"><button className="btn small" onClick={() => setSharing(j)}>Share</button>{can(FOUNDER) && <button className="btn small" onClick={() => rate(j)}>Change share</button>}</div>],
      ]} />}</Loaded>
    </Page>
  );
}
function Sharing({ job, onClose, reload }) {
  const load = useLoad('/staff/partners');
  const [v, set] = useState({ partnerIds: job.sharedWith.map((p) => p.id), openToAll: job.openToAll, status: job.status });
  const toggle = (id) => set({ ...v, partnerIds: v.partnerIds.includes(id) ? v.partnerIds.filter((x) => x !== id) : [...v.partnerIds, id] });
  const Check = ({ name, children, on, change }) => <label className="check-row" key={name}><input type="checkbox" checked={on} onChange={change} />{children}</label>;
  return (
    <Dialog title={`Share ${job.title}`} onClose={onClose}>
      <Loaded load={load}>{(partners) => <>
        <h3>Partners who see this job</h3>
        {partners.filter((p) => p.status === 'ACTIVE' && p.role !== 'CAP').map((p) => Check({ name: p.id, on: v.partnerIds.includes(p.id), change: () => toggle(p.id), children: `${p.name} (${ROLE[p.role].toLowerCase()})` }))}
        <h3>Options</h3>
        {Check({ name: 'all', on: v.openToAll, change: () => set({ ...v, openToAll: !v.openToAll }), children: 'All candidate referrers, and their referral pages' })}
        {Check({ name: 'open', on: v.status === 'OPEN', change: () => set({ ...v, status: v.status === 'OPEN' ? 'CLOSED' : 'OPEN' }), children: 'Accepting candidates' })}
        <div className="actions"><button className="btn" onClick={onClose}>Cancel</button><Act className="btn primary" run={async () => { await put(`/staff/jobs/${job.id}/sharing`, v); onClose(); }} done="Sharing saved." reload={reload}>Save</Act></div>
      </>}</Loaded>
    </Dialog>
  );
}

// ---- clients ----------------------------------------------------------------------------------------
const saveAs = (v) => (v.startsWith('group:') ? { clientId: undefined, groupWithId: v.slice(6) } : ['new', 'separate'].includes(v) ? { clientId: undefined, separate: v === 'separate' } : {});
const PLAN = { NONE: 'No client partner share', STEP: 'Falls each year', FLAT: 'Same every year' };
const planText = (a) => ({ NONE: 'none', STEP: `level ${a.capLevel} (falls each year)`, FLAT: `${percent(a.capFlatBp ?? 0)} every year` })[a.capPlan];

export function Clients() {
  const load = useLoad('/staff/clients');
  const leads = useLoad('/staff/leads');
  const can = useRole();
  const founder = can(FOUNDER);
  const [tab, setTab] = useTab('leads');
  const [openId, setOpen] = useState(null);
  const [form, open] = useFormDialog(() => Promise.all([load.reload(), leads.reload()]));
  const add = () => open({ title: 'Add client', submit: (v) => post('/staff/clients', v), done: (r) => `Client ${r.code} added.`, fields: [
    { name: 'name', label: 'Legal name' }, { name: 'pan', label: 'Company PAN', half: true, optional: true }, { name: 'gstin', label: 'GSTIN', half: true, optional: true }, { name: 'domain', label: 'Website', half: true, optional: true }, { name: 'contactName', label: 'Contact person', half: true, optional: true }, { name: 'phone', label: 'Phone', half: true, optional: true },
    { name: 'city', label: 'City', half: true, optional: true }, { name: 'lastContactOn', label: 'Last contact', type: 'date', optional: true, hint: 'Empty means today. A partner cannot claim a client TeamLink contacted in the last 24 months.' }, { name: 'isGovernment', type: 'checkbox', label: 'Government or public sector (no client partner commission)' }, { name: 'confirmNew', type: 'checkbox', label: 'I checked: this is a different company from any similar name' }] });
  const accept = (l) => open({
    title: `Accept ${l.companyName}`, label: 'Accept', submit: (v) => post(`/staff/leads/${l.id}/accept`, { ...v, ...saveAs(v.clientId) }), done: (r) => `Accepted as ${r.client}.`, initial: { clientId: l.matches[0]?.id ?? 'new' },
    intro: <p>Protected for {l.partner.name} for 90 days, with a client meeting within 21 days. Commission starts only after the client signs.</p>,
    fields: [...(l.matches.length ? [{ name: 'clientId', label: 'Save as', type: 'select', options: [...l.matches.map((m) => [m.id, `Existing: ${m.name} (${m.code})`]), ...l.matches.map((m) => [`group:${m.id}`, `New, in the same group as ${m.name}`]), ['separate', 'New, a separate company']] }] : []), { name: 'isGovernment', type: 'checkbox', label: 'Government or public sector (outside the programme)' }, note('What did you check in TeamLink?')],
  });
  const reject = (l) => open({ title: `Reject ${l.companyName}`, label: 'Reject', danger: true, submit: (v) => post(`/staff/leads/${l.id}/reject`, { ...v, clientId: l.matches[0]?.id }), fields: [note('Why?', 'The partner sees only that it was not credited.')] });
  const meeting = (l) => open({ title: `Meeting with ${l.companyName}`, initial: { meetingOn: todayInput() }, fields: [{ name: 'meetingOn', label: 'Meeting date', type: 'date' }], submit: (v) => post(`/staff/leads/${l.id}/progress`, v) });
  const extend = (l) => open({ title: `Give ${l.partner.name} 30 more days`, intro: <p>Only once, and only when the proposal was sent.</p>, label: 'Extend', fields: [note('When was the proposal sent?')], submit: (v) => post(`/staff/leads/${l.id}/progress`, { ...v, extend: true }) });
  return (
    <Page title="Clients" action={<button className="btn primary" onClick={add}>Add client</button>}>{form}
      <Tabs value={tab} onChange={setTab} items={[['leads', 'Introduced by partners', leads.data?.filter((l) => l.status === 'SUBMITTED').length], ['clients', 'All clients', load.data?.filter((c) => c.agreements.some((a) => a.status === 'DRAFT')).length]]} />
      {tab === 'leads' ? <Loaded load={leads}>{(rows) => <Table rows={rows} empty="No partner has introduced a company yet." columns={[
        ['Company', (l) => <Two top={l.companyName} under={[l.code, l.pan, l.city].filter(Boolean).join(', ')} />], ['Decision maker', (l) => <Two top={l.contactName} under={`${l.phone}. ${l.relationship}`} />], ['Partner', (l) => <Who p={l.partner} />],
        ['Looks like', (l) => (l.status === 'SUBMITTED' ? l.matches.map((m) => m.name).join(', ') || 'Nothing similar' : l.reviewNote)], ['Look at', (l) => l.hints.map((h) => <div key={h} className="under">{h}</div>)],
        ['Status', (l) => <><Badge value={l.status} text={l.status === 'ACCEPTED' ? 'Protected' : undefined} />{l.decideBy && <div className={l.decideBy.slice(0, 10) < todayInput() ? 'error' : 'under'}>Decide by {day(l.decideBy)}</div>}{l.status === 'ACCEPTED' && <div className="under">Until {day(l.protectedUntil)}. {l.meetingOn ? `Met on ${day(l.meetingOn)}` : `Meeting by ${day(l.meetingBy)}`}</div>}</>],
        ['', (l) => <div className="row">
          {l.status === 'SUBMITTED' && (founder ? <><button className="btn small primary" onClick={() => accept(l)}>Accept</button><button className="btn small" onClick={() => reject(l)}>Reject</button></> : <span className="under">The Super Admin decides</span>)}
          {l.status === 'ACCEPTED' && !l.meetingOn && <button className="btn small" onClick={() => meeting(l)}>Record meeting</button>}{l.status === 'ACCEPTED' && !l.extended && <button className="btn small" onClick={() => extend(l)}>Extend</button>}
        </div>],
      ]} />}</Loaded> : <Loaded load={load}>{(rows) => <><Table rows={rows} empty="No clients yet." columns={[
        ['Client', (c) => <><button className="link strong" onClick={() => setOpen(c.id)}>{c.name}</button><div className="under">{c.code}{c.pan && `, ${c.pan}`}</div></>],
        ['Agreement', (c) => { const now = c.agreements.find((a) => a.status === 'APPROVED'); return <>{now ? <Two top={`Fee ${percent(now.feeBp)}, ${now.replacementDays} days`} under={`Referrer ${percent(now.referralShareBp)}, client partner ${planText(now)}`} /> : 'None '}{c.agreements.some((a) => a.status === 'DRAFT') && <Badge value="DRAFT" />}</>; }],
        ['Jobs', (c) => c.jobs, 'num'], ['Introduced by', (c) => (c.owner ? <Two top={c.owner.name} under={c.owner.missed === 2 && !c.owner.noticeOn ? 'No follow-up for two quarters' : `Until ${day(c.owner.until)}`} /> : 'TeamLink')],
      ]} />{openId && <Client c={rows.find((c) => c.id === openId)} clients={rows} founder={founder} reload={load.reload} onClose={() => setOpen(null)} />}</>}</Loaded>}
    </Page>
  );
}

function Client({ c, clients, founder, reload, onClose }) {
  const [form, open] = useFormDialog(reload);
  const add = () => open({
    title: `Agreement with ${c.name}`, label: 'Send for approval', submit: (v) => postForm(`/staff/clients/${c.id}/agreements`, v), done: 'Saved. Another Super Admin must check it against the PDF.',
    intro: <p>Enter exactly what the client signed. New terms apply only to referrals sent after approval.</p>, initial: { signedOn: todayInput(), replacementDays: 90, paymentDays: 30, referralSharePercent: 20, capPlan: c.owner ? 'STEP' : 'NONE', capLevel: 1 },
    fields: [{ name: 'signedOn', label: 'Signed on', type: 'date', half: true }, { name: 'feePercent', label: 'Fee, % of yearly CTC', inputMode: 'decimal', half: true }, { name: 'replacementDays', label: 'Replacement period (days)', type: 'number', half: true, hint: '30 to 90' }, { name: 'paymentDays', label: 'Client pays within (days)', type: 'number', half: true },
      { name: 'referralSharePercent', label: 'Referrer share, % of fee', inputMode: 'decimal', half: true }, { name: 'capPlan', label: 'Client partner share', type: 'select', half: true, options: Object.entries(PLAN) },
      { name: 'capLevel', label: 'Level', type: 'select', when: (v) => v.capPlan === 'STEP', options: [[1, '1: 10%, then 5%, then 2.5%'], [2, '2: 15%, then 10%, then 5%'], [3, '3: 25%, then 15%, then 7.5%']] }, { name: 'capFlatPercent', label: 'Client partner, % of fee', inputMode: 'decimal', when: (v) => v.capPlan === 'FLAT' },
      { name: 'capDisclosure', type: 'checkbox', when: (v) => v.capPlan !== 'NONE', label: "The client's authorised signatory signed the partner disclosure" }, { name: 'capSignatory', label: 'Who signed it: name and position', when: (v) => v.capPlan !== 'NONE' && v.capDisclosure, hint: 'An authorised signatory, not HR.' },
      { name: 'exceptionReason', label: 'Reason for an unusual replacement period', type: 'textarea', when: (v) => v.replacementDays < 30 || v.replacementDays > 90 }, { name: 'file', label: 'Signed agreement (PDF)', type: 'file', accept: '.pdf' }],
  });
  return (
    <Dialog title={c.name} onClose={onClose} wide>{form}
      <dl><dt>Code</dt><dd>{c.code}</dd><dt>PAN</dt><dd>{c.pan ?? 'Not added'}</dd><dt>GSTIN</dt><dd>{c.gstin ?? 'Not added'}</dd>{c.contactName && <><dt>Contact</dt><dd>{[c.contactName, c.phone, c.email].filter(Boolean).join(', ')}</dd></>}{c.isGovernment && <><dt>Type</dt><dd>Government or public sector</dd></>}
        <dt>Introduced by</dt><dd>{c.owner ? `${c.owner.name} (${c.owner.code}), ${c.owner.since ? `client since ${day(c.owner.since)}` : 'not signed yet'}` : 'TeamLink'}</dd></dl>
      {c.owner?.missed === 2 && !c.owner.noticeOn && <div className="notice">{c.owner.name} recorded no payment follow-up for two quarters. {founder && <Act className="link" run={() => post(`/staff/clients/${c.id}/notice`)} done="Notice sent. The partner has 30 days." reload={reload}>Send a 30-day notice</Act>}</div>}
      {c.owner?.noticeOn && <div className="notice">Notice sent to {c.owner.name} on {day(c.owner.noticeOn)}.</div>}
      <ClientCare c={c} clients={clients} founder={founder} reload={reload} />
      {founder && <MarkTest type="clients" row={c} reload={reload} />}
      <h3>Agreements</h3>
      {c.agreements.length ? c.agreements.map((a) => <div className="bank" key={a.id}><div><strong>Version {a.version}: fee {percent(a.feeBp)}, replacement {a.replacementDays} days, payment in {a.paymentDays} days</strong><div className="under">Referrer {percent(a.referralShareBp)}, client partner {planText(a)}. {a.capSignatory && `Disclosure signed by ${a.capSignatory}. `}Signed {day(a.signedOn)}, entered by {a.enteredBy}. {a.exceptionReason && `Exception: ${a.exceptionReason}. `}<FileLink id={a.fileId}>Open PDF</FileLink></div></div><Badge value={a.status} />
        {a.status === 'DRAFT' && founder && (a.mine ? <span className="under">Another Super Admin must check</span> : <><Act className="btn small primary" run={() => post(`/staff/agreements/${a.id}/decide`, { approve: true })} done="Agreement approved." reload={reload}>It matches the PDF</Act><Act run={() => post(`/staff/agreements/${a.id}/decide`, { approve: false })} done="Agreement rejected." reload={reload}>Reject</Act></>)}</div>) : <p className="muted">None yet. Partners cannot see this client's jobs until an agreement is approved.</p>}
      <div className="actions"><button className="btn primary" onClick={add}>Add agreement</button></div>
    </Dialog>
  );
}

// ---- partners -------------------------------------------------------------------------------------------
const BANK = { PENDING: 'Check the name', CHECKED: 'To approve', VERIFIED: 'Approved' };
export function Partners() {
  const load = useLoad('/staff/partners');
  const can = useRole();
  const [id, setId] = useState(null);
  return (
    <Page title="Partners">{can(FOUNDER) && <EndingsWaiting reload={load.reload} />}
      <Loaded load={load}>{(rows) => <>
        <Table rows={rows} empty="No partners have registered yet." columns={[
          ['Partner', (p) => <><button className="link strong" onClick={() => setId(p.id)}>{p.name}</button><div className="under">{p.code}</div></>], ['Type', (p) => ROLE[p.role]], ['City', (p) => p.city],
          ['Referrals', (p) => p.referrals + p.leads, 'num'], ['Bank', (p) => (p.bank.length ? <Badge value={(p.bank.find((b) => b.status !== 'VERIFIED') ?? p.bank[0]).status} text={BANK[(p.bank.find((b) => b.status !== 'VERIFIED') ?? p.bank[0]).status]} /> : 'None')], ['Risk', (p) => <Badge value={p.risk.level} />],
          ['Status', (p) => <div className="row"><Badge value={p.status} />{p.openCase && <Badge value="RED" text={`Case ${p.openCase}`} />}</div>],
        ]} />
        {id && <Partner p={rows.find((r) => r.id === id)} money={can(MONEY)} founder={can(FOUNDER)} fraud={can(FRAUD)} reload={load.reload} onClose={() => setId(null)} />}
      </>}</Loaded>
    </Page>
  );
}
function Partner({ p, money, founder, fraud, reload, onClose }) {
  const [form, open] = useFormDialog(reload);
  const [seen, setSeen] = useState({});
  const show = (key, path) => async () => { const r = await post(path); setSeen((s) => ({ ...s, ...(r.gstin ? { gstin: r.gstin } : {}), [key]: r.pan ?? `${r.account} (${r.ifsc})` })); };
  const status = (to, title, danger) => open({ title, danger, label: title, fields: [note(danger ? 'Why?' : 'Note')], submit: (v) => post(`/staff/partners/${p.id}/status`, { status: to, ...v }) });
  const names = useNameChecks(p, reload);
  const bankDecide = (b, approve) => open({ title: approve ? 'Approve bank account' : 'Refuse bank account', danger: !approve, label: approve ? 'Approve' : 'Refuse', intro: approve && <p>Call {b.forNominee ? 'the nominee' : p.phone} first. If this replaces an older account, it can be paid only after 15 days.</p>, fields: [note(approve ? 'What did they confirm on the phone?' : 'Why?')], submit: (v) => post(`/staff/bank-accounts/${b.id}/decide`, { approve, ...v }) });
  return (
    <Dialog title={p.name} onClose={onClose} wide>{form}{names.form}
      <dl><dt>Code</dt><dd>{p.code}, {ROLE[p.role].toLowerCase()}</dd><dt>Phone</dt><dd>{p.phone}{p.phoneVerified && ', confirmed by SMS'}</dd><dt>Email</dt><dd>{p.email}</dd><dt>Date of birth</dt><dd>{day(p.dob)}</dd><dt>Status</dt><dd><Badge value={p.status} /> {p.statusNote}</dd><dt>Risk</dt><dd><Badge value={p.risk.level} /> {p.risk.score} points</dd><dt>Level</dt><dd>{TRUST[p.trust.level]}, {p.trust.clean} clean joinings</dd><dt>Photo</dt><dd>{p.photoId ? <FileLink id={p.photoId}>Open</FileLink> : 'Not added'}</dd>
        <dt>PAN</dt><dd>{seen.pan ?? (p.panLast4 ? `Ending ${p.panLast4}` : 'Not added')} {money && p.panLast4 && !seen.pan && <Act className="link" run={show('pan', `/staff/partners/${p.id}/pan`)}>Show</Act>} {p.panChecked ? '(checked)' : money && p.panLast4 && <button className="link" onClick={names.checkPan}>Check the name</button>}</dd><dt>GSTIN</dt><dd>{seen.gstin ?? p.gstin ?? 'Not registered'}</dd><dt>TDS</dt><dd>{p.tdsBp / 100}% {founder && <button className="link" onClick={() => open({ title: 'TDS rate', initial: { percent: p.tdsBp / 100 }, fields: [{ name: 'percent', label: 'TDS percent', inputMode: 'decimal', hint: 'Confirm the rate with your accountant.' }, { name: 'reason', label: 'Why?', type: 'textarea' }], submit: (v) => post(`/staff/partners/${p.id}/tds`, v), done: 'Saved. Another Super Admin must approve it on the Rates page.' })}>Change</button>}</dd></dl>
      <h3>Bank accounts</h3>
      {p.bank.length ? p.bank.map((b) => <div className="bank" key={b.id}><div><strong>{b.holder}{b.forNominee && ' (nominee)'}</strong><div className="under">{seen[b.id] ?? `Ending ${b.last4}, ${b.ifsc}`}{b.status === 'VERIFIED' && new Date(b.usableFrom) > new Date() && `. Can be paid from ${day(b.usableFrom)}`}</div></div><Badge value={b.status} text={BANK[b.status]} />
        {money && !seen[b.id] && <Act className="btn small" run={show(b.id, `/staff/bank-accounts/${b.id}/account`)}>Show number</Act>}
        {money && b.status === 'PENDING' && <button className="btn small primary" onClick={() => names.checkBank(b)}>Check the name</button>}
        {founder && b.status === 'CHECKED' && (b.iChecked ? <span className="under">Another Super Admin must approve</span> : <><button className="btn small primary" onClick={() => bankDecide(b, true)}>Approve</button><button className="btn small" onClick={() => bankDecide(b, false)}>Refuse</button></>)}</div>) : <p className="muted">None added.</p>}
      {names.list}
      {money && <p className="hint">Opening a PAN or account number is written to the audit log.</p>}
      <EndingPanel p={p} money={money} founder={founder} reload={reload} />
      <Connections partnerId={p.id} fraud={fraud} />
      {p.notices.length > 0 && <><h3>Notices</h3>{p.notices.map((n) => <p className="under" key={n.id}>{when(n.createdAt)}: {n.text} {n.reply ? <strong>Reply: {n.reply}</strong> : `Reply due ${day(n.replyBy)}.`}</p>)}</>}
      {founder && <MarkTest type="partners" row={p} reload={reload} />}
      {p.status === 'PENDING' && p.missing.length > 0 && <div className="notice">Still missing: {p.missing.join(', ')}.</div>}
      <div className="actions">
        {fraud && !['REJECTED', 'REMOVED'].includes(p.status) && <button className="btn" onClick={() => open({ title: `Notice to ${p.name}`, label: 'Send', intro: <p>The partner sees this on their home page and has 7 days to reply.</p>, fields: [{ name: 'text', label: 'What happened, and what is on hold?', type: 'textarea' }], submit: (v) => post(`/staff/partners/${p.id}/notices`, v), done: 'Notice sent.' })}>Send notice</button>}
        {founder && p.status === 'PENDING' && <><button className="btn" onClick={() => status('REJECTED', 'Reject partner', true)}>Reject</button>{!p.missing.length && <Act className="btn primary" run={() => post(`/staff/partners/${p.id}/status`, { status: 'ACTIVE' })} done="Partner is active." reload={reload}>Approve partner</Act>}</>}
        {founder && p.status === 'ACTIVE' && <button className="btn" onClick={() => status('SUSPENDED', 'Suspend partner', true)}>Suspend</button>}
        {founder && p.status === 'SUSPENDED' && <button className="btn" onClick={() => status('ACTIVE', 'Make active again')}>Make active again</button>}
      </div>
    </Dialog>
  );
}

// ---- finance ------------------------------------------------------------------------------------------------
const REASON = {
  PERIOD: (e) => `replacement period until ${day(e.holdUntil)}`, CONFIRMATION: () => 'client must confirm', HOLD: () => "waiting days for the partner's level", FROZEN: () => 'application frozen', DISPUTE: () => 'dispute open',
  SECOND: () => 'second commission on this position, the Super Admin must decide', TEST: () => 'marked as test, never paid', CASE: () => 'fraud case open', CLIENT_LINK: () => 'partner is linked to this client',
};
const LINE = { REVERSAL: 'Left early', CREDIT: 'Credit note', HELD_BACK: 'Kept back', RELEASE: 'Release on day 180', FORFEIT: 'Lost in a fraud case', RESTORED: 'Given back on appeal' };

export function Finance() {
  const load = useLoad('/staff/finance');
  const can = useRole();
  const founder = can(FOUNDER);
  const [tab, setTab] = useTab('runs');
  const [skipped, setSkipped] = useState([]);
  const [form, open] = useFormDialog(load.reload);
  const reason = { name: 'reason', label: 'Why?', type: 'textarea' };
  const invoice = (a) => open({ title: `Invoice for ${a.candidate}`, label: 'Record invoice', initial: { invoiceDate: todayInput() }, submit: (v) => post(`/staff/applications/${a.id}/invoice`, v), done: (r) => `${r.number} recorded.`,
    intro: <p>{a.client}. Fee {percent(a.feeBp)} of {rupees(a.offeredCtc)} is <strong>{rupees(Math.round((a.offeredCtc * a.feeBp) / 10_000))}</strong>, plus GST. <FileLink id={a.joiningProofId}>Joining proof</FileLink></p>, fields: [{ name: 'invoiceDate', label: 'Invoice date', type: 'date' }] });
  const receive = (i) => open({ title: `Payment for ${i.number}`, initial: { receivedOn: todayInput() }, submit: (v) => post(`/staff/invoices/${i.id}/payments`, v), done: 'Recorded. The Super Admin must match it with the bank statement.', intro: <p>{rupees(i.due)} is due.</p>,
    fields: [{ name: 'received', label: 'Received in the bank (₹)', inputMode: 'decimal', half: true }, { name: 'tds', label: 'TDS kept by the client (₹)', inputMode: 'decimal', half: true, optional: true }, { name: 'receivedOn', label: 'Date received', type: 'date', half: true }, { name: 'reference', label: 'Bank reference (UTR)', half: true }] });
  const credit = (i) => open({ title: `Reduce ${i.number}`, label: 'Ask for approval', intro: <p>If the client already paid, the same part of the commission is taken back.</p>, submit: (v) => post(`/staff/invoices/${i.id}/credits`, v), done: 'The Super Admin must approve it.', initial: { kind: 'CREDIT_NOTE' }, fields: [{ name: 'kind', label: 'What is it?', type: 'select', options: [['CREDIT_NOTE', 'Credit note'], ['REFUND', 'Refund to the client'], ['SET_OFF', 'Client kept it for another claim'], ['WRITE_OFF', 'Written off, will never be paid']] }, { name: 'amount', label: 'Amount with GST (₹)', inputMode: 'decimal' }, reason] });
  const pay = (r, p) => open({ title: `Pay ${p.partner.name}`, intro: <p>Transfer {rupees(p.net)} from your bank using the approved file, then enter the reference. The portal does not move money.</p>, label: 'Mark as paid', initial: { paidOn: todayInput() }, fields: [{ name: 'paidOn', label: 'Payment date', type: 'date', half: true }, { name: 'reference', label: 'Bank reference (UTR)', half: true }], submit: (v) => post(`/staff/payouts/${p.id}/pay`, v) });
  const sent = (r) => open({ title: 'Which file did you give to the bank?', label: 'Confirm', intro: <p>Attach the same file you uploaded to the bank. If anything in it was changed after approval, it is refused.</p>, fields: [{ name: 'file', label: 'File given to the bank', type: 'file', accept: '.csv' }], submit: (v) => postForm(`/staff/runs/${r.id}/sent`, v), done: 'It is the approved file. You can record the payments now.' });
  const remove = (r, p) => open({ title: `Take ${p.partner.name} out`, danger: true, label: 'Take out', intro: <p>{r.sentAt ? 'Do this only if the bank returned this payment.' : 'The rest of the run stays. If it was approved, it must be approved again.'}</p>, fields: [reason], submit: (v) => post(`/staff/payouts/${p.id}/remove`, v) });
  return (
    <Page title="Finance">{form}
      <Loaded load={load}>{(d) => <>
        {founder && <PositionReviews reload={load.reload} />}<Tabs value={tab} onChange={setTab} items={[['runs', 'Partner payments', d.runs.filter((r) => ['PREPARED', 'APPROVED'].includes(r.status)).length], ['invoices', 'Client invoices', d.toInvoice.length + d.invoices.filter((i) => i.payments.some((p) => !p.matched) || i.credits.some((c) => !c.approved)).length], ['commission', 'Commission']]} />
        {tab === 'runs' && <>
          <Section title="Partner balances" action={<Act className="btn primary" run={async () => setSkipped((await post('/staff/runs')).skipped)} done="Payment run prepared. The Super Admin must approve it." reload={load.reload}>Prepare this month's payments</Act>}>
            {skipped.length > 0 && <div className="notice">Left out: {skipped.join('; ')}.</div>}
            <Table rows={d.balances} rowKey={(b) => b.partner.id} empty="No commission yet." columns={[
              ['Partner', (b) => <Who p={b.partner} />], ['Risk', (b) => <Badge value={b.risk} />], ['Waiting', (b) => rupees(b.waiting), 'num'], ['Ready', (b) => <strong>{rupees(b.ready)}</strong>, 'num'], ['In a run', (b) => rupees(b.inPayout), 'num'], ['Paid', (b) => rupees(b.paid), 'num'], ['On hold because', (b) => (b.blocks.length ? <span className="blocked">{b.blocks.join('. ')}</span> : '–')],
            ]} /><p className="hint table-note">Partners are paid on the {d.payoutDay}th. Everything ready by the {d.cutoffDay}th is included.</p></Section>
          {d.runs.map((r) => <Section key={r.id} title={<>{r.number} <Badge value={r.status} text={r.status === 'APPROVED' ? 'To pay' : undefined} /></>} action={<div className="row">
            {r.status === 'PREPARED' && (!founder ? <span className="under">The Super Admin must approve</span> : r.iPrepared ? <span className="under">You prepared it, so another person must approve</span> : <ApproveRun run={r} reload={load.reload}>Approve {rupees(r.payouts.filter((p) => p.status !== 'CANCELLED').reduce((n, p) => n + p.net, 0))}</ApproveRun>)}
            {r.fileHash && <a className="btn" href={`/api/staff/runs/${r.id}/file`} download>Bank file</a>}
            {r.status === 'APPROVED' && !r.sentAt && !r.iApproved && <button className="btn primary" onClick={() => sent(r)}>Confirm the file you sent</button>}</div>}>
            <Table rows={r.payouts} empty="" columns={[
              ['Partner', (p) => <Two top={p.partner.name} under={`${p.number}, account ending ${p.bank.last4}`} />], ['For', (p) => p.lines.map((l) => l.candidate).join(', ')], ['Risk', (p) => <Badge value={p.risk} />], ['Commission', (p) => rupees(p.gross), 'num'], ['GST', (p) => rupees(p.gst), 'num'], ['TDS', (p) => rupees(-p.tds), 'num'], ['To pay', (p) => <strong>{rupees(p.net)}</strong>, 'num'],
              ['Status', (p) => <><Badge value={p.status} text={p.status === 'APPROVED' ? 'To pay' : undefined} /><div className="under">{p.status === 'PAID' ? `${day(p.paidOn)}, by ${p.paidBy}` : p.cancelReason}</div></>],
              ['', (p) => <div className="row">{p.status === 'APPROVED' && (r.iApproved ? <span className="under">Another person must pay</span> : r.sentAt && <button className="btn small primary" onClick={() => pay(r, p)}>Mark as paid</button>)}{['PREPARED', 'APPROVED'].includes(p.status) && <button className="btn small" onClick={() => remove(r, p)}>Take out</button>}</div>],
            ]} /><p className="hint table-note">Prepared by {r.preparedBy}{r.approvedBy && `, approved by ${r.approvedBy}`}. Payment day {day(r.runOn)}.{r.fileHash && <span className="hash"> File fingerprint {r.fileHash.slice(0, 16)}</span>}</p>
          </Section>)}</>}
        {tab === 'invoices' && <>
          <Section title="Joined, not invoiced yet"><Table rows={d.toInvoice} empty="Every joining is invoiced." columns={[['Candidate', (a) => <Two top={a.candidate} under={a.job} />], ['Client', (a) => a.client], ['Joined', (a) => day(a.joiningDate)], ['Yearly CTC', (a) => rupees(a.offeredCtc), 'num'], ['', (a) => <button className="btn small primary" onClick={() => invoice(a)}>Record invoice</button>]]} /></Section>
          <Section title="Invoices"><Table rows={d.invoices} empty="No invoices yet." columns={[
            ['Invoice', (i) => <Two top={<span className="nowrap">{i.number}</span>} under={i.due > 0 ? `Due ${day(i.dueOn)}` : day(i.invoiceDate)} />], ['Client', (i) => <Two top={i.client} under={`${i.candidate}, ${i.job}`} />], ['Fee', (i) => rupees(i.fee), 'num'], ['With GST', (i) => rupees(i.total), 'num'], ['Still due', (i) => <strong>{rupees(i.due)}</strong>, 'num'],
            ['Payments', (i) => <>{i.payments.map((p) => <div key={p.id} className="pay-line"><span>{rupees(p.amount)} on {day(p.receivedOn)}</span> {p.matched ? <Badge value="VERIFIED" text="On bank statement" /> : founder && !p.mine ? <Act className="btn small primary" run={() => post(`/staff/payments/${p.id}/match`)} done="Matched. Commission was added." reload={load.reload}>Found on bank statement</Act> : <Badge value="PENDING" text="Not matched yet" />}</div>)}
              {i.credits.map((c) => <div key={c.id} className="pay-line"><span>{c.number}: {rupees(-c.amount)}</span> {c.approved ? <Badge value="APPROVED" /> : founder && !c.mine ? <Act run={() => post(`/staff/credits/${c.id}/approve`)} done="Credit note approved." reload={load.reload}>Approve credit</Act> : <Badge value="DRAFT" />}</div>)}{i.followUps[0] && <div className="under">Follow-up {day(i.followUps[0].doneOn)}: {i.followUps[0].outcome}</div>}</>],
            ['', (i) => <div className="row">{i.due > 0 && <button className="btn small" onClick={() => receive(i)}>Record payment</button>}<button className="btn small" onClick={() => credit(i)}>Credit or write off</button></div>],
          ]} /></Section></>}
        {tab === 'commission' && <Table rows={d.entries} empty="No commission yet." columns={[
          ['Partner', (e) => <Who p={e.partner} />], ['Candidate', (e) => <Two top={e.candidate} under={e.application} />], ['How', (e) => LINE[e.type] ?? `${percent(e.rateBp)} of ${rupees(e.netFee)}`], ['Status', (e) => <><Badge value={e.state} />{e.state === 'WAITING' && <div className="under cap">{e.reasons.map((x) => REASON[x](e)).join(', ')}</div>}</>], ['Amount', (e) => rupees(e.amount), 'num'],
          ...(founder ? [['', (e) => e.canHoldBack && <button className="btn small" onClick={() => open({ title: 'Keep 20% back', intro: <p>For a partner with a risk alert. The money is released on day 180, or cancelled if {e.candidate} leaves before that.</p>, label: 'Keep back', fields: [reason], submit: (v) => post(`/staff/applications/${e.applicationId}/hold-back`, { partnerId: e.partner.id, ...v }) })}>Keep 20% back</button>]] : []),
        ]} />}
      </>}</Loaded>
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
        ['About', (d) => <Two top={d.about?.name} under={`${d.code}, ${d.about?.type.toLowerCase()}`} />], ['Raised by', (d) => <Who p={d.raisedBy} />], ['Owner now', (d) => (d.owner ? <Who p={d.owner} /> : 'TeamLink')], ['Their reason', (d) => <Two top={d.reason} under={d.appeal && `Appeal: ${d.appeal}`} />], ['What the system found', (d) => d.about?.found],
        ['Status', (d) => <><Badge value={d.late ? 'REJECTED' : d.status} text={d.late ? 'Late' : undefined} /><div className="under">{d.answerBy ? `Answer by ${day(d.answerBy)}` : d.resolution}</div></>], ['', (d) => d.canDecide && can(FRAUD) && <div className="row">{d.canUphold && <button className="btn small primary" onClick={() => decide(d, true)}>Uphold</button>}<button className="btn small" onClick={() => decide(d, false)}>Reject</button></div>],
      ]} />}</Loaded>
    </Page>
  );
}

const Signals = ({ rows }) => <ul className="signals">{rows.map((x) => <li key={x.id}><Badge value={x.points >= 35 ? 'RED' : x.points >= 20 ? 'AMBER' : 'NONE'} text={`${x.points} points`} /><div><strong>{x.title}</strong><span className="under">{x.partner && `${x.partner.name}. `}{x.evidence}. {when(x.createdAt)}</span></div></li>)}</ul>;
export function Fraud() {
  const load = useLoad('/staff/fraud');
  const [form, open] = useFormDialog(load.reload);
  const clear = (c) => open({ title: 'Clear this case', label: 'Clear', intro: <p>Payouts to this partner can continue.</p>, fields: [{ name: 'decision', label: 'What did you check, and why?', type: 'textarea' }], submit: (v) => post(`/staff/fraud/${c.id}/decide`, { confirmed: false, ...v }) });
  const notice = (c) => open({ title: `Ask ${c.partner.name}`, label: 'Send', intro: <p>Hear the partner before you decide. They have 7 days to reply.</p>, fields: [{ name: 'text', label: 'Which rule, what happened, and what is on hold?', type: 'textarea', hint: 'Never write who complained, or the limits our checks use.' }], submit: (v) => post(`/staff/partners/${c.partner.id}/notices`, v), done: 'Notice sent.' });
  return (
    <Page title="Fraud" action={<ScanButton reload={load.reload} />}>{form}
      <StaffAlerts refresh={load.data} />
      <Loaded load={load}>{(d) => <>
        <Section title="Cases">{d.cases.length ? d.cases.map((c) => <article className="card case" key={c.id}>
          <div className="section-head"><h3>{c.partner.name} <span className="under">{c.code}, {ROLE[c.partner.role].toLowerCase()}</span></h3><Badge value={c.status} text={c.status === 'OPEN' ? `${c.score} points${c.holdsAll ? ', payments on hold' : ', only these joinings on hold'}` : undefined} /></div>
          <Signals rows={c.signals} />
          {c.notices.map((n) => <p className="under" key={n.text}>Notice: {n.text} {n.reply ? <strong>Reply: {n.reply}</strong> : `Reply due ${day(n.replyBy)}.`}</p>)}
          {c.status === 'OPEN' ? <div className="actions"><button className="btn" onClick={() => notice(c)}>Ask the partner</button><button className="btn" onClick={() => clear(c)}>Clear</button><ConfirmCase c={c} reload={load.reload} /></div> : <p className="under">{c.decidedBy}, {when(c.decidedAt)}: {c.decision}</p>}
          <CaseOutcome c={c} reload={load.reload} />
        </article>) : <div className="empty">No fraud cases.</div>}</Section>
        <Section title="Other alerts">{d.signals.length ? <Signals rows={d.signals} /> : <div className="empty">No other alerts.</div>}</Section>
      </>}</Loaded>
    </Page>
  );
}

// ---- TeamLink's own contacts --------------------------------------------------------------------------------------
export function Contacts() {
  const [form, open] = useFormDialog();
  return (
    <Page title="TeamLink contacts" action={<button className="btn primary" onClick={() => open({ title: 'Add contacts', label: 'Add', fields: [{ name: 'rows', label: 'One person per line: phone, email, last contact date', type: 'textarea', hint: 'Example: 9876543210, name@example.com, 2026-12-20' }], submit: (v) => post('/staff/internal-contacts', v), done: (x) => `${x.added} added, ${x.skipped} lines skipped.` })}>Add contacts</button>}>{form}
      <div className="card narrow"><p>Add the people TeamLink recruiters have already spoken to. For 180 days after the last contact, no partner can claim them.</p><p className="muted">Export phone, email and last contact date from TeamLink and paste them here, once a day or once a week. Only these three details are kept.</p></div>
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
  return <Loaded load={load}>{(rows) => <Table rows={rows.map((r, i) => ({ ...r, id: i }))} empty="Nothing to show yet." columns={Object.keys(rows[0] ?? {}).map((h) => [h, (r) => (h === 'Role' ? ROLE[r[h]] : h === 'Trust' ? TRUST[r[h]] : h === 'Status' ? <Badge value={r[h]} /> : show(h, r[h])), typeof rows[0][h] === 'number' ? 'num' : undefined])} />}</Loaded>;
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

const OWN_PASSWORD = { name: 'password', label: 'Your own password', type: 'password', autoComplete: 'current-password' };
export function Users() {
  const load = useLoad('/staff/users');
  const { me } = useOutletContext();
  const [form, open] = useFormDialog(load.reload);
  const [temp, setTemp] = useState(null);
  const add = () => open({ title: 'Add staff', label: 'Create login', submit: (v) => post('/staff/users', v), after: (r) => setTemp(r.temporaryPassword), fields: [
    { name: 'name', label: 'Full name' }, { name: 'email', label: 'Work email', type: 'email', half: true }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true }, { name: 'role', label: 'Role', type: 'select', options: ['RECRUITER', 'FINANCE', 'FRAUD_REVIEWER', 'SUPER_ADMIN'].map((r) => [r, ROLE[r]]) },
    { name: 'salaryAccount', label: 'Salary account number', optional: true, hint: 'Kept only as a fingerprint, to catch a partner being paid into an employee account.' }, { name: 'pan', label: 'PAN', optional: true, hint: 'Also kept only as a fingerprint, so no partner can use it.' }, OWN_PASSWORD] });
  return (
    <Page title="Staff" action={<button className="btn primary" onClick={add}>Add staff</button>}>{form}
      {temp && <Dialog title="Temporary password" onClose={() => setTemp(null)}><p>Give this to the person yourself. It is shown only once and works for 3 days. They choose a new one when they sign in.</p><div className="linkbox"><code>{temp}</code><Copy text={temp} label="Copy" /></div></Dialog>}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="" columns={[
        ['Name', (u) => <Two top={u.name} under={u.email} />], ['Role', (u) => ROLE[u.role]], ['Two-step', (u) => (u.twoStep ? 'On' : 'Off')], ['Relatives declared', (u) => u.relatives.map((x) => `${x.name} (${x.relation.toLowerCase()})`).join(', ') || 'None'], ['Last sign-in', (u) => when(u.lastLoginAt) || 'Never'], ['Status', (u) => <Badge value={u.status} />],
        ['', (u) => <div className="row"><button className="btn small" onClick={() => open({ title: `Relative of ${u.name}`, intro: <p>A relative cannot be a partner. Their phone number will be blocked at registration.</p>, fields: [{ name: 'name', label: 'Name', half: true }, { name: 'relation', label: 'Relation', half: true }, { name: 'phone', label: 'Mobile number', type: 'tel' }], submit: (v) => post(`/staff/users/${u.id}/relatives`, v) })}>Add relative</button>{u.id !== me.id && <><button className="btn small" onClick={() => open({ title: `Reset ${u.name}'s sign-in`, label: 'Reset', danger: true, intro: <p>This signs them out and clears their password and two-step sign-in. Speak to them first, so you know the request is theirs.</p>, fields: [{ name: 'reason', label: 'Why?' }, OWN_PASSWORD], submit: (v) => post(`/staff/users/${u.id}/reset`, v), after: (r) => setTemp(r.temporaryPassword) })}>Reset sign-in</button>
          <Act run={() => post(`/staff/users/${u.id}/status`, { status: u.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' })} done="Saved." reload={load.reload}>{u.status === 'ACTIVE' ? 'Switch off' : 'Switch on'}</Act></>}</div>],
      ]} />}</Loaded>
      <Employees />
    </Page>
  );
}
