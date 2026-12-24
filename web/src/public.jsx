import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { post, postForm, useLoad } from './api.js';
import { Centre } from './auth.jsx';
import { Form, Loaded } from './ui.jsx';

export function Register() {
  const go = useNavigate();
  const [role, setRole] = useState(null);
  const roles = [['CAP', 'Client partner', 'You introduce companies that want to hire.'], ['FR', 'Freelance recruiter', 'You find candidates for jobs TeamLink shares with you.'], ['CR', 'Candidate referrer', 'You refer people you know.']];
  return (
    <Centre title="Become a TeamLink partner" foot={<>Already a partner? <Link to="/partner">Sign in</Link></>}>
      <fieldset className="roles"><legend>How will you work with us?</legend>
        {roles.map(([v, name, about]) => <label key={v} className={role === v ? 'on' : ''}><input type="radio" name="role" checked={role === v} onChange={() => setRole(v)} /><strong>{name}</strong><span>{about}</span></label>)}
      </fieldset>
      <Form label="Create account" submit={(v) => post('/auth/partner/register', { ...v, role })} onDone={() => go('/partner')} fields={[
        { name: 'name', label: 'Full name, as on your PAN', autoComplete: 'name' }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true, autoComplete: 'tel' }, { name: 'city', label: 'City', half: true, optional: true },
        { name: 'email', label: 'Email', type: 'email', autoComplete: 'username' }, { name: 'password', label: 'Password', type: 'password', autoComplete: 'new-password', hint: 'At least 12 characters, with a number.' },
        { name: 'terms', type: 'checkbox', label: 'I will only share people and companies who agreed to it, and I will not refer myself.' },
      ]} />
    </Centre>
  );
}

export function Consent() {
  const { token } = useParams();
  const load = useLoad(`/public/consent/${encodeURIComponent(token)}`);
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  const send = async (agree) => { setError(null); try { setAnswer((await post(`/public/consent/${encodeURIComponent(token)}`, { agree })).status); } catch (e) { setError(e.message); } };
  return (
    <Centre title="May we use your details?">
      <Loaded load={load}>{(c) => {
        const status = answer ?? c.status;
        if (status === 'DENIED' || status === 'WITHDRAWN') return <p>Thank you. TeamLink will not use your details for this job.</p>;
        return <>
          <p>Hello {c.name}. <strong>{c.referredBy}</strong> shared your details with TeamLink for this job:</p>
          <p className="job-line"><strong>{c.job}</strong>{c.location && <span>{c.location}</span>}</p>
          {status === 'GIVEN' ? <p className="ok-line">You agreed. TeamLink will contact you about this job.</p> : <ul className="points">
            <li>TeamLink will use your name, phone, email and resume only to consider you for this job.</li>
            <li>We may share them with the company that is hiring.</li>
            <li>You can say no now, or change your mind later with this same link.</li>
          </ul>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            <button className="btn" onClick={() => send(false)}>{status === 'GIVEN' ? 'I changed my mind' : 'No, do not use them'}</button>
            {status !== 'GIVEN' && <button className="btn primary" onClick={() => send(true)}>Yes, I agree</button>}
          </div>
        </>;
      }}</Loaded>
    </Centre>
  );
}

export function Refer() {
  const { code } = useParams();
  const load = useLoad(`/public/refer/${encodeURIComponent(code)}`);
  const [done, setDone] = useState(false);
  return (
    <Centre title="Apply through TeamLink">
      <Loaded load={load}>{(d) => {
        if (done) return <p className="ok-line">Thank you. TeamLink will contact you, and will ask for your permission before using your details.</p>;
        if (!d.jobs.length) return <p>No jobs are open for referral today. Please check again later.</p>;
        return <>
          <p className="muted">{d.referredBy} invited you to apply.</p>
          <Form label="Send my details" submit={(v) => postForm(`/public/refer/${encodeURIComponent(code)}`, v)} onDone={() => setDone(true)} fields={[
            { name: 'jobId', label: 'Job', type: 'select', options: d.jobs.map((j) => [j.id, [j.title, j.location].filter(Boolean).join(', ')]) },
            { name: 'name', label: 'Full name', autoComplete: 'name' }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true, autoComplete: 'tel' }, { name: 'email', label: 'Email', type: 'email', half: true, autoComplete: 'email' },
            { name: 'city', label: 'City', half: true, optional: true }, { name: 'experience', label: 'Experience', half: true, optional: true },
            { name: 'file', label: 'Resume (PDF or Word)', type: 'file', accept: '.pdf,.docx', optional: true },
            { name: 'consent', type: 'checkbox', label: 'TeamLink may use these details to consider me for this job.' },
          ]} />
        </>;
      }}</Loaded>
    </Centre>
  );
}
