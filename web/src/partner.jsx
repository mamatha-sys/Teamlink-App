import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { api, day, post, postForm, put, rupees, useLoad, when } from './api.js';
import { PasswordForm, TwoStepSetup } from './auth.jsx';
import { t } from './lang/index.jsx';
import { NomineeCard } from './endings.jsx';
import { ConductNotes, DeclarationCard } from './conduct.jsx';
import { CodeStep } from './codes.jsx';
import { Badge, Copy, Dialog, EarningsNote, Loaded, Page, percent, Section, Stat, Table, TRUST, Two, useFormDialog, useToast } from './ui.jsx';

const SENDERS = ['FR', 'CR', 'CORP'];
export const partnerMenu = [
  { to: '/partner', label: 'Home', icon: 'home', end: true, main: true },
  { to: '/partner/jobs', label: 'Jobs', icon: 'case', roles: SENDERS, main: true },
  { to: '/partner/referrals', label: 'My candidates', icon: 'people', roles: SENDERS, main: true },
  { to: '/partner/leads', label: 'My clients', icon: 'building', roles: ['CAP'], main: true },
  { to: '/partner/invoices', label: 'Client payments', icon: 'paper', roles: ['CAP'], main: true },
  { to: '/partner/earnings', label: 'Earnings', icon: 'rupee', main: true },
  { to: '/partner/profile', label: 'Profile', icon: 'person', main: true },
  { to: '/partner/screening', label: 'Full-cycle work', icon: 'check', roles: ['FR'] },
  { to: '/partner/disputes', label: 'Disputes', icon: 'chat' },
];

const STAGES = [['WAITING', 'Waiting for their yes'], ['NEW', 'Agreed'], ['SCREENING', 'Screening'], ['INTERVIEW', 'With the client'], ['SELECTED', 'Selected'], ['JOINED', 'Joined']];

