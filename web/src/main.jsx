import '@fontsource-variable/instrument-sans';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, Link, Navigate, RouterProvider } from 'react-router-dom';
import { Account, Area, Centre } from './auth.jsx';
import * as P from './partner.jsx';
import { Consent, Refer, Register, Safety, Terms, Verify } from './public.jsx';
import * as S from './staff.jsx';
import './styles.css';
import { ToastProvider } from './ui.jsx';

const missing = { path: '*', element: <div className="empty">This page does not exist.</div> };
const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/partner" replace /> },
  { path: '/register', element: <Register /> },
  { path: '/consent/:token', element: <Consent /> },
  { path: '/r/:code', element: <Refer /> },
  { path: '/verify/:code?', element: <Verify /> },
  { path: '/safety', element: <Safety /> },
  { path: '/terms', element: <Terms /> },
  { path: '/partner', element: <Area key="partner" area="partner" menu={P.partnerMenu} />, children: [
    { index: true, element: <P.PartnerHome /> }, { path: 'jobs', element: <P.PartnerJobs /> }, { path: 'referrals', element: <P.PartnerReferrals /> },
    { path: 'leads', element: <P.PartnerLeads /> }, { path: 'invoices', element: <P.PartnerInvoices /> }, { path: 'disputes', element: <P.PartnerDisputes /> }, { path: 'earnings', element: <P.PartnerEarnings /> }, { path: 'profile', element: <P.PartnerProfile /> }, missing,
  ] },
  { path: '/staff', element: <Area key="staff" area="staff" menu={S.staffMenu} />, children: [
    { index: true, element: <S.Dashboard /> }, { path: 'applications', element: <S.Applications /> }, { path: 'jobs', element: <S.Jobs /> }, { path: 'clients', element: <S.Clients /> }, { path: 'partners', element: <S.Partners /> },
    { path: 'finance', element: <S.Finance /> }, { path: 'disputes', element: <S.Disputes /> }, { path: 'fraud', element: <S.Fraud /> }, { path: 'reports', element: <S.Reports /> },
    { path: 'audit', element: <S.Audit /> }, { path: 'users', element: <S.Users /> }, { path: 'contacts', element: <S.Contacts /> }, { path: 'account', element: <Account /> }, missing,
  ] },
  { path: '*', element: <Centre title="This page does not exist"><Link to="/partner">Go to sign in</Link></Centre> },
]);

createRoot(document.getElementById('root')).render(<ToastProvider><RouterProvider router={router} /></ToastProvider>);
