import { useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { day, post, useLoad, when } from './api.js';
import { Centre } from './auth.jsx';
import { LANGS, t, useLang } from './lang/index.jsx';
import { Badge, Copy, Dialog, Form, Loaded, Page, Section, Table, Tabs, Two, useFormDialog } from './ui.jsx';

// ---- public pages ----------------------------------------------------------------
export const LEGAL = ['safety', 'earnings', 'terms', 'privacy', 'grievance', 'payments', 'use', 'cookies', 'integrity'];

// Web addresses in our own text become links.
export const linked = (line) => line.split(/(https?:\/\/[^\s]+[^\s.,;])/).map((x, i) => (i % 2 ? <a key={x} href={x}>{x}</a> : x));
export const PageText = ({ text }) => (
  <div className="prose">{text.sections.map(([heading, lines], i) => <div className="prose" key={heading ?? i}>{heading && <h2>{heading}</h2>}<ul className="points">{lines.map((l) => <li key={l}>{linked(l)}</li>)}</ul></div>)}</div>
);

export function LegalPage({ slug }) {
  const load = useLoad(`/public/pages/${slug}`);
  const lang = useLang();
  const texts = load.data?.texts;
  const shown = texts?.[lang] ? lang : 'en';
  return (
    <Centre title={texts?.[shown].title ?? 'TeamLink'} wide>
      <Loaded load={load}>{() => <div lang={shown}>
        <PageText text={texts[shown]} />
        {slug === 'safety' && <p className="table-note">{t('To see whether someone really is our partner, {link}.', { link: <Link to="/verify">{t('check their partner ID')}</Link> })}</p>}
      </div>}</Loaded>
    </Centre>
  );
}

const WANT = { SEE: 'See my details', CORRECT: 'Correct my details', ERASE: 'Erase my details', WITHDRAW: 'Stop using my details (withdraw consent)' };
export function YourData() {
  const [done, setDone] = useState(null);
  return (
    <Centre title="Your data" wide>
      {done ? <><p className="ok-line">{t('We have your request. Your number is {code}.', { code: <strong>{done.code}</strong> })}</p><p>{t('TeamLink will call you to check that it is really you, and will answer by {date}. We never ask for money or for a password.', { date: day(done.dueOn) })}</p></> : <>
        <p className="muted">{t('Ask to see, correct or erase the details TeamLink has about you, or withdraw your consent. The {link} says what we keep and why.', { link: <Link to="/privacy">{t('privacy notice')}</Link> })}</p>
        <Form label="Send request" submit={(v) => post('/your-data', v)} onDone={setDone} fields={[
          { name: 'kind', label: 'What do you want?', type: 'select', options: Object.entries(WANT) }, { name: 'name', label: 'Full name', autoComplete: 'name' },
          { name: 'phone', label: 'Mobile number', type: 'tel', half: true, autoComplete: 'tel', hint: 'The one TeamLink knows.' }, { name: 'email', label: 'Email', type: 'email', half: true, optional: true, autoComplete: 'email' },
          { name: 'message', label: 'Anything we should know?', type: 'textarea', optional: true, hint: 'For a correction, write what is wrong and what is right.' },
        ]} /></>}
    </Centre>
  );
}

// ---- staff ----------------------------------------------------------------------------
export function Privacy() {
  const [tab, setTab] = useState('requests');
  return (
    <Page title="Privacy">
      <Tabs value={tab} onChange={setTab} items={[['requests', 'Requests'], ['proof', 'Proof of agreement'], ['pages', 'Legal pages']]} />
      {tab === 'requests' ? <Requests /> : tab === 'proof' ? <Proof /> : <LegalPages />}
    </Page>
  );
}

const KIND = { SEE: 'See details', CORRECT: 'Correct details', ERASE: 'Erase details', WITHDRAW: 'Withdraw consent' };
function Requests() {
  const load = useLoad('/staff/privacy/requests');
  const [openId, setOpen] = useState(null);
  return <Loaded load={load}>{(rows) => <>
    <Table rows={rows} empty="Nobody has asked about their details." columns={[
      ['Request', (r) => <><button className="link strong" onClick={() => setOpen(r.id)}>{KIND[r.kind]}</button><div className="under">{r.code}</div></>], ['Person', (r) => (r.name ? <Two top={r.name} under={r.phone} /> : 'Erased')],
      ['Received', (r) => when(r.createdAt)], ['Answer by', (r) => (r.status === 'OPEN' ? <>{day(r.dueOn)} {r.late && <Badge value="LATE" text="Late" />}</> : '–')],
      ['Status', (r) => (r.status === 'OPEN' ? <Badge value="OPEN" text={r.actedAt ? 'Tell the person' : r.checkedAt ? 'Identity checked' : 'Check identity'} /> : <Two top={<Badge value={r.status === 'DONE' ? 'APPROVED' : 'CLOSED'} text={r.status === 'DONE' ? 'Done' : 'Refused'} />} under={`${r.closedBy}, ${when(r.closedAt)}`} />)],
    ]} />
    {openId && <Request key={openId} r={rows.find((r) => r.id === openId)} reload={load.reload} onClose={() => setOpen(null)} />}
  </>}</Loaded>;
}

const TYPE = { CANDIDATE: 'Candidate', REFERRAL: 'Referral, not agreed', PARTNER: 'Partner', LEAD: 'Contact person at', CLIENT: 'Contact person at', CONTACT: 'Contact list' };
function Request({ r, reload: reloadList, onClose }) {
  const { me } = useOutletContext();
  const found = useLoad(`/staff/privacy/requests/${r.id}/records`);
  const [picked, setPicked] = useState([]);
  const [copy, setCopy] = useState(null);
  const reload = () => Promise.all([reloadList(), found.reload()]);
  const [form, open] = useFormDialog(reload);
  const at = (path) => `/staff/privacy/requests/${r.id}/${path}`;
  const isOpen = r.status === 'OPEN';
  const identity = () => open({ title: 'Who is asking?', label: 'Identity checked', intro: <p>Call the phone number TeamLink already has, not a new one. Ask for their date of birth and one job or partner they know. If the request also gives an email, check that it is theirs.</p>, fields: [{ name: 'note', label: 'How did you check?', type: 'textarea' }], submit: (v) => post(at('identity'), v) });
  const act = {
    SEE: () => open({ title: 'Make a copy', label: 'Make copy', intro: <p>Send it only to the phone or email you checked.</p>, submit: () => post(at('copy'), { records: picked }), after: (x) => setCopy(x.text) }),
    CORRECT: () => open({ title: 'Correct details', intro: <p>Fill in only what changes.</p>, submit: (v) => post(at('correct'), { ...v, records: picked }), fields: [{ name: 'name', label: 'Name', optional: true }, { name: 'phone', label: 'Phone', type: 'tel', half: true, optional: true }, { name: 'email', label: 'Email', type: 'email', half: true, optional: true }, { name: 'dob', label: 'Date of birth', type: 'date', half: true, optional: true }, { name: 'city', label: 'City', half: true, optional: true }] }),
    ERASE: () => open({ title: `Erase ${picked.length === 1 ? 'one record' : `${picked.length} records`} for good`, label: 'Erase', danger: true, intro: <p>This cannot be undone. Phone, email, resume and notes are removed. If there was a joining or a payment, the name and payment records stay for the tax years and are then removed automatically.</p>, submit: () => post(at('erase'), { records: picked }), done: 'Erased.' }),
    WITHDRAW: () => open({ title: 'Withdraw consent', label: 'Withdraw', intro: <p>TeamLink stops using these details for every job. Applications in progress are frozen.</p>, submit: () => post(at('withdraw'), { records: picked }), done: 'Consent withdrawn.' }),
  }[r.kind];
  const close = (refused) => open({ title: refused ? 'Refuse the request' : 'Close the request', label: refused ? 'Refuse' : 'Close', danger: refused, fields: [{ name: 'note', label: refused ? 'Why? Write what you told the person' : 'What did you tell the person?', type: 'textarea' }], submit: (v) => post(at('close'), { ...v, refused }) });
  const mustWait = r.kind === 'ERASE' && (me.role !== 'SUPER_ADMIN' ? 'A Super Admin must erase.' : r.iChecked ? 'You checked who is asking, so another Super Admin must erase.' : null);
  return (
    <Dialog title={`${KIND[r.kind]}, ${r.code}`} onClose={onClose} wide>{form}
      {copy && <Dialog title="Copy for the person" onClose={() => setCopy(null)} wide><pre className="pre">{copy}</pre><Copy text={copy} label="Copy text" /></Dialog>}
      <dl>{r.name && <><dt>Name</dt><dd>{r.name}</dd><dt>Phone</dt><dd>{r.phone}</dd><dt>Email</dt><dd>{r.email ?? 'Not given'}</dd></>}{r.message && <><dt>Message</dt><dd>{r.message}</dd></>}
        <dt>Answer by</dt><dd>{day(r.dueOn)}</dd>{r.checkedAt && <><dt>Identity</dt><dd>Checked by {r.checkedBy}, {when(r.checkedAt)}{r.identityNote && `. ${r.identityNote}`}</dd></>}{r.actedAt && <><dt>Carried out</dt><dd>{r.actedBy}, {when(r.actedAt)}</dd></>}
        {r.closedAt && <><dt>{r.status === 'DONE' ? 'Closed' : 'Refused'}</dt><dd>{r.closedBy}, {when(r.closedAt)}. {r.closeNote}</dd></>}</dl>
      {isOpen && <>
        <h3>What TeamLink holds</h3>
        <Loaded load={found}>{(rows) => (rows.length ? <><p className="hint">Choose only the records that belong to this person. Two people can share an email.</p>
          {rows.map((x) => { const key = `${x.type}:${x.id}`; const blocked = r.kind === 'ERASE' && x.blocks.length > 0; return (
            <label className="check-row" key={key}><input type="checkbox" disabled={blocked} checked={picked.includes(key)} onChange={() => setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]))} />
              <span><strong>{x.name ?? x.phone}</strong> <span className="under">{TYPE[x.type]} {x.about ?? ''} ({x.code}). {[x.name && x.phone, x.email].filter(Boolean).join(', ')}</span>{blocked && <span className="error"> Cannot be erased yet: {x.blocks.join(', ')}.</span>}</span></label>); })}</>
          : <p>Nothing is held under this phone or email.</p>)}</Loaded>
        {r.checkedAt && mustWait && !r.actedAt && <p className="notice table-note">{mustWait}</p>}
        <div className="actions">
          <button className="btn" onClick={() => close(true)}>Refuse</button>
          {!r.checkedAt && <button className="btn primary" onClick={identity}>Check identity</button>}
          {r.checkedAt && !mustWait && picked.length > 0 && <button className={`btn ${r.kind === 'ERASE' ? 'danger' : 'primary'}`} onClick={act}>{{ SEE: 'Make a copy', CORRECT: 'Correct', ERASE: 'Erase', WITHDRAW: 'Withdraw consent' }[r.kind]}</button>}
          {r.checkedAt && (r.actedAt || found.data?.length === 0) && <button className="btn" onClick={() => close(false)}>Close request</button>}
        </div></>}
    </Dialog>
  );
}

