// R-34: how many job details one partner may open in a day. The same job again does not count.
import { policy } from '../config.js';
import { AppError } from '../lib/errors.js';
import { today } from '../lib/dates.js';

export async function countDetailView(tx, partnerId, requirementId) {
  const view = { partnerId, requirementId, day: today() };
  if (await tx.detailView.findUnique({ where: { partnerId_requirementId_day: view } })) return;
  if (await tx.detailView.count({ where: { partnerId, day: view.day } }) >= policy.detailViewsPerDay) throw new AppError(429, `You can open the details of ${policy.detailViewsPerDay} jobs a day. Please continue tomorrow.`);
  await tx.detailView.create({ data: view });
}
