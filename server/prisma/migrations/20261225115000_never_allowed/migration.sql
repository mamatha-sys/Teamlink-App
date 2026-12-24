-- AlterTable
ALTER TABLE "Candidate" ADD COLUMN     "isTest" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "isTest" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "CommissionEntry" ADD COLUMN     "paymentId" TEXT;

-- AlterTable
ALTER TABLE "ConsentRequest" ADD COLUMN     "withdrawnAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Partner" ADD COLUMN     "isTest" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "PayoutRun" ADD COLUMN     "sentAt" TIMESTAMP(3),
ADD COLUMN     "sentById" TEXT,
ADD COLUMN     "sentHash" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "panHash" TEXT;

-- AddForeignKey
ALTER TABLE "CommissionEntry" ADD CONSTRAINT "CommissionEntry_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "ClientPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The 18 things the system must never allow (V2 section 10.6). The numbers below are that list's.

CREATE FUNCTION refuse_reset() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF to_jsonb(OLD) -> col <> 'null' AND to_jsonb(NEW) -> col IS DISTINCT FROM to_jsonb(OLD) -> col THEN
      RAISE EXCEPTION '%.% is written once', TG_TABLE_NAME, col;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;

-- Older lines carry the payment only inside their key.
ALTER TABLE "CommissionEntry" DISABLE TRIGGER "CommissionEntry_add_only";
UPDATE "CommissionEntry" e SET "paymentId" = p."id" FROM "ClientPayment" p
  WHERE e."type" = 'EARNED' AND p."id" = split_part(e."idempotencyKey", ':', 4);
ALTER TABLE "CommissionEntry" ENABLE TRIGGER "CommissionEntry_add_only";

-- 4. One joining, partner and client payment earn once.
CREATE UNIQUE INDEX "CommissionEntry_payment_once" ON "CommissionEntry" ("applicationId", "partnerId", "paymentId") WHERE "type" = 'EARNED';

-- 1. Commission comes only from a client payment found on the bank statement, for someone who joined.
CREATE FUNCTION check_earned() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "ClientPayment" WHERE "id" = NEW."paymentId" AND "matchedAt" IS NOT NULL AND btrim("reference") <> '') THEN
    RAISE EXCEPTION 'Commission needs a client payment matched with the bank statement';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Application" WHERE "id" = NEW."applicationId" AND "joiningDate" IS NOT NULL) THEN
    RAISE EXCEPTION 'Commission needs a joining';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CommissionEntry_earned" BEFORE INSERT ON "CommissionEntry" FOR EACH ROW WHEN (NEW."type" = 'EARNED') EXECUTE FUNCTION check_earned();

-- 2, 3 and 14. At the end of every transaction, the lines of one fee (a free replacement shares it)
-- are within half of the fee really collected, and each share is within its own rate.
-- 2 paise are allowed for rounding each payment.
CREATE FUNCTION check_fee_limits(app_id text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  root text := app_id;
  parent text;
  apps text[];
  net numeric := 0;
  total bigint;
BEGIN
  LOOP
    SELECT "replacementForId" INTO parent FROM "Application" WHERE "id" = root;
    EXIT WHEN parent IS NULL;
    root := parent;
  END LOOP;
  WITH RECURSIVE chain AS (
    SELECT root AS id UNION SELECT a."id" FROM "Application" a JOIN chain c ON a."replacementForId" = c.id
  ) SELECT array_agg(id) INTO apps FROM chain;
  SELECT i."fee"::numeric * GREATEST(0, LEAST(
      (SELECT COALESCE(SUM("amount"), 0) FROM "ClientPayment" WHERE "invoiceId" = i."id" AND "matchedAt" IS NOT NULL),
      i."total" - (SELECT COALESCE(SUM("amount"), 0) FROM "CreditNote" WHERE "invoiceId" = i."id" AND "approvedAt" IS NOT NULL)
    )) / i."total" INTO net FROM "ClientInvoice" i WHERE i."applicationId" = root;
  net := COALESCE(net, 0);
  SELECT COALESCE(SUM("amount"), 0) INTO total FROM "CommissionEntry" WHERE "applicationId" = ANY (apps);
  IF total > net * 0.5 + 2 THEN
    RAISE EXCEPTION 'Commission is above 50%% of the fee collected';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "CommissionEntry" e JOIN "Application" a ON a."id" = e."applicationId" WHERE a."id" = ANY (apps)
    GROUP BY a."id", e."kind"
    HAVING SUM(e."amount") > net * COALESCE(CASE WHEN e."kind" = 'CAP' THEN GREATEST(a."capBp", a."capLateBp") ELSE a."referralBp" END, 0) / 10000 + 2
  ) THEN
    RAISE EXCEPTION 'Commission is above the rate on the fee collected';
  END IF;
