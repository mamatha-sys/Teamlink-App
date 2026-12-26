import { post } from './api.js';
import { useFormDialog } from './ui.jsx';

export function MarkTest({ type, row, reload }) {
  const [form, open] = useFormDialog(reload);
  if (row.isTest) return <div className="notice">Marked as test. Nothing here is ever paid.</div>;
  return <p>{form}<button className="link" onClick={() => open({ title: `Mark ${row.name} as test`, label: 'Mark as test', danger: true, intro: <p>Commission from a test record is never paid. This cannot be undone.</p>, fields: [{ name: 'reason', label: 'Why?', type: 'textarea' }], submit: (v) => post(`/staff/test-records/${type}/${row.id}`, v), done: 'Marked as test.' })}>Mark as test</button></p>;
}
