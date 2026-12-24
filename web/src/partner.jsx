import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { day, post, postForm, put, rupees, useLoad, when } from './api.js';
import { PasswordForm, TwoStepSetup } from './auth.jsx';
import { Badge, Copy, Dialog, EarningsNote, Loaded, Page, percent, Section, Stat, Table, TRUST, Two, useFormDialog, useToast } from './ui.jsx';

const SENDERS = ['FR', 'CR', 'CORP'];
export const partnerMenu = [
  { to: '/partner', label: 'Home', end: true }, { to: '/partner/jobs', label: 'Jobs', roles: SENDERS }, { to: '/partner/referrals', label: 'My candidates', roles: SENDERS },
  { to: '/partner/leads', label: 'My clients', roles: ['CAP'] }, { to: '/partner/invoices', label: 'Client payments', roles: ['CAP'] }, { to: '/partner/earnings', label: 'Earnings' }, { to: '/partner/disputes', label: 'Disputes' }, { to: '/partner/profile', label: 'Profile' },
];

const STAGES = [['WAITING', 'Waiting for their yes'], ['NEW', 'Agreed'], ['SCREENING', 'Screening'], ['INTERVIEW', 'With the client'], ['SELECTED', 'Selected'], ['JOINED', 'Joined']];

export function PartnerHome() {
  const { me } = useOutletContext();
  const load = useLoad('/partner/home');
  const [dialog, open] = useFormDialog(load.reload);
  const reply = (n) => open({ title: 'Reply to TeamLink', intro: <p>{n.text}</p>, label: 'Send', fields: [{ name: 'reply', label: 'Your reply', type: 'textarea' }], submit: (v) => post(`/partner/notices/${n.id}/reply`, v), done: 'Reply sent.' });
  return (
    <Page title={`Hello, ${me.name.split(' ')[0]}`} action={me.partnerStatus === 'ACTIVE' && (me.role === 'CAP' ? <Link className="btn primary" to="/partner/leads">Introduce a company</Link> : <Link className="btn primary" to="/partner/jobs">Refer a candidate</Link>)}>
      {dialog}<Loaded load={load}>{(h) => {
        const needs = [h.needs.photo && h.status === 'PENDING' && 'your photo', h.needs.tax && 'PAN', h.needs.bank && 'bank account'].filter(Boolean);
        return <>
        {h.notices.map((n) => <div className="notice bad" key={n.id}>{n.text} <button className="link" onClick={() => reply(n)}>Reply by {day(n.replyBy)}</button></div>)}
        {h.status === 'PENDING' && <div className="notice">TeamLink is checking your account. {needs.length ? <>Still needed: {needs.join(', ')}. <Link to="/partner/profile">Add now</Link></> : 'We will switch it on soon.'}</div>}
        {h.status === 'SUSPENDED' && <div className="notice bad">Your account is on hold. Contact TeamLink.</div>}
        {h.status === 'ACTIVE' && needs.length > 0 && <div className="notice">Needed before we can pay you: {needs.join(', ')}. <Link to="/partner/profile">Add now</Link></div>}
        <div className="stats"><Stat label="Waiting" value={rupees(h.money.waiting)} note="Replacement period or client payment pending" /><Stat label="Next payment" value={rupees(h.money.ready)} note="Paid on the 10th" /><Stat label="Paid to you" value={rupees(h.money.paid)} tone="lead" /><Stat label="Your level" value={TRUST[h.trust.level]} note={h.trust.holdDays ? `${h.trust.holdDays} extra days before payment` : 'No extra waiting'} /></div>
        <Section title={me.role === 'CAP' ? 'Companies you introduced' : 'Your candidates now'}>
          <div className="steps">{(me.role === 'CAP' ? [['SUBMITTED', 'Under review'], ['ACCEPTED', 'Protected for you'], ['SIGNED', 'Signed'], ['REJECTED', 'Not credited']] : STAGES).map(([k, label]) => <div key={k}><strong>{(me.role === 'CAP' ? h.leads : h.stages)[k] ?? 0}</strong><span>{label}</span></div>)}</div>
        </Section>
      </>;
      }}</Loaded>
    </Page>
  );
}

