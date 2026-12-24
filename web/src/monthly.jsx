// The founder's monthly check (section 10.5), and the warning when a run is approved without it.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, day, post, rupees, useLoad, when } from './api.js';
import { Act, Badge, Dialog, Loaded, Page, percent, ROLE, Section, Table, Two, useFormDialog, useToast } from './ui.jsx';

const Who = ({ p }) => <Two top={p.name} under={`${p.code}, ${ROLE[p.role].toLowerCase()}`} />;
const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const Missing = () => <Badge value="REJECTED" text="Missing" />;

// [minutes, what to do, where to act]
const HOW = {
  PAYMENTS: [10, 'Open the bank statement. Every client payment on it should be recorded, and every payment below should be on it.', '/staff/finance?tab=invoices'],
  PARTNERS: [5, 'Is each new partner a real person with checked papers? Does anyone share a phone, email or bank account with an employee?', '/staff/partners'],
  BANKS: [5, 'Call each partner on the phone number you already had, and ask if they changed their account.', '/staff/partners'],
  CHANGES: [10, 'Look for a change you did not expect or did not agree to.', '/staff/audit'],
  EXCEPTIONS: [10, 'These can be right. Make sure you know why each one happened.', '/staff/finance'],
  LINES: [10, 'The system chose these, and the choice cannot be changed. Open the proof, and compare the references with the bank statement.', null],
  CREDITS: [5, 'Is each credit note real, and was the commission taken back? Compare the TDS paid to the tax department with your register.', '/staff/finance?tab=invoices'],
  FILE: [5, 'Approve the run, then tick this. After paying, compare the bank debits with the approved file, and check that the last backup worked.', '/staff/finance'],
};

const Block = ({ title, children }) => <><h3 className="block-title">{title}</h3>{children}</>;

