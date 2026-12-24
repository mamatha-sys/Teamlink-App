import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { day, post, postForm, put, rupees, useLoad, when } from './api.js';
import { PasswordForm, TwoStepSetup } from './auth.jsx';
import { Badge, Copy, Dialog, Loaded, Page, Section, Stat, Table, Two, useFormDialog, useToast } from './ui.jsx';

export const partnerMenu = [
  { to: '/partner', label: 'Home', end: true }, { to: '/partner/jobs', label: 'Jobs', roles: ['FR', 'CR'] }, { to: '/partner/referrals', label: 'My candidates', roles: ['FR', 'CR'] },
  { to: '/partner/leads', label: 'My clients', roles: ['CAP'] }, { to: '/partner/earnings', label: 'Earnings' }, { to: '/partner/profile', label: 'Profile' },
];

const STAGES = [['NEW', 'Received'], ['SCREENING', 'Screening'], ['INTERVIEW', 'Interview'], ['SELECTED', 'Selected'], ['JOINED', 'Joined']];

export function PartnerHome() {
  const { me } = useOutletContext();
  const load = useLoad('/partner/home');
  return (
    <Page title={`Hello, ${me.name.split(' ')[0]}`} action={me.partnerStatus === 'ACTIVE' && (me.role === 'CAP' ? <Link className="btn primary" to="/partner/leads">Introduce a company</Link> : <Link className="btn primary" to="/partner/jobs">Refer a candidate</Link>)}>
      <Loaded load={load}>{(h) => <>
        {h.status === 'PENDING' && <div className="notice">TeamLink is checking your account. {h.needs.tax || h.needs.bank ? 'Add your details meanwhile, so we can finish faster.' : 'We will switch it on soon.'}</div>}
        {h.status === 'SUSPENDED' && <div className="notice bad">Your account is on hold. Contact TeamLink.</div>}
        {(h.needs.tax || h.needs.bank) && <div className="notice">Still needed before we can pay you: {[h.needs.tax && 'PAN', h.needs.bank && 'bank account'].filter(Boolean).join(' and ')}. <Link to="/partner/profile">Add now</Link></div>}
        <div className="stats"><Stat label="Waiting" value={rupees(h.money.waiting)} note="Client payment or guarantee pending" /><Stat label="Ready to be paid" value={rupees(h.money.ready)} /><Stat label="Paid to you" value={rupees(h.money.paid)} tone="lead" /></div>
        <Section title={me.role === 'CAP' ? 'Companies you introduced' : 'Your candidates now'}>
          <div className="steps">{(me.role === 'CAP' ? [['SUBMITTED', 'Under review'], ['ACCEPTED', 'Accepted'], ['REJECTED', 'Not credited']] : STAGES).map(([k, label]) => <div key={k}><strong>{(me.role === 'CAP' ? h.leads : h.stages)[k] ?? 0}</strong><span>{label}</span></div>)}</div>
        </Section>
      </>}</Loaded>
    </Page>
  );
}

const personFields = (needFile) => [
  { name: 'name', label: 'Full name' }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true }, { name: 'email', label: 'Email', type: 'email', half: true },
  { name: 'city', label: 'City', half: true, optional: true }, { name: 'experience', label: 'Experience', half: true, optional: true },
  { name: 'file', label: 'Resume (PDF or Word)', type: 'file', accept: '.pdf,.docx', optional: !needFile }, { name: 'note', label: 'Note for TeamLink', type: 'textarea', optional: true },
  { name: 'consent', type: 'checkbox', label: 'This person knows I am sharing their details. TeamLink will ask them to confirm.' },
];

export function PartnerJobs() {
  const { me } = useOutletContext();
  const load = useLoad('/partner/jobs');
  const [dialog, open] = useFormDialog();
  return (
    <Page title="Jobs">{dialog}
      <Loaded load={load}>{(jobs) => jobs.length ? <div className="jobs">{jobs.map((j) => (
        <article key={j.id} className="card">
          <h2>{j.title}</h2><p className="muted">{[j.client, j.location, j.experience].filter(Boolean).join(' · ')}</p>
          {j.salary && <p className="strong">{j.salary}</p>}{j.description && <p className="clip">{j.description}</p>}
          <div className="card-foot"><span className="under">{j.openings} {j.openings === 1 ? 'opening' : 'openings'}</span><button className="btn primary small" onClick={() => open({ title: `Refer for ${j.title}`, fields: personFields(me.role === 'FR'), label: 'Send', submit: (v) => postForm('/partner/referrals', { ...v, jobId: j.id }), done: (r) => `${r.message} (${r.code})` })}>Refer someone</button></div>
        </article>))}</div> : <div className="empty">No jobs are shared with you right now.</div>}</Loaded>
    </Page>
  );
}

