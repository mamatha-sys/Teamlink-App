import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { post, postForm, rupees, useLoad } from './api.js';
import { Centre } from './auth.jsx';
import { t, useLang } from './lang/index.jsx';
import { linked, PageText } from './privacy.jsx';
import { CodeStep, SMS_CODE } from './codes.jsx';
import { Badge, Form, Loaded, ROLE } from './ui.jsx';

export function CompanyFoot() {
  const { data: c } = useLoad('/public/company');
  return (
    <footer className="company">
      <span><Link to="/safety">{t('Never pay for a job')}</Link> · <Link to="/report">{t('Report a problem')}</Link> · <Link to="/verify">{t('Check a partner')}</Link> · <Link to="/terms">{t('Partner rules')}</Link> · <Link to="/your-data">{t('Your data')}</Link> · <Link to="/grievance">{t('Complaints')}</Link></span>
      <span>{[['privacy', 'Privacy'], ['payments', 'Fees and refunds'], ['use', 'Terms of use'], ['cookies', 'Cookies'], ['integrity', 'No bribes']].map(([to, label], i) => <span key={to}>{i > 0 && ' · '}<Link to={`/${to}`}>{t(label)}</Link></span>)}</span>
      {c && <span>{[c.name, c.address, c.cin && `CIN ${c.cin}`].filter(Boolean).join(', ')}</span>}
      {c && (c.phone || c.email) && <span>{[c.phone, c.email].filter(Boolean).join(' · ')}</span>}
      {c?.grievanceOfficer && <span>{t('Grievance officer:')} {c.grievanceOfficer}</span>}
    </footer>
  );
}

export function Register() {
  const go = useNavigate();
  const [role, setRole] = useState(null);
  const terms = useLoad('/public/pages/terms');
  const lang = useLang();
  const rules = terms.data?.texts[lang] ?? terms.data?.texts.en;
  const [form, setForm] = useState(null);
  const [codeTo, setCodeTo] = useState(null);
  const send = (v) => post('/auth/partner/register', { ...v, termsHash: rules?.hash });
  const next = (r, v) => { if (!r.codeSent) return go('/partner'); setForm(v); return setCodeTo(r.to); };
  const roles = [
    ['CAP', 'You introduce companies that want to hire, and follow up their payments.'], ['FR', 'You find candidates for jobs TeamLink shares with you.'],
    ['CR', 'You refer people you know.'], ['CORP', 'Your company recruits for jobs TeamLink shares with it.'],
  ];
  return (
    codeTo ? <Centre title="Confirm your phone"><CodeStep to={codeTo} label="Create account" submit={(v) => send({ ...form, role, code: v.code ?? '' })} resend={() => send({ ...form, role })} onDone={next} onCancel={() => setCodeTo(null)} /></Centre>
    : <Centre title="Become a TeamLink partner" foot={<>{t('Already a partner?')} <Link to="/partner">{t('Sign in')}</Link></>}>
      <p className="muted">{t('Joining is free. You earn only from completed joinings, never from bringing in other partners.')}</p>
      <fieldset className="roles"><legend>{t('How will you work with us?')}</legend>
        {roles.map(([v, about]) => <label key={v} className={role === v ? 'on' : ''}><input type="radio" name="role" checked={role === v} onChange={() => setRole(v)} /><strong>{t(ROLE[v])}</strong><span>{t(about)}</span></label>)}
      </fieldset>
      <h2>{t('Partner rules')}</h2>
      <div className="terms-box" tabIndex={0} role="region" aria-label={t('Partner rules')}><Loaded load={terms}>{() => <PageText text={rules} />}</Loaded></div>
      <Form label="Create account" initial={form ?? {}} submit={(v) => send({ ...v, role })} onDone={next} fields={[
        { name: 'name', label: 'Full name, as on your PAN', autoComplete: 'name' }, { name: 'dob', label: 'Date of birth', type: 'date', half: true, autoComplete: 'bday' }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true, autoComplete: 'tel' },
        { name: 'email', label: 'Email', type: 'email', half: true, autoComplete: 'username' }, { name: 'city', label: 'City', half: true, optional: true }, { name: 'password', label: 'Password', type: 'password', autoComplete: 'new-password', hint: 'At least 12 characters, with a number.' },
        { name: 'notRelated', type: 'checkbox', label: 'I do not work for TeamLink, did not in the last 12 months, and am not related to anyone who does.' },
        { name: 'clientWork', label: 'Companies where you or a close relative work', type: 'textarea', optional: true, hint: 'One on each line, with who works there. You cannot earn on these companies.' },
        { name: 'terms', type: 'checkbox', label: 'I have read and accept the partner rules above. I will never take money from a candidate.' },
      ]} />
    </Centre>
  );
}

