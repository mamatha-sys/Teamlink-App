// The "Money checks" screen. The rules are in services/moneychecks.js.
import { Router } from 'express';
import { policy } from '../config.js';
import { change, db } from '../db.js';
import { audit } from '../lib/audit.js';
import { decrypt } from '../lib/crypto.js';
import { toCsv } from '../lib/csv.js';
import { dayOfMonth, parseDay, today, ymd } from '../lib/dates.js';
import { bad } from '../lib/errors.js';
import { MAX_PAISE } from '../lib/money.js';
import { day, id, money, parse, text, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { describeEntries, trustOf } from '../services/money.js';
import {
  addChallan, addDebits, auditList, debitChecks, explainDebit, highShares, linkFamily, overLimit, readDebits, recordAudit, slowReceipts, tdsMonths, tdsRegister, unlinkFamily, waiveLimit,
} from '../services/moneychecks.js';

export const moneyChecksRouter = Router();
const FOUNDER = allow('SUPER_ADMIN');
moneyChecksRouter.use(signedIn('staff'), allow('SUPER_ADMIN', 'FINANCE'));

const partnerRef = (p) => ({ id: p.id, code: p.code, name: p.name, role: p.role });
const note = (label, min = 3) => text(label, 500, min);
const runDay = () => dayOfMonth(today(), policy.payoutDay);

moneyChecksRouter.get('/', async (req, res) => {
  const now = today();
  const ready = (await describeEntries(db, {}, dayOfMonth(now, policy.cutoffDay))).filter((e) => ['READY', 'DEDUCT'].includes(e.state));
  const [audits, high, slow, over] = await Promise.all([auditList(db), highShares(db, now), slowReceipts(db, now), overLimit(db, ready, trustOf, runDay())]);
  res.json({
    audits: audits.map(({ checkedById, preparedById, ...a }) => ({ ...a, iPrepared: preparedById === req.user.id })), high, slow, over: over.map((o) => ({ ...o, partner: partnerRef(o.partner) })),
    alertBp: policy.shareAlertBp, limits: policy.monthlyLimit, auditFirst: policy.auditBeforeApproval,
  });
});
moneyChecksRouter.post('/audits/:id', async (req, res) => {
  const d = parse(z.object({ ok: z.preprocess((v) => (v === 'yes' ? true : v === 'no' ? false : v), z.boolean({ error: 'Choose what you found.' })), note: note('what you checked', 5) }), req.body);
  await change((tx) => recordAudit(tx, req.ctx, req.params.id, d));
  res.json({ ok: true });
});
moneyChecksRouter.post('/waivers', FOUNDER, async (req, res) => {
  const d = parse(z.object({ partnerId: id, reason: note('why', 5) }), req.body);
  await change((tx) => waiveLimit(tx, req.ctx, d.partnerId, runDay(), d.reason));
  res.status(201).json({ ok: true });
});

// ---- bank debits ---------------------------------------------------------------------------
moneyChecksRouter.get('/debits', async (req, res) => {
  const { rows, missing } = await debitChecks(db);
  const view = (p) => p && { id: p.id, number: p.number, run: p.run.number, net: p.net, paidOn: p.paidOn, reference: p.reference, last4: p.bankAccount.last4, partner: partnerRef(p.partner) };
  res.json({
    rows: rows.map((d) => ({ id: d.id, reference: d.reference, amount: d.amount, debitedOn: d.debitedOn, last4: d.last4, problem: d.problem, explanation: d.explanation, mine: d.createdById === req.user.id, payout: view(d.payout) })),
    missing: missing.map(view),
  });
});
moneyChecksRouter.post('/debits', async (req, res) => {
  const rows = readDebits(parse(z.object({ rows: z.string({ error: 'Paste the list.' }).trim().min(1, 'Paste the list.').max(90_000) }), req.body).rows).map((r) => {
    const debitedOn = parseDay(r.date);
    if (r.reference.length < 4 || r.reference.length > 60 || !(r.amount > 0 && r.amount <= MAX_PAISE) || !debitedOn || debitedOn > today() || r.last4.length !== 4) throw bad(`Line ${r.line} is not right. Each line needs: reference, amount, date (2026-12-31), account number.`, 'rows');
    return { ...r, debitedOn };
  });
  if (new Set(rows.map((r) => r.reference)).size !== rows.length) throw bad('The same reference is in the list twice.', 'rows');
  const added = await change((tx) => addDebits(tx, req.ctx, rows));
  res.status(201).json({ added, known: rows.length - added });
});
moneyChecksRouter.post('/debits/:id/explain', FOUNDER, async (req, res) => {
  const d = parse(z.object({ explanation: note('what happened', 5), payoutId: z.preprocess((v) => v || undefined, id.optional()) }), req.body);
  await change((tx) => explainDebit(tx, req.ctx, req.params.id, d));
  res.json({ ok: true });
});

// ---- TDS --------------------------------------------------------------------------------------
const month = (label) => z.string({ error: `Choose ${label}.` }).regex(/^20\d{2}-(0[1-9]|1[0-2])$/, `Choose ${label}.`);
const quarter = () => {
  const now = today();
  return new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1));
};
function period(query) {
  const d = parse(z.object({ from: month('the first month').default(ymd(quarter()).slice(0, 7)), to: month('the last month').default(ymd(today()).slice(0, 7)) }), query);
  if (d.to < d.from) throw bad('The last month is before the first.', 'to');
  return { ...d, start: parseDay(`${d.from}-01`), end: dayOfMonth(parseDay(`${d.to}-01`), 1, 1) };
}
moneyChecksRouter.get('/tds', async (req, res) => {
  const { from, to, start, end } = period(req.query);
  const [months, rows] = await Promise.all([tdsMonths(db, today()), tdsRegister(db, start, end)]);
  res.json({ from, to, months, rows: rows.map(({ p, rateBp, month: m }) => ({ id: p.id, number: p.number, paidOn: p.paidOn, month: m, partner: partnerRef(p.partner), panLast4: p.partner.panLast4, gross: p.gross, rateBp, tds: p.tds })) });
});
// The accountant needs the full PAN. Every download is recorded.
moneyChecksRouter.get('/tds/export', async (req, res) => {
  const { from, to, start, end } = period(req.query);
  const rows = await tdsRegister(db, start, end);
  await change((tx) => audit(tx, req.ctx, 'TDS register downloaded', 'Report', 'tds', `${from} to ${to}: ${rows.length} payments, with full PAN`));
  res.attachment(`tds-${from}-to-${to}.csv`).type('text/csv; charset=utf-8').send(toCsv(rows.map(({ p, rateBp, month: m }) => ({
    Month: m, 'Paid on': ymd(p.paidOn), Payout: p.number, Partner: p.partner.code, 'Name on PAN': p.partner.name, PAN: p.partner.panEnc ? decrypt(p.partner.panEnc) : 'NOT GIVEN',
    'Commission before GST (₹)': p.gross / 100, 'GST (₹)': p.gst / 100, 'TDS rate (%)': rateBp / 100, 'TDS (₹)': p.tds / 100, 'Paid to partner (₹)': p.net / 100, 'Bank reference': p.reference,
  }))));
});
moneyChecksRouter.post('/tds/challans', async (req, res) => {
  const d = parse(z.object({ month: month('the month the TDS was cut'), amount: money('the TDS deposited'), paidOn: day('the deposit date'), number: text('the challan number', 60, 4) }), req.body);
  if (d.paidOn > today()) throw bad('The date is in the future.', 'paidOn');
  await change((tx) => addChallan(tx, req.ctx, d));
  res.status(201).json({ ok: true });
});