const personFields = (j, needFile) => [
  { name: 'name', label: 'Full name' }, { name: 'dob', label: 'Date of birth', type: 'date', half: true }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true }, { name: 'email', label: 'Email', type: 'email', half: true },
  { name: 'city', label: 'City', half: true, optional: true }, { name: 'experience', label: 'Experience', half: true, optional: true }, { name: 'councilNo', label: 'Council registration number', half: true, optional: true, hint: 'Nurses and doctors' },
  { name: 'file', label: 'Resume (PDF or Word)', type: 'file', accept: '.pdf,.docx', optional: !needFile }, { name: 'note', label: 'Note for TeamLink', type: 'textarea', optional: true },
  { name: 'spoken', type: 'checkbox', label: 'I spoke to this person, they agreed to be referred, and I took no money from them.' },
  { name: 'accept', type: 'checkbox', label: `I accept about ${rupees(j.estimate)}, paid only if they join, complete ${j.replacementDays} days, and the client pays TeamLink.` },
];

export function PartnerJobs() {
  const { me } = useOutletContext();
  const load = useLoad('/partner/jobs');
  const [dialog, open] = useFormDialog();
  return (
    <Page title="Jobs">{dialog}
      <Loaded load={load}>{(jobs) => jobs.length ? <><div className="jobs">{jobs.map((j) => (
        <article key={j.id} className="card">
          <h2>{j.title}</h2><p className="muted">{[j.location, j.experience].filter(Boolean).join(' · ')}</p>
          <p>{rupees(j.ctcFrom)} to {rupees(j.ctcTo)} a year</p>{j.description && <p className="clip muted">{j.description}</p>}
          <div className="offer"><strong>You earn about {rupees(j.estimate)}</strong><span>After {j.replacementDays} days in the job, and once the client has paid</span></div>
          <div className="card-foot"><span className="under">{j.openings} {j.openings === 1 ? 'opening' : 'openings'}</span><button className="btn primary small" onClick={() => open({ title: `Refer for ${j.title}`, fields: personFields(j, me.role !== 'CR'), label: 'Send', submit: (v) => postForm('/partner/referrals', { ...v, jobId: j.id }), done: (r) => `${r.message} (${r.code})` })}>Refer someone</button></div>
        </article>))}</div><div className="table-note"><EarningsNote /></div></> : <div className="empty">No jobs are shared with you right now.</div>}</Loaded>
    </Page>
  );
}

const disputeForm = (subject) => ({
  title: 'Raise a dispute', label: 'Send dispute', fields: [{ name: 'reason', label: 'Why should you be credited?', type: 'textarea', hint: 'Say when and how you first spoke to them.' }],
  intro: <p>TeamLink will look at the records and answer you in writing.</p>, submit: (v) => post('/partner/disputes', { ...v, ...subject }), done: (r) => r.message,
});

export function PartnerReferrals() {
  const load = useLoad('/partner/referrals');
  const [dialog, open] = useFormDialog(load.reload);
  return (
    <Page title="My candidates" action={<Link className="btn primary" to="/partner/jobs">Refer a candidate</Link>}>{dialog}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="You have not referred anyone yet." columns={[
        ['Candidate', (r) => <Two top={r.name} under={r.code} />], ['Job', (r) => <Two top={r.job} under={r.client} />], ['Sent', (r) => when(r.sentAt)],
        ['Status', (r) => <Badge value={r.stage ?? (r.waiting ? 'WAITING' : 'CANCELLED')} text={r.status} />], ['Fixed terms', (r) => <Two top={`About ${rupees(r.estimate)}`} under={`After ${r.replacementDays} days`} />],
        ['', (r) => r.canDispute && <button className="link" onClick={() => open(disputeForm({ submissionId: r.id }))}>I disagree</button>],
      ]} />}</Loaded>
    </Page>
  );
}

