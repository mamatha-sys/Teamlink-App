import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { post, postForm, rupees, useLoad } from './api.js';
import { Centre } from './auth.jsx';
import { Badge, Form, Loaded, ROLE } from './ui.jsx';

export function CompanyFoot() {
  const { data: c } = useLoad('/public/company');
  return (
    <footer className="company">
      <span><Link to="/safety">Never pay for a job</Link> · <Link to="/verify">Check a partner</Link> · <Link to="/terms">Partner rules</Link></span>
      {c && <span>{[c.name, c.address, c.cin && `CIN ${c.cin}`].filter(Boolean).join(', ')}</span>}
      {c && (c.phone || c.email) && <span>{[c.phone, c.email].filter(Boolean).join(' · ')}</span>}
      {c?.grievanceOfficer && <span>Grievance officer: {c.grievanceOfficer}</span>}
    </footer>
  );
}

export function Register() {
  const go = useNavigate();
  const [role, setRole] = useState(null);
  const roles = [
    ['CAP', 'You introduce companies that want to hire, and follow up their payments.'], ['FR', 'You find candidates for jobs TeamLink shares with you.'],
    ['CR', 'You refer people you know.'], ['CORP', 'Your company recruits for jobs TeamLink shares with it.'],
  ];
  return (
    <Centre title="Become a TeamLink partner" foot={<>Already a partner? <Link to="/partner">Sign in</Link></>}>
      <p className="muted">Joining is free. You earn only from completed joinings, never from bringing in other partners.</p>
      <fieldset className="roles"><legend>How will you work with us?</legend>
        {roles.map(([v, about]) => <label key={v} className={role === v ? 'on' : ''}><input type="radio" name="role" checked={role === v} onChange={() => setRole(v)} /><strong>{ROLE[v]}</strong><span>{about}</span></label>)}
      </fieldset>
      <Form label="Create account" submit={(v) => post('/auth/partner/register', { ...v, role })} onDone={() => go('/partner')} fields={[
        { name: 'name', label: 'Full name, as on your PAN', autoComplete: 'name' }, { name: 'dob', label: 'Date of birth', type: 'date', half: true, autoComplete: 'bday' }, { name: 'phone', label: 'Mobile number', type: 'tel', half: true, autoComplete: 'tel' },
        { name: 'email', label: 'Email', type: 'email', half: true, autoComplete: 'username' }, { name: 'city', label: 'City', half: true, optional: true }, { name: 'password', label: 'Password', type: 'password', autoComplete: 'new-password', hint: 'At least 12 characters, with a number.' },
        { name: 'notRelated', type: 'checkbox', label: 'I do not work for TeamLink, did not in the last 12 months, and am not related to anyone who does.' },
        { name: 'terms', type: 'checkbox', label: <>I have read and accept the <Link to="/terms" target="_blank">partner rules</Link>. I will never take money from a candidate.</> },
      ]} />
    </Centre>
  );
}

