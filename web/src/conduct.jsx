// Problem reports, the yearly declaration, fraud decisions and appeals, and rate changes.
import { useState } from 'react';
import { api, day, post, rupees, useLoad, when } from './api.js';
import { Centre } from './auth.jsx';
import { t } from './lang/index.jsx';
import { Act, Badge, Dialog, Form, Loaded, Page, percent, Section, Table, Two, useFormDialog, useToast } from './ui.jsx';

const area = (name, label, extra = {}) => ({ name, label, type: 'textarea', ...extra });

// ---- public --------------------------------------------------------------------------------
const WHAT = [['MONEY', 'Someone asked me for money'], ['FAKE', 'A fake job, offer letter or TeamLink person'], ['NO_CONSENT', 'My details were used without asking me'], ['BRIBE', 'Someone offered or wanted a gift or a share'], ['PAYMENT', 'My commission or payment'], ['OTHER', 'Something else']];
export function Report() {
  const [sent, setSent] = useState(null);
  return (
    <Centre title="Report a problem">
      {sent ? <><p className="ok-line">{t('Thank you. Your report number is {code}. TeamLink will look at it by {date}.', { code: sent.code, date: day(sent.answerBy) })}</p><p className="muted">{t('If you lost money, also report it at {link} or call 1930 now.', { link: <a href="https://cybercrime.gov.in">cybercrime.gov.in</a> })}</p></> : <>
        <p className="muted">{t('TeamLink never asks candidates for money. Only our fraud reviewer and the head of TeamLink read this. We never tell the person you report who told us.')}</p>
        <Form label="Send report" submit={(v) => post('/public/report', v)} onDone={setSent} fields={[
          { name: 'kind', label: 'What happened?', type: 'select', options: WHAT }, { name: 'about', label: 'Who is it about?', hint: 'Their name, phone number or partner ID, like PTR-0001.' }, area('text', 'Tell us more', { hint: 'When it happened, how much they asked for, and how they contacted you.' }),
          { name: 'name', label: 'Your name', half: true, optional: true, autoComplete: 'name' }, { name: 'phone', label: 'Your mobile number', type: 'tel', half: true, optional: true, autoComplete: 'tel' }, { name: 'email', label: 'Your email', type: 'email', optional: true, autoComplete: 'email', hint: 'Without a phone or email we cannot ask you anything or tell you the result.' },
        ]} /></>}
    </Centre>
  );
}

// ---- partner ----------------------------------------------------------------------------------
const STEP = { WARNING: 'Warning', FORFEIT: 'Commission lost and account on hold', REMOVE: 'Account closed' };
const declareForm = {
  title: 'Yearly declaration', label: 'Sign', done: 'Signed. Thank you.', submit: (v) => post('/partner/declaration', v), fields: [
    { name: 'notRelated', type: 'checkbox', label: 'I do not work for TeamLink, did not in the last 12 months, and am not related to anyone who does.' }, { name: 'noMoney', type: 'checkbox', label: 'I took no money or gifts from candidates, and gave none to clients or TeamLink staff.' },
    area('companies', 'Other companies where you or a close relative work', { optional: true, hint: 'One on each line, with who works there. Example: Lotus Labs, my brother' }), { name: 'listed', type: 'checkbox', label: 'TeamLink now has every such company.' }, { name: 'signedName', label: 'Sign with your full name' },
  ],
};

export function ConductNotes() {
  const load = useLoad('/partner/conduct');
  const [form, open] = useFormDialog(load.reload);
  if (!load.data) return null;
  const { declaration, decisions, rates } = load.data;
  const appeal = (d) => open({ title: t('Appeal {code}', { code: d.code }), label: 'Send appeal', intro: <p>{t('A different person at TeamLink answers. You can appeal once.')}</p>, fields: [area('appeal', 'Why is the decision wrong?')], submit: (v) => post(`/partner/decisions/${d.id}/appeal`, v), done: 'Appeal sent.' });
  return <>{form}
    {declaration.due && <div className="notice bad">{t('Your yearly declaration is due. You cannot send anyone new until you sign it.')} <button className="link" onClick={() => open(declareForm)}>{t('Sign now')}</button></div>}
    {rates.filter((r) => !r.started).map((r) => <div className="notice" key={r.id}>{t('New rate from {date}. {rate}: {old} becomes {new}.', { date: day(r.effectiveOn), rate: t(r.label), old: percent(r.oldBp), new: percent(r.newBp) })} {t(r.label.startsWith('Client partner') ? 'Clients who sign before that day keep the present rate.' : 'Candidates you send before that day keep the present rate.')}</div>)}
    {decisions.map((d) => <div className={`notice ${d.won ? 'good' : 'bad'}`} key={d.id}>
      <strong>{d.won ? t('Decision {code} was cancelled.', { code: d.code }) : `${t(STEP[d.step])} (${d.code}).`}</strong> {!d.won && <>{d.suspendedUntil && <>{t('Until {date}.', { date: day(d.suspendedUntil) })} </>}{t(d.rule)}. {d.reason} {d.commissionLost > 0 && t('Joinings you lost commission on: {n}.', { n: d.commissionLost })} </>}
      {d.answer && <>{t('Answer to your appeal: {answer}', { answer: d.answer })} </>}{d.answerBy && t('Your appeal is with TeamLink. Answer by {date}.', { date: day(d.answerBy) })}{d.appealBy && <button className="link" onClick={() => appeal(d)}>{t('Appeal by {date}', { date: day(d.appealBy) })}</button>}
    </div>)}
  </>;
}

