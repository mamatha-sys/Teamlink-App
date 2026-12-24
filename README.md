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
Every demo login uses `demo-password-1`; `npm run demo:code -- founder@demo.test` prints its sign-in code.

## Tests

`cd server && npm test`. They wipe their database, so they only run on one whose name ends in `_test` (default `teamlink_referral_test`, or set `TEST_DATABASE_URL`).

`test/fraud-cases.test.js` holds the 29 fraud cases F-01 to F-29 from the requirements, one test each. `test/portal.test.js` covers the normal flows, permissions and money sums.

## Rules the system enforces

They come from "TeamLink Referral Portal V2", sections 9, 10, 11 and 15. The numbers are in `server/src/config.js`; `R-..` in comments is the rule number.

- **Client agreement first.** One person enters the fee, replacement period and shares from the signed PDF, and a different Super Admin approves them. All commissions on one joining together are capped at 50% of the fee.
- **Fixed terms.** A partner sees the estimated rupees and the replacement period before referring, and accepts them. They are locked to that referral.
- **The candidate decides.** Staff send a private 72-hour link, in English, Telugu or Hindi. The first partner whose candidate agrees owns the referral, and then TeamLink calls the candidate to check.
- **Commission** is a share of the fee the client actually paid. It is released only when the payment is matched to the bank statement, the replacement period is over, the client confirms the person is still there, and no dispute or fraud case is open.
- **Payments** go out once a month: ready by the 5th, paid on the 10th. One person prepares, another approves. The portal makes the bank file and records payments; it does not move money.
- **Bank accounts** must be in the partner's own name, and a changed account waits 15 days.
- **Fraud** signals add risk points. 20 is amber, where Finance can keep back 20% of a payment. 50 is red, opens a case and holds everything. Partners are asked to explain before a case is confirmed, and can appeal once.
- **Audit log.** Every change is recorded in the same transaction, and "Check for tampering" finds edited records. It cannot detect the newest records being cut off, so keep database backups elsewhere.

The database repeats the most important of these as constraints (`prisma/migrations/*_integrity`).

## Not built yet

| Needs | Today |
| --- | --- |
| SMS provider: codes to partners and candidates | Staff send the consent link from their own phone |
| PAN and bank name lookup service | Finance types in the name the bank or tax site shows |
| eSign | The signed PDF is uploaded |
| Virus scanning of uploads | File type and size checks only |
| R-13: commission after TeamLink ends an agreement, and nominee payments | By hand |
| R-21: 25% when TeamLink places the same person with another client | By hand |
| Random choice of recruiter for the check call | Any recruiter |
| Separate web address for staff | Same address, under `/staff` |
| Link to TeamLink's main system | Import known contacts under "TeamLink contacts" |

A lawyer should read the partner rules and consent text, and an accountant should confirm TDS and GST, before real use.

## Before going live

At least two Super Admins (approvals need a second person), the `COMPANY_*` details for the public pages, HTTPS (`APP_URL` must be https), `NODE_ENV=production`, `TRUST_PROXY=1` behind a proxy, `DATA_KEY` kept somewhere safe apart from the database, daily backups of the database and `STORAGE_DIR`, virus scanning for uploaded files, and an outside penetration test.