const disputeForm = (subject) => ({
  title: 'Raise a dispute', label: 'Send dispute', fields: [{ name: 'reason', label: 'Why should you be credited?', type: 'textarea', hint: 'Say when and how you first spoke to them.' }],
  submit: (v) => post('/partner/disputes', { ...v, ...subject }), done: (r) => r.message,
});

export function PartnerReferrals() {
  const load = useLoad('/partner/referrals');
  const [dialog, open] = useFormDialog(load.reload);
  return (
    <Page title="My candidates" action={<Link className="btn primary" to="/partner/jobs">Refer a candidate</Link>}>{dialog}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="You have not referred anyone yet." columns={[
        ['Candidate', (r) => <Two top={r.name} under={r.code} />], ['Job', (r) => r.job], ['Sent', (r) => when(r.createdAt)],
        ['Status', (r) => <Badge value={r.stage ?? 'CANCELLED'} text={r.status} />],
        ['', (r) => r.canDispute && <button className="link" onClick={() => open(disputeForm({ submissionId: r.id }))}>I disagree</button>],
      ]} />}</Loaded>
    </Page>
  );
}

export function PartnerLeads() {
  const load = useLoad('/partner/leads');
  const [dialog, open] = useFormDialog(load.reload);
  const add = () => open({ title: 'Introduce a company', label: 'Send', submit: (v) => post('/partner/leads', v), done: (r) => `${r.message} (${r.code})`, fields: [
    { name: 'companyName', label: 'Company name' }, { name: 'contactName', label: 'Contact person', half: true }, { name: 'phone', label: 'Their mobile number', type: 'tel', half: true },
    { name: 'email', label: 'Their email', type: 'email', half: true, optional: true }, { name: 'city', label: 'City', half: true, optional: true },
    { name: 'gstin', label: 'GSTIN', half: true, optional: true }, { name: 'domain', label: 'Website', half: true, optional: true }, { name: 'note', label: 'What are they hiring for?', type: 'textarea', optional: true },
  ] });
  return (
    <Page title="My clients" action={<button className="btn primary" onClick={add}>Introduce a company</button>}>{dialog}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="You have not introduced a company yet." columns={[
        ['Company', (r) => <Two top={r.companyName} under={r.code} />], ['Contact', (r) => r.contactName], ['Sent', (r) => when(r.createdAt)],
        ['Status', (r) => <Badge value={{ 'Under review': 'SUBMITTED', Accepted: 'ACCEPTED' }[r.status] ?? 'CANCELLED'} text={r.status} />],
        ['Yours until', (r) => (r.protectedUntil ? day(r.protectedUntil) : '–')], ['Joinings', (r) => r.joinings, 'num'],
        ['', (r) => r.canDispute && <button className="link" onClick={() => open(disputeForm({ leadId: r.id }))}>I disagree</button>],
      ]} />}</Loaded>
    </Page>
  );
}

const WHY = { CLIENT_NOT_PAID: 'client has not paid yet', REVIEW: 'under review' };
export function PartnerEarnings() {
  const load = useLoad('/partner/earnings');
  const why = (e) => e.reasons.map((r) => (r === 'GUARANTEE' ? `guarantee until ${day(e.holdUntil)}` : WHY[r])).join(', ');
  return (
    <Page title="Earnings">
      <Loaded load={load}>{(d) => <>
        <Section title="Commission"><Table rows={d.entries} empty="Commission appears here after a joining is invoiced." columns={[
          ['For', (e) => <Two top={e.label} under={<div className="cap">{e.type === 'REVERSAL' ? 'Taken back: left inside the guarantee' : why(e)}</div>} />], ['Status', (e) => <Badge value={e.state} />], ['Amount', (e) => rupees(e.amount), 'num'],
        ]} /></Section>
        <Section title="Payments"><Table rows={d.payouts} empty="No payments yet." columns={[
          ['Payment', (p) => <Two top={<span className="nowrap">{p.number}</span>} under={p.status === 'PAID' ? `${day(p.paidOn)}, ref ${p.reference}` : `To account ending ${p.account}`} />], ['Status', (p) => <Badge value={p.status === 'PAID' ? 'PAID' : 'WAITING'} text={p.status === 'PAID' ? 'Paid' : 'Being processed'} />],
          ['Commission', (p) => rupees(p.gross), 'num'], ['GST', (p) => rupees(p.gst), 'num'], ['TDS', (p) => rupees(-p.tds), 'num'], ['You receive', (p) => <strong>{rupees(p.net)}</strong>, 'num'],
        ]} /></Section>
      </>}</Loaded>
    </Page>
  );
}