END $$;
CREATE FUNCTION check_entry_limits() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM check_fee_limits(NEW."applicationId");
  RETURN NULL;
END $$;
CREATE FUNCTION check_credit_limits() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM check_fee_limits((SELECT "applicationId" FROM "ClientInvoice" WHERE "id" = NEW."invoiceId"));
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "CommissionEntry_limits" AFTER INSERT ON "CommissionEntry" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_limits();
CREATE CONSTRAINT TRIGGER "CreditNote_limits" AFTER INSERT OR UPDATE ON "CreditNote" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW."approvedAt" IS NOT NULL) EXECUTE FUNCTION check_credit_limits();

-- 1 and 15. A line enters a payment only when every condition is met, and only for its own amount and partner.
CREATE FUNCTION check_payout_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ok boolean;
BEGIN
  SELECT p."status" = 'PREPARED' AND p."partnerId" = e."partnerId" AND NEW."amount" = e."amount" AND (e."amount" < 0 OR (
      a."joiningProofId" IS NOT NULL AND a."guaranteeConfirmedAt" IS NOT NULL AND a."guaranteeEnd" <= r."cutoff" AND e."holdUntil" <= r."cutoff"
      AND NOT pa."isTest" AND NOT ca."isTest" AND NOT cl."isTest"
    )) INTO ok
  FROM "Payout" p JOIN "PayoutRun" r ON r."id" = p."runId" JOIN "Partner" pa ON pa."id" = p."partnerId", "CommissionEntry" e
    JOIN "Application" a ON a."id" = e."applicationId" JOIN "Candidate" ca ON ca."id" = a."candidateId"
    JOIN "Requirement" q ON q."id" = a."requirementId" JOIN "Client" cl ON cl."id" = q."clientId"
  WHERE p."id" = NEW."payoutId" AND e."id" = NEW."entryId";
  IF ok IS NOT TRUE THEN
    RAISE EXCEPTION 'This commission line cannot be paid yet';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PayoutLine_ready" BEFORE INSERT ON "PayoutLine" FOR EACH ROW EXECUTE FUNCTION check_payout_line();
CREATE FUNCTION refuse_reactivate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A line taken out of a payment stays out';
END $$;
CREATE TRIGGER "PayoutLine_stays_out" BEFORE UPDATE ON "PayoutLine" FOR EACH ROW WHEN (NEW."active" AND NOT OLD."active") EXECUTE FUNCTION refuse_reactivate();

-- 1. A payment is exactly the sum of its lines.
CREATE FUNCTION check_payout_sum() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pid text := CASE WHEN TG_TABLE_NAME = 'Payout' THEN to_jsonb(NEW) ->> 'id' ELSE to_jsonb(NEW) ->> 'payoutId' END;
BEGIN
  IF (SELECT "gross" FROM "Payout" WHERE "id" = pid) IS DISTINCT FROM (SELECT SUM("amount") FROM "PayoutLine" WHERE "payoutId" = pid)::int THEN
    RAISE EXCEPTION 'A payment must equal the sum of its commission lines';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "Payout_sum" AFTER INSERT ON "Payout" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payout_sum();
