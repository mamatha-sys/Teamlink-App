// Prints the current sign-in code of a demo login. Works only for @demo.test logins.
import { config } from '../src/config.js';
import { db } from '../src/db.js';
import { decrypt } from '../src/lib/crypto.js';
import { codeAt, stepNow } from '../src/lib/totp.js';

const email = process.argv[2] || '';
if (config.production || !email.endsWith('@demo.test')) throw new Error('Only for demo logins on a local database.');
const user = await db.user.findUnique({ where: { email } });
if (!user?.mfaSecretEnc) throw new Error('That demo login has no two-step sign-in.');
console.log(codeAt(decrypt(user.mfaSecretEnc), stepNow()));
await db.$disconnect();
