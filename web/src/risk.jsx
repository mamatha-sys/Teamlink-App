import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { post, useLoad, when } from './api.js';
import { Badge, ROLE, Section, Two, Table, useFormDialog, useToast } from './ui.jsx';

export function ScanButton({ reload }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const scan = async () => {
    setBusy(true);
    try {
      const { found } = await post('/staff/risk/scan');
      await reload();
      toast(found ? `${found} new ${found === 1 ? 'alert' : 'alerts'} about partners.` : 'No new alerts about partners.');
    } catch (err) { toast(err.message, true); }
    setBusy(false);
  };
  return <button className="btn" disabled={busy} onClick={scan}>{busy ? 'Checking…' : 'Check for risks now'}</button>;
}

export function StaffAlerts({ refresh }) {
  const { me } = useOutletContext();
  return me.role === 'SUPER_ADMIN' ? <StaffAlertList refresh={refresh} /> : null;
}
function StaffAlertList({ refresh }) {
  const load = useLoad('/staff/risk/staff-alerts');
  const { reload } = load;
  useEffect(() => { reload(); }, [refresh, reload]); // after a scan
  const [form, open] = useFormDialog(load.reload);
  if (!load.data?.length) return load.error ? <div className="empty">{load.error.message}</div> : null;
  const review = (a) => open({ title: `Alert about ${a.employee.name}`, label: 'Mark as checked', fields: [{ name: 'note', label: 'What did you check, and what did you find?', type: 'textarea' }], submit: (v) => post(`/staff/risk/staff-alerts/${a.id}/review`, v) });
  return (
    <Section title="Alerts about employees">{form}
      <p className="under">Only Super Admins see these. An alert about a Super Admin is shown only to the others.</p>
      <Table rows={load.data} columns={[
        ['Employee', (a) => <Two top={a.employee.name} under={ROLE[a.employee.role]} />], ['Alert', (a) => <Two top={a.title} under={`${a.evidence}.`} />], ['Points', (a) => a.points, 'num'], ['When', (a) => when(a.createdAt)],
        ['', (a) => (a.review ? <><Badge value="CHECKED" text="Checked" /><div className="under">{a.review.by}: {a.review.note}</div></> : <button className="btn small" onClick={() => review(a)}>Mark as checked</button>)],
      ]} />
    </Section>
  );
}
