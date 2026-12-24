# TeamLink Referral Portal

Partners refer clients and candidates to TeamLink, follow them to joining, and are paid commission. Staff check ownership and consent, move candidates forward, and pay partners.

| Partner | Does |
| --- | --- |
| Client partner (CAP) | Introduces companies that want to hire |
| Freelance recruiter (FR) | Sends candidates for jobs shared with them |
| Candidate referrer (CR) | Refers people they know, or shares a referral link |

Staff roles: Super Admin (founder), Recruiter, Finance, Fraud reviewer.

A recruitment company can also register, as a corporate partner.

`server/` is Node, Express, Prisma and PostgreSQL. `web/` is React. In production the server also serves the built web app.

## Run it on your computer

Needs Node 22 or newer and PostgreSQL.

```sh
cd server
cp .env.example .env        # fill in DATABASE_URL and DATA_KEY
npm install
npm run db:deploy           # creates the tables
npm run seed:demo           # optional: invented people and companies, empty database only
npm run dev

cd ../web                   # in a second terminal
npm install
npm run dev                 # http://localhost:5190 for partners, /staff for staff
```

Without demo data, make the first Super Admin: `npm run admin:create -- "Full Name" name@company.com 9876543210`.
New staff get a temporary password from the Super Admin, which works for 3 days.
Every demo login uses `demo-password-1`; `npm run demo:code -- founder@demo.test` prints its sign-in code.

## Tests

- `cd server && npm test`. They wipe their database, so they only run on one whose name ends in `_test` (default `teamlink_referral_test`, or set `TEST_DATABASE_URL`).
- `cd web && npm run lang:check` lists partner and candidate text without a Telugu or Hindi translation.
- `cd web && npm run build`, then `cd e2e && npm ci && npx playwright install chromium && npm test`: browser tests, from registering a partner to paying them. They use the database in `E2E_DATABASE_URL`, whose name must also end in `_test`.

`test/fraud-cases.test.js` holds the 29 fraud cases F-01 to F-29 from the requirements, one test each. `test/security.test.js` lists every address of the server with who may open it: a new route fails the test until it is added there. GitHub runs everything on each pull request (`.github/workflows/ci.yml`).

## Rules the system enforces

They come from "TeamLink Referral Portal V2", sections 9, 10, 11 and 15. The numbers are in `server/src/config.js`; `R-..` in comments is the rule number.

**Joining and candidates**

- **Client agreement first.** One person enters the fee, replacement period and shares from the signed PDF, and a different Super Admin approves them. All commissions on one joining together are capped at 50% of the fee.
- **Fixed terms.** A partner sees the estimated rupees and the replacement period before referring, and accepts them. They are locked to that referral.
- **The candidate decides.** They get a private 72-hour link, in English, Telugu or Hindi, and agree with a code sent to their own phone. The first partner whose candidate agrees owns the referral.
- **TeamLink calls.** The system picks a recruiter at random to call each candidate.
- **Checks before the client.** Photo ID (and council registration for nurses and doctors) before an interview; experience and degree before an offer.
- **Recruiter's share.** Full cycle (35%) needs a screening form and a score of 8 out of 10. Otherwise sourcing (20%) applies. If TeamLink places the same person with another client within 90 days, the recruiter earns 25% (R-21).
- **Client groups.** Companies under one owner count as one client. Government clients pay no client partner commission.

**Money**

- **Commission** is a share of the fee the client actually paid. It is released only when the payment is matched to the bank statement, the replacement period is over, the client confirms the person is still there, and no dispute or fraud case is open.
- **Payments** go out once a month: ready by the 5th, paid on the 10th. One person prepares, another approves, and payments can be recorded only after Finance attaches the file the bank got and it is the approved one. The portal does not move money.
- **Two people** also approve a new rate, TDS, a job's own share and the end of an agreement. Partners get 60 days' notice of a new rate (recruiters 30).
- **Bank accounts** must be in the partner's own name, and a changed account waits 15 days.
- **Money checks** picks payments to check, and compares bank debits with approved files. **Monthly check** is the Super Admin's 60-minute list before payments; approving a run without it asks once more and is written to the audit log.
- **When an agreement ends** the client partner's later commission and the nominee's payment follow R-13.

**Fraud and conduct**

- **Signals** add risk points: shared devices, similar resumes, odd timing, joinings just inside a limit, and others. A shared internet connection alone is not counted. A daily scan runs inside the server (`server/src/jobs.js`). 20 is amber, where Finance can keep back 20% of a payment. 50 is red, opens a case and holds everything.
- **Fair process.** Partners are asked to explain before a case is confirmed. The steps are a warning, 90 days, then removal; money from candidates, false papers, false consent and bribes mean removal at once. One appeal, answered by someone else.
- **Report a problem** (`/report`) is open to everyone. Only the fraud reviewer and the Super Admin see who sent it.
- **Audit log.** Every change is recorded in the same transaction, and "Check for tampering" finds edited records. It cannot detect the newest records being cut off, so keep database backups elsewhere.
- **Privacy.** People ask to see, correct or erase their details at `/your-data`. Old records are erased by `policy.privacy` in the config. Payment and tax records stay for the years the law asks.

The database repeats the most important of these as constraints and triggers. `prisma/app-role.sql` makes a database login for the app that cannot change old audit records.

## Outside services

Each is optional and set in `server/.env` (`.env.example` explains every line). None has been tried with a real account yet.

| Service | Settings | Without it |
| --- | --- | --- |
| SMS: codes and consent links. India needs DLT-approved templates | `SMS_*` | Staff send the consent link themselves, and phones are not confirmed by code. In development, messages are printed in the server log |
| PAN and bank name lookup (Cashfree) | `NAME_LOOKUP_*` | Finance types in the name the bank or tax site shows |
| Virus scanner (ClamAV) | `CLAMD_HOST` | Files are checked for type, size and hidden programs only, and the dashboard warns |
| Email: sign-in notices, payments, invoice reminders on day 0, 7, 15 and 30 | `SMTP_*`, `MAIL_FROM` | Notices are seen in the portal only |
| Separate address for staff | `STAFF_URL` | Staff use `/staff` on the same address |

## Languages

Partner and candidate pages are in English, Telugu and Hindi; staff pages are in English. The words are in `web/src/lang/`. The partner rules, the consent text and the legal pages are in `server/src/legal.js`. The privacy notice and some legal pages are only in English so far.

## Not built yet

| Needs | Today |
| --- | --- |
| eSign | The signed PDF is uploaded |
| Link to TeamLink's main system | Import known contacts under "TeamLink contacts" |

## Before going live

[DEPLOY.md](DEPLOY.md) has the steps for a server, HTTPS, backups and testing a backup. Also needed:

- At least two Super Admins, because approvals need a second person.
- The `COMPANY_*` details for the public pages.
- `DATA_KEY` kept somewhere safe, apart from the database. Without it, PAN and bank numbers cannot be read.
- A lawyer to read the partner rules, the consent text and the legal pages in all three languages. An accountant to confirm TDS and GST.
- An outside penetration test.
