import '@fontsource-variable/instrument-sans';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, Navigate, RouterProvider } from 'react-router-dom';
import { Account, Area, Centre } from './auth.jsx';
import { Calls } from './calls.jsx';
import { MonthlyCheck } from './monthly.jsx';
import { MoneyChecks } from './moneychecks.jsx';
import { ProblemReports, Rates, Report } from './conduct.jsx';
import { Forgot } from './codes.jsx';
import * as P from './partner.jsx';
import { Consent, Refer, Register, Verify } from './public.jsx';
import { PartnerScreening } from './screening.jsx';
import { LEGAL, LegalPage, Privacy, YourData } from './privacy.jsx';
import * as S from './staff.jsx';
import { t, translated } from './lang/index.jsx';
import './styles.css';
import { ToastProvider } from './ui.jsx';

const Missing = () => <div className="empty">{t('This page does not exist.')}</div>;
const Lost = () => <Centre title="This page does not exist"><Link to="/partner">{t('Go to sign in')}</Link></Centre>;
const missing = { path: '*', element: <Missing /> };
const router = createBrowserRouter(translated([
  { path: '/', element: <Navigate to="/partner" replace /> },
  { path: '/register', element: <Register /> },
  { path: '/forgot', element: <Forgot /> },
  { path: '/consent/:token', element: <Consent /> },
  { path: '/r/:code', element: <Refer /> },
  { path: '/verify/:code?', element: <Verify /> },
  ...LEGAL.map((slug) => ({ path: `/${slug}`, element: <LegalPage key={slug} slug={slug} /> })),
  { path: '/your-data', element: <YourData /> },
  { path: '/report', element: <Report /> },
  { path: '/partner', element: <Area key="partner" area="partner" menu={P.partnerMenu} />, children: [
    { index: true, element: <P.PartnerHome /> }, { path: 'jobs', element: <P.PartnerJobs /> }, { path: 'referrals', element: <P.PartnerReferrals /> }, { path: 'screening', element: <PartnerScreening /> },
    { path: 'leads', element: <P.PartnerLeads /> }, { path: 'invoices', element: <P.PartnerInvoices /> }, { path: 'disputes', element: <P.PartnerDisputes /> }, { path: 'earnings', element: <P.PartnerEarnings /> }, { path: 'profile', element: <P.PartnerProfile /> }, missing,
  ] },
  { path: '/staff', element: <Area key="staff" area="staff" menu={S.staffMenu} />, children: [
    { index: true, element: <S.Dashboard /> }, { path: 'applications', element: <S.Applications /> }, { path: 'calls', element: <Calls /> }, { path: 'jobs', element: <S.Jobs /> }, { path: 'clients', element: <S.Clients /> }, { path: 'partners', element: <S.Partners /> },
    { path: 'finance', element: <S.Finance /> }, { path: 'money-checks', element: <MoneyChecks /> }, { path: 'disputes', element: <S.Disputes /> }, { path: 'fraud', element: <S.Fraud /> }, { path: 'problem-reports', element: <ProblemReports /> }, { path: 'rates', element: <Rates /> }, { path: 'reports', element: <S.Reports /> },
    { path: 'audit', element: <S.Audit /> }, { path: 'privacy', element: <Privacy /> }, { path: 'users', element: <S.Users /> }, { path: 'contacts', element: <S.Contacts /> }, { path: 'monthly-check', element: <MonthlyCheck /> }, { path: 'account', element: <Account /> }, missing,
  ] },
  { path: '*', element: <Lost /> },
]));

createRoot(document.getElementById('root')).render(<ToastProvider><RouterProvider router={router} /></ToastProvider>);