const LEAD = { SUBMITTED: 'Under review', ACCEPTED: 'Protected for you', REJECTED: 'Not credited' };
export function PartnerLeads() {
  const load = useLoad('/partner/leads');
  const [dialog, open] = useFormDialog(load.reload);
  const add = () => open({ title: 'Introduce a company', label: 'Send', submit: (v) => post('/partner/leads', v), done: (r) => `${r.message} (${r.code})`, fields: [
    { name: 'companyName', label: 'Legal name of the company' }, { name: 'contactName', label: 'Decision maker', half: true }, { name: 'phone', label: 'Their mobile number', type: 'tel', half: true },
    { name: 'email', label: 'Their email', type: 'email', half: true, optional: true }, { name: 'city', label: 'City', half: true, optional: true },
    { name: 'pan', label: 'Company PAN', half: true, optional: true, hint: 'PAN or GSTIN is needed.' }, { name: 'gstin', label: 'GSTIN', half: true, optional: true }, { name: 'domain', label: 'Website' }, { name: 'relationship', label: 'How do you know this person?', type: 'textarea' },
  ] });
  return (
    <Page title="My clients" action={<button className="btn primary" onClick={add}>Introduce a company</button>}>{dialog}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="You have not introduced a company yet." columns={[
        ['Company', (r) => <Two top={r.companyName} under={r.code} />], ['Contact', (r) => r.contactName], ['Sent', (r) => when(r.createdAt)],
        ['Status', (r) => <><Badge value={r.status} text={LEAD[r.status]} />{r.meetingBy && <div className="under">Client meeting needed by {day(r.meetingBy)}</div>}</>],
        ['Yours until', (r) => (r.protectedUntil ? day(r.protectedUntil) : '–')], ['Joinings', (r) => r.joinings, 'num'],
        ['', (r) => r.canDispute && <button className="link" onClick={() => open(disputeForm({ leadId: r.id }))}>I disagree</button>],
      ]} />}</Loaded>
    </Page>
  );
}

const HOW = [['CALL', 'Phone call'], ['EMAIL', 'Email'], ['VISIT', 'Visit']];
export function PartnerInvoices() {
  const load = useLoad('/partner/invoices');
  const [dialog, open] = useFormDialog(load.reload);
  const add = (i) => open({ title: `Follow-up on ${i.number}`, submit: (v) => post(`/partner/invoices/${i.id}/follow-ups`, v), done: 'Follow-up saved.', intro: <p>Ask the client to pay into TeamLink's bank account only. Never accept cash or a cheque.</p>,
    fields: [{ name: 'how', label: 'How did you contact them?', type: 'select', options: HOW }, { name: 'outcome', label: 'Who did you speak to, and what did they say?', type: 'textarea' }] });
  return (
    <Page title="Client payments">{dialog}
      <p className="muted">Reminders come on the due date, and 7, 15 and 30 days after it. Two quarters without a follow-up can stop your commission on a client.</p>
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="No invoices for your clients yet." columns={[
        ['Client', (i) => <Two top={i.client} under={i.number} />], ['Due on', (i) => <Two top={day(i.dueOn)} under={i.daysLate > 0 && `${i.daysLate} days late`} />], ['Still to pay', (i) => rupees(i.due), 'num'],
        ['Your last follow-up', (i) => (i.followUps[0] ? <Two top={day(i.followUps[0].doneOn)} under={i.followUps[0].outcome} /> : 'None')], ['Next reminder', (i) => (i.due === 0 ? <Badge value="PAID" /> : i.next ? day(i.next) : '–')],
        ['', (i) => i.due > 0 && <button className="btn small" onClick={() => add(i)}>Add follow-up</button>],
      ]} />}</Loaded>
    </Page>
  );
}

export function PartnerDisputes() {
  const load = useLoad('/partner/disputes');
  const [dialog, open] = useFormDialog(load.reload);
  const appeal = (d) => open({ title: `Appeal ${d.code}`, label: 'Send appeal', intro: <p>A different person at TeamLink decides an appeal. You can appeal once.</p>, fields: [{ name: 'appeal', label: 'Why is the decision wrong?', type: 'textarea' }], submit: (v) => post(`/partner/disputes/${d.id}/appeal`, v), done: 'Appeal sent.' });
  return (
    <Page title="Disputes">{dialog}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="You have no disputes. If someone was not credited to you, open them in your list and choose “I disagree”." columns={[
        ['Dispute', (d) => <Two top={d.code} under={when(d.createdAt)} />], ['Your reason', (d) => d.reason], ['Status', (d) => <Badge value={d.status} />], ['Decision', (d) => d.resolution ?? '–'], ['', (d) => d.canAppeal && <button className="btn small" onClick={() => appeal(d)}>Appeal</button>],
      ]} />}</Loaded>
    </Page>
  );
}

