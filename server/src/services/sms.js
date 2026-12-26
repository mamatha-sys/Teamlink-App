// Codes and links sent by SMS. Each message is saved before it is sent, so the limits
// count it even when two requests arrive together. The code itself is never stored.
import crypto from 'node:crypto';
import { ipKeyGenerator } from 'express-rate-limit';
import { config, policy } from '../config.js';
import { change, db } from '../db.js';
import { audit } from '../lib/audit.js';
import { lookupHash, randomToken, sha256 } from '../lib/crypto.js';
import { AppError, bad, conflict, forLog, notFound } from '../lib/errors.js';
import { sendSms, smsOn } from '../lib/sms.js';
import { findConsent, newConsentLink } from './referrals.js';

const OPEN = ['REGISTER', 'PASSWORD']; // anyone on the internet can ask for these
const NOT_SHARED = 'Do not share it with anyone. TeamLink staff never ask for it.';
const TEXT = {
  REGISTER: (code) => `${code} is your code to register as a TeamLink partner. It works for ${policy.sms.codeMinutes} minutes. ${NOT_SHARED}`,
  CONSENT: (code) => `${code} is your code to let TeamLink use your details for a job. Enter it only if you agree. Do not give it to anyone, even the person who referred you. TeamLink never asks candidates for money.`,
  PASSWORD: (code) => `${code} is your code to set a new TeamLink password. It works for ${policy.sms.codeMinutes} minutes. ${NOT_SHARED}`,
  BANK: (code, last4) => `${code} confirms changing your TeamLink bank account to the one ending ${last4}. If you did not ask for this, share it with no one and call TeamLink.`,
};
const tooMany = (message) => new AppError(429, message);
const hashOf = (id, code) => lookupHash('sms-code', `${id}:${code}`);

async function save(tx, ctx, data) {
  const now = Date.now();
  const since = new Date(now - 86_400_000);
  const day = (where = {}) => tx.smsMessage.count({ where: { ...where, createdAt: { gt: since } } });
  const { purpose, phoneKey, partnerId } = data;
  const ip = ctx.ip ? ipKeyGenerator(ctx.ip) : null;

  if (purpose === 'CONSENT_LINK') {
    if (await day({ purpose, partnerId }) >= policy.sms.consentPerPartner) throw conflict(`${policy.sms.consentPerPartner} consent messages were sent for this partner in the last 24 hours. Try again tomorrow.`);
  } else {
    const last = await tx.smsMessage.findFirst({ where: { purpose, phoneKey, failedAt: null, createdAt: { gt: new Date(now - policy.sms.gapSeconds * 1000) } } });
    if (last) throw tooMany('A code was just sent. Wait a minute before you ask for another.');
    if (await day({ purpose, phoneKey }) >= policy.sms.codesPerPhone) throw tooMany('Too many codes were sent to this phone today. Try again tomorrow, or contact TeamLink.');
  }
  if (OPEN.includes(purpose)) {
    const open = { purpose: { in: OPEN } };
    if ((ip && await day({ ...open, ip }) >= policy.sms.openPerIp) || (ctx.deviceId && await day({ ...open, deviceId: ctx.deviceId }) >= policy.sms.openPerDevice)) throw tooMany('Too many codes were asked for from here today. Try again tomorrow, or contact TeamLink.');
    // Strangers can use half of the day's messages, so they cannot stop consent and bank codes.
    await budget(tx, await day(open), Math.floor(config.sms.dailyLimit / 2), 'sign-up and password');
  }
  await budget(tx, await day(), config.sms.dailyLimit, 'all');

  const row = await tx.smsMessage.create({ data: { ...data, ip, deviceId: ctx.deviceId, createdAt: new Date(now) } });
  await audit(tx, ctx, 'SMS asked for', 'SmsMessage', row.id, `${purpose}, phone ending ${phoneKey.slice(-4)}`);
  return row;
}

// Refuses above the limit, and warns once on the way there.
async function budget(tx, sent, max, what) {
  if (sent >= max) {
    console.warn(`SMS limit reached: ${sent} messages (${what}) in 24 hours. No more are sent.`);
    throw tooMany('No more messages can be sent today. Contact TeamLink.');
  }
  if (sent + 1 !== Math.ceil(max * 0.8)) return;
  console.warn(`SMS warning: ${sent + 1} of ${max} messages (${what}) used in 24 hours.`);
  await audit(tx, { actorName: 'SMS checks' }, 'SMS limit nearly reached', 'SmsMessage', null, `${sent + 1} of ${max} (${what}) in 24 hours`);
}

