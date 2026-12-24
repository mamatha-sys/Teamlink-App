// Inside a client's window: company check, group, government, and the client partner's level.
import { day, post, todayInput, useLoad } from './api.js';
import { Loaded, useFormDialog } from './ui.jsx';

const how = (label) => ({ name: 'reason', label, type: 'textarea' });
const LEVELS = [[1, 'Level 1: introduced the client'], [2, 'Level 2: also brings new jobs'], [3, 'Level 3: runs the account with TeamLink']];

export function ClientCare({ c, clients, founder, reload }) {
  const load = useLoad(`/staff/clients/${c.id}/care`);
  const [form, open] = useFormDialog(() => Promise.all([load.reload(), reload()]));
  const at = `/staff/clients/${c.id}`;
  const check = (k) => open({ title: `Check ${c.name}`, submit: (v) => post(`${at}/kyc`, v), initial: { gstin: c.gstin, ...(k ? { cin: k.cin, directors: k.directors.join(', '), registeredOn: k.registeredOn.slice(0, 10) } : {}) },
    intro: <p>Look the company up on the GST and MCA websites. A client partner can earn only on a company more than 12 months old.</p>,
    fields: [{ name: 'gstin', label: 'GSTIN', half: true }, { name: 'registeredOn', label: 'Registered on', type: 'date', half: true }, { name: 'cin', label: 'CIN', optional: true, hint: 'Every company has one. Firms, LLPs and trusts do not.' }, { name: 'directors', label: 'DIN of each director', optional: true, hint: 'With commas between them. Needed with a CIN.' }, { name: 'note', label: 'What did you check, and how do you know the office is real?', type: 'textarea' }] });
  const join = (withId) => open({ title: 'Same group of companies', label: 'Join', initial: { withId }, submit: (v) => post(`${at}/group`, v), done: 'The companies are now one group.',
    intro: <p>For companies with the same owners. The client partner who came first keeps the whole group, on the same yearly clock. This cannot be undone here.</p>,
    fields: [{ name: 'withId', label: 'Same group as', type: 'select', options: clients.filter((x) => x.id !== c.id).map((x) => [x.id, `${x.name} (${x.code})`]) }, how('How do you know?')] });
  const government = (on) => open({ title: on ? 'Government or public sector' : 'Not government', label: 'Save', danger: on, submit: (v) => post(`${at}/government`, { ...v, isGovernment: on }),
    intro: on && <p>No client partner earns on this client or its group after this, also not on people who already joined.</p>, fields: [how('How do you know?')] });
  const level = (l) => open({ title: "Client partner's level", initial: { level: l.now }, submit: (v) => post(`${at}/level`, v), done: 'Saved. It starts next quarter.',
    intro: <p>This quarter: {l.quarter.joinings} joinings, {l.quarter.invoicesDue} invoices due, {l.quarter.followUps} payment follow-ups by the partner. The new level starts next quarter.</p>, fields: [{ name: 'level', label: 'Level', type: 'select', options: LEVELS }, how('What did the partner do?')] });
  const contact = () => open({ title: `Contact with ${c.name}`, initial: { on: todayInput() }, submit: (v) => post(`${at}/contact`, v), fields: [{ name: 'on', label: 'Date', type: 'date' }, { name: 'note', label: 'Who did you speak to, and about what?', type: 'textarea' }] });
  return (
    <Loaded load={load}>{(d) => <>{form}
      <h3>Company</h3>
      {d.alike.length > 0 && <div className="notice">{d.alike.map((x) => <div key={x.id}>{x.why} as {x.name} ({x.code}). {founder && <button className="link" onClick={() => join(x.id)}>Same group?</button>}</div>)}</div>}
      <dl><dt>Company check</dt><dd>{d.kyc ? `${d.kyc.cin ?? 'No CIN'}, registered ${day(d.kyc.registeredOn)}. ${d.kyc.note} (${d.kyc.by}, ${day(d.kyc.at)})` : 'Not done. Needed before a client partner can earn.'}</dd>
        <dt>Same group</dt><dd>{d.group.map((x) => x.name).join(', ') || 'No other company'}</dd>
        <dt>Last contact</dt><dd>{day(c.lastContactOn) || 'None'}</dd>
        {d.level && <><dt>Partner level</dt><dd>{d.level.now}{d.level.reviews[0] && `. Level ${d.level.reviews[0].level} from ${day(d.level.reviews[0].from)}: ${d.level.reviews[0].reason}`}</dd></>}</dl>
      <div className="row"><button className="btn small" onClick={() => check(d.kyc)}>{d.kyc ? 'Check again' : 'Check company'}</button><button className="btn small" onClick={contact}>Note a contact</button>
        {founder && <><button className="btn small" onClick={() => join()}>Same group as…</button>{d.level && <button className="btn small" onClick={() => level(d.level)}>Change level</button>}<button className="btn small" onClick={() => government(!c.isGovernment)}>{c.isGovernment ? 'Not government' : 'Mark as government'}</button></>}</div>
    </>}</Loaded>
  );
}
