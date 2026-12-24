// Screens that ask for a code sent by SMS.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { post } from './api.js';
import { Centre } from './auth.jsx';
import { t } from './lang/index.jsx';
import { Act, Form } from './ui.jsx';

export const SMS_CODE = { name: 'code', label: '6-digit code from the SMS', inputMode: 'numeric', autoComplete: 'one-time-code' };

export const CodeStep = ({ to, resend, submit, ...form }) => <>
  <p>{t('We sent a code by SMS to the phone ending {last4}. It works for 10 minutes. Do not share it with anyone.', { last4: to })}</p>
  <Form key="code" fields={[SMS_CODE]} submit={async (v) => {
    if (!v.code?.trim()) throw Object.assign(new Error('Enter the code from the SMS.'), { field: 'code' });
    return submit(v);
  }} {...form} />
  <Act className="link" run={resend} done="A new code was sent.">{t('Send a new code')}</Act>
</>;

export function Forgot() {
  const [email, setEmail] = useState(null);
  const [done, setDone] = useState(false);
  const ask = (address) => post('/auth/partner/password/forgot', { email: address });
  const foot = <Link to="/partner">{t('Back to sign in')}</Link>;
  if (done) return <Centre title="Password changed" foot={foot}><p className="ok-line">{t('Your new password is ready. Sign in with it now.')}</p></Centre>;
  return (
    <Centre title="Forgot your password?" foot={foot}>
      {email ? <>
        <p>{t('If {email} has an account, we sent a code by SMS to its phone. Do not share it with anyone. If nothing comes, wait a few minutes and try again, or contact TeamLink.', { email })}</p>
        <Form key="reset" label="Set new password" submit={(v) => post('/auth/partner/password/reset', { ...v, email })} onDone={() => setDone(true)} fields={[SMS_CODE, { name: 'password', label: 'New password', type: 'password', autoComplete: 'new-password', hint: 'At least 12 characters, with a number.' }]} />
        <Act className="link" run={() => ask(email)} done="If the account exists, a new code is on its way.">{t('Send a new code')}</Act>
      </> : <>
        <p className="muted">{t('We will send a code to the phone number you registered with.')}</p>
        <Form key="ask" label="Send code" submit={(v) => ask(v.email ?? '')} onDone={(r, v) => setEmail(v.email.trim())} fields={[{ name: 'email', label: 'Email', type: 'email', autoComplete: 'username' }]} />
      </>}
    </Centre>
  );
}