export function PartnerHome() {
  const { me } = useOutletContext();
  const load = useLoad('/partner/home');
  const [dialog, open] = useFormDialog(load.reload);
  const reply = (n) => open({ title: 'Reply to TeamLink', intro: <p>{t(n.text)}</p>, label: 'Send', fields: [{ name: 'reply', label: 'Your reply', type: 'textarea' }], submit: (v) => post(`/partner/notices/${n.id}/reply`, v), done: 'Reply sent.' });
  return (
    <Page title={t('Hello, {name}', { name: me.name.split(' ')[0] })} action={me.partnerStatus === 'ACTIVE' && (me.role === 'CAP' ? <Link className="btn primary" to="/partner/leads">{t('Introduce a company')}</Link> : <Link className="btn primary" to="/partner/jobs">{t('Refer a candidate')}</Link>)}>
      {dialog}<ConductNotes /><Loaded load={load}>{(h) => {
        const needs = [h.needs.photo && h.status === 'PENDING' && 'your photo', h.needs.tax && 'PAN', h.needs.bank && 'bank account'].filter(Boolean).map((x) => t(x)).join(', ');
        return <>
        {h.notices.map((n) => <div className="notice bad" key={n.id}>{t(n.text)} <button className="link" onClick={() => reply(n)}>{t('Reply by {date}', { date: day(n.replyBy) })}</button></div>)}
        {h.status === 'PENDING' && <div className="notice">{t('TeamLink is checking your account.')} {needs ? <>{t('Still needed: {list}.', { list: needs })} <Link to="/partner/profile">{t('Add now')}</Link></> : t('We will switch it on soon.')}</div>}
        {h.status === 'SUSPENDED' && <div className="notice bad">{t('Your account is on hold. Contact TeamLink.')}</div>}
        {h.status === 'REMOVED' && <div className="notice bad">{t('Your account is closed. You can still see your money and appeal.')}</div>}
        {h.status === 'ENDED' && <div className="notice">{t('Your agreement with TeamLink has ended. Commission you already earned is on the Earnings page.')}</div>}
        {h.status === 'ACTIVE' && needs && <div className="notice">{t('Needed before we can pay you: {list}.', { list: needs })} <Link to="/partner/profile">{t('Add now')}</Link></div>}
        <div className="stats"><Stat label="Waiting" value={rupees(h.money.waiting)} note="Replacement period or client payment pending" /><Stat label="Next payment" value={rupees(h.money.ready)} note="Paid on the 10th" /><Stat label="Paid to you" value={rupees(h.money.paid)} tone="lead" /><Stat label="Your level" value={t(TRUST[h.trust.level])} note={h.trust.holdDays ? t('{n} extra days before payment', { n: h.trust.holdDays }) : 'No extra waiting'} /></div>
        <Section title={me.role === 'CAP' ? 'Companies you introduced' : 'Your candidates now'}>
          <div className="steps">{(me.role === 'CAP' ? [['SUBMITTED', 'Under review'], ['ACCEPTED', 'Protected for you'], ['SIGNED', 'Signed'], ['REJECTED', 'Not credited']] : STAGES).map(([k, label]) => <div key={k}><strong>{(me.role === 'CAP' ? h.leads : h.stages)[k] ?? 0}</strong><span>{t(label)}</span></div>)}</div>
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
  { name: 'accept', type: 'checkbox', label: t('I accept about {amount}, paid only if they join, complete {days} days, and the client pays TeamLink.', { amount: rupees(j.estimate), days: j.replacementDays }) },
];

// Opened one at a time: TeamLink limits how many a partner can open in a day.
function JobDetails({ id }) {
  const toast = useToast();
  const [text, setText] = useState(null);
  if (text) return <p className="muted">{text}</p>;
  return <p><button className="link" onClick={() => api(`/partner/jobs/${id}`).then((j) => setText(j.description)).catch((e) => toast(e.message, true))}>{t('Show details')}</button></p>;
}

export function PartnerJobs() {
  const { me } = useOutletContext();
  const load = useLoad('/partner/jobs');
  const [dialog, open] = useFormDialog();
  return (
    <Page title="Jobs">{dialog}
      <Loaded load={load}>{(jobs) => jobs.length ? <><div className="jobs">{jobs.map((j) => (
        <article key={j.id} className="card">
          <h2>{j.title}</h2><p className="muted">{[j.location, j.experience].filter(Boolean).join(' · ')}</p>
          <p>{t('{from} to {to} a year', { from: rupees(j.ctcFrom), to: rupees(j.ctcTo) })}</p>{j.hasDetails && <JobDetails id={j.id} />}
          <div className="offer"><strong>{t('You earn about {amount}', { amount: rupees(j.estimate) })}</strong><span>{t('After {days} days in the job, and once the client has paid', { days: j.replacementDays })}</span></div>
          <div className="card-foot"><span className="under">{j.openings} {t(j.openings === 1 ? 'opening' : 'openings')}</span><button className="btn primary small" onClick={() => open({ title: t('Refer for {job}', { job: j.title }), fields: personFields(j, me.role !== 'CR'), label: 'Send', submit: (v) => postForm('/partner/referrals', { ...v, jobId: j.id }), done: (r) => `${t(r.message)} (${r.code})` })}>{t('Refer someone')}</button></div>
        </article>))}</div><div className="table-note"><EarningsNote /></div></> : <div className="empty">{t('No jobs are shared with you right now.')}</div>}</Loaded>
    </Page>
  );
}

const disputeForm = (subject) => ({
  title: 'Raise a dispute', label: 'Send dispute', fields: [{ name: 'reason', label: 'Why should you be credited?', type: 'textarea', hint: 'Say when and how you first spoke to them.' }],
  intro: <p>{t('TeamLink will look at the records and answer you in writing.')}</p>, submit: (v) => post('/partner/disputes', { ...v, ...subject }), done: (r) => r.message,
});

export function PartnerReferrals() {
  const load = useLoad('/partner/referrals');
  const [dialog, open] = useFormDialog(load.reload);
  return (
    <Page title="My candidates" action={<Link className="btn primary" to="/partner/jobs">{t('Refer a candidate')}</Link>}>{dialog}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="You have not referred anyone yet." columns={[
        ['Candidate', (r) => <Two top={r.name} under={r.code} />], ['Job', (r) => <Two top={r.job} under={r.client} />], ['Sent', (r) => when(r.sentAt)],
        ['Status', (r) => <Badge value={r.stage ?? (r.waiting ? 'WAITING' : 'CANCELLED')} text={r.status} />], ['Fixed terms', (r) => <Two top={t('About {amount}', { amount: rupees(r.estimate) })} under={t('After {days} days', { days: r.replacementDays })} />],
        ['', (r) => r.canDispute && <button className="link" onClick={() => open(disputeForm({ submissionId: r.id }))}>{t('I disagree')}</button>],
      ]} />}</Loaded>
    </Page>
  );
}

const LEAD = { SUBMITTED: 'Under review', ACCEPTED: 'Protected for you', REJECTED: 'Not credited' };
export function PartnerLeads() {
  const load = useLoad('/partner/leads');
  const [dialog, open] = useFormDialog(load.reload);
  const add = () => open({ title: 'Introduce a company', label: 'Send', submit: (v) => post('/partner/leads', v), done: (r) => `${t(r.message)} (${r.code})`, fields: [
    { name: 'companyName', label: 'Legal name of the company' }, { name: 'contactName', label: 'Decision maker', half: true }, { name: 'phone', label: 'Their mobile number', type: 'tel', half: true },
    { name: 'email', label: 'Their email', type: 'email', half: true, optional: true }, { name: 'city', label: 'City', half: true, optional: true },
    { name: 'pan', label: 'Company PAN', half: true, optional: true, hint: 'PAN or GSTIN is needed.' }, { name: 'gstin', label: 'GSTIN', half: true, optional: true }, { name: 'domain', label: 'Website' }, { name: 'relationship', label: 'How do you know this person?', type: 'textarea' },
  ] });
  return (
    <Page title="My clients" action={<button className="btn primary" onClick={add}>{t('Introduce a company')}</button>}>{dialog}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="You have not introduced a company yet." columns={[
        ['Company', (r) => <Two top={r.companyName} under={r.code} />], ['Contact', (r) => r.contactName], ['Sent', (r) => when(r.createdAt)],
        ['Status', (r) => <><Badge value={r.status} text={LEAD[r.status]} />{r.meetingBy && <div className="under">{t('Client meeting needed by {date}', { date: day(r.meetingBy) })}</div>}{r.decideBy && <div className="under">{t('Answer by {date}', { date: day(r.decideBy) })}</div>}</>],
        ['Yours until', (r) => (r.protectedUntil ? day(r.protectedUntil) : '–')], ['Joinings', (r) => r.joinings, 'num'],
        ['', (r) => r.canDispute && <button className="link" onClick={() => open(disputeForm({ leadId: r.id }))}>{t('I disagree')}</button>],
      ]} />}</Loaded>
    </Page>
  );
}

const HOW = [['CALL', 'Phone call'], ['EMAIL', 'Email'], ['VISIT', 'Visit']];
export function PartnerInvoices() {
  const load = useLoad('/partner/invoices');
  const [dialog, open] = useFormDialog(load.reload);
  const add = (i) => open({ title: t('Follow-up on {number}', { number: i.number }), submit: (v) => post(`/partner/invoices/${i.id}/follow-ups`, v), done: 'Follow-up saved.', intro: <p>{t("Ask the client to pay into TeamLink's bank account only. Never accept cash or a cheque.")}</p>,
    fields: [{ name: 'how', label: 'How did you contact them?', type: 'select', options: HOW }, { name: 'outcome', label: 'Who did you speak to, and what did they say?', type: 'textarea' }] });
  return (
    <Page title="Client payments">{dialog}
      <p className="muted">{t('Reminders come on the due date, and 7, 15 and 30 days after it. Two quarters without a follow-up can stop your commission on a client.')}</p>
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="No invoices for your clients yet." columns={[
        ['Client', (i) => <Two top={i.client} under={i.number} />], ['Due on', (i) => <Two top={day(i.dueOn)} under={i.daysLate > 0 && t('{n} days late', { n: i.daysLate })} />], ['Who follows up', (i) => t({ PARTNER: 'You', MANAGER: 'You and TeamLink', TEAMLINK: 'TeamLink' }[i.chasedBy] ?? '–')], ['Still to pay', (i) => rupees(i.due), 'num'],
        ['Your last follow-up', (i) => (i.followUps[0] ? <Two top={day(i.followUps[0].doneOn)} under={i.followUps[0].outcome} /> : t('None'))], ['Next reminder', (i) => (i.due === 0 ? <Badge value="PAID" /> : i.next ? day(i.next) : '–')],
        ['', (i) => i.due > 0 && <button className="btn small" onClick={() => add(i)}>{t('Add follow-up')}</button>],
      ]} />}</Loaded>
    </Page>
  );
}

