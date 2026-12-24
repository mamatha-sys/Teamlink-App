import net from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../src/config.js';
import { change } from '../src/db.js';
import { addDays, today } from '../src/lib/dates.js';
import { queueDailyMail, sendDue, startMailer } from '../src/mailer.js';
import { queueMail } from '../src/services/mail.js';
import { agreed, browser, consent, daysAgo, db, forge, invoice, joined, latest, owns, partner, PASSWORD, payRun, person, readyInJune, receive, refer, staff, travel, trusted, world } from './helpers.js';

// A small mail server. reply(command, message) may answer something else than the usual.
const smtp = { inbox: [], open: 0, reply: null };
const server = net.createServer((socket) => {
  smtp.open += 1;
  let mail = { to: [], raw: null };
  let buffer = '';
  const say = async (command, usual) => {
    const answer = (await smtp.reply?.(command, mail)) ?? usual;
    if (answer === 'HANG_UP') socket.destroy();
    else if (answer !== 'SILENT') socket.write(`${answer}\r\n`);
  };
  socket.on('error', () => {}).on('close', () => { smtp.open -= 1; });
  say('CONNECT', '220 fake');
  socket.on('data', async (chunk) => {
    buffer += chunk;
    for (;;) {
      const end = mail.raw === null ? '\r\n' : '\r\n.\r\n';
      const at = buffer.indexOf(end);
      if (at < 0) return;
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + end.length);
      if (mail.raw !== null) {
        const done = { ...mail, raw: line };
        mail = { to: [], raw: null };
        smtp.inbox.push(done);
        await say('BODY', '250 kept');
      } else if (line.startsWith('EHLO')) await say('EHLO', '250 fake');
      else if (line.startsWith('RCPT')) { mail.to.push(line.match(/<(.*)>/)[1]); await say('RCPT', '250 ok'); }
      else if (line === 'DATA') { mail.raw = ''; await say('DATA', '354 go'); }
      else await say(line.split(' ')[0], '250 ok');
    }
  });
});

let w;
const outbox = (where = {}) => db.emailOutbox.findMany({ where, orderBy: { createdAt: 'asc' } });
const put = (key = 'k', to = 'a@b.test') => change((tx) => queueMail(tx, key, to, { subject: 'Hello', text: 'Text', path: '/partner' }));
const subjects = async (to) => (await outbox({ to })).map((m) => m.subject);
const only = async () => (await outbox())[0];