CREATE CONSTRAINT TRIGGER "PayoutLine_sum" AFTER INSERT ON "PayoutLine" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_payout_sum();

-- 10. An employee's bank account or PAN, for as long as staffMatch() counts someone as an employee.
CREATE FUNCTION is_staff_bank_or_pan(bank text, pan text) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM "User" WHERE "partnerId" IS NULL AND ("bankHash" = bank OR "panHash" = pan) AND ("disabledAt" IS NULL OR "disabledAt" > now() - interval '365 days'));
$$;
CREATE FUNCTION check_partner_pan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF is_staff_bank_or_pan(NULL, NEW."panHash") THEN RAISE EXCEPTION 'This PAN belongs to an employee'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Partner_not_staff" BEFORE INSERT OR UPDATE OF "panHash" ON "Partner" FOR EACH ROW WHEN (NEW."panHash" IS NOT NULL) EXECUTE FUNCTION check_partner_pan();

-- 10 and 11. Approving an account: not an employee's, and 15 days of waiting when it replaces another.
CREATE FUNCTION check_bank_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF is_staff_bank_or_pan(NEW."accountHash", NULL) THEN RAISE EXCEPTION 'This bank account belongs to an employee'; END IF;
  IF NEW."usableFrom" IS NULL THEN RAISE EXCEPTION 'An approved bank account needs the date it can be paid from'; END IF;
  IF EXISTS (SELECT 1 FROM "PartnerBankAccount" WHERE "partnerId" = NEW."partnerId" AND "id" <> NEW."id" AND "usableFrom" IS NOT NULL)
    AND (NEW."verifiedAt" IS NULL OR NEW."usableFrom" < NEW."verifiedAt" + interval '15 days' - interval '1 minute') THEN
    RAISE EXCEPTION 'A changed bank account can be paid only after 15 days';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PartnerBankAccount_approval" BEFORE INSERT OR UPDATE OF "status" ON "PartnerBankAccount" FOR EACH ROW WHEN (NEW."status" = 'VERIFIED') EXECUTE FUNCTION check_bank_account();
-- An account can only be emptied (services/erasure.js), never changed to another one.
CREATE TRIGGER "PartnerBankAccount_locked" BEFORE UPDATE ON "PartnerBankAccount" FOR EACH ROW WHEN (NEW."accountEnc" <> '')
  EXECUTE FUNCTION refuse_locked('partnerId', 'holder', 'accountEnc', 'accountHash', 'last4', 'ifsc', 'createdAt');
CREATE TRIGGER "PartnerBankAccount_once" BEFORE UPDATE ON "PartnerBankAccount" FOR EACH ROW WHEN (NEW."accountEnc" <> '')
  EXECUTE FUNCTION refuse_reset('nameAtBank', 'checkedById', 'checkedAt', 'usableFrom', 'verifiedById', 'verifiedAt');

-- 13. The file given to the bank is the approved file, and nothing is paid before that is shown.
ALTER TABLE "PayoutRun" ADD CONSTRAINT "PayoutRun_sent_file" CHECK ("sentHash" IS NULL OR ("fileHash" IS NOT NULL AND "sentHash" = "fileHash" AND "sentAt" IS NOT NULL AND "sentById" IS NOT NULL AND "status" IN ('APPROVED', 'PAID')));
CREATE TRIGGER "PayoutRun_locked" BEFORE UPDATE ON "PayoutRun" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('number', 'runOn', 'cutoff', 'preparedById', 'createdAt');
CREATE TRIGGER "PayoutRun_approved_file" BEFORE UPDATE ON "PayoutRun" FOR EACH ROW WHEN (OLD."status" IN ('APPROVED', 'PAID') AND NEW."status" IN ('APPROVED', 'PAID'))
  EXECUTE FUNCTION refuse_locked('fileHash', 'approvedById', 'approvedAt');