const LISTS = {
  PAYMENTS: (rows, { by }) => <Table rows={rows} empty="Every recorded payment is matched with the bank." columns={[
    ['Bank reference', (r) => <Two top={r.reference} under={day(r.receivedOn)} />], ['Client', (r) => <Two top={r.client} under={r.invoice} />], ['Recorded by', (r) => by(r.recordedById)], ['Received', (r) => rupees(r.received), 'num'],
  ]} />,
  PARTNERS: (d, { by }) => <>
    <Block title="Match with staff"><Table rows={d.matches} empty="No match found." columns={[['Partner', (r) => <Who p={r.partner} />], ['Match', (r) => <span className="blocked cap">{r.who}</span>], ['Status', (r) => <Badge value={r.status} />]]} /></Block>
    <Block title="New partners"><Table rows={d.partners} empty="No new partners." columns={[['Partner', (r) => <Who p={r} />], ['Registered', (r) => when(r.createdAt)], ['PAN', (r) => (r.panChecked ? 'Checked' : 'Not checked')], ['Verified by', (r) => (r.verifiedAt ? by(r.verifiedById) : '–')], ['Status', (r) => <Badge value={r.status} />]]} /></Block>
  </>,
  BANKS: (rows, { by }) => <Table rows={rows} empty="No partner changed their bank account." columns={[
    ['Partner', (r) => <Who p={r.partner} />], ['Call', (r) => r.phone], ['New account', (r) => <Two top={`Ending ${r.last4}`} under={when(r.createdAt)} />], ['Checked by', (r) => (r.checkedById ? by(r.checkedById) : '–')], ['Decided by', (r) => (r.verifiedById ? by(r.verifiedById) : '–')],
    ['Status', (r) => <><Badge value={r.status} />{r.status === 'VERIFIED' && r.usableFrom && <div className="under">Can be paid from {day(r.usableFrom)}</div>}</>],
  ]} />,
  CHANGES: (d) => <><Table rows={d.rows} empty="Nothing was changed." columns={[['Kind', (r) => r.kind], ['When', (r) => when(r.at)], ['Who', (r) => r.by], ['Change', (r) => <Two top={r.action} under={r.detail} />]]} />
    {d.total > d.rows.length && <p className="hint table-note">Showing the latest {d.rows.length} of {d.total}. The rest are in the audit log.</p>}</>,
  EXCEPTIONS: (d, { by, limits }) => <>
    <Block title={`Commission above ${percent(limits.highShareBp)} of the fee`}><Table rows={d.high} empty="None." columns={[['Candidate', (r) => <Two top={r.candidate} under={r.code} />], ['Partners', (r) => r.partners.join(', ')], ['Share', (r) => percent(r.shareBp), 'num'], ['Commission', (r) => rupees(r.amount), 'num']]} /></Block>
    <Block title="Possible duplicates"><Table rows={d.duplicates} empty="None." columns={[['Why', (r) => r.why], ['Joinings', (r) => r.joinings.map((j) => <div key={j.code}>{j.candidate}, {j.code}: {rupees(j.amount)} to {j.partner}</div>)]]} /></Block>
    <Block title={`Payments of ${rupees(limits.largePayout)} or more`}><Table rows={d.large} empty="None." columns={[['Partner', (r) => <Who p={r.partner} />], ['Payment', (r) => r.number], ['Status', (r) => <Badge value={r.status} />], ['Commission', (r) => rupees(r.gross), 'num']]} /></Block>
    <Block title={`One partner earns over ${percent(limits.concentrationBp)} of all commission`}><Table rows={d.onePartner} empty="None." columns={[['Partner', (r) => <Who p={r.partner} />], ['Share', (r) => percent(r.shareBp), 'num']]} /></Block>
    <Block title={`One employee approves over ${percent(limits.concentrationBp)} of a partner's candidates`}><Table rows={d.oneEmployee} empty="None." columns={[['Partner', (r) => <Who p={r.partner} />], ['Employee', (r) => by(r.employeeId)], ['Candidates', (r) => r.count, 'num'], ['Share', (r) => percent(r.shareBp), 'num']]} /></Block>
    <p className="hint table-note">The last two look at {limits.concentrationDays} days, and only when there are {limits.concentrationMin} or more.</p>
  </>,
  LINES: (rows, { by }) => <Table rows={rows} empty="No new partner payments to check." columns={[
    ['Paid to', (r) => <Two top={r.partner.name} under={`${rupees(r.amount)}, ${r.payout.number}`} />], ['Candidate', (r) => <Two top={r.candidate} under={r.application} />],
    ['Consent', (r) => (r.consent ? <Two top={when(r.consent.at)} under={`To ${r.consent.partner}`} /> : <Missing />)], ['Joining', (r) => (r.joining ? <Two top={<a href={`/api/staff/files/${r.joining.fileId}`} download>Open proof</a>} under={day(r.joining.on)} /> : <Missing />)],
    ['Still employed', (r) => (r.guarantee ? <Two top={day(r.guarantee.at)} under={by(r.guarantee.byId)} /> : <Missing />)],
    ['Client paid', (r) => (r.receipts.length ? r.receipts.map((x) => <Two key={x.reference} top={x.reference} under={day(x.receivedOn)} />) : <Missing />)], ['Partner paid', (r) => <Two top={r.payout.reference} under={day(r.payout.paidOn)} />],
  ]} />,
  CREDITS: (d, { by }) => <>
    <Block title="Credit notes"><Table rows={d.credits} empty="None." columns={[['Credit note', (r) => <Two top={r.number} under={r.invoice} />], ['Client', (r) => <Two top={r.client} under={r.reason} />], ['Asked by', (r) => by(r.createdById)], ['Approved by', (r) => (r.approvedById ? by(r.approvedById) : <Badge value="DRAFT" />)], ['Amount', (r) => rupees(r.amount), 'num']]} /></Block>
    <Block title="Commission taken back"><Table rows={d.clawbacks} empty="None." columns={[['Partner', (r) => <Who p={r.partner} />], ['Candidate', (r) => <Two top={r.candidate} under={r.application} />], ['Why', (r) => r.note], ['Status', (r) => <Badge value={r.state} />], ['Amount', (r) => rupees(r.amount), 'num']]} /></Block>
  </>,
  FILE: (rows, { by }) => <Table rows={rows} empty="No payment run yet." columns={[
    ['Run', (r) => <Two top={r.number} under={`${r.count} partners, for ${day(r.runOn)}`} />], ['Prepared by', (r) => by(r.preparedById)], ['Approved by', (r) => (r.approvedById ? <Two top={by(r.approvedById)} under={when(r.approvedAt)} /> : '–')], ['Status', (r) => <Badge value={r.status} text={r.status === 'APPROVED' ? 'To pay' : undefined} />],
    ['Bank file', (r) => (r.fileSame === null ? 'Not made yet' : r.fileSame ? <Two top="Same as approved" under={`Fingerprint ${r.fileHash.slice(0, 16)}`} /> : <Badge value="REJECTED" text="Changed after approval" />)], ['To pay', (r) => rupees(r.total), 'num'],
  ]} />,
};