beforeAll(async () => { await new Promise((r) => { server.listen(0, '127.0.0.1', r); }); });
afterAll(() => server.close());
beforeEach(async () => {
  w = await world();
  config.mail = { host: '127.0.0.1', port: server.address().port, user: null, password: '', from: 'TeamLink <notices@teamlink.test>', timeout: 400 };
  Object.assign(smtp, { inbox: [], reply: null });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  // Nothing private is ever written, whatever the test did.
  const text = (await outbox()).map((m) => `${m.subject}\n${m.body}`).join('\n');
  for (const p of await db.partner.findMany({ include: { bankAccounts: true } })) {
    for (const secret of [p.phoneKey, p.panLast4, p.name, ...p.bankAccounts.map((b) => b.last4)]) if (secret) expect(text).not.toMatch(new RegExp(`\\b${secret}\\b`));
  }
  for (const s of await db.submission.findMany()) for (const secret of [s.name, s.phoneKey, s.emailKey]) expect(text).not.toContain(secret);
  config.mail = null;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('sending', () => {
  it('sends the text with the portal link and the warning about fraud', async () => {
    await put();
    await sendDue();
    expect(smtp.inbox).toHaveLength(1);
    const raw = smtp.inbox[0].raw.replace(/=\r\n/g, '');
    for (const part of ['To: a@b.test', 'Subject: Hello', '@teamlink.test>', 'http://localhost:5190/partner', 'never charges candidates', 'cybercrime.gov.in or call 1930']) expect(raw).toContain(part);
    expect((await only()).status).toBe('SENT');
  });

  it('writes nothing when SMTP is not set, and nothing when the change fails', async () => {
    await expect(change(async (tx) => { await queueMail(tx, 'x', 'a@b.test', { subject: 's', text: 't' }); throw new Error('no'); })).rejects.toThrow('no');
    config.mail = null;
    await put();
    expect(await outbox()).toHaveLength(0);
    await startMailer()();
  });

  it('two senders at once send each email once', async () => {
    for (let i = 0; i < 20; i += 1) await put(`k${i}`, `p${i}@b.test`);
    await Promise.all([sendDue(), sendDue(), sendDue(), sendDue()]);
    expect(smtp.inbox.map((m) => m.to[0]).sort()).toEqual(Array.from({ length: 20 }, (_, i) => `p${i}@b.test`).sort());
  });

  it('waits longer after each failure, gives up in the end, and loses nothing before', async () => {
    smtp.reply = (c) => (c === 'RCPT' ? '451 later' : null);
    await put();
    const waits = [];
    for (let i = 0; i < 8; i += 1) {
      await sendDue();
      const m = await only();
      if (m.status === 'QUEUED') waits.push(Math.round((m.nextAt - Date.now()) / 60_000));
      const tries = m.attempts;
      await sendDue(); // too early: not tried
      expect((await only()).attempts).toBe(tries);
      await db.emailOutbox.updateMany({ data: { nextAt: new Date(0) } });
    }
    expect(waits).toEqual([1, 5, 30, 120, 360, 720, 1440]);
    expect((await only()).status).toBe('FAILED');
    expect(smtp.inbox).toHaveLength(0);
  });

  it('sends later when the mail server comes back', async () => {
    const { port } = config.mail;
    config.mail.port = 1;
    await put();
    await sendDue();
    expect(await only()).toMatchObject({ status: 'QUEUED', attempts: 1 });
    config.mail.port = port;
    await db.emailOutbox.updateMany({ data: { nextAt: new Date(0) } });
    await sendDue();
    expect((await only()).status).toBe('SENT');
  });

  it('does not try a wrong address again, and goes on with the next', async () => {
    smtp.reply = (c, m) => (c === 'RCPT' && m.to[0] === 'bad@b.test' ? '550 no such person' : null);
    await put('a', 'bad@b.test');
    await put('b', 'good@b.test');
    await sendDue();
    expect((await outbox()).map((m) => m.status)).toEqual(['FAILED', 'SENT']);
  });

  it('keeps every email when our own set-up is refused', async () => {
    smtp.reply = (c) => (c === 'MAIL' ? '530 sign in first' : null);
    await put('a', 'a@b.test');
    await put('b', 'b@b.test');
    await sendDue();
    expect((await outbox()).map((m) => [m.status, m.attempts])).toEqual([['QUEUED', 1], ['QUEUED', 0]]);
  });

  it.each(['HANG_UP', 'SILENT'])('never sends again when the answer to the text is lost (%s)', async (answer) => {
    smtp.reply = (c) => (c === 'BODY' ? answer : null);
    await put();
    await sendDue();
    const m = await only();
    expect(m.status).toBe('FAILED');
    expect(m.error).toContain('may have arrived');
    expect(smtp.inbox).toHaveLength(1);
  });

  it.each(['CONNECT', 'EHLO', 'MAIL', 'RCPT', 'DATA'])('tries again when the server hangs up at %s, before the text', async (at) => {
    smtp.reply = (c) => (c === at ? 'HANG_UP' : null);
    await put();
    await sendDue();
    expect((await only()).status).toBe('QUEUED');
  });

  it('never sends a password over a connection without encryption', async () => {
    const seen = [];
    smtp.reply = (c) => { seen.push(c); return null; };
    Object.assign(config.mail, { user: 'me', password: 'secret' });
    await put();
    await sendDue();
    expect((await only()).status).toBe('QUEUED');
    expect(seen).not.toContain('AUTH');
    expect(smtp.inbox).toHaveLength(0);
  });

  it('does not repeat an email that was cut off by a crash', async () => {
    await put();
    await db.emailOutbox.updateMany({ data: { status: 'SENDING', startedAt: new Date(Date.now() - 11 * 60_000) } });
    await sendDue();
    expect((await only()).status).toBe('FAILED');
    expect(smtp.inbox).toHaveLength(0);
  });

  it('a mail server that never answers does not hold up a request', async () => {
    smtp.reply = () => 'SILENT';
    config.mail.timeout = 3000;
    const p = await partner('CR');
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'Please explain the last referral' }).expect(201);
    const stop = startMailer();
    await vi.waitFor(() => expect(smtp.open).toBe(1), 3000);
    const from = performance.now();
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'Please explain this one as well' }).expect(201);
    expect(performance.now() - from).toBeLessThan(1500);
    const [a] = await outbox({ status: 'SENDING' });
    expect(a).toBeTruthy();
    smtp.reply = null;
    await stop();
    expect(await outbox({ status: 'SENDING' })).toHaveLength(0);
  }, 40_000);
});

