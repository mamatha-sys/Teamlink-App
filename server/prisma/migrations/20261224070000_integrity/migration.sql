-- Rules the database enforces itself, so a bug or a race in the code cannot break them.

-- One live owner per candidate or client.
CREATE UNIQUE INDEX "OwnershipClaim_one_live_owner"
  ON "OwnershipClaim" ("subjectType", "subjectId") WHERE "status" IN ('PENDING', 'ACTIVE');

-- A commission entry sits in at most one live payout.
CREATE UNIQUE INDEX "PayoutLine_entry_once"
  ON "PayoutLine" ("entryId") WHERE "active";

-- One open fraud case per partner; new signals join it.
CREATE UNIQUE INDEX "FraudCase_one_open"
  ON "FraudCase" ("partnerId") WHERE "status" = 'OPEN';

-- One verified bank account per partner.
CREATE UNIQUE INDEX "PartnerBankAccount_one_verified"
  ON "PartnerBankAccount" ("partnerId") WHERE "status" = 'VERIFIED';

-- Prepare, approve and pay: three different people.
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_three_people" CHECK (
  ("approvedById" IS NULL OR "approvedById" <> "preparedById")
  AND ("paidById" IS NULL OR ("paidById" <> "preparedById" AND "paidById" <> "approvedById"))
);
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_status_complete" CHECK (
  ("status" <> 'APPROVED' OR "approvedById" IS NOT NULL)
  AND ("status" <> 'PAID' OR ("approvedById" IS NOT NULL AND "paidById" IS NOT NULL AND "reference" IS NOT NULL AND "paidOn" IS NOT NULL))
);
ALTER TABLE "Payout" ADD CONSTRAINT "Payout_money" CHECK (
  "gross" > 0 AND "gst" >= 0 AND "tds" >= 0 AND "net" > 0 AND "net" = "gross" + "gst" - "tds"
);

-- A commission rule needs a second person.
ALTER TABLE "CommissionRule" ADD CONSTRAINT "CommissionRule_two_people" CHECK (
  "decidedById" IS NULL OR "decidedById" <> "createdById"
);
ALTER TABLE "CommissionRule" ADD CONSTRAINT "CommissionRule_amount" CHECK (
  ("basis" = 'FIXED' AND "fixedAmount" > 0 AND "percentBp" IS NULL)
  OR ("basis" <> 'FIXED' AND "percentBp" BETWEEN 1 AND 10000 AND "fixedAmount" IS NULL)
);

ALTER TABLE "CommissionEntry" ADD CONSTRAINT "CommissionEntry_sign" CHECK (
  ("type" = 'EARNED' AND "amount" > 0 AND "reversesId" IS NULL)
  OR ("type" = 'REVERSAL' AND "amount" < 0 AND "reversesId" IS NOT NULL)
);
ALTER TABLE "ClientInvoice" ADD CONSTRAINT "ClientInvoice_money" CHECK ("fee" > 0 AND "gst" >= 0 AND "total" = "fee" + "gst");
ALTER TABLE "ClientPayment" ADD CONSTRAINT "ClientPayment_money" CHECK ("amount" > 0);

-- A partner login belongs to a partner; a staff login never does.
ALTER TABLE "User" ADD CONSTRAINT "User_partner_role" CHECK (("role" IN ('CAP', 'FR', 'CR')) = ("partnerId" IS NOT NULL));

-- Add-only tables.
CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is add-only', TG_TABLE_NAME;
END $$;
CREATE TRIGGER "CommissionEntry_add_only" BEFORE UPDATE OR DELETE ON "CommissionEntry"
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "AuditLog_add_only" BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "StageEvent_add_only" BEFORE UPDATE OR DELETE ON "StageEvent"
  FOR EACH ROW EXECUTE FUNCTION refuse_change();