CREATE TRIGGER "PayoutRun_once" BEFORE UPDATE ON "PayoutRun" FOR EACH ROW EXECUTE FUNCTION refuse_reset('sentHash', 'sentAt', 'sentById');

-- 1, 5, 10, 11, 13 and 15. What must be true at the moment a payment is recorded as paid.
CREATE FUNCTION check_payout_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'PREPARED' THEN RAISE EXCEPTION 'A payment starts as prepared'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" IN ('PAID', 'CANCELLED') AND NEW."status" <> OLD."status" THEN RAISE EXCEPTION 'A finished payment cannot change'; END IF;
  IF NEW."status" = 'PAID' AND OLD."status" <> 'PAID' AND (
    OLD."status" <> 'APPROVED'
    OR NOT EXISTS (SELECT 1 FROM "PayoutRun" WHERE "id" = NEW."runId" AND "status" = 'APPROVED' AND "sentHash" = "fileHash" AND "approvedById" <> NEW."paidById")
    OR NOT EXISTS (SELECT 1 FROM "PartnerBankAccount" WHERE "id" = NEW."bankAccountId" AND "partnerId" = NEW."partnerId" AND "status" = 'VERIFIED' AND "usableFrom" < NEW."paidOn" + 1 AND NOT is_staff_bank_or_pan("accountHash", NULL))
    OR EXISTS (SELECT 1 FROM "Partner" WHERE "id" = NEW."partnerId" AND "isTest")
    OR EXISTS (SELECT 1 FROM "PayoutLine" l JOIN "CommissionEntry" e ON e."id" = l."entryId" JOIN "Application" a ON a."id" = e."applicationId" JOIN "Candidate" ca ON ca."id" = a."candidateId"
      JOIN "Requirement" q ON q."id" = a."requirementId" JOIN "Client" cl ON cl."id" = q."clientId" WHERE l."payoutId" = NEW."id" AND (ca."isTest" OR cl."isTest"))
  ) THEN
    RAISE EXCEPTION 'This payment does not meet the conditions for being paid';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Payout_state" BEFORE INSERT OR UPDATE OF "status" ON "Payout" FOR EACH ROW EXECUTE FUNCTION check_payout_state();
CREATE TRIGGER "Payout_once" BEFORE UPDATE ON "Payout" FOR EACH ROW EXECUTE FUNCTION refuse_reset('paidById', 'paidOn', 'reference', 'cancelledAt');

-- 4. Money records are never deleted, because deleting one would let the same money be paid again.
CREATE TRIGGER "ClientInvoice_kept" BEFORE DELETE ON "ClientInvoice" FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "ClientPayment_kept" BEFORE DELETE ON "ClientPayment" FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "CreditNote_kept" BEFORE DELETE ON "CreditNote" FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "PayoutRun_kept" BEFORE DELETE ON "PayoutRun" FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "Payout_kept" BEFORE DELETE ON "Payout" FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "PayoutLine_kept" BEFORE DELETE ON "PayoutLine" FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- 5. An approval always names the approver, and neither name can be swapped later.
ALTER TABLE "ClientAgreement" ADD CONSTRAINT "ClientAgreement_decided" CHECK ("status" = 'DRAFT' OR "decidedById" IS NOT NULL);
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_matched" CHECK (("matchedAt" IS NULL) = ("matchedById" IS NULL));
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_approved" CHECK (("approvedAt" IS NULL) = ("approvedById" IS NULL));
CREATE TRIGGER "CreditNote_locked" BEFORE UPDATE ON "CreditNote" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('number', 'invoiceId', 'amount', 'createdById', 'createdAt');