describe('what is sent', () => {
  it('partner approved and rejected', async () => {
    const [a, b] = [await partner('CR', { status: 'PENDING', photoId: 'x', panCheckedAt: new Date() }), await partner('CR', { status: 'PENDING' })];
    await w.admin.post(`/staff/partners/${a.partner.id}/status`, { status: 'ACTIVE' }).expect(200);
    await w.admin.post(`/staff/partners/${b.partner.id}/status`, { status: 'REJECTED', note: 'Secret staff reason' }).expect(200);
    expect(await subjects(a.partner.email)).toEqual(['Your TeamLink partner account is approved']);
    const [m] = await outbox({ to: b.partner.email });
    expect(m.subject).toContain('was not approved');
    expect(m.body).not.toContain('Secret');
  });

  it('a notice, with the day to reply by and without its text', async () => {
    const p = await partner('CR');
    await travel('2026-06-01');
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'Account 12345678901 of Ravi, 9876543210' }).expect(201);
    const [m] = await outbox({ to: p.partner.email });
    expect(m.subject).toContain('8 Jun 2026');
    expect(m.body).not.toMatch(/Ravi|\d{10}/);
  });

  it('the candidate says yes, or no, which opens a fraud case', async () => {
    const p = await partner('CR');
    await agreed(w, p);
    await refer(w, p).expect(201);
    await consent(w, (await latest()).id, false);
    const mine = await subjects(p.partner.email);
    expect(mine[0]).toMatch(/^The candidate said yes: /);
    expect(mine[1]).toMatch(/^The candidate said no: /);
    const caseMail = (await outbox()).filter((m) => m.subject.startsWith('Fraud case')).map((m) => m.to).sort();
    expect(caseMail).toEqual([w.admin.user.email, w.fraud.user.email].sort());
  });

  it('the second partner is not told that the candidate is theirs', async () => {
    const [a, b] = [await partner('CR'), await partner('CR')];
    const who = person();
    await refer(w, a, who).expect(201);
    const first = await latest();
    await refer(w, b, who).expect(201);
    const second = await latest();
    await consent(w, second.id);
    await consent(w, first.id);
    expect((await subjects(b.partner.email))[0]).toContain('said yes');
    expect((await subjects(a.partner.email))[0]).toContain('not credited');
  });

  it('joining and payment', async () => {
    trusted();
    const p = await partner('CR');
    await readyInJune(w, p);
    await travel('2026-06-05');
    const [payout] = await payRun(w, '2026-06-10');
    const mine = await outbox({ to: p.partner.email });
    expect(mine.map((m) => m.subject)).toEqual([expect.stringContaining('said yes'), 'Joining recorded: Sales Manager', `Payment ${payout.number} made`]);
    expect(mine[2].body).toContain((payout.net / 100).toLocaleString('en-IN'));
    expect(mine[2].body).not.toContain('NEFT');
  });

  it('a decided dispute, and the appeal', async () => {
    const p = await partner('CR');
    const d = await db.dispute.create({ data: { code: 'DSP-T', partnerId: p.partner.id, reason: 'I sent this person first' } });
    await w.fraud.post(`/staff/disputes/${d.id}/resolve`, { uphold: false, resolution: 'Secret reason here' }).expect(200);
    await p.post(`/partner/disputes/${d.id}/appeal`, { appeal: 'Please look at it again' }).expect(200);
    await w.admin.post(`/staff/disputes/${d.id}/resolve`, { uphold: false, resolution: 'Secret reason here' }).expect(200);
    const mails = await outbox({ to: p.partner.email });
    expect(mails).toHaveLength(2);
    expect(mails[0].body).toContain('appeal once');
    expect(mails[1].body).not.toContain('appeal once');
    expect(mails[0].body).not.toContain('Secret');
  });

  it('a changed bank account, to the old email as well', async () => {
    const p = await partner('CR');
    const old = p.partner.email;
    await w.fraud.post(`/staff/partners/${p.partner.id}/notices`, { text: 'Hello, please say hello' }).expect(201);
    await db.partner.update({ where: { id: p.partner.id }, data: { email: 'thief@mail.test', emailKey: 'thief@mail.test' } });
    await db.user.update({ where: { id: p.user.id }, data: { email: 'thief@mail.test' } });
    await p.post('/partner/profile/bank', { holder: 'Test', account: '55500011122', accountAgain: '55500011122', ifsc: 'HDFC0001234', password: PASSWORD }).expect(201);
    const row = await db.partnerBankAccount.findFirst({ where: { partnerId: p.partner.id, status: 'PENDING' } });
    await w.fin1.post(`/staff/bank-accounts/${row.id}/check`, { nameAtBank: p.partner.name }).expect(200);
    await w.admin.post(`/staff/bank-accounts/${row.id}/decide`, { approve: true, note: 'Spoke on the phone' }).expect(200);
    for (const to of [old, 'thief@mail.test']) expect(await subjects(to)).toEqual(expect.arrayContaining(['Someone asked to change your bank account', 'Your bank account for payments was changed']));
  });

  it('a sign-in from a new device, once, for partners and staff', async () => {
    const p = await partner('CR');
    expect(await outbox()).toHaveLength(0); // the first sign-in
    const other = browser();
    for (let i = 0; i < 2; i += 1) await other.post('/auth/partner/login', { email: p.partner.email, password: PASSWORD }).expect(200);
    await browser().post('/auth/partner/login', { email: p.partner.email, password: 'wrong' }).expect(401);
    expect(await subjects(p.partner.email)).toEqual(['New sign-in to your TeamLink account']);
    await browser().post('/auth/staff/login', { email: w.fin1.user.email, password: PASSWORD }).expect(200);
    expect((await outbox({ to: w.fin1.user.email }))[0].body).toContain('/staff/account');
  });
});

