// Makes the first Super Admin:  npm run admin:create -- "Full Name" name@company.com 9876543210
import { change, db } from '../src/db.js';
import { audit } from '../src/lib/audit.js';
import { tempPassword } from '../src/lib/crypto.js';
import { emailKey, phoneKey } from '../src/lib/normalize.js';
import { hashPassword } from '../src/routes/auth.js';

const [name, email, phone] = process.argv.slice(2);
if (!name || !emailKey(email) || !phoneKey(phone)) {
  console.error('Usage: npm run admin:create -- "Full Name" name@company.com 9876543210');
  process.exit(1);
}
const password = tempPassword();
const passwordHash = await hashPassword(password);
await change(async (tx) => {
  if (await tx.user.findFirst({ where: { role: 'SUPER_ADMIN' } })) throw new Error('A Super Admin already exists. Add more people from the Staff page.');
  const u = await tx.user.create({ data: { name, email: email.toLowerCase(), phoneKey: phoneKey(phone), role: 'SUPER_ADMIN', passwordHash, mustChangePassword: true } });
  await audit(tx, { actorName: 'Set-up script' }, 'Staff login created', 'User', u.id, `${u.email}: SUPER_ADMIN`);
});
console.log(`Super Admin created. Temporary password (shown once): ${password}`);
await db.$disconnect();
