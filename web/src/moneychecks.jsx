import { useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { day, post, rupees, todayInput, useLoad } from './api.js';
import { Badge, Loaded, Page, percent, ROLE, Section, Table, Tabs, TRUST, Two, useFormDialog } from './ui.jsx';

const Who = ({ p }) => <Two top={p.name} under={`${p.code}, ${ROLE[p.role].toLowerCase()}`} />;
const useFounder = () => useOutletContext().me.role === 'SUPER_ADMIN';
const reason = { name: 'reason', label: 'Why?', type: 'textarea' };

export function MoneyChecks() {
  const [tab, setTab] = useState('checks');
  const Tab = { checks: Checks, debits: Debits, tds: Tds, families: Families }[tab];
  return <Page title="Money checks"><Tabs value={tab} onChange={setTab} items={[['checks', 'Checks'], ['debits', 'Bank debits'], ['tds', 'TDS'], ['families', 'Family accounts']]} /><Tab /></Page>;
}

function Checks() {
  const load = useLoad('/staff/money-checks');
  const founder = useFounder();
  const [dialog, open] = useFormDialog(load.reload);
  const check = (a) => open({
    title: `Check ${a.payout}`, label: 'Save check', submit: (v) => post(`/staff/money-checks/audits/${a.id}`, v),
    intro: <p>Check each joining: the candidate agreed, the joining proof is real, the client confirmed the stay, and the money is on the bank statement.</p>,
    fields: [{ name: 'ok', label: 'What did you find?', type: 'select', options: [['yes', 'No problem'], ['no', 'A problem, hold this payment']] }, { name: 'note', label: 'What you checked', type: 'textarea' }],
  });
  const waive = (o) => open({ title: `Allow ${o.partner.name} above the limit`, label: 'Allow this month', intro: <p>For this month only.</p>, fields: [reason], submit: (v) => post('/staff/money-checks/waivers', { ...v, partnerId: o.partner.id }) });
  return <>{dialog}<Loaded load={load}>{(d) => <>
    <Section title="Payments to check"><Table rows={d.audits} empty="No payments were picked yet." columns={[
      ['Payment', (a) => <Two top={<span className="nowrap">{a.payout}</span>} under={`${a.run}, account ending ${a.last4}`} />], ['Partner', (a) => <><Who p={a.partner} /><div className="under">{TRUST[a.level]}</div>{a.flags.map((f) => <div key={f} className="blocked">{f}</div>)}</>], ['To pay', (a) => rupees(a.net), 'num'],
      ['What it rests on', (a) => a.lines.map((l, i) => <div key={i} className="under"><strong>{l.candidate}</strong> {rupees(l.amount)}. Agreed {day(l.consentOn) || 'not found'}, joined {day(l.joinedOn)}{l.joiningProofId && <> (<a href={`/api/staff/files/${l.joiningProofId}`} download>proof</a>)</>}, client confirmed {day(l.confirmedOn) || 'not yet'}, bank ref {l.receipts.join(', ') || 'not found'}</div>)],
      ['Result', (a) => (a.ok == null ? (a.iPrepared ? <span className="under">You prepared it, so another person must check</span> : <button className="btn small primary" onClick={() => check(a)}>Record check</button>) : <><Badge value={a.ok ? 'VERIFIED' : 'RED'} text={a.ok ? 'No problem' : 'Problem found'} /><div className="under">{a.note}</div></>)],
    ]} /><p className="hint table-note">Every payment to a new partner is picked, a quarter for verified partners, and one in ten, at least five, for trusted partners.{d.auditFirst && ' A run cannot be approved until its picked payments are checked.'}</p></Section>
    {d.over.length > 0 && <Section title="Above the monthly limit"><Table rows={d.over} rowKey={(o) => o.partner.id} columns={[['Partner', (o) => <Who p={o.partner} />], ['Level', (o) => TRUST[o.level]], ['Limit', (o) => rupees(o.limit), 'num'], ['Ready', (o) => rupees(o.ready), 'num'], ['Waits for next month', (o) => rupees(o.over), 'num'], ['', (o) => founder && <button className="btn small" onClick={() => waive(o)}>Allow this month</button>]]} /></Section>}
    <Section title={`Commission of ${percent(d.alertBp)} of the fee or more`}><Table rows={d.high} empty="None in the last 90 days." columns={[['Candidate', (a) => <Two top={a.candidate} under={a.code} />], ['Client', (a) => a.client], ['Joined', (a) => day(a.joinedOn)], ['Referrer', (a) => percent(a.referralBp ?? 0), 'num'], ['Client partner', (a) => percent(a.capBp), 'num'], ['Together', (a) => <strong>{percent(a.shareBp)}</strong>, 'num']]} /></Section>
    <Section title="Client money handled slowly"><Table rows={d.slow} empty="Everything was recorded and matched within 3 working days." columns={[['Invoice', (p) => <Two top={<span className="nowrap">{p.invoice}</span>} under={p.client} />], ['Amount', (p) => rupees(p.amount), 'num'], ['Received', (p) => <Two top={day(p.receivedOn)} under={p.reference} />], ['What is slow', (p) => [p.late > 3 && `recorded ${p.late} working days late`, p.waiting > 3 && `not matched for ${p.waiting} working days`].filter(Boolean).join(', ')]]} /></Section>
  </>}</Loaded></>;
}

function Debits() {
  const load = useLoad('/staff/money-checks/debits');
  const founder = useFounder();
  const [dialog, open] = useFormDialog(load.reload);
  const add = () => open({
    title: 'Add bank debits', label: 'Compare', submit: (v) => post('/staff/money-checks/debits', v), done: (r) => `${r.added} added${r.known ? `, ${r.known} were already here` : ''}.`,
    intro: <p>Copy the partner payments from the bank statement or payment report, one on each line.</p>, fields: [{ name: 'rows', label: 'Reference, amount, date, account number', type: 'textarea', hint: 'Example: NEFT12345, 19592.16, 2026-06-10, 50100012345678' }],
  });
  const explain = (d, missing) => open({ title: `Explain ${d.reference}`, submit: (v) => post(`/staff/money-checks/debits/${d.id}/explain`, v), intro: <p>{rupees(d.amount)} on {day(d.debitedOn)}. {d.problem}.</p>, fields: [
    ...(!d.payout && missing.length ? [{ name: 'payoutId', label: 'Which payment was it?', type: 'select', optional: true, options: missing.map((p) => [p.id, `${p.number}, ${p.partner.name}, ${rupees(p.net)}`]) }] : []), { name: 'explanation', label: 'What happened?', type: 'textarea' }] });
  return <>{dialog}<Loaded load={load}>{(d) => <>
    <Section title="Marked as paid, not seen at the bank yet" action={<button className="btn primary" onClick={add}>Add bank debits</button>}><Table rows={d.missing} empty="Every payment was found at the bank." columns={[['Payment', (p) => <Two top={<span className="nowrap">{p.number}</span>} under={p.run} />], ['Partner', (p) => <Who p={p.partner} />], ['Paid', (p) => <Two top={day(p.paidOn)} under={p.reference} />], ['Amount', (p) => rupees(p.net), 'num']]} /></Section>
    <Section title="Bank debits"><Table rows={d.rows} empty="No bank debits added yet." columns={[
      ['Bank reference', (r) => <Two top={r.reference} under={day(r.debitedOn)} />], ['Account', (r) => `Ending ${r.last4}`], ['Amount', (r) => rupees(r.amount), 'num'], ['Payment', (r) => (r.payout ? <Two top={r.payout.partner.name} under={r.payout.number} /> : '–')],
      ['Result', (r) => (!r.problem ? <Badge value="VERIFIED" text="Agrees" /> : <><Badge value={r.explanation ? 'NONE' : 'RED'} text={r.explanation ? 'Explained' : 'Does not agree'} /><div className="under">{r.problem}{r.explanation && `. ${r.explanation}`}</div></>)],
      ['', (r) => founder && r.problem && !r.explanation && !r.mine && <button className="btn small" onClick={() => explain(r, d.missing)}>Explain</button>],
    ]} /></Section>
  </>}</Loaded></>;
}

function Tds() {
  const now = todayInput().slice(0, 7);
  const start = `${now.slice(0, 5)}${String(Math.floor((Number(now.slice(5)) - 1) / 3) * 3 + 1).padStart(2, '0')}`;
  const [range, setRange] = useState({ from: start, to: now });
  const query = `from=${range.from}&to=${range.to}`;
  const load = useLoad(`/staff/money-checks/tds?${query}`);
  const [dialog, open] = useFormDialog(load.reload);
  const add = (m) => open({ title: `TDS deposit for ${m.month}`, submit: (v) => post('/staff/money-checks/tds/challans', { ...v, month: m.month }), intro: <p>{rupees(m.left)} is left to deposit. Do not include interest.</p>, initial: { paidOn: todayInput() },
    fields: [{ name: 'amount', label: 'TDS deposited (₹)', inputMode: 'decimal', half: true }, { name: 'paidOn', label: 'Date deposited', type: 'date', half: true }, { name: 'number', label: 'Challan number' }] });
  const pick = (name, label) => <label>{label} <input type="month" value={range[name]} onChange={(e) => e.target.value && setRange((r) => ({ ...r, [name]: e.target.value }))} /></label>;
  return <>{dialog}<Loaded load={load}>{(d) => <>
    <Section title="TDS each month"><Table rows={d.months} rowKey={(m) => m.month} empty="No TDS has been cut yet." columns={[['Month', (m) => m.month], ['Cut', (m) => rupees(m.cut), 'num'], ['Deposited', (m) => rupees(m.deposited), 'num'], ['Left', (m) => <strong>{rupees(m.left)}</strong>, 'num'], ['Deposit by', (m) => <>{day(m.dueOn)}{m.late && <div><Badge value="RED" text="Late" /></div>}</>], ['Challans', (m) => m.challans.map((c) => <div key={c.id} className="under">{c.number}, {day(c.paidOn)}, {rupees(c.amount)}</div>)], ['', (m) => m.left > 0 && <button className="btn small" onClick={() => add(m)}>Record deposit</button>]]} /></Section>
    <Section title="TDS register" action={<div className="row">{pick('from', 'From')}{pick('to', 'to')}<a className="btn" href={`/api/staff/money-checks/tds/export?${query}`} download>Download for the accountant</a></div>}><Table rows={d.rows} empty="No payments in these months." columns={[['Payment', (r) => <Two top={<span className="nowrap">{r.number}</span>} under={day(r.paidOn)} />], ['Partner', (r) => <Who p={r.partner} />], ['PAN', (r) => (r.panLast4 ? `Ending ${r.panLast4}` : 'Not given')], ['Commission', (r) => rupees(r.gross), 'num'], ['Rate', (r) => percent(r.rateBp), 'num'], ['TDS', (r) => rupees(r.tds), 'num']]} />
      <p className="hint table-note">The download has full PAN numbers and is recorded in the audit log. The accountant must confirm the tax category and rate.</p></Section>
  </>}</Loaded></>;
}

function Families() {
  const load = useLoad('/staff/money-checks/families');
  const founder = useFounder();
  const [dialog, open] = useFormDialog(load.reload);
  const link = (partners) => {
    const options = partners.map((p) => [p.id, `${p.name} (${p.code})`]);
    open({ title: 'Link family accounts', label: 'Link', submit: (v) => post('/staff/money-checks/families', v), intro: <p>Their joinings are counted together for the recruiter's rate, from the next joining on.</p>, fields: [{ name: 'firstId', label: 'Partner', type: 'select', options }, { name: 'secondId', label: 'Family member', type: 'select', options }, { name: 'reason', label: 'How do you know?', type: 'textarea' }] });
  };
  const unlink = (p) => open({ title: `Unlink ${p.name}`, label: 'Unlink', fields: [reason], submit: (v) => post(`/staff/money-checks/families/${p.id}/unlink`, v) });
  return <>{dialog}<Loaded load={load}>{(d) => (
    <Section title="Family accounts" action={founder && <button className="btn primary" onClick={() => link(d.partners)}>Link accounts</button>}><Table rows={d.families} empty="No accounts are linked." columns={[['Partners', (f) => f.partners.map((p) => <div key={p.id} className="row"><Who p={p} />{founder && <button className="link" onClick={() => unlink(p)}>Unlink</button>}</div>)]]} /></Section>
  )}</Loaded></>;
}