export function DeclarationCard() {
  const load = useLoad('/partner/conduct');
  const [form, open] = useFormDialog(load.reload);
  const add = () => open({ title: 'Add a company', intro: <p>{t('You cannot earn on a company where you or a close relative work. Hiding one breaks the rules.')}</p>, fields: [{ name: 'companyName', label: 'Company' }, { name: 'detail', label: 'Who works there?' }], submit: (v) => post('/partner/connections', v) });
  return (
    <div className="card"><h2>{t('Yearly declaration')}</h2>{form}<Loaded load={load}>{(d) => <>
      <dl><dt>{t('Status')}</dt><dd>{d.declaration.due ? <Badge value="REJECTED" text="Sign again" /> : t('Signed until {date}', { date: day(d.declaration.endsOn) })}</dd><dt>{t('Your companies')}</dt><dd>{d.connections.map((c) => [c.companyName, c.detail].filter(Boolean).join(', ')).join('; ') || t('None')}</dd></dl>
      <div className="row"><button className={`btn small ${d.declaration.due ? 'primary' : ''}`} onClick={() => open(declareForm)}>{t('Sign again')}</button><button className="btn small" onClick={add}>{t('Add a company')}</button></div>
      <p className="hint">{t('Companies where you or a close relative work. To take one off, contact TeamLink.')}</p>
    </>}</Loaded></div>
  );
}

// ---- staff: fraud decisions --------------------------------------------------------------------------
const AFTER = { WARNING: 'The partner gets a written warning. No money is taken.', FORFEIT: 'The commission you tick is lost, and the account stops for 90 days.', REMOVE: 'The account is closed. All unpaid commission is lost, and the PAN, bank accounts and devices are blocked. What was already paid is taken back only for the joinings you tick.' };
export function ConfirmCase({ c, reload }) {
  const [o, setOptions] = useState(null);
  const toast = useToast();
  const close = () => setOptions(null);
  const send = (v) => post(`/staff/fraud/${c.id}/decide`, { confirmed: true, breach: v.breach, decision: v.decision, forfeit: o.joinings.filter((a) => v[a.id]).map((a) => a.id) });
  const stepOf = (v) => o.breaches.find((b) => b.key === v.breach)?.step;
  return <>
    <Act className="btn danger" run={async () => setOptions(await api(`/staff/fraud/${c.id}/options`))}>Confirm fraud</Act>
    {o && <Dialog title={`Confirm fraud by ${c.partner.name}`} onClose={close}>
      {!o.heard && <div className="notice">{o.asked ? `The partner can still answer until ${day(o.replyBy)}.` : 'Ask the partner first.'} Only money taken from a candidate can be decided before that.</div>}
      <Form danger label="Confirm" onCancel={close} submit={send} onDone={async (r) => { close(); await reload(); toast(AFTER[r.step]); }} initial={Object.fromEntries(o.joinings.filter((a) => a.named).map((a) => [a.id, true]))} fields={[
        { name: 'breach', label: 'Which rule was broken?', type: 'select', options: o.breaches.map((b) => [b.key, `${b.label}: ${STEP[b.step].toLowerCase()}`]) },
        ...o.joinings.map((a) => ({ name: a.id, type: 'checkbox', when: (v) => ['FORFEIT', 'REMOVE'].includes(stepOf(v)), label: `Take the commission for ${a.candidate}, ${a.job} (${rupees(a.amount)})` })),
        area('decision', 'What did you check, and why?', { hint: 'The partner reads this. Do not write who complained.' }),
      ]} />
      <p className="hint">The step follows the ladder: warning, then 90 days, then removal. Serious breaches go straight to removal, and need a police complaint for money taken from a candidate.</p>
    </Dialog>}
  </>;
}
export function CaseOutcome({ c, reload }) {
  const [form, open] = useFormDialog(reload);
  const answer = (overturn) => open({ title: overturn ? 'Cancel the decision' : 'Keep the decision', danger: !overturn, label: overturn ? 'Cancel it' : 'Keep it', intro: overturn && <p>The commission, the account and the clients nobody else holds go back to the partner.</p>, fields: [area('answer', 'Reason, as the partner will read it')], submit: (v) => post(`/staff/fraud/${c.id}/appeal`, { overturn, ...v }) });
  if (!c.step) return null;
  return <>{form}
    <p className="under">{STEP[c.step]}. {c.breach}.</p>
    {c.appeal && <p className="under">Appeal: {c.appeal} {c.appealAnswer ? <strong>Answer: {c.appealAnswer}</strong> : `Answer by ${day(c.appealDue)}.`}</p>}
    {c.appealDue && (c.canDecideAppeal ? <div className="actions"><button className="btn" onClick={() => answer(false)}>Keep the decision</button><button className="btn primary" onClick={() => answer(true)}>Cancel the decision</button></div> : <p className="under">A Super Admin who did not decide the case must answer.</p>)}
  </>;
}