export function PartnerDisputes() {
  const load = useLoad('/partner/disputes');
  const [dialog, open] = useFormDialog(load.reload);
  const appeal = (d) => open({ title: t('Appeal {code}', { code: d.code }), label: 'Send appeal', intro: <p>{t('A different person at TeamLink decides an appeal. You can appeal once.')}</p>, fields: [{ name: 'appeal', label: 'Why is the decision wrong?', type: 'textarea' }], submit: (v) => post(`/partner/disputes/${d.id}/appeal`, v), done: 'Appeal sent.' });
  return (
    <Page title="Disputes">{dialog}
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="You have no disputes. If someone was not credited to you, open them in your list and choose “I disagree”." columns={[
        ['Dispute', (d) => <Two top={d.code} under={when(d.createdAt)} />], ['Your reason', (d) => d.reason], ['Status', (d) => <Badge value={d.status} />], ['Decision', (d) => d.resolution ?? (d.answerBy ? t('Answer by {date}', { date: day(d.answerBy) }) : '–')], ['', (d) => d.canAppeal && <button className="btn small" onClick={() => appeal(d)}>{t('Appeal')}</button>],
      ]} />}</Loaded>
    </Page>
  );
}

const WHY = { PERIOD: (e) => t('replacement period until {date}', { date: day(e.holdUntil) }), CONFIRMATION: () => t('client must confirm the person is still there'), HOLD: () => t('extra waiting days for your level'), REVIEW: () => t('under review') };
const KIND = { REVERSAL: 'Cancelled: left inside the replacement period', CREDIT: 'Taken back: the client got a credit note', HELD_BACK: 'Kept back until day 180', RELEASE: 'Kept back amount, released on day 180', FORFEIT: 'Lost after a decision on the partner rules', RESTORED: 'Given back after your appeal' };
export function PartnerEarnings() {
  const load = useLoad('/partner/earnings');
  const why = (e) => [t(KIND[e.type]) ?? t('{percent} of {amount} received on {date}', { percent: percent(e.rateBp), amount: rupees(e.netFee), date: day(e.receivedOn) }), ...(e.state === 'WAITING' ? e.reasons.map((r) => WHY[r](e)) : [])].join('; ');
  return (
    <Page title="Earnings">
      <Loaded load={load}>{(d) => <>
        <Section title="Commission"><Table rows={d.entries} empty="Commission appears here when the client's payment reaches TeamLink." columns={[
          ['For', (e) => <Two top={e.label} under={why(e)} />], ['Status', (e) => <Badge value={e.state} />], ['Earliest payment', (e) => (e.payDay ? day(e.payDay) : '–')], ['Amount', (e) => rupees(e.amount), 'num'],
        ]} /></Section>
        <Section title="Payments"><Table rows={d.payouts} empty="No payments yet." columns={[
          ['Payment', (p) => <Two top={<span className="nowrap">{p.number}</span>} under={p.status === 'PAID' ? t('{date}, ref {number}', { date: day(p.paidOn), number: p.reference }) : t('{date}, to account ending {last4}', { date: day(p.runOn), last4: p.account })} />], ['Status', (p) => <Badge value={p.status === 'PAID' ? 'PAID' : 'WAITING'} text={p.status === 'PAID' ? 'Paid' : 'Being processed'} />],
          ['Commission', (p) => rupees(p.gross), 'num'], ['GST', (p) => rupees(p.gst), 'num'], ['TDS', (p) => rupees(-p.tds), 'num'], ['You receive', (p) => <strong>{rupees(p.net)}</strong>, 'num'],
        ]} /></Section>
        <div className="table-note"><EarningsNote /></div>
      </>}</Loaded>
    </Page>
  );
}

