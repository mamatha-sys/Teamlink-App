import { post, useLoad, when } from './api.js';
import { Badge, useFormDialog, useToast } from './ui.jsx';

const RESULT = {
  SAME: ['VERIFIED', 'Name matches'], CLOSE: ['PENDING', 'Initials differ, look closely'], DIFFERENT: ['REJECTED', 'Different name'],
  INVALID: ['REJECTED', 'Not valid'], FAILED: ['CLOSED', 'No answer from the service'],
};

// Checks the name on a partner's PAN or bank account: by the lookup service if there is
// one, and by typing the name if there is not or it does not answer.
export function useNameChecks(p, reloadList) {
  const load = useLoad(`/staff/name-checks/${p.id}`);
  const toast = useToast();
  const [form, open] = useFormDialog(() => Promise.all([reloadList(), load.reload()]));

  const typePan = (failed) => open({
    title: 'Type the name on the PAN', label: 'Save', done: 'PAN checked.', submit: (v) => post(`/staff/partners/${p.id}/pan-check`, v), fields: [{ name: 'nameOnPan', label: 'Name on the PAN' }],
    intro: <p>{failed && 'The lookup service did not answer. '}Open “Verify PAN Status” on the income tax portal and type the name it shows.</p>,
  });
  const typeBank = (b, failed) => open({
    title: 'Type the name at the bank', label: 'Save', submit: (v) => post(`/staff/bank-accounts/${b.id}/check`, v), fields: [{ name: 'nameAtBank', label: 'Name at the bank' }],
    intro: <p>{failed && 'The lookup service did not answer. '}Send ₹1 to this account and type the name your bank shows.</p>,
    done: (x) => (x.matched ? 'The name matches. The Super Admin can approve it now.' : 'The name is different, so the account was refused.'),
  });
  const lookUp = (title, intro, path, type, words) => open({
    title, label: 'Look up', intro: <p>{intro}</p>, submit: () => post(path),
    after: (r) => (r.result === 'FAILED' ? type(true) : toast(`${r.name ? `“${r.name}”. ` : ''}${words[r.result] ?? words.ok}`, ['DIFFERENT', 'INVALID'].includes(r.result))),
  });

  return {
    form,
    checkPan: () => (load.data?.lookup ? lookUp('Look up the PAN', 'This asks the lookup service for the name on this PAN. It can take a few seconds.', `/staff/name-checks/pan/${p.id}`, typePan,
      { ok: 'The PAN is active and the name matches.', DIFFERENT: 'The name is different, so the PAN is not accepted.', INVALID: 'This PAN is not active.' }) : typePan()),
    checkBank: (b) => (load.data?.lookup ? lookUp('Look up the bank account', 'This sends ₹1 to the account and gets the name from the bank. It can take a few seconds.', `/staff/name-checks/bank/${b.id}`, (failed) => typeBank(b, failed),
      { ok: 'The name matches. The Super Admin can approve it now.', DIFFERENT: 'The name is different, so the account was refused.', INVALID: 'The bank does not accept this account, so it was refused.' }) : typeBank(b)),
    list: load.data?.checks.length > 0 && <><h3>Name checks</h3>{load.data.checks.map((c) => (
      <div className="bank" key={c.id}><div><strong>{c.name ?? 'No name'}</strong><div className="under">{c.of}. {c.typed ? 'Typed' : 'Looked up'} by {c.by}, {when(c.at)}{c.reference && `. Reference ${c.reference}`}</div></div><Badge value={RESULT[c.result][0]} text={RESULT[c.result][1]} /></div>
    ))}</>,
  };
}