// The notice from V2 section 12.3. A lawyer should read all three before launch.
const NOTICE = {
  en: { name: 'English', title: 'May we use your details?', by: (n) => `${n} gave your details to TeamLink for this job:`, points: [
    'TeamLink Consultants will use your name, phone, email and CV only to assess you for jobs, and to share your profile with hiring companies for roles you approve.', 'By agreeing you confirm that you are 18 or older.', 'TeamLink never charges candidates. If anyone asked you for money, say no here and tell us when we call.', 'You can change your mind at any time with this same link.',
  ], yes: 'Yes, I agree', no: 'No, do not use them', undo: 'I changed my mind', agreed: 'You agreed. TeamLink will call you soon.', refused: 'Thank you. TeamLink will not use your details for this job.' },
  te: { name: 'తెలుగు', title: 'మీ వివరాలను మేము వాడవచ్చా?', by: (n) => `${n} ఈ ఉద్యోగం కోసం మీ వివరాలను TeamLink కు ఇచ్చారు:`, points: [
    'TeamLink Consultants మీ పేరు, ఫోన్, ఈమెయిల్, CV లను ఉద్యోగాలకు మిమ్మల్ని పరిశీలించడానికి, మీరు అంగీకరించిన ఉద్యోగాల కోసం నియమించుకునే సంస్థలకు మీ ప్రొఫైల్ పంపడానికి మాత్రమే వాడుతుంది.', 'అంగీకరిస్తే, మీకు 18 ఏళ్లు నిండాయని నిర్ధారిస్తున్నారు.', 'TeamLink క్యాండిడేట్ల నుంచి ఎప్పుడూ డబ్బు తీసుకోదు. ఎవరైనా డబ్బు అడిగితే, ఇక్కడ "వద్దు" అని చెప్పి, మేము కాల్ చేసినప్పుడు మాకు చెప్పండి.', 'ఇదే లింక్‌తో ఎప్పుడైనా మీ అంగీకారాన్ని వెనక్కి తీసుకోవచ్చు.',
  ], yes: 'అవును, అంగీకరిస్తున్నాను', no: 'వద్దు, వాడకండి', undo: 'నా నిర్ణయం మార్చుకున్నాను', agreed: 'మీరు అంగీకరించారు. TeamLink త్వరలో మీకు కాల్ చేస్తుంది.', refused: 'ధన్యవాదాలు. ఈ ఉద్యోగం కోసం TeamLink మీ వివరాలను వాడదు.' },
  hi: { name: 'हिन्दी', title: 'क्या हम आपकी जानकारी इस्तेमाल कर सकते हैं?', by: (n) => `${n} ने इस नौकरी के लिए आपकी जानकारी TeamLink को दी है:`, points: [
    'TeamLink Consultants आपका नाम, फ़ोन, ईमेल और CV सिर्फ़ नौकरियों के लिए आपको परखने और आपकी मंज़ूर की हुई नौकरियों के लिए कंपनियों को आपकी प्रोफ़ाइल भेजने में इस्तेमाल करेगा।', 'सहमति देकर आप पुष्टि करते हैं कि आपकी उम्र 18 साल या उससे ज़्यादा है।', 'TeamLink उम्मीदवारों से कभी पैसे नहीं लेता। अगर किसी ने पैसे माँगे हैं, तो यहाँ "नहीं" चुनें और हमारे कॉल पर हमें बताएँ।', 'आप इसी लिंक से कभी भी अपना फ़ैसला बदल सकते हैं।',
  ], yes: 'हाँ, मैं सहमत हूँ', no: 'नहीं, इस्तेमाल न करें', undo: 'मैंने अपना फ़ैसला बदल लिया', agreed: 'आपने सहमति दे दी है। TeamLink जल्द ही आपको कॉल करेगा।', refused: 'धन्यवाद। TeamLink इस नौकरी के लिए आपकी जानकारी इस्तेमाल नहीं करेगा।' },
};