describe('once a day', () => {
  it('reminds the client and the client partner on days 0, 7, 15 and 30, until it is paid', async () => {
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, daysAgo(200));
    await db.client.update({ where: { id: w.client.id }, data: { email: 'accounts@bright.test' } });
    const inv = await invoice(w, await joined(w, cr));
    const reminded = [];
    for (let n = -1; n <= 34; n += 1) {
      await travel(addDays(inv.dueOn, n));
      const before = (await outbox({ to: 'accounts@bright.test' })).length;
      await Promise.all([queueDailyMail(), queueDailyMail()]); // two servers
      const after = await outbox({ to: 'accounts@bright.test' });
      if (after.length > before) reminded.push([n, after.length - before]);
    }
    expect(reminded).toEqual([[0, 1], [7, 1], [15, 1], [30, 1]]);
    expect((await subjects(cap.partner.email)).filter((s) => s.startsWith('Follow up'))).toHaveLength(4);
    const [first] = await outbox({ to: 'accounts@bright.test' });
    expect(first.body).toContain('due today');
    expect(first.body).not.toContain('/partner');
    expect(first.body).not.toContain(cap.partner.email);
  });

  it('stops when the client has paid, and catches up after a short stop', async () => {
    const [cap, cr] = [await partner('CAP'), await partner('CR')];
    await owns(w, cap, daysAgo(200));
    const inv = await invoice(w, await joined(w, cr));
    await travel(addDays(inv.dueOn, 9));
    await queueDailyMail();
    expect((await subjects(cap.partner.email)).filter((s) => s.startsWith('Follow up'))).toHaveLength(1);
    await receive(w, inv, { on: new Date(inv.dueOn).toISOString().slice(0, 10), match: false });
    await travel(addDays(inv.dueOn, 15));
    await queueDailyMail();
    expect((await subjects(cap.partner.email)).filter((s) => s.startsWith('Follow up'))).toHaveLength(1);
  });

  it('tells recruiters about overdue calls once a day', async () => {
    const gone = await staff('RECRUITER', {});
    await db.user.update({ where: { id: gone.user.id }, data: { status: 'DISABLED' } });
    await agreed(w, await partner('CR'));
    await queueDailyMail();
    const calls = async () => (await outbox()).filter((m) => m.subject === 'Overdue calls to candidates: 1').map((m) => m.to).sort();
    expect(await calls()).toEqual([]);
    await forge('OwnershipClaim', () => db.ownershipClaim.updateMany({ data: { createdAt: addDays(new Date(), -3) } }));
    await queueDailyMail();
    await queueDailyMail();
    expect(await calls()).toEqual([w.admin.user.email, w.recruiter.user.email].sort());
    await travel(addDays(today(), 1));
    await queueDailyMail();
    expect(await calls()).toHaveLength(4);
  });
});