const WHY = { PERIOD: (e) => `replacement period until ${day(e.holdUntil)}`, CONFIRMATION: () => 'client must confirm the person is still there', HOLD: () => 'extra waiting days for your level', REVIEW: () => 'under review' };
const KIND = { REVERSAL: 'Cancelled: left inside the replacement period', CREDIT: 'Taken back: the client got a credit note', HELD_BACK: 'Kept back until day 180', RELEASE: 'Kept back amount, released on day 180' };
export function PartnerEarnings() {
  const load = useLoad('/partner/earnings');
  const why = (e) => [KIND[e.type] ?? `${percent(e.rateBp)} of ${rupees(e.netFee)} received on ${day(e.receivedOn)}`, ...(e.state === 'WAITING' ? e.reasons.map((r) => WHY[r](e)) : [])].join('; ');
  return (
    <Page title="Earnings">
      <Loaded load={load}>{(d) => <>
        <Section title="Commission"><Table rows={d.entries} empty="Commission appears here when the client's payment reaches TeamLink." columns={[
          ['For', (e) => <Two top={e.label} under={why(e)} />], ['Status', (e) => <Badge value={e.state} />], ['Earliest payment', (e) => (e.payDay ? day(e.payDay) : '–')], ['Amount', (e) => rupees(e.amount), 'num'],
        ]} /></Section>
        <Section title="Payments"><Table rows={d.payouts} empty="No payments yet." columns={[
          ['Payment', (p) => <Two top={<span className="nowrap">{p.number}</span>} under={p.status === 'PAID' ? `${day(p.paidOn)}, ref ${p.reference}` : `${day(p.runOn)}, to account ending ${p.account}`} />], ['Status', (p) => <Badge value={p.status === 'PAID' ? 'PAID' : 'WAITING'} text={p.status === 'PAID' ? 'Paid' : 'Being processed'} />],
          ['Commission', (p) => rupees(p.gross), 'num'], ['GST', (p) => rupees(p.gst), 'num'], ['TDS', (p) => rupees(-p.tds), 'num'], ['You receive', (p) => <strong>{rupees(p.net)}</strong>, 'num'],
        ]} /></Section>
        <div className="table-note"><EarningsNote /></div>
      </>}</Loaded>
    </Page>
  );
}

const Rate = ({ p }) => ({
  CAP: <p>Set in each client's agreement, and fixed for each joining by the year in which the person joins. See Earnings for each rate used.</p>,
  CR: <p>Shown in rupees on each job. It is fixed when you send someone.</p>,
  CORP: <p>{percent(p.shares.corporate)} of the fee the client pays.</p>,
  FR: <p>{percent(p.shares.sourcing)} of the fee the client pays, or {percent(p.shares.fullCycle)} when you handle everything up to joining. {p.shares.slabs.map((s) => `From your ${s.from}th joining in 90 days, sourcing pays ${percent(p.shares.sourcing + s.addBp)}.`).join(' ')}</p>,
})[p.role];