const Rate = ({ p }) => ({
  CAP: <p>{t("Set in each client's agreement, and fixed for each joining by the year in which the person joins. See Earnings for each rate used.")}</p>,
  CR: <p>{t('Shown in rupees on each job. It is fixed when you send someone.')}</p>,
  CORP: <p>{t('{percent} of the fee the client pays.', { percent: percent(p.shares.corporate) })}</p>,
  FR: <p>{t('{percent} of the fee the client pays, or {full} when you handle everything up to joining.', { percent: percent(p.shares.sourcing), full: percent(p.shares.fullCycle) })} {p.shares.slabs.map((s) => t('From your {n}th joining in 90 days, sourcing pays {percent}.', { n: s.from, percent: percent(p.shares.sourcing + s.addBp) })).join(' ')} {t('If a client shortlisted your candidate and TeamLink itself places them with another client within {n} days, you earn {percent} of that fee.', { n: p.shares.forwardDays, percent: percent(p.shares.forward) })}</p>,
})[p.role];

export function PartnerProfile() {
  const load = useLoad('/partner/profile');
  const { reloadMe } = useOutletContext();
  const toast = useToast();
  const [panel, setPanel] = useState(null);
  const [bankCode, setBankCode] = useState(null); // the change waiting for a code from the phone on record
  const [dialog, open] = useFormDialog(load.reload);
  const tax = (p) => open({ title: 'Tax details', initial: { gstin: p.gstin ?? '' }, submit: (v) => put('/partner/profile/tax', v), fields: [{ name: 'pan', label: 'PAN' }, { name: 'gstin', label: 'GSTIN', optional: true, hint: 'Only if you are registered for GST.' }] });
  const bank = (p) => open({
    title: p.bank.current ? 'Change bank account' : 'Add bank account', label: 'Submit', submit: async (v) => ({ ...await post('/partner/profile/bank', v), v }),
    after: (r) => (r.codeSent ? setBankCode(r) : toast('Received. TeamLink will check this account.')),
    intro: p.bank.current && <p>{t('TeamLink will call you, and a new account is used only after {days} days. This protects you if someone gets into your login.', { days: p.bank.holdDays })}</p>,
    fields: [{ name: 'holder', label: 'Account holder name', hint: 'It must be your own account, with the same name as your PAN.' }, { name: 'account', label: 'Account number', inputMode: 'numeric', half: true }, { name: 'accountAgain', label: 'Account number again', inputMode: 'numeric', half: true }, { name: 'ifsc', label: 'IFSC' }, { name: 'password', label: 'Your portal password', type: 'password', autoComplete: 'current-password' }],
  });
  const photo = () => open({ title: 'Your photo', label: 'Send', intro: <p>{t('Take a clear photo of your face now. TeamLink compares it with your ID.')}</p>, fields: [{ name: 'file', label: 'Photo (JPG or PNG)', type: 'file', accept: 'image/jpeg,image/png' }], submit: (v) => postForm('/partner/profile/photo', v), done: 'Photo received.' });
  const close = () => setPanel(null);
  return (
    <Page title="Profile">{dialog}
      {bankCode && <Dialog title="Confirm the change" onClose={() => setBankCode(null)}><CodeStep to={bankCode.to} label="Confirm" submit={(v) => post('/partner/profile/bank', { ...bankCode.v, code: v.code ?? '' })} resend={() => post('/partner/profile/bank', bankCode.v)}
        onDone={() => { setBankCode(null); toast('Received. TeamLink will check this account.'); load.reload(); }} /></Dialog>}
      {panel === 'password' && <Dialog title="Change password" onClose={close}><PasswordForm area="partner" onDone={() => { close(); toast('Password changed. Other devices were signed out.'); }} /></Dialog>}
      {panel === 'twostep' && <Dialog title="Two-step sign-in" onClose={close}><TwoStepSetup area="partner" onDone={() => { close(); toast('Two-step sign-in is on.'); load.reload(); reloadMe(); }} /></Dialog>}
      <Loaded load={load}>{(p) => <div className="profile">
        {p.referralLink && <div className="card span"><h2>{t('Your referral link')}</h2><p className="muted">{t('Share it on WhatsApp. Anyone who applies through it is credited to you.')}</p><div className="linkbox"><code>{p.referralLink}</code><Copy text={p.referralLink} /></div></div>}
        <div className="card"><h2>{t('You')}</h2><dl><dt>{t('Partner ID')}</dt><dd>{p.code}</dd><dt>{t('Status')}</dt><dd><Badge value={p.status} /> {p.statusNote}</dd><dt>{t('Phone')}</dt><dd>{p.phone}</dd><dt>{t('Email')}</dt><dd>{p.email}</dd><dt>{t('Photo')}</dt><dd>{t(p.photo ? 'Received' : 'Not added')}</dd></dl>{p.status === 'PENDING' && <button className="btn small" onClick={photo}>{t(p.photo ? 'Replace photo' : 'Add photo')}</button>}<p className="hint">{t('To correct your name, phone or email, contact TeamLink.')}</p></div>
        <div className="card"><h2>{t('Your commission')}</h2><Rate p={p} /><p className="hint">{t('Your level is {level}: {wait}.', { level: t(TRUST[p.trust.level]), wait: p.trust.holdDays ? t('{n} extra days after the replacement period', { n: p.trust.holdDays }) : t('no extra waiting') })} {t('Joinings paid without a problem: {n}.', { n: p.trust.clean })}{p.trust.next && <> {t('To become {level}: {needs}.', { level: t(TRUST[p.trust.next.level]), needs: [p.trust.next.joinings > 0 && t('{n} more paid joinings', { n: p.trust.next.joinings }), p.trust.next.on && t('no problems until {date}', { date: day(p.trust.next.on) })].filter(Boolean).join(', ') })}</>}</p></div>
        <div className="card"><h2>{t('Your ID page')}</h2><p className="muted">{t('Candidates and companies can check that you are a real TeamLink partner.')}</p><div className="linkbox"><code>{p.verifyLink}</code><Copy text={p.verifyLink} /></div></div>
        <div className="card"><h2>{t('Tax details')}</h2><dl><dt>{t('PAN')}</dt><dd>{p.panLast4 ? t('Ending {last4}', { last4: p.panLast4 }) : t('Not added')}</dd><dt>{t('GSTIN')}</dt><dd>{p.gstin ?? t('Not added')}</dd></dl>{(!p.panLast4 || p.status === 'PENDING') && <button className="btn small" onClick={() => tax(p)}>{t(p.panLast4 ? 'Change' : 'Add PAN')}</button>}</div>
        <div className="card"><h2>{t('Bank account')}</h2><dl><dt>{t('Paid into')}</dt><dd>{p.bank.current ? t('{name}, ending {last4}', { name: p.bank.current.holder, last4: p.bank.current.last4 }) : t('Not approved yet')}</dd>{p.bank.waiting && <><dt>{t('Being checked')}</dt><dd>{t('Ending {last4}', { last4: p.bank.waiting.last4 })}</dd></>}{p.bank.current && new Date(p.bank.current.usableFrom) > new Date() && <><dt>{t('In use from')}</dt><dd>{when(p.bank.current.usableFrom)}</dd></>}</dl><button className="btn small" onClick={() => bank(p)}>{t(p.bank.current ? 'Change' : 'Add bank account')}</button></div>
        <NomineeCard />
        <DeclarationCard />
        <div className="card"><h2>{t('Security')}</h2><dl><dt>{t('Two-step sign-in')}</dt><dd>{t(p.twoStep ? 'On' : 'Off')}</dd></dl><div className="row">{!p.twoStep && <button className="btn small" onClick={() => setPanel('twostep')}>{t('Turn on')}</button>}<button className="btn small" onClick={() => setPanel('password')}>{t('Change password')}</button></div></div>
      </div>}</Loaded>
    </Page>
  );
}
