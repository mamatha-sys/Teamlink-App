import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/app.js';
import { config } from '../src/config.js';
import { db, PASSWORD, partner, staff, wipe } from './helpers.js';

const dist = path.resolve(import.meta.dirname, '../../web/dist');
const built = fs.existsSync(dist);
const PARTNER = 'refer.portal.test';
const STAFF = 'staff.portal.test';
let app;

const get = (host, url) => request(app).get(url).set('Host', host);
const post = (host, url, body = {}) => request(app).post(url).set('Host', host).set('x-teamlink', '1').send(body);
const before = { appUrl: config.appUrl, staffUrl: config.staffUrl };

beforeAll(async () => {
  if (!built) { fs.mkdirSync(dist, { recursive: true }); fs.writeFileSync(path.join(dist, 'index.html'), '<div id="root"></div>'); }
  app = createApp();
  await wipe();
});
beforeEach(() => Object.assign(config, { appUrl: `https://${PARTNER}`, staffUrl: `https://${STAFF}` }));
afterAll(async () => {
  Object.assign(config, before);
  if (!built) fs.rmSync(dist, { recursive: true });
  await db.$disconnect();
});

describe('staff on their own address', () => {
  it('keeps the staff API off the partner address, however it is written', async () => {
    for (const url of ['/api/staff/dashboard', '/api/STAFF/dashboard', '/api/%73taff/dashboard', '/api/auth/staff/me', '/api/auth/%73taff/me', '/api/AUTH/Staff/me']) {
      expect([url, (await get(PARTNER, url)).status]).toEqual([url, 404]);
    }
    await get(STAFF, '/api/staff/dashboard').expect(401);
    await get(`${STAFF}:443`, '/api/auth/staff/me').expect(401);
    await get(PARTNER, '/api/staff/dashboard').set('X-Forwarded-Host', STAFF).expect(404);
  });

  it('keeps the partner and public API off the staff address', async () => {
    for (const url of ['/api/partner/home', '/api/auth/partner/me', '/api/auth/%70artner/me', '/api/public/verify/PTR-1', '/api/public/consent/abc']) {
      expect([url, (await get(STAFF, url)).status]).toEqual([url, 404]);
    }
    await post(STAFF, '/api/auth/partner/register').expect(404);
    await get(PARTNER, '/api/auth/partner/me').expect(401);
    await get(PARTNER, '/api/public/company').expect(200);
    await get(STAFF, '/api/public/company').expect(200);
  });

  it('answers no other host, except the health check', async () => {
    await get('other.test', '/api/public/company').expect(404);
    await get('other.test', '/api/partner/home').expect(404);
    await get('other.test', '/partner').expect(404);
    await get('localhost:4100', '/api/health').expect(200, { ok: true, database: true, files: true });
  });

  it('serves each page on its own address', async () => {
    await get(STAFF, '/').expect(302).expect('Location', '/staff');
    await get(STAFF, '/staff/finance').expect(200);
    await get(STAFF, '/partner').expect(302).expect('Location', `https://${PARTNER}/partner`);
    await get(PARTNER, '/partner/jobs').expect(200);
    await get(PARTNER, '/').expect(200);
    for (const url of ['/staff', '/STAFF/finance', '/%73taff']) await get(PARTNER, url).expect(404);
  });

  it('gives a sign-in cookie that belongs to one address and is useless on the other', async () => {
    const s = await as(() => staff('SUPER_ADMIN'));
    const p = await as(() => partner('CR'));
    const staffIn = await post(STAFF, '/api/auth/staff/login', { email: s.user.email, password: PASSWORD }).expect(200);
    const partnerIn = await post(PARTNER, '/api/auth/partner/login', { email: p.user.email, password: PASSWORD }).expect(200);
    const cookies = [...staffIn.get('Set-Cookie'), ...partnerIn.get('Set-Cookie')];
    expect(cookies.some((c) => /domain=/i.test(c))).toBe(false); // no Domain: the browser sends it to that host only
    const pair = (r, name) => r.get('Set-Cookie').find((c) => c.startsWith(name)).split(';')[0];
    await get(STAFF, '/api/auth/staff/me').set('Cookie', pair(staffIn, 'tl_staff')).expect(200);
    await get(PARTNER, '/api/auth/staff/me').set('Cookie', pair(staffIn, 'tl_staff')).expect(404);
    await get(PARTNER, '/api/auth/partner/me').set('Cookie', pair(staffIn, 'tl_staff')).expect(401);
    await get(PARTNER, '/api/auth/partner/me').set('Cookie', pair(partnerIn, 'tl_partner')).expect(200);
    await get(STAFF, '/api/auth/partner/me').set('Cookie', pair(partnerIn, 'tl_partner')).expect(404);
  });
});

describe('without a staff address', () => {
  it('one address serves both, as before', async () => {
    config.staffUrl = null;
    await get('any.test', '/api/staff/dashboard').expect(401);
    await get('any.test', '/api/auth/partner/me').expect(401);
    await get('any.test', '/staff').expect(200);
    await get('any.test', '/partner').expect(200);
  });
});

describe('health', () => {
  it('says 503 when the files folder cannot be used', async () => {
    const dir = config.storageDir;
    config.storageDir = '/dev/null/nowhere';
    await get(PARTNER, '/api/health').expect(503, { ok: false, database: true, files: false });
    config.storageDir = dir;
  });
});

// The shared helpers sign in on one address.
async function as(make) {
  config.staffUrl = null;
  try { return await make(); } finally { config.staffUrl = `https://${STAFF}`; }
}