export function Consent() {
  const { token } = useParams();
  const load = useLoad(`/public/consent/${encodeURIComponent(token)}`);
  const lang = useLang();
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  const notice = load.data?.texts[lang];
  const [asked, setAsked] = useState(false);
  const path = `/public/consent/${encodeURIComponent(token)}`;
  const askCode = async () => { await post(`${path}/code`); setAsked(true); };
  const yes = async (c) => { if (!c.needsCode) return send(true); setError(null); try { await askCode(); } catch (e) { setError(e.message); } return null; };
  const answerWith = (body) => post(path, { ...body, lang, textHash: notice.hash });
  const send = async (agree) => { setError(null); try { setAnswer((await answerWith({ agree })).status); } catch (e) { setError(e.message); } };
  return (
    <Centre title={notice?.title ?? 'TeamLink'}>
      <Loaded load={load}>{(c) => {
        const status = answer ?? c.status;
        if (status === 'DENIED' || status === 'WITHDRAWN') return <p lang={lang}>{notice.refused}</p>;
        return <div lang={lang}>
          <p>{c.forwardTo ? notice.forward.replace('{client}', () => c.forwardTo).replace('{job}', '') : notice.by.replace('{referrer}', () => `${c.referredBy} (${c.partnerCode})`).replace('{job}', '')}</p>
          <p className="job-line"><strong>{c.job}</strong>{c.location && <span>{c.location}</span>}</p>
          {status === 'GIVEN' ? <p className="ok-line">{notice.agreed}</p> : <ul className="points">{notice.points.map((x) => <li key={x}>{linked(x)}</li>)}</ul>}
          {asked && status !== 'GIVEN' && <><p>{notice.sent}</p>
            <Form label={notice.confirm} fields={[{ ...SMS_CODE, label: notice.code }]} submit={(v) => answerWith({ agree: true, code: v.code ?? '' })} onDone={(r) => setAnswer(r.status)} />
            <button className="link" onClick={() => yes(c)}>{notice.again}</button></>}
          {error && <p className="error" role="alert">{t(error)}</p>}
          <div className="actions">
            <button className="btn" onClick={() => send(false)}>{status === 'GIVEN' ? notice.undo : notice.no}</button>
            {status !== 'GIVEN' && !asked && <button className="btn primary" onClick={() => yes(c)}>{notice.yes}</button>}
          </div>
        </div>;
      }}</Loaded>
    </Centre>
  );
}

const range = (j) => t('{from} to {to} a year', { from: rupees(j.ctcFrom), to: rupees(j.ctcTo) });
export function Refer() {
  const { code } = useParams();
  const load = useLoad(`/public/refer/${encodeURIComponent(code)}`);
  const [done, setDone] = useState(false);
  return (
    <Centre title="Apply through TeamLink">
      <Loaded load={load}>{(d) => {
        if (done) return <p className="ok-line">{t('Thank you. TeamLink will send you a link to confirm, and then call you.')}</p>;
        if (!d.jobs.length) return <p>{t('No jobs are open for referral today. Please check again later.')}</p>;
        return <>
          <p className="muted">{t('{name} invited you to apply. TeamLink never asks candidates for money.', { name: d.referredBy })}</p>
          <Form label="Send my details" submit={(v) => postForm(`/public/refer/${encodeURIComponent(code)}`, v)} onDone={() => setDone(true)} fields={[
            { name: 'jobId', label: 'Job', type: 'select', options: d.jobs.map((j) => [j.id, [j.title, j.location, range(j)].filter(Boolean).join(', ')]) },
            { name: 'name', label: 'Full name', autoComplete: 'name' }, { name: 'dob', label: 'Date of birth', type: 'date', half: true, autoComplete: 'bday' }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true, autoComplete: 'tel' }, { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' },
            { name: 'city', label: 'City', half: true, optional: true }, { name: 'experience', label: 'Experience', half: true, optional: true }, { name: 'councilNo', label: 'Council registration number', optional: true, hint: 'For nurses and doctors.' },
            { name: 'file', label: 'Resume (PDF or Word)', type: 'file', accept: '.pdf,.docx', optional: true },
            { name: 'consent', type: 'checkbox', label: 'TeamLink may use these details to consider me for this job.' },
          ]} />
        </>;
      }}</Loaded>
    </Centre>
  );
}

export function Verify() {
  const { code } = useParams();
  const go = useNavigate();
  return (
    <Centre title="Check a TeamLink partner">
      <p className="muted">{t('Ask the person for their partner ID, like PTR-0001, and enter it here.')}</p>
      <Form label="Check" initial={{ code: code ?? '' }} fields={[{ name: 'code', label: 'Partner ID' }]} submit={async (v) => go(`/verify/${encodeURIComponent(v.code.trim())}`)} />
      {code && <Verified key={code} code={code} />}
    </Centre>
  );
}
function Verified({ code }) {
  const load = useLoad(`/public/verify/${encodeURIComponent(code)}`);
  if (load.error) return <p className="notice bad">{t(load.error.message)} {t('Do not share your details, and do not pay anything.')}</p>;
  return <Loaded load={load}>{(p) => <div className="job-line"><strong>{p.name}</strong><span>{p.code}, {t(ROLE[p.role]).toLowerCase()}. {t('Independent Referral Partner, not a TeamLink employee.')}</span><p><Badge value={p.active ? 'ACTIVE' : 'SUSPENDED'} text={p.active ? 'Active partner' : 'Not active now'} /></p></div>}</Loaded>;
}