// ---- staff: reports from the public --------------------------------------------------------------------
export function ProblemReports() {
  const load = useLoad('/staff/problem-reports');
  const [form, open] = useFormDialog(load.reload);
  const [contact, setContact] = useState({});
  const answer = (r) => open({ title: `Answer ${r.code}`, initial: { partnerCode: r.partner?.code ?? '' }, submit: (v) => post(`/staff/problem-reports/${r.id}/answer`, v), fields: [
    area('answer', 'What did you find and do?'), { name: 'partnerCode', label: 'Partner ID', optional: true, hint: 'Leave empty if no partner is involved.' }, { name: 'openCase', type: 'checkbox', label: 'Open a fraud case. Payments to this partner wait until it is decided.' }] });
  return (
    <Page title="Problem reports">{form}
      <p className="muted">Never tell the partner who reported them. Seeing a contact is written to the audit log.</p>
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="No reports." columns={[
        ['Report', (r) => <Two top={r.code} under={when(r.createdAt)} />], ['What', (r) => <Two top={r.kind} under={r.text} />], ['About', (r) => <Two top={r.partner ? `${r.partner.name} (${r.partner.code})` : r.about} under={r.partner && r.about} />],
        ['Sent by', (r) => (!r.hasContact ? 'No name given' : contact[r.id] ? [contact[r.id].name, contact[r.id].phone, contact[r.id].email].filter(Boolean).join(', ') : <Act className="link" run={async () => { const c = await post(`/staff/problem-reports/${r.id}/contact`); setContact((s) => ({ ...s, [r.id]: c })); }}>Show</Act>)],
        ['Status', (r) => <><Badge value={r.handled ? 'CLOSED' : r.late ? 'REJECTED' : 'OPEN'} text={r.handled ? 'Answered' : r.late ? 'Late' : undefined} /><div className="under">{r.handled ? [r.answer, r.case && `Case ${r.case}`].filter(Boolean).join('. ') : `Answer by ${day(r.dueOn)}`}</div></>],
        ['', (r) => !r.handled && <button className="btn small" onClick={() => answer(r)}>Answer</button>],
      ]} />}</Loaded>
    </Page>
  );
}

