// What TeamLink writes by email. Only fixed sentences, codes, job titles, dates and amounts go in:
// no PAN, bank number, names, contact details, or text of a notice or decision. Those stay in the portal.
import { config, policy } from '../config.js';
import { addDays } from '../lib/dates.js';
import { rupees } from '../lib/money.js';

const ist = { timeZone: 'Asia/Kolkata', dateStyle: 'medium' };
const day = (date) => date.toLocaleDateString('en-IN', { timeZone: 'UTC', dateStyle: 'medium' }); // business dates
export const mailDomain = () => config.mail.from.match(/@([^\s>]+)/)[1];

const footer = () => [
  `${config.company.name} never charges candidates any fee, deposit, registration or training amount. No partner or recruiter may collect money in our name.`,
  `We write only from addresses ending in @${mailDomain()}. We never ask for your password or sign-in code. Not sure this is from us? Open the portal by typing its address yourself.`,
  `If anyone asks you to pay, do not pay. ${config.company.email ? `Tell us at ${config.company.email}, and report` : 'Report'} it at cybercrime.gov.in or call 1930. More: ${config.appUrl}/safety`,
].join('\n\n');

// Call inside change(), so the email exists only if the change does. Without SMTP nothing is kept.
export async function queueMail(tx, key, to, { subject, text, path, partnerId }) {
  if (!config.mail) return;
  const body = ['Hello,', text, ...(path ? [`Open the portal: ${config.appUrl}${path}`] : []), `${config.company.name}\n\n--`, footer()].join('\n\n');
  const addresses = [...new Set([to].flat().map((a) => a.toLowerCase()))];
  await tx.emailOutbox.createMany({ data: addresses.map((a) => ({ key: `${key}:${a}`, to: a, partnerId, subject, body, nextAt: new Date() })), skipDuplicates: true });
}

async function toPartner(tx, partnerId, key, message, { oldToo } = {}) {
  if (!config.mail) return;
  const p = await tx.partner.findUnique({ where: { id: partnerId }, include: { user: true } });
  const to = [p.email];
  if (oldToo) {
    // If a thief changed the email first, the real person still hears about it.
    const before = await tx.emailOutbox.findMany({ where: { partnerId, createdAt: { gt: addDays(new Date(), -180) } }, distinct: ['to'] });
    to.push(...before.map((m) => m.to), ...(p.user ? [p.user.email] : []));
  }
  await queueMail(tx, key, to, { ...message, partnerId });
}
export async function toStaff(tx, roles, key, message) {
  if (!config.mail) return;
  const users = await tx.user.findMany({ where: { partnerId: null, status: 'ACTIVE', role: { in: roles } } });
  if (users.length) await queueMail(tx, key, users.map((u) => u.email), message);
}

export const mailPartnerDecided = (tx, partnerId, approved) => toPartner(tx, partnerId, `partner:${partnerId}:${approved ? 'approved' : 'rejected'}`, approved
  ? { subject: 'Your TeamLink partner account is approved', text: 'TeamLink checked your details and approved your partner account. You can start now.', path: '/partner' }
  : { subject: 'Your TeamLink partner account was not approved', text: 'TeamLink checked your details and could not approve your partner account. The reason is in the portal.', path: '/partner/profile' });

export const mailNotice = (tx, notice) => toPartner(tx, notice.partnerId, `notice:${notice.id}`, {
  subject: `TeamLink sent you a notice. Reply by ${day(notice.replyBy)}`, text: `TeamLink sent you a notice. Please read it and reply in the portal by ${day(notice.replyBy)}.`, path: '/partner',
});

const ANSWERS = {
  YES: ['The candidate said yes', 'The candidate agreed to your referral. TeamLink will call them next.'],
  NOT_CREDITED: ['Referral not credited', 'The candidate answered, but this referral is not credited to you. You can raise a dispute in the portal.'],
  NO: ['The candidate said no', 'The candidate does not agree to this referral, so TeamLink will not use their details for it.'],
};
export const mailAnswer = (tx, submission, answer) => toPartner(tx, submission.partnerId, `answer:${submission.id}:${answer}`, {
  subject: `${ANSWERS[answer][0]}: ${submission.code}`, text: `Referral ${submission.code}. ${ANSWERS[answer][1]}`, path: '/partner/referrals',
});

// A client partner learns that a joining happened, not who joined.
export async function mailJoined(tx, app, jobTitle) {
  const text = `Job: ${jobTitle}. A joining on ${day(app.joiningDate)} is recorded. The replacement period runs until ${day(app.guaranteeEnd)}. The portal shows when commission can be paid.`;
  for (const id of new Set([app.partnerId, app.capPartnerId].filter(Boolean))) await toPartner(tx, id, `joined:${app.id}`, { subject: `Joining recorded: ${jobTitle}`, text, path: '/partner/earnings' });
}

export const mailPaid = (tx, payout, paidOn) => toPartner(tx, payout.partnerId, `paid:${payout.id}`, {
  subject: `Payment ${payout.number} made`, text: `TeamLink paid you ${rupees(payout.net)} on ${day(paidOn)}, after tax. Payment number: ${payout.number}. The details are in the portal.`, path: '/partner/earnings',
});

export const mailDispute = (tx, dispute, upheld) => toPartner(tx, dispute.partnerId, `dispute:${dispute.id}:${dispute.status}`, {
  subject: `Dispute ${dispute.code} decided`, path: '/partner/disputes',
  text: `TeamLink decided dispute ${dispute.code}${upheld ? ' in your favour' : '. It was not upheld'}. The reason is in the portal.${upheld || dispute.appealedAt ? '' : ` You can appeal once, within ${policy.disputeWindowDays} days.`}`,
});

const NOT_YOU = 'If this was not you, change your password now and contact TeamLink.';
export const mailBankRequested = (tx, account) => toPartner(tx, account.partnerId, `bank:${account.id}:asked`, {
  subject: 'Someone asked to change your bank account', text: `A new bank account was entered for your TeamLink payments. TeamLink will check it before using it. ${NOT_YOU}`, path: '/partner/profile',
}, { oldToo: true });
export const mailBankChanged = (tx, account, usableFrom) => toPartner(tx, account.partnerId, `bank:${account.id}:changed`, {
  subject: 'Your bank account for payments was changed', text: `TeamLink approved your new bank account. Payments can go to it from ${usableFrom.toLocaleDateString('en-IN', ist)}. ${NOT_YOU}`, path: '/partner/profile',
}, { oldToo: true });

// Call before the new session is saved. The very first sign-in is not news.
export async function mailNewDevice(tx, user, deviceId) {
  if (!config.mail || !await tx.session.findFirst({ where: { userId: user.id } })) return;
  if (await tx.session.findFirst({ where: { userId: user.id, deviceId } })) return;
  await queueMail(tx, `device:${user.id}:${deviceId}`, user.email, {
    subject: 'New sign-in to your TeamLink account', text: `Your password was used on a new device or browser on ${new Date().toLocaleString('en-IN', { ...ist, timeStyle: 'short' })} (India time). ${NOT_YOU}`,
    path: user.partnerId ? '/partner/profile' : '/staff/account', partnerId: user.partnerId,
  });
}

export const mailCaseOpened = (tx, fraudCase) => toStaff(tx, ['SUPER_ADMIN', 'FRAUD_REVIEWER'], `case:${fraudCase.id}`, {
  subject: `Fraud case ${fraudCase.code} opened`, text: `Fraud case ${fraudCase.code} was opened. Payments to this partner are on hold until someone decides it.`, path: '/staff/fraud',
});
