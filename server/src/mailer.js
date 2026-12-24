// Sends the emails in the outbox, apart from any request, and queues the daily ones.
import MailComposer from 'nodemailer/lib/mail-composer';
import SMTPConnection from 'nodemailer/lib/smtp-connection';
import { Readable } from 'node:stream';
import { config, policy } from './config.js';
import { change, db } from './db.js';
import { addDays, today, ymd } from './lib/dates.js';
import { rupees } from './lib/money.js';
import { clientOwner } from './services/clients.js';
import { mailDomain, queueMail, toStaff } from './services/mail.js';
import { invoiceView } from './services/money.js';

const MINUTE = 60_000;
const WAITS = [1, 5, 30, 120, 360, 720, 1440]; // minutes before each new try
const STUCK = 10 * MINUTE;

// ---- one email over SMTP ---------------------------------------------------------------
async function deliver(m) {
  const mail = new MailComposer({
    from: config.mail.from, to: m.to, subject: m.subject, text: m.body, messageId: `<${m.id}@${mailDomain()}>`, headers: { 'Auto-Submitted': 'auto-generated' },
  }).compile();
  const message = Readable.from([await mail.build()]);
  const { host, port, user, password } = config.mail;
  const smtp = new SMTPConnection({ host, port, secure: port === 465, requireTLS: !!user, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: config.mail.timeout ?? MINUTE });
  try {
    await new Promise((resolve, reject) => {
      const then = (next) => (err) => (err ? reject(err) : next());
      smtp.on('error', reject);
      smtp.on('end', () => reject(new Error('The mail server closed the connection')));
      const send = () => smtp.send(mail.getEnvelope(), message, then(resolve));
      smtp.connect(then(user ? () => smtp.login({ user, pass: password }, then(send)) : send));
    });
  } catch (err) {
    // The text had started to go out and no answer came, so it may have arrived.
    err.unsure = message.readableFlowing !== null && !err.responseCode;
    throw err;
  } finally {
    smtp.close();
  }
}

// ---- the queue -------------------------------------------------------------------------
// Of two servers, only the one whose update finds the row still QUEUED gets the email.
async function takeNext() {
  for (;;) {
    const now = new Date();
    const m = await db.emailOutbox.findFirst({ where: { status: 'QUEUED', nextAt: { lte: now } }, orderBy: { nextAt: 'asc' } });
    if (!m) return null;
    const { count } = await db.emailOutbox.updateMany({ where: { id: m.id, status: 'QUEUED' }, data: { status: 'SENDING', startedAt: now, attempts: { increment: 1 } } });
    if (count) return { ...m, attempts: m.attempts + 1 };
  }
}

// An email that may already have arrived is never tried again: the portal has the same news.
export async function sendDue(stopped = () => false) {
  if (!config.mail) return;
  const { count } = await db.emailOutbox.updateMany({ where: { status: 'SENDING', startedAt: { lt: new Date(Date.now() - STUCK) } }, data: { status: 'FAILED', error: 'The server stopped while sending. It may have arrived.' } });
  if (count) console.error(`${count} emails were cut off while sending and may not have arrived.`);
  for (let m = await takeNext(); m; m = stopped() ? null : await takeNext()) {
    try {
      await deliver(m);
    } catch (err) {
      const thisOne = ['RCPT TO', 'DATA'].includes(err.command) || (err.code === 'EENVELOPE' && !err.responseCode); // this address or this email; anything else is our set-up or the network
      const refused = thisOne && (err.responseCode ?? 500) >= 500;
      const wait = WAITS[m.attempts - 1];
      const again = wait && !refused && !err.unsure;
      const error = `${err.unsure ? 'It may have arrived. ' : ''}${err.message}`.slice(0, 500);
      await db.emailOutbox.update({ where: { id: m.id }, data: again ? { status: 'QUEUED', nextAt: new Date(Date.now() + wait * MINUTE), error } : { status: 'FAILED', error } });
      console.error(`Email ${m.id} ${again ? `not sent, next try in ${wait} minutes` : 'failed'}: ${err.code ?? ''} ${err.responseCode ?? ''}`);
      if (!thisOne) return; // leave the others for the next round
      continue;
    }
    await db.emailOutbox.update({ where: { id: m.id }, data: { status: 'SENT', sentAt: new Date(), error: null } });
  }
}

