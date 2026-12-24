# TeamLink Referral Portal

Partners refer clients and candidates to TeamLink, follow them to joining, and are paid commission. Staff check ownership and consent, move candidates forward, and pay partners.

| Partner | Does |
| --- | --- |
| Client partner (CAP) | Introduces companies that want to hire |
| Freelance recruiter (FR) | Sends candidates for jobs shared with them |
| Candidate referrer (CR) | Refers people they know, or shares a referral link |

Staff roles: Super Admin (founder), Recruiter, Finance, Fraud reviewer.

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

## Rules the system enforces

- **One owner.** The first partner to send a person or company owns them for 12 months, once staff confirm they are new to TeamLink. Phones, emails and company names are compared however they were typed.
- **Consent.** Staff send each candidate a private link. Nothing moves forward until the candidate agrees, and a refusal freezes the application and opens a fraud case.
- **Commission** is created with the client invoice. It becomes payable when the client has paid in full, the guarantee has ended, and there is no dispute or open fraud case. If the person leaves early it is taken back.
- **Payouts** need three different people to prepare, approve and pay. The portal records payments; it does not move money.
- **Bank accounts** are verified by staff, and a changed account waits 72 hours.
- **Audit log.** Every change is recorded in the same transaction, and "Check for tampering" finds edited records. It cannot detect the newest records being cut off, so keep database backups elsewhere.

The database repeats the most important of these as constraints (`prisma/migrations/*_integrity`).

## Still to be confirmed

`server/src/config.js` holds proposed values: ownership period, bank wait, GST, default TDS, daily limits. Commission rates in the demo data are samples. Confirm TDS and GST treatment with an accountant before real payouts. The portal does not talk to TeamLink's main system yet; staff look people up there by hand.

## Before going live

HTTPS (`APP_URL` must be https), `NODE_ENV=production`, `TRUST_PROXY=1` behind a proxy, `DATA_KEY` kept somewhere safe apart from the database, daily backups of the database and `STORAGE_DIR`, and virus scanning for uploaded files.