export function Consent() {
  const { token } = useParams();
  const load = useLoad(`/public/consent/${encodeURIComponent(token)}`);
  const [lang, setLang] = useState('en');
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  const t = NOTICE[lang];
  const send = async (agree) => { setError(null); try { setAnswer((await post(`/public/consent/${encodeURIComponent(token)}`, { agree })).status); } catch (e) { setError(e.message); } };
  return (
    <Centre title={t.title}>
      <div className="langs">{Object.entries(NOTICE).map(([k, n]) => <button key={k} lang={k} aria-pressed={lang === k} onClick={() => setLang(k)}>{n.name}</button>)}</div>
      <Loaded load={load}>{(c) => {
        const status = answer ?? c.status;
        if (status === 'DENIED' || status === 'WITHDRAWN') return <p lang={lang}>{t.refused}</p>;
        return <div lang={lang}>
          <p>{t.by(`${c.referredBy} (${c.partnerCode})`)}</p>
          <p className="job-line"><strong>{c.job}</strong>{c.location && <span>{c.location}</span>}</p>
          {status === 'GIVEN' ? <p className="ok-line">{t.agreed}</p> : <ul className="points">{t.points.map((x) => <li key={x}>{x}</li>)}</ul>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="actions">
            <button className="btn" onClick={() => send(false)}>{status === 'GIVEN' ? t.undo : t.no}</button>
            {status !== 'GIVEN' && <button className="btn primary" onClick={() => send(true)}>{t.yes}</button>}
          </div>
        </div>;
      }}</Loaded>
    </Centre>
  );
}

const range = (j) => `${rupees(j.ctcFrom)} to ${rupees(j.ctcTo)} a year`;
export function Refer() {
  const { code } = useParams();
  const load = useLoad(`/public/refer/${encodeURIComponent(code)}`);
  const [done, setDone] = useState(false);
  return (
    <Centre title="Apply through TeamLink">
      <Loaded load={load}>{(d) => {
        if (done) return <p className="ok-line">Thank you. TeamLink will send you a link to confirm, and then call you.</p>;
        if (!d.jobs.length) return <p>No jobs are open for referral today. Please check again later.</p>;
        return <>
          <p className="muted">{d.referredBy} invited you to apply. TeamLink never asks candidates for money.</p>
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
      <p className="muted">Ask the person for their partner ID, like PTR-0001, and enter it here.</p>
      <Form label="Check" initial={{ code: code ?? '' }} fields={[{ name: 'code', label: 'Partner ID' }]} submit={async (v) => go(`/verify/${encodeURIComponent(v.code.trim())}`)} />
      {code && <Verified key={code} code={code} />}
    </Centre>
  );
}
function Verified({ code }) {
  const load = useLoad(`/public/verify/${encodeURIComponent(code)}`);
  if (load.error) return <p className="notice bad">{load.error.message} Do not share your details, and do not pay anything.</p>;
  return <Loaded load={load}>{(p) => <div className="job-line"><strong>{p.name}</strong><span>{p.code}, {ROLE[p.role].toLowerCase()}</span><p><Badge value={p.active ? 'ACTIVE' : 'SUSPENDED'} text={p.active ? 'Active partner' : 'Not active now'} /></p></div>}</Loaded>;
}

export const Safety = () => (
  <Centre title="TeamLink never asks candidates for money" wide>
    <div className="prose">
      <p>TeamLink Consultants never charges candidates any fee, deposit, registration or training amount at any stage. No partner, recruiter or referrer may collect money in our name.</p>
      <p><strong>If anyone asks you to pay, do not pay.</strong> Tell us using the contact details below, and report it at <a href="https://cybercrime.gov.in">cybercrime.gov.in</a> or call 1930.</p>
      <p>To see whether someone really is our partner, <Link to="/verify">check their partner ID</Link>.</p>
    </div>
  </Centre>
);

export const Terms = () => (
  <Centre title="Partner rules" wide>
    <div className="prose">
      <h2>Joining</h2>
      <ul className="points"><li>Joining is free. There is no deposit and no payment for bringing in other partners.</li><li>One person has one account, with their own PAN, phone and bank account.</li><li>TeamLink staff, their relatives, and people who left TeamLink in the last 12 months cannot be partners. People who work for a client cannot earn from that client.</li><li>Never take money, gifts or deposits from a candidate. The account is closed at once and unpaid commission is lost.</li></ul>
      <h2>Candidates and companies</h2>
      <ul className="points"><li>Send people only after speaking to them. A candidate becomes yours when they agree on TeamLink's own link, within 72 hours. If two partners send one person, the first agreement counts.</li><li>TeamLink calls every candidate. If they do not know you, the referral is cancelled.</li><li>People TeamLink spoke to in the last 180 days, and companies in the last 24 months, are not credited.</li><li>A company you introduce is protected for 90 days, and needs a client meeting within 21 days.</li></ul>
      <h2>Money</h2>
      <ul className="points"><li>Your share is a percent of the fee the client actually pays. It is fixed when you send the candidate.</li><li>It is paid after the client's replacement period ends, the client confirms the person is still employed, and the money is in TeamLink's bank account.</li><li>If the person leaves inside the replacement period, no commission is due. If the client gets money back, that part is taken from your next payment.</li><li>Payments go out on the 10th of the month, to a bank account in your own name, after TDS. A changed account waits 15 days.</li><li>All commissions on one joining together are never more than half of the fee.</li></ul>
      <h2>Checks and disputes</h2>
      <ul className="points"><li>The portal watches for misuse. TeamLink writes to you before acting, and you have 7 days to answer.</li><li>You can dispute a decision within 30 days, and appeal once to another person.</li></ul>
    </div>
  </Centre>
);