function Proof() {
  const [code, setCode] = useState('');
  const load = useLoad(`/staff/privacy/acceptances?code=${encodeURIComponent(code)}`);
  const [text, setText] = useState(null);
  return <>
    <p className="muted">What a partner or candidate agreed to online: which text, when, and from where.</p>
    <form className="search table-note" onSubmit={(e) => { e.preventDefault(); setCode(new FormData(e.target).get('code').trim()); }}><input name="code" aria-label="Partner, candidate or referral code" placeholder="PTR-0001, CAN-00001 or REF-00001" /><button className="btn">Search</button></form>
    {text && <Dialog title={`${text.version}, ${LANGS[text.lang]}`} onClose={() => setText(null)} wide><pre className="pre" lang={text.lang}>{text.text}</pre><p className="hash">SHA-256: {text.textHash}</p></Dialog>}
    {code && <Loaded load={load}>{(rows) => <Table rows={rows} empty="No online agreement is recorded under this code." columns={[
      ['Agreed to', (r) => <><button className="link strong" onClick={() => setText(r)}>{r.kind === 'PARTNER_TERMS' ? 'Partner rules' : 'Use of their details'}</button><div className="under">{r.about ? `${r.about.referral}, job ${r.about.job}, sent by ${r.about.partner}${r.about.now === 'WITHDRAWN' ? '. Withdrawn later' : ''}` : ''}</div></>],
      ['Version', (r) => <Two top={r.version} under={LANGS[r.lang]} />], ['When', (r) => new Date(r.acceptedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Kolkata' })], ['From', (r) => <Two top={r.ip ?? 'Erased'} under={r.userAgent} />],
      ['Text', (r) => <><Badge value={r.confirmed ? 'APPROVED' : 'PENDING'} text={r.confirmed ? 'Page confirmed the text' : 'Not confirmed by the page'} /><div className="hash">{r.textHash}</div></>],
    ]} />}</Loaded>}
  </>;
}

function LegalPages() {
  const load = useLoad('/staff/privacy/pages');
  return <Loaded load={load}>{(d) => <>
    {d.pages.some((p) => !p.reviewed) && <div className="notice">These texts are drafts. A lawyer must read them before real use. The public pages do not say this.</div>}
    {d.missing.length > 0 && <div className="notice bad">The company details {d.missing.join(', ')} are not set on the server, so the public pages leave them out.</div>}
    <Table rows={d.pages} rowKey={(p) => p.slug} empty="" columns={[
      ['Page', (p) => (p.slug === 'consent' ? 'Candidate consent' : <a href={`/${p.slug}`} target="_blank" rel="noreferrer">{p.title}</a>)], ['Languages', (p) => p.langs.map((l) => LANGS[l]).join(', ')], ['Version', (p) => p.version ?? '–'],
      ['Lawyer', (p) => (p.reviewed ? <Badge value="APPROVED" text={p.reviewed} /> : <Badge value="PENDING" text="Draft, not reviewed" />)],
    ]} />
    <Section title="Questions for the lawyer"><ul className="points">{d.questions.map((q) => <li key={q}>{q}</li>)}</ul></Section>
  </>}</Loaded>;
}