// ---- family accounts ---------------------------------------------------------------------------
moneyChecksRouter.get('/families', async (req, res) => {
  const partners = await db.partner.findMany({ where: { status: { not: 'REJECTED' }, role: { not: 'CAP' } }, orderBy: { name: 'asc' } });
  const families = [...Map.groupBy(partners.filter((p) => p.familyId), (p) => p.familyId)].map(([familyId, rows]) => ({ id: familyId, partners: rows.map(partnerRef) }));
  res.json({ families, partners: partners.map(partnerRef) });
});
moneyChecksRouter.post('/families', FOUNDER, async (req, res) => {
  const d = parse(z.object({ firstId: z.string({ error: 'Choose a partner.' }).min(1, 'Choose a partner.'), secondId: z.string({ error: 'Choose a partner.' }).min(1, 'Choose a partner.'), reason: note('how you know they are one family', 5) }), req.body);
  await change((tx) => linkFamily(tx, req.ctx, [d.firstId, d.secondId], d.reason));
  res.status(201).json({ ok: true });
});
moneyChecksRouter.post('/families/:partnerId/unlink', FOUNDER, async (req, res) => {
  const d = parse(z.object({ reason: note('why', 5) }), req.body);
  await change((tx) => unlinkFamily(tx, req.ctx, req.params.partnerId, d.reason));
  res.json({ ok: true });
});
