// Who cannot open a partner account: removed partners coming back, and TeamLink's own people.
import { addDays, today } from '../lib/dates.js';
import { emailKey as keyOf } from '../lib/normalize.js';

export const blocked = async (tx, kind, value) => !!value && !!await tx.blockedKey.findFirst({ where: { kind, value, liftedAt: null } });

// People who work or worked at TeamLink without a login here. The wait after leaving is 12 months.
export async function employeeMatch(tx, { phoneKey, email }) {
  const who = [phoneKey && { phoneKey }, keyOf(email) && { emailKey: keyOf(email) }].filter(Boolean);
  const e = who.length ? await tx.employee.findFirst({ where: { AND: [{ OR: who }, { OR: [{ leftOn: null }, { leftOn: { gt: addDays(today(), -365) } }] }] } }) : null;
  return e && `employee ${e.name}`;
}