export function PartnerProfile() {
  const load = useLoad('/partner/profile');
  const { reloadMe } = useOutletContext();
  const toast = useToast();
  const [panel, setPanel] = useState(null);
  const [dialog, open] = useFormDialog(load.reload);
  const tax = (p) => open({ title: 'Tax details', initial: { gstin: p.gstin ?? '' }, submit: (v) => put('/partner/profile/tax', v), fields: [{ name: 'pan', label: 'PAN' }, { name: 'gstin', label: 'GSTIN', optional: true, hint: 'Only if you are registered for GST.' }] });
  const bank = (p) => open({
    title: p.bank.current ? 'Change bank account' : 'Add bank account', label: 'Submit', submit: (v) => post('/partner/profile/bank', v), done: 'Received. TeamLink will check this account.',
    intro: p.bank.current && <p>TeamLink will call you, and a new account is used only after {p.bank.holdDays} days. This protects you if someone gets into your login.</p>,
    fields: [{ name: 'holder', label: 'Account holder name', hint: 'It must be your own account, with the same name as your PAN.' }, { name: 'account', label: 'Account number', inputMode: 'numeric', half: true }, { name: 'accountAgain', label: 'Account number again', inputMode: 'numeric', half: true }, { name: 'ifsc', label: 'IFSC' }, { name: 'password', label: 'Your portal password', type: 'password', autoComplete: 'current-password' }],
  });
  const photo = () => open({ title: 'Your photo', label: 'Send', intro: <p>Take a clear photo of your face now. TeamLink compares it with your ID.</p>, fields: [{ name: 'file', label: 'Photo (JPG or PNG)', type: 'file', accept: 'image/jpeg,image/png' }], submit: (v) => postForm('/partner/profile/photo', v), done: 'Photo received.' });
  const close = () => setPanel(null);
  return (
    <Page title="Profile">{dialog}
      {panel === 'password' && <Dialog title="Change password" onClose={close}><PasswordForm area="partner" onDone={() => { close(); toast('Password changed. Other devices were signed out.'); }} /></Dialog>}
      {panel === 'twostep' && <Dialog title="Two-step sign-in" onClose={close}><TwoStepSetup area="partner" onDone={() => { close(); toast('Two-step sign-in is on.'); load.reload(); reloadMe(); }} /></Dialog>}
      <Loaded load={load}>{(p) => <div className="profile">
        {p.referralLink && <div className="card span"><h2>Your referral link</h2><p className="muted">Share it on WhatsApp. Anyone who applies through it is credited to you.</p><div className="linkbox"><code>{p.referralLink}</code><Copy text={p.referralLink} /></div></div>}
        <div className="card"><h2>You</h2><dl><dt>Partner ID</dt><dd>{p.code}</dd><dt>Status</dt><dd><Badge value={p.status} /> {p.statusNote}</dd><dt>Phone</dt><dd>{p.phone}</dd><dt>Email</dt><dd>{p.email}</dd><dt>Photo</dt><dd>{p.photo ? 'Received' : 'Not added'}</dd></dl>{p.status === 'PENDING' && <button className="btn small" onClick={photo}>{p.photo ? 'Replace photo' : 'Add photo'}</button>}<p className="hint">To correct your name, phone or email, contact TeamLink.</p></div>
        <div className="card"><h2>Your commission</h2><Rate p={p} /><p className="hint">Your level is {TRUST[p.trust.level]}: {p.trust.holdDays ? `${p.trust.holdDays} extra days after the replacement period` : 'no extra waiting'}. Joinings paid without a problem: {p.trust.clean}.</p></div>
        <div className="card"><h2>Your ID page</h2><p className="muted">Candidates and companies can check that you are a real TeamLink partner.</p><div className="linkbox"><code>{p.verifyLink}</code><Copy text={p.verifyLink} /></div></div>
        <div className="card"><h2>Tax details</h2><dl><dt>PAN</dt><dd>{p.panLast4 ? `Ending ${p.panLast4}` : 'Not added'}</dd><dt>GSTIN</dt><dd>{p.gstin ?? 'Not added'}</dd></dl>{(!p.panLast4 || p.status === 'PENDING') && <button className="btn small" onClick={() => tax(p)}>{p.panLast4 ? 'Change' : 'Add PAN'}</button>}</div>
        <div className="card"><h2>Bank account</h2><dl><dt>Paid into</dt><dd>{p.bank.current ? `${p.bank.current.holder}, ending ${p.bank.current.last4}` : 'Not approved yet'}</dd>{p.bank.waiting && <><dt>Being checked</dt><dd>Ending {p.bank.waiting.last4}</dd></>}{p.bank.current && new Date(p.bank.current.usableFrom) > new Date() && <><dt>In use from</dt><dd>{when(p.bank.current.usableFrom)}</dd></>}</dl><button className="btn small" onClick={() => bank(p)}>{p.bank.current ? 'Change' : 'Add bank account'}</button></div>
        <div className="card"><h2>Security</h2><dl><dt>Two-step sign-in</dt><dd>{p.twoStep ? 'On' : 'Off'}</dd></dl><div className="row">{!p.twoStep && <button className="btn small" onClick={() => setPanel('twostep')}>Turn on</button>}<button className="btn small" onClick={() => setPanel('password')}>Change password</button></div></div>
      </div>}</Loaded>
    </Page>
  );
}