// Two steps, because sending is slow and must not hold the write lock: call newCode inside
// change(), then sendCode with its result. Neither the code nor the text goes to the browser.
export async function newCode(tx, ctx, { purpose, phoneKey, subject = '', partnerId, about }) {
  const id = randomToken(16);
  const code = String(crypto.randomInt(1_000_000)).padStart(6, '0');
  await save(tx, ctx, { id, purpose, phoneKey, subject, partnerId, codeHash: hashOf(id, code), expiresAt: new Date(Date.now() + policy.sms.codeMinutes * 60_000) });
  return { id, to: phoneKey, text: TEXT[purpose](code, about), kind: 'CODE' };
}

async function deliver({ id, ...message }) {
  try {
    await sendSms(message);
    return true;
  } catch (err) {
    console.error('SMS not sent:', err.message);
    await db.smsMessage.update({ where: { id }, data: { failedAt: new Date() } });
    return false;
  }
}
export async function sendCode(message) {
  if (!await deliver(message)) throw new AppError(502, 'The code could not be sent. Try again in a few minutes.');
  return { codeSent: true, to: message.to.slice(-4) };
}

// Call inside change(). Returns an error instead of throwing it, so the wrong try is saved.
// Only the newest code counts, and only for the purpose, phone and subject it was sent for.
export async function wrongCode(tx, { purpose, phoneKey, subject = '' }, code) {
  const row = await tx.smsMessage.findFirst({ where: { purpose, phoneKey, subject }, orderBy: { createdAt: 'desc' } });
  const wrong = bad('That code is not right, or it is too old. Check it, or ask for a new one.', 'code');
  if (!row || row.usedAt || row.failedAt || row.expiresAt <= new Date() || row.tries >= policy.sms.codeTries) return wrong;
  if (!crypto.timingSafeEqual(Buffer.from(hashOf(row.id, String(code))), Buffer.from(row.codeHash))) {
    await tx.smsMessage.update({ where: { id: row.id }, data: { tries: { increment: 1 } } });
    return wrong;
  }
  await tx.smsMessage.update({ where: { id: row.id }, data: { usedAt: new Date() } });
  return null;
}

// ---- candidate consent (R-14, R-17) ----------------------------------------------------
async function linkBySms(ctx, submissionId) {
  const { link, message } = await change(async (tx) => {
    const made = await newConsentLink(tx, ctx, submissionId);
    const s = await tx.submission.findUnique({ where: { id: submissionId }, include: { requirement: true } });
    const row = await save(tx, ctx, { purpose: 'CONSENT_LINK', phoneKey: s.phoneKey, partnerId: s.partnerId, subject: submissionId });
    // No name in it: a partner typed that, and could put their own words in our message.
    const text = `TeamLink: may we use your details for the job "${s.requirement.title.slice(0, 30)}"? Read and answer within 3 days: ${made.url} TeamLink never asks candidates for money.`;
    return { link: made, message: { id: row.id, to: s.phoneKey, text, kind: 'LINK' } };
  });
  return { link, sent: await deliver(message) };
}

// Staff see the link only when the system could not send it. The candidate's code is still needed.
export async function consentLinkFor(ctx, submissionId) {
  if (!smsOn()) return change((tx) => newConsentLink(tx, ctx, submissionId));
  const { link, sent } = await linkBySms(ctx, submissionId);
  return sent ? { sent, hours: link.hours } : { ...link, sent };
}

// Sent as soon as a referral waits for consent. If it cannot be, staff still have their button.
export async function autoConsentLink(ctx, submissionId) {
  if (!smsOn()) return;
  try {
    const { link, sent } = await linkBySms({ actorName: 'System', ip: ctx.ip }, submissionId);
    if (!sent) await change((tx) => tx.consentRequest.deleteMany({ where: { submissionId, tokenHash: sha256(link.url.split('/').pop()) } }));
  } catch (err) {
    if (!(err instanceof AppError)) console.error('Consent link not sent:', forLog(err));
  }
}

const consentCode = (c) => ({ purpose: 'CONSENT', phoneKey: c.submission.phoneKey, subject: c.id });

export async function sendConsentCode(ctx, token) {
  if (!smsOn()) throw notFound();
  return sendCode(await change(async (tx) => {
    const c = await findConsent(tx, token);
    if (c.status !== 'PENDING') throw conflict('You have already answered.');
    return newCode(tx, ctx, { ...consentCode(c), partnerId: c.submission.partnerId });
  }));
}

// Saying yes needs the code from the candidate's phone. Saying no never does.
export async function wrongConsentCode(tx, token, agree, code) {
  if (!smsOn() || !agree) return null;
  const c = await findConsent(tx, token);
  return c.status === 'PENDING' ? wrongCode(tx, consentCode(c), code) : null;
}
