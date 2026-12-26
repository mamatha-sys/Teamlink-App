// The founder's monthly check. Super Admin only.
import { Router } from 'express';
import { change, db } from '../db.js';
import { notFound } from '../lib/errors.js';
import { optText, parse, z } from '../lib/validate.js';
import { allow, signedIn } from '../middleware/auth.js';
import { monthView, pickLines, thisMonth, tick, uncheckedBeforePaying, untick } from '../services/monthly.js';

export const monthlyRouter = Router();
monthlyRouter.use(signedIn('staff'), allow('SUPER_ADMIN'));

monthlyRouter.get('/', async (req, res) => {
  const month = String(req.query.month || thisMonth());
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > thisMonth()) throw notFound();
  if (month === thisMonth()) await change((tx) => pickLines(tx, req.ctx, month));
  res.json(await monthView(db, month));
});
monthlyRouter.get('/before-paying', async (req, res) => res.json({ unchecked: await uncheckedBeforePaying(db) }));
monthlyRouter.post('/:month/:part', async (req, res) => {
  const d = parse(z.object({ note: optText(), seenTo: z.iso.datetime({ error: 'Open the monthly check again, then tick it.' }).transform((v) => new Date(v)) }), req.body);
  await change((tx) => tick(tx, req.ctx, req.params.month, req.params.part, d));
  res.json({ ok: true });
});
monthlyRouter.post('/:month/:part/undo', async (req, res) => {
  await change((tx) => untick(tx, req.ctx, req.params.month, req.params.part));
  res.json({ ok: true });
});
