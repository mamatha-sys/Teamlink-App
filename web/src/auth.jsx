import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import { api, post } from './api.js';
import { LangSwitch, t } from './lang/index.jsx';
import { Form, Logo, ROLE, useToast } from './ui.jsx';
import { CompanyFoot } from './public.jsx';

const EMAIL = { name: 'email', label: 'Email', type: 'email', autoComplete: 'username' };
const CODE = { name: 'code', label: '6-digit code', inputMode: 'numeric', autoComplete: 'one-time-code' };

export const Centre = ({ title, children, foot, wide }) => (
  <div className="centre"><main className={wide ? 'wide-main' : ''}><Logo /><LangSwitch /><div className="card"><h1>{t(title)}</h1>{children}</div>{foot && <p className="foot">{foot}</p>}<CompanyFoot /></main></div>
);

function Login({ area, onDone }) {
  const staff = area === 'staff';
  return (
    <Centre title={staff ? 'Staff sign in' : 'Partner sign in'} foot={staff ? <a href="/partner">{t('Partner sign in')}</a> : <>{t('New here?')} <Link to="/register">{t('Become a TeamLink partner')}</Link></>}>
      <Form label="Sign in" fields={[EMAIL, { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' }]} submit={(v) => post(`/auth/${area}/login`, { email: v.email ?? '', password: v.password ?? '' })} onDone={onDone} />
      {!staff && <Link to="/forgot">{t('Forgot password?')}</Link>}
    </Centre>
  );
}

export function TwoStepSetup({ area, onDone }) {
  const [setup, set] = useState(null);
  if (!setup) {
    return <>
      <p className="muted">{t('Two-step sign-in asks for a code from your phone as well as your password. You need an authenticator app such as Google Authenticator.')}</p>
      <Form label="Continue" fields={[{ name: 'password', label: 'Your password', type: 'password', autoComplete: 'current-password' }]} submit={(v) => post(`/auth/${area}/two-step/start`, v)} onDone={set} />
    </>;
  }
  return <>
    <p className="muted">{t('Scan this with your authenticator app, then enter the code it shows.')}</p>
    <img className="qr" src={setup.qr} alt={t('Code to scan with your authenticator app')} />
    <p className="hint">{t('Cannot scan? Enter this key:')} <code>{setup.secret}</code></p>
    <Form label="Turn on" fields={[CODE]} submit={(v) => post(`/auth/${area}/two-step/confirm`, v)} onDone={onDone} />
  </>;
}

export const PasswordForm = ({ area, onDone }) => (
  <Form label="Change password" submit={(v) => post(`/auth/${area}/password`, { current: v.current ?? '', next: v.next })} onDone={onDone} fields={[
    { name: 'current', label: 'Current password', type: 'password', autoComplete: 'current-password' },
    { name: 'next', label: 'New password', type: 'password', autoComplete: 'new-password', hint: 'At least 12 characters, with a number.' },
  ]} />
);

// Holds a signed-in area: shows sign-in, then any set-up step, then the pages.
export function Area({ area, menu }) {
  const [me, setMe] = useState(undefined);
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const navigate = useNavigate();
  const load = useCallback(() => api(`/auth/${area}/me`).then(setMe).catch((e) => (e.status === 401 ? setMe(null) : toast(e.message, true))), [area]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const again = () => { if (me) load(); };
    window.addEventListener('session-changed', again);
    return () => window.removeEventListener('session-changed', again);
  }, [me, load]);

  if (me === undefined) return null;
  if (!me) return <Login area={area} onDone={load} />;
  if (me.step === 'code') return <Centre title="Enter your code" foot={<SignOut area={area} onDone={() => setMe(null)} />}><p className="muted">{t('Open your authenticator app and enter the code for TeamLink Referral.')}</p><Form label="Continue" fields={[CODE]} submit={(v) => post(`/auth/${area}/code`, v)} onDone={load} /></Centre>;
  if (me.step === 'password') return <Centre title="Choose a new password"><PasswordForm area={area} onDone={load} /></Centre>;
  if (me.step === 'enrol') return <Centre title="Set up two-step sign-in"><TwoStepSetup area={area} onDone={load} /></Centre>;

  return (
    <div className="shell">
      <aside className={open ? 'open' : ''}>
        <div className="aside-top"><Logo /><button className="menu-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{t('Menu')}</button></div><LangSwitch />
        <nav onClick={() => setOpen(false)}>
          {menu.filter((m) => !m.roles || m.roles.includes(me.role)).map((m) => <NavLink key={m.to} to={m.to} end={m.end}>{t(m.label)}</NavLink>)}
        </nav>
        <div className="who"><strong>{me.name}</strong><span>{t(ROLE[me.role])}</span><SignOut area={area} onDone={() => { setMe(null); navigate(`/${area}`); }} /></div>
      </aside>
      <main className="content"><Outlet context={{ me, reloadMe: load }} /></main>
    </div>
  );
}
const SignOut = ({ area, onDone }) => <button className="link" onClick={async () => { try { await post(`/auth/${area}/logout`); } finally { onDone(); } }}>{t('Sign out')}</button>;

export function Account() {
  const toast = useToast();
  return <>
    <header className="page-head"><h1>My account</h1></header>
    <div className="card narrow"><h2>Change password</h2><PasswordForm area="staff" onDone={() => toast('Password changed. Other devices were signed out.')} /></div>
  </>;
}