-- 6. Times are written once.
CREATE TRIGGER "CreditNote_once" BEFORE UPDATE ON "CreditNote" FOR EACH ROW EXECUTE FUNCTION refuse_reset('approvedById', 'approvedAt');
CREATE TRIGGER "ClientPayment_once" BEFORE UPDATE ON "ClientPayment" FOR EACH ROW EXECUTE FUNCTION refuse_reset('matchedById', 'matchedAt');
CREATE TRIGGER "ClientAgreement_once" BEFORE UPDATE ON "ClientAgreement" FOR EACH ROW EXECUTE FUNCTION refuse_reset('decidedById', 'decidedAt', 'exceptionReason');
CREATE TRIGGER "ConsentRequest_locked" BEFORE UPDATE ON "ConsentRequest" FOR EACH ROW EXECUTE FUNCTION refuse_locked('submissionId', 'tokenHash', 'createdById', 'createdAt');
CREATE TRIGGER "ConsentRequest_once" BEFORE UPDATE ON "ConsentRequest" FOR EACH ROW EXECUTE FUNCTION refuse_reset('respondedAt', 'withdrawnAt');
-- The address may only be erased (services/erasure.js).
CREATE TRIGGER "ConsentRequest_address" BEFORE UPDATE ON "ConsentRequest" FOR EACH ROW WHEN (NEW."ip" IS NOT NULL OR NEW."deviceId" IS NOT NULL) EXECUTE FUNCTION refuse_reset('ip', 'deviceId');
CREATE TRIGGER "OwnershipClaim_locked" BEFORE UPDATE ON "OwnershipClaim" FOR EACH ROW EXECUTE FUNCTION refuse_locked('subjectType', 'partnerId', 'startsAt', 'createdAt');
-- A client's owner moves to the head company when two companies join one group.
CREATE TRIGGER "OwnershipClaim_candidate" BEFORE UPDATE ON "OwnershipClaim" FOR EACH ROW WHEN (OLD."subjectType" = 'CANDIDATE') EXECUTE FUNCTION refuse_locked('subjectId');
CREATE TRIGGER "Partner_locked" BEFORE UPDATE ON "Partner" FOR EACH ROW EXECUTE FUNCTION refuse_locked('code', 'termsAt', 'createdAt');
CREATE TRIGGER "Partner_once" BEFORE UPDATE ON "Partner" FOR EACH ROW EXECUTE FUNCTION refuse_reset('verifiedAt', 'verifiedById');
CREATE TRIGGER "Candidate_locked" BEFORE UPDATE ON "Candidate" FOR EACH ROW EXECUTE FUNCTION refuse_locked('code', 'createdAt');
CREATE TRIGGER "Dispute_locked" BEFORE UPDATE ON "Dispute" FOR EACH ROW EXECUTE FUNCTION refuse_locked('partnerId', 'createdAt');
CREATE TRIGGER "ClientLead_locked" BEFORE UPDATE ON "ClientLead" FOR EACH ROW EXECUTE FUNCTION refuse_locked('partnerId', 'createdAt');
CREATE TRIGGER "StoredFile_locked" BEFORE UPDATE ON "StoredFile" FOR EACH ROW EXECUTE FUNCTION refuse_locked('storedName', 'sha256', 'createdAt');

-- 7. What was accepted stays on the application; the rates are fixed on the day of joining.
CREATE TRIGGER "Application_locked" BEFORE UPDATE ON "Application" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('code', 'candidateId', 'requirementId', 'agreementId', 'replacementDays', 'createdAt');
CREATE TRIGGER "Application_joined" BEFORE UPDATE ON "Application" FOR EACH ROW
  EXECUTE FUNCTION refuse_reset('joiningDate', 'offeredCtc', 'tier', 'feeBp', 'referralBp', 'guaranteeEnd', 'guaranteeConfirmedAt', 'guaranteeConfirmedById');

