-- Rules the database enforces itself, so a bug or a race in the code cannot break them.

-- One live owner per candidate or client.
CREATE UNIQUE INDEX "OwnershipClaim_one_live_owner"
  ON "OwnershipClaim" ("subjectType", "subjectId") WHERE "status" IN ('PENDING', 'ACTIVE');

-- A commission line sits in at most one live payout.
CREATE UNIQUE INDEX "PayoutLine_entry_once" ON "PayoutLine" ("entryId") WHERE "active";

-- One open fraud case per partner; new signals join it.
CREATE UNIQUE INDEX "FraudCase_one_open" ON "FraudCase" ("partnerId") WHERE "status" = 'OPEN';

-- One approved bank account per partner, and one partner per approved account.
CREATE UNIQUE INDEX "PartnerBankAccount_one_verified" ON "PartnerBankAccount" ("partnerId") WHERE "status" = 'VERIFIED';
CREATE UNIQUE INDEX "PartnerBankAccount_one_partner" ON "PartnerBankAccount" ("accountHash") WHERE "status" = 'VERIFIED';

-- One run waits for approval at a time.
CREATE UNIQUE INDEX "PayoutRun_one_prepared" ON "PayoutRun" ("status") WHERE "status" = 'PREPARED';

-- Nobody approves their own work.
ALTER TABLE "PayoutRun" ADD CONSTRAINT "PayoutRun_two_people" CHECK ("approvedById" IS NULL OR "approvedById" <> "preparedById");
ALTER TABLE "PayoutRun" ADD CONSTRAINT "PayoutRun_approved" CHECK (
  "status" NOT IN ('APPROVED', 'PAID') OR ("approvedById" IS NOT NULL AND "fileHash" IS NOT NULL AND "fileEnc" IS NOT NULL)
);
ALTER TABLE "ClientAgreement" ADD CONSTRAINT "ClientAgreement_two_people" CHECK ("decidedById" IS NULL OR "decidedById" <> "createdById");
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_two_people" CHECK ("matchedById" IS NULL OR "matchedById" <> "recordedById");
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_two_people" CHECK ("approvedById" IS NULL OR "approvedById" <> "createdById");
ALTER TABLE "PartnerBankAccount" ADD CONSTRAINT "PartnerBankAccount_two_people" CHECK ("verifiedById" IS NULL OR "checkedById" IS NULL OR "verifiedById" <> "checkedById");

-- Agreement limits: at most half the fee is shared, and 30 to 90 days unless a reason is written.
ALTER TABLE "ClientAgreement" ADD CONSTRAINT "ClientAgreement_limits" CHECK (
  "feeBp" BETWEEN 1 AND 10000 AND "referralShareBp" BETWEEN 0 AND 5000 AND "capLevel" BETWEEN 1 AND 3
  AND "referralShareBp" + (CASE WHEN "capPlan" = 'FLAT' THEN "capFlatBp" ELSE 0 END) <= 5000
  AND ("capPlan" <> 'FLAT' OR "capFlatBp" > 0)
  AND ("replacementDays" BETWEEN 30 AND 90 OR "exceptionReason" IS NOT NULL)
);

ALTER TABLE "Payout" ADD CONSTRAINT "Payout_money" CHECK ("gross" > 0 AND "gst" >= 0 AND "tds" >= 0 AND "net" > 0 AND "net" = "gross" + "gst" - "tds");
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_paid" CHECK ("status" <> 'PAID' OR ("paidById" IS NOT NULL AND "reference" IS NOT NULL AND "paidOn" IS NOT NULL));
ALTER TABLE "CommissionEntry" ADD CONSTRAINT "CommissionEntry_sign" CHECK (
  ("type" IN ('EARNED', 'RELEASE') AND "amount" > 0) OR ("type" IN ('REVERSAL', 'CREDIT', 'HELD_BACK') AND "amount" < 0)
);
-- A line can never be more than its rate of the money collected.
ALTER TABLE "CommissionEntry" ADD CONSTRAINT "CommissionEntry_rate" CHECK (
  "type" <> 'EARNED' OR ("rateBp" IS NOT NULL AND "netFee" IS NOT NULL AND "receivedOn" IS NOT NULL AND "amount"::bigint * 10000 <= "netFee"::bigint * "rateBp" + 10000)
);
ALTER TABLE "ClientInvoice" ADD CONSTRAINT "ClientInvoice_money" CHECK ("fee" > 0 AND "gst" >= 0 AND "total" = "fee" + "gst");
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_money" CHECK ("amount" > 0 AND "tds" >= 0 AND "tds" < "amount");
ALTER TABLE "CreditNote" ADD CONSTRAINT "CreditNote_money" CHECK ("amount" > 0);

-- A partner login belongs to a partner; a staff login never does.
ALTER TABLE "User" ADD CONSTRAINT "User_partner_role" CHECK (("role" IN ('CAP', 'FR', 'CR', 'CORP')) = ("partnerId" IS NOT NULL));

-- Add-only tables.
CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is add-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER "CommissionEntry_add_only" BEFORE UPDATE OR DELETE ON "CommissionEntry" FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "AuditLog_add_only" BEFORE UPDATE OR DELETE ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "StageEvent_add_only" BEFORE UPDATE OR DELETE ON "StageEvent" FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- What a partner accepted, what a client signed and what a payout says are fixed once written.
CREATE FUNCTION refuse_locked() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text;
BEGIN
  FOREACH col IN ARRAY TG_ARGV LOOP
    IF to_jsonb(NEW) -> col IS DISTINCT FROM to_jsonb(OLD) -> col THEN
      RAISE EXCEPTION '%.% is locked', TG_TABLE_NAME, col;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER "Submission_locked" BEFORE UPDATE ON "Submission" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('partnerId', 'agreementId', 'shareBp', 'fullCycleBp', 'replacementDays', 'estimate', 'termsVersion', 'acceptedAt', 'createdAt');
CREATE TRIGGER "ClientAgreement_locked" BEFORE UPDATE ON "ClientAgreement" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('clientId', 'signedOn', 'fileId', 'feeBp', 'replacementDays', 'paymentDays', 'referralShareBp', 'capPlan', 'capLevel', 'capFlatBp', 'createdById', 'createdAt');
CREATE TRIGGER "Payout_locked" BEFORE UPDATE ON "Payout" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('runId', 'partnerId', 'bankAccountId', 'gross', 'gst', 'tds', 'net', 'createdAt');
CREATE TRIGGER "PayoutLine_locked" BEFORE UPDATE ON "PayoutLine" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('payoutId', 'entryId', 'amount');
CREATE TRIGGER "ClientPayment_locked" BEFORE UPDATE ON "ClientPayment" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('invoiceId', 'amount', 'tds', 'receivedOn', 'reference', 'recordedById', 'createdAt');
CREATE TRIGGER "ClientInvoice_locked" BEFORE UPDATE ON "ClientInvoice" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('applicationId', 'fee', 'gst', 'total', 'invoiceDate', 'dueOn', 'createdAt');