// ---- once a day ------------------------------------------------------------------------
// Safe to run many times and on many servers: each email has a key that is used once.
export async function queueDailyMail() {
  if (!config.mail) return;
  await change(async (tx) => {
    await clientReminders(tx);
    const late = await tx.ownershipClaim.count({ where: { subjectType: 'CANDIDATE', status: 'PENDING', createdAt: { lt: new Date(Date.now() - policy.callHours * 60 * MINUTE) } } });
    if (late) {
      await toStaff(tx, ['SUPER_ADMIN', 'RECRUITER'], `calls:${ymd(today())}`, {
        subject: `Overdue calls to candidates: ${late}`, text: `Candidates waiting more than ${policy.callHours} hours for TeamLink's check call: ${late}. Please call them today.`, path: '/staff/applications',
      });
    }
  });
}

// R-40: on the due date and 7, 15 and 30 days after it. The client is reminded, and the client
// partner is told in a separate email, so neither sees the other's address.
async function clientReminders(tx) {
  const steps = policy.followUpDays;
  const invoices = await tx.clientInvoice.findMany({ where: { dueOn: { gte: addDays(today(), -steps.at(-1) - 2), lte: today() } }, include: { client: true, payments: true, credits: true } });
  for (const inv of invoices) {
    const late = Math.round((today() - inv.dueOn) / 86_400_000);
    const step = steps.findLast((n) => n <= late);
    const { due } = invoiceView(inv);
    if (!due || late > step + 2) continue; // up to two days late, if the server was off
    const owner = await clientOwner(tx, inv.clientId);
    if (!owner) continue;
    const when = late ? `${late} days past its due date` : 'due today';
    const facts = `Invoice ${inv.number} is ${when}. Still due: ${rupees(due)}.`;
    if (inv.client.email) {
      await queueMail(tx, `invoice:${inv.id}:${step}:client`, inv.client.email, {
        subject: `Payment reminder: invoice ${inv.number}`, text: `${facts}\n\nPlease pay into the bank account printed on the invoice. If anyone gives you other bank details, or asks for cash or a cheque, call TeamLink before paying. If you have already paid, thank you, and please ignore this email.`,
      });
    }
    if (owner.partner.status === 'ACTIVE') {
      await queueMail(tx, `invoice:${inv.id}:${step}:partner`, owner.partner.email, {
        subject: `Follow up on invoice ${inv.number}`, text: `${facts} ${inv.client.email ? 'TeamLink has emailed the client a reminder. ' : ''}Please contact the client and record the result in the portal. Never accept money or a cheque yourself.`, path: '/partner/invoices', partnerId: owner.partnerId,
      });
    }
  }
}

// ---- running it ------------------------------------------------------------------------
// Returns a function that stops the sender after the email it is on.
export function startMailer({ every = 15_000 } = {}) {
  if (!config.mail) return async () => {};
  let stopped = false;
  let timer;
  let doneFor;
  const round = async () => {
    try {
      const morning = new Date(Date.now() + 330 * MINUTE).getUTCHours() >= 9; // India time
      if (morning && doneFor !== ymd(today())) {
        await queueDailyMail();
        doneFor = ymd(today());
      }
      await sendDue(() => stopped);
    } catch (err) {
      console.error('Emails:', err.message);
    }
    if (!stopped) timer = setTimeout(() => { running = round(); }, every);
  };
  let running = round();
  return async () => { stopped = true; clearTimeout(timer); await running; };
}