-- An approved death lowers or stops the client partner's rate on later joinings. It never rises or moves.
CREATE FUNCTION refuse_cap_raise() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."capPartnerId" IS NOT NULL AND (NEW."capPartnerId" IS DISTINCT FROM OLD."capPartnerId" OR NEW."capBp" > OLD."capBp" OR NEW."capLateBp" > OLD."capLateBp") THEN
    RAISE EXCEPTION 'Application.capBp is written once';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Application_cap" BEFORE UPDATE ON "Application" FOR EACH ROW WHEN (OLD."joiningDate" IS NOT NULL) EXECUTE FUNCTION refuse_cap_raise();

-- The proof may only be erased, when its tax years are over.
CREATE TRIGGER "Application_proof" BEFORE UPDATE ON "Application" FOR EACH ROW WHEN (NEW."joiningProofId" IS NOT NULL) EXECUTE FUNCTION refuse_reset('joiningProofId');

-- 9. No partner owns someone TeamLink was already in touch with when the partner sent them.
CREATE FUNCTION check_candidate_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Candidate" c JOIN "InternalContact" i ON i."phoneKey" = c."phoneKey" OR i."emailKey" = c."emailKey"
    WHERE c."id" = NEW."subjectId" AND i."lastContactOn" >= NEW."startsAt" - interval '180 days' AND NOT EXISTS (
      SELECT 1 FROM "Submission" s WHERE s."partnerId" = NEW."partnerId" AND (s."phoneKey" = c."phoneKey" OR s."emailKey" = c."emailKey")
        AND (s."acceptedAt" + interval '330 minutes')::date < i."lastContactOn")
  ) THEN
    RAISE EXCEPTION 'TeamLink already knows this candidate';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "OwnershipClaim_not_known" BEFORE INSERT ON "OwnershipClaim" FOR EACH ROW WHEN (NEW."subjectType" = 'CANDIDATE') EXECUTE FUNCTION check_candidate_claim();

-- 12. Row triggers do not see TRUNCATE.
CREATE TRIGGER "AuditLog_no_truncate" BEFORE TRUNCATE ON "AuditLog" FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "CommissionEntry_no_truncate" BEFORE TRUNCATE ON "CommissionEntry" FOR EACH STATEMENT EXECUTE FUNCTION refuse_change();

-- 15. A test mark cannot be taken off, so test money can never become payable.
CREATE FUNCTION refuse_untest() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A test mark cannot be removed';
END $$;
CREATE TRIGGER "Partner_stays_test" BEFORE UPDATE ON "Partner" FOR EACH ROW WHEN (OLD."isTest" AND NOT NEW."isTest") EXECUTE FUNCTION refuse_untest();
CREATE TRIGGER "Client_stays_test" BEFORE UPDATE ON "Client" FOR EACH ROW WHEN (OLD."isTest" AND NOT NEW."isTest") EXECUTE FUNCTION refuse_untest();
CREATE TRIGGER "Candidate_stays_test" BEFORE UPDATE ON "Candidate" FOR EACH ROW WHEN (OLD."isTest" AND NOT NEW."isTest") EXECUTE FUNCTION refuse_untest();

-- 17. A login that is switched off has no live session, even if it is signing in at that moment.
CREATE FUNCTION end_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "Session" SET "revokedAt" = now() WHERE "userId" = NEW."id" AND "revokedAt" IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER "User_off_ends_sessions" AFTER UPDATE OF "status" ON "User" FOR EACH ROW WHEN (NEW."status" = 'DISABLED') EXECUTE FUNCTION end_sessions();
CREATE FUNCTION check_session_user() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s "UserStatus";
BEGIN
  SELECT "status" INTO s FROM "User" WHERE "id" = NEW."userId" FOR SHARE;
  IF s = 'DISABLED' THEN RAISE EXCEPTION 'This login is switched off'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Session_user_active" BEFORE INSERT OR UPDATE OF "revokedAt", "userId" ON "Session" FOR EACH ROW WHEN (NEW."revokedAt" IS NULL) EXECUTE FUNCTION check_session_user();

-- 18. Every override keeps who asked, why, and who approved: in the next migration, with the table of rate changes.