// ---- staff: rates ------------------------------------------------------------------------------------------
export function Rates() {
  const load = useLoad('/staff/rates');
  const [form, open] = useFormDialog(load.reload);
  const change = (r) => open({ title: r.label, label: 'Send for approval', done: 'Saved. Another Super Admin must approve it, and then partners see it.', initial: { effectiveOn: r.earliest.slice(0, 10) }, submit: (v) => post('/staff/rates', { key: r.key, ...v }),
    intro: <p>Partners get {r.noticeDays} days' notice. Candidates already sent and clients already signed keep the old rate.</p>, fields: [{ name: 'percent', label: `New percent (now ${percent(r.bp)})`, inputMode: 'decimal', half: true }, { name: 'effectiveOn', label: 'Starts on', type: 'date', half: true }, area('reason', 'Why?')] });
  const decide = (c, approve) => async () => post(`/staff/rates/${c.id}/decide`, { approve });
  return (
    <Page title="Rates">{form}
      <Loaded load={load}>{(d) => <>
        <Section title="Changes"><Table rows={d.changes} empty="No rate was changed yet." columns={[
          ['Rate', (c) => <Two top={c.label} under={c.reason} />], ['Change', (c) => `${percent(c.oldBp)} to ${percent(c.newBp)}`], ['Starts', (c) => (c.effectiveOn ? day(c.effectiveOn) : 'When approved')], ['Entered by', (c) => c.createdBy], ['Status', (c) => <Two top={<Badge value={c.status} />} under={c.decidedBy} />],
          ['', (c) => c.status === 'DRAFT' && <div className="row">{c.mine ? <span className="under">Another Super Admin approves</span> : <Act className="btn small primary" run={decide(c, true)} done="Approved." reload={load.reload}>Approve</Act>}<Act className="btn small" run={decide(c, false)} done="Rejected." reload={load.reload}>{c.mine ? 'Take back' : 'Reject'}</Act></div>],
        ]} /></Section>
        <Section title="Standard rates today"><Table rows={d.standard} rowKey={(r) => r.key} columns={[['Rate', (r) => r.label], ['Percent of the fee', (r) => percent(r.bp), 'num'], ['Notice', (r) => `${r.noticeDays} days`], ['', (r) => <button className="btn small" onClick={() => change(r)}>Change</button>]]} /></Section>
        <p className="hint table-note">Referrer shares are set in each client's agreement, or for one job on the Jobs page.</p>
      </>}</Loaded>
    </Page>
  );
}

// ---- staff: links to clients, and people who left -------------------------------------------------------------
export function Connections({ partnerId, fraud }) {
  const load = useLoad(`/staff/partners/${partnerId}/connections`);
  const [form, open] = useFormDialog(load.reload);
  const add = async () => {
    const clients = await api('/staff/clients');
    open({ title: 'Link to a client', intro: <p>The partner earns nothing on this client, and unpaid commission on it waits. A fraud alert is saved.</p>, fields: [{ name: 'clientId', label: 'Client', type: 'select', options: clients.map((c) => [c.id, c.name]) }, { name: 'detail', label: 'Who works there, and how do you know?' }], submit: (v) => post(`/staff/partners/${partnerId}/connections`, v) });
  };
  return <><h3>Companies where they or a relative work</h3>{form}
    <Loaded load={load}>{(d) => <>
      {d.rows.map((c) => <div className="bank" key={c.id}><div><strong>{c.companyName}</strong><div className="under">{[c.detail, c.declared ? 'declared by the partner' : 'found by TeamLink', c.endedOn && `ended ${day(c.endedOn)}: ${c.endReason}`].filter(Boolean).join(', ')}</div></div>
        {fraud && !c.endedOn && !c.mine && <button className="btn small" onClick={() => open({ title: `End the link to ${c.companyName}`, label: 'End', fields: [area('reason', 'How do you know it is over, or wrong?')], submit: (v) => post(`/staff/connections/${c.id}/end`, v) })}>End</button>}</div>)}
      <p className="under">{!d.rows.length && 'None. '}Declaration signed on {day(d.declaredAt)}{d.due && ', and due again'}. {fraud && <button className="link" onClick={add}>Add a link</button>}</p>
    </>}</Loaded></>;
}

export function Employees() {
  const load = useLoad('/staff/employees');
  const [form, open] = useFormDialog(load.reload);
  const add = () => open({ title: 'Add an employee', fields: [{ name: 'name', label: 'Name' }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true }, { name: 'leftOn', label: 'Last working day', type: 'date', half: true, optional: true, hint: 'Empty if they still work here.' }, { name: 'email', label: 'Personal email', type: 'email', optional: true }], submit: (v) => post('/staff/employees', v) });
  return (
    <Section title="Employees without a login" action={<button className="btn small" onClick={add}>Add an employee</button>}>{form}
      <p className="muted">They cannot be partners, and not until 12 months after they leave. To record a leaving date, add the same phone again.</p>
      <Loaded load={load}>{(rows) => <Table rows={rows} empty="None added." columns={[['Name', (e) => e.name], ['Phone', (e) => e.phone], ['Left on', (e) => (e.leftOn ? day(e.leftOn) : 'Works here')], ['Can join from', (e) => (e.canJoinFrom ? day(e.canJoinFrom) : '–')]]} />}</Loaded>
    </Section>
  );
}