const termsText = (t) => `${t.basis === 'FIXED' ? `${rupees(t.fixedAmount)} per joining` : `${t.percentBp / 100}% of ${t.basis === 'PERCENT_CTC' ? "the candidate's yearly CTC" : "TeamLink's fee, before GST"}`}, paid after the client pays and a ${t.guaranteeDays}-day guarantee.`;

export function PartnerProfile() {
  const load = useLoad('/partner/profile');
  const { reloadMe } = useOutletContext();
  const toast = useToast();
  const [panel, setPanel] = useState(null);
  const [dialog, open] = useFormDialog(load.reload);
  const tax = (p) => open({ title: 'Tax details', initial: { gstin: p.gstin ?? '' }, submit: (v) => put('/partner/profile/tax', v), fields: [{ name: 'pan', label: 'PAN' }, { name: 'gstin', label: 'GSTIN', optional: true, hint: 'Only if you are registered for GST.' }] });
  const bank = (p) => open({
    title: p.bank.current ? 'Change bank account' : 'Add bank account', label: 'Submit', submit: (v) => post('/partner/profile/bank', v), done: 'Received. TeamLink will verify this account.',
    intro: p.bank.current && <p>A new account is used only after TeamLink verifies it and {p.bank.waitHours} hours have passed. This protects you if someone gets into your login.</p>,
    fields: [{ name: 'holder', label: 'Account holder name' }, { name: 'account', label: 'Account number', inputMode: 'numeric', half: true }, { name: 'accountAgain', label: 'Account number again', inputMode: 'numeric', half: true }, { name: 'ifsc', label: 'IFSC' }, { name: 'password', label: 'Your portal password', type: 'password', autoComplete: 'current-password' }],
  });
  const close = () => setPanel(null);
  return (
    <Page title="Profile">{dialog}
      {panel === 'password' && <Dialog title="Change password" onClose={close}><PasswordForm area="partner" onDone={() => { close(); toast('Password changed. Other devices were signed out.'); }} /></Dialog>}
      {panel === 'twostep' && <Dialog title="Two-step sign-in" onClose={close}><TwoStepSetup area="partner" onDone={() => { close(); toast('Two-step sign-in is on.'); load.reload(); reloadMe(); }} /></Dialog>}
      <Loaded load={load}>{(p) => <div className="profile">
        {p.referralLink && <div className="card span"><h2>Your referral link</h2><p className="muted">Share it on WhatsApp. Anyone who applies through it is credited to you.</p><div className="linkbox"><code>{p.referralLink}</code><Copy text={p.referralLink} /></div></div>}
        <div className="card"><h2>You</h2><dl><dt>Partner code</dt><dd>{p.code}</dd><dt>Status</dt><dd><Badge value={p.status} /> {p.statusNote}</dd><dt>Phone</dt><dd>{p.phone}</dd><dt>Email</dt><dd>{p.email}</dd></dl><p className="hint">To correct your name, phone or email, contact TeamLink.</p></div>
        <div className="card"><h2>Your commission</h2><p>{p.terms ? termsText(p.terms) : 'TeamLink will confirm your rate.'}</p></div>
        <div className="card"><h2>Tax details</h2><dl><dt>PAN</dt><dd>{p.panLast4 ? `Ending ${p.panLast4}` : 'Not added'}</dd><dt>GSTIN</dt><dd>{p.gstin ?? 'Not added'}</dd></dl>{(!p.panLast4 || p.status === 'PENDING') && <button className="btn small" onClick={() => tax(p)}>{p.panLast4 ? 'Change' : 'Add PAN'}</button>}</div>
        <div className="card"><h2>Bank account</h2><dl><dt>Paid into</dt><dd>{p.bank.current ? `${p.bank.current.holder}, ending ${p.bank.current.last4}` : 'Not verified yet'}</dd>{p.bank.waiting && <><dt>Being verified</dt><dd>Ending {p.bank.waiting.last4}</dd></>}{p.bank.current && new Date(p.bank.current.usableFrom) > new Date() && <><dt>In use from</dt><dd>{when(p.bank.current.usableFrom)}</dd></>}</dl><button className="btn small" onClick={() => bank(p)}>{p.bank.current ? 'Change' : 'Add bank account'}</button></div>
        <div className="card"><h2>Security</h2><dl><dt>Two-step sign-in</dt><dd>{p.twoStep ? 'On' : 'Off'}</dd></dl><div className="row">{!p.twoStep && <button className="btn small" onClick={() => setPanel('twostep')}>Turn on</button>}<button className="btn small" onClick={() => setPanel('password')}>Change password</button></div></div>
      </div>}</Loaded>
    </Page>
  );
}