export function MonthlyCheck() {
  const [month, setMonth] = useState('');
  const load = useLoad(`/staff/monthly-check?month=${month}`);
  const [form, open] = useFormDialog(load.reload);
  const d = load.data;
  return (
    <Page title="Monthly check" action={d?.months.length > 1 && <select className="month" aria-label="Month" value={d.month} onChange={(e) => setMonth(e.target.value)}>{d.months.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}</select>}>{form}
      <Loaded load={load}>{() => {
        const done = d.parts.filter((p) => p.done).length;
        const by = (id) => d.staff[id] ?? 'Unknown';
        return <>
          <p className="muted">{monthName(d.month)}: {done} of {d.parts.length} parts done. {d.current ? `Finish before partners are paid on ${day(d.dueOn)}. It takes about 60 minutes.` : 'An older month can only be read.'}</p>
          {d.parts.map((p, i) => {
            const [minutes, how, to] = HOW[p.part];
            return <Section key={p.part} title={<>{i + 1}. {p.title} {p.done ? <Badge value="VERIFIED" text="Done" /> : <Badge value="PENDING" text={d.current ? 'To do' : 'Not done'} />}</>} action={d.current && (p.done
              ? <Act run={() => post(`/staff/monthly-check/${d.month}/${p.part}/undo`)} done="Opened again." reload={load.reload}>Open again</Act>
              : <button className="btn small primary" onClick={() => open({ title: p.title, label: 'Tick as done', fields: [{ name: 'note', label: 'Note', type: 'textarea', optional: true, hint: 'What you found, or what you will do about it.' }], done: 'Ticked.', submit: (v) => post(`/staff/monthly-check/${d.month}/${p.part}`, { ...v, seenTo: d.at }) })}>Tick as done</button>)}>
              {d.current && <p className="muted check-how">{how} About {minutes} minutes.{to && <> <Link to={to}>Open the page</Link></>}</p>}
              {p.done && <div className="notice good">{by(p.done.byId)}, {when(p.done.at)}.{p.done.note && ` ${p.done.note}`}</div>}
              {p.list && LISTS[p.part](p.list, { by, limits: d.limits })}
              {d.current && ['PARTNERS', 'BANKS', 'CHANGES', 'EXCEPTIONS', 'CREDITS', 'FILE'].includes(p.part) && <p className="hint table-note">{p.since ? `Shows everything since the last check on ${when(p.since)}.` : 'Shows everything so far, because this is the first check.'}</p>}
            </Section>;
          })}
        </>;
      }}</Loaded>
    </Page>
  );
}

// Asks once more when the check is not finished. It never blocks.
export function ApproveRun({ run, reload, children }) {
  const [left, setLeft] = useState(null);
  const approve = () => post(`/staff/runs/${run.id}/approve`);
  const close = () => setLeft(null);
  const toast = useToast();
  const start = async () => {
    const { unchecked } = await api('/staff/monthly-check/before-paying');
    if (unchecked.length) setLeft(unchecked);
    else { await approve(); await reload(); toast('Approved. The bank file is ready.'); }
  };
  return <>
    <Act className="btn primary" run={start}>{children}</Act>
    {left && <Dialog title="The monthly check is not finished" onClose={close}>
      <p className="intro">Not checked yet:</p>
      <ul className="points">{left.map((t) => <li key={t}>{t}</li>)}</ul>
      <p className="intro">You can still approve. The audit log will show that the check was not finished.</p>
      <div className="actions"><Link className="btn" to="/staff/monthly-check">Go to the monthly check</Link><Act className="btn primary" run={async () => { await approve(); close(); }} done="Approved. The bank file is ready." reload={reload}>Approve anyway</Act></div>
    </Dialog>}
  </>;
}
