// With STAFF_URL set, staff pages and the staff API answer only on that host, and
// everything else only on the APP_URL host. Without it, one address serves both.
import { config } from '../config.js';
import { bad, notFound } from '../lib/errors.js';

const hostOf = (url) => new URL(url).hostname;

// The Host header itself: X-Forwarded-Host could be set by the visitor.
function siteOf(req) {
  let host;
  try { host = hostOf(`http://${req.headers.host}`); } catch { return null; }
  if (host === hostOf(config.staffUrl)) return 'staff';
  return host === hostOf(config.appUrl) ? 'partner' : null;
}

// Compared the way Express matches routes: decoded, and in any letter case.
function partsOf(req) {
  try {
    return req.path.split('/').filter(Boolean).map((p) => decodeURIComponent(p).toLowerCase());
  } catch { throw bad('The request could not be read.'); }
}

export function apiHost(req, res, next) {
  if (!config.staffUrl) return next();
  const site = siteOf(req);
  const [a, b] = partsOf(req);
  const staffApi = a === 'staff' || (a === 'auth' && b === 'staff');
  const shared = a === 'public' && b === 'company'; // the footer of every page
  if (site && (shared || (site === 'staff') === staffApi)) return next();
  throw notFound();
}

export function pageHost(req, res, next) {
  if (!config.staffUrl) return next();
  const site = siteOf(req);
  const parts = partsOf(req);
  const staffPage = parts[0] === 'staff';
  if (site && (site === 'staff') === staffPage) return next();
  if (site === 'staff') return res.redirect(parts.length ? `${config.appUrl}${req.path}` : '/staff');
  return res.status(404).type('text').send('This page does not exist.');
}
