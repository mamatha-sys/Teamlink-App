-- CreateEnum
CREATE TYPE "PenaltyStep" AS ENUM ('WARNING', 'FORFEIT', 'REMOVE');

-- AlterEnum
ALTER TYPE "PartnerStatus" ADD VALUE 'REMOVED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "EntryType" ADD VALUE 'FORFEIT';
ALTER TYPE "EntryType" ADD VALUE 'RESTORED';

-- AlterTable
ALTER TABLE "Partner" ADD COLUMN     "suspendedUntil" DATE;

-- AlterTable
ALTER TABLE "FraudCase" ADD COLUMN     "appeal" TEXT,
ADD COLUMN     "appealAnswer" TEXT,
ADD COLUMN     "appealById" TEXT,
ADD COLUMN     "appealDecidedAt" TIMESTAMP(3),
ADD COLUMN     "appealedAt" TIMESTAMP(3),
ADD COLUMN     "breach" TEXT,
ADD COLUMN     "forfeited" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "step" "PenaltyStep";

-- CreateTable
CREATE TABLE "ClientConnection" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "clientId" TEXT,
    "detail" TEXT,
    "createdById" TEXT,
    "endedOn" DATE,
    "endedById" TEXT,
    "endReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Employee" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phoneKey" TEXT NOT NULL,
    "emailKey" TEXT,
    "leftOn" DATE,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Employee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BlockedKey" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "caseId" TEXT NOT NULL,
    "liftedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlockedKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProblemReport" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "about" TEXT NOT NULL,
    "partnerId" TEXT,
    "text" TEXT NOT NULL,
    "contactEnc" TEXT,
    "dueOn" DATE NOT NULL,
    "caseId" TEXT,
    "answer" TEXT,
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProblemReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RateChange" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "subjectId" TEXT,
    "label" TEXT NOT NULL,
    "oldBp" INTEGER NOT NULL,
    "newBp" INTEGER NOT NULL,
    "effectiveOn" DATE,
    "reason" TEXT NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'DRAFT',
    "createdById" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RateChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientConnection_partnerId_idx" ON "ClientConnection"("partnerId");

-- CreateIndex
CREATE INDEX "Employee_phoneKey_idx" ON "Employee"("phoneKey");

-- CreateIndex
CREATE INDEX "BlockedKey_kind_value_idx" ON "BlockedKey"("kind", "value");

-- CreateIndex
CREATE UNIQUE INDEX "ProblemReport_code_key" ON "ProblemReport"("code");

-- CreateIndex
CREATE INDEX "ProblemReport_partnerId_idx" ON "ProblemReport"("partnerId");

-- CreateIndex
CREATE INDEX "RateChange_key_status_idx" ON "RateChange"("key", "status");

-- AddForeignKey
ALTER TABLE "ClientConnection" ADD CONSTRAINT "ClientConnection_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientConnection" ADD CONSTRAINT "ClientConnection_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BlockedKey" ADD CONSTRAINT "BlockedKey_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "FraudCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProblemReport" ADD CONSTRAINT "ProblemReport_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProblemReport" ADD CONSTRAINT "ProblemReport_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "FraudCase"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Forfeited money is negative, restored money positive. (As text: a new enum value cannot be used in the migration that adds it.)
ALTER TABLE "CommissionEntry" DROP CONSTRAINT "CommissionEntry_sign";
ALTER TABLE "CommissionEntry" ADD CONSTRAINT "CommissionEntry_sign" CHECK (
  ("type"::text IN ('EARNED', 'RELEASE', 'RESTORED') AND "amount" > 0) OR ("type"::text IN ('REVERSAL', 'CREDIT', 'HELD_BACK', 'FORFEIT') AND "amount" < 0)
);

-- Nobody approves their own change, or decides the appeal against their own decision.
ALTER TABLE "RateChange" ADD CONSTRAINT "RateChange_two_people" CHECK ("decidedById" IS NULL OR "decidedById" <> "createdById");
ALTER TABLE "RateChange" ADD CONSTRAINT "RateChange_limits" CHECK ("newBp" BETWEEN 0 AND 5000 AND "newBp" <> "oldBp");
ALTER TABLE "RateChange" ADD CONSTRAINT "RateChange_complete" CHECK (length(btrim("reason")) >= 3 AND (("status" = 'DRAFT') = ("decidedAt" IS NULL)) AND ("status" <> 'APPROVED' OR "decidedById" IS NOT NULL));
CREATE UNIQUE INDEX "RateChange_one_waiting" ON "RateChange" ("key", COALESCE("subjectId", '')) WHERE "status" = 'DRAFT';
ALTER TABLE "FraudCase" ADD CONSTRAINT "FraudCase_appeal_two_people" CHECK ("appealById" IS NULL OR "appealById" <> "decidedById");
CREATE TRIGGER "RateChange_locked" BEFORE UPDATE ON "RateChange" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('key', 'subjectId', 'label', 'oldBp', 'newBp', 'effectiveOn', 'reason', 'createdById', 'createdAt');
CREATE TRIGGER "ProblemReport_locked" BEFORE UPDATE ON "ProblemReport" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('kind', 'dueOn', 'createdAt');
-- What was reported cannot be changed, only erased (services/erasure.js).
CREATE TRIGGER "ProblemReport_text" BEFORE UPDATE ON "ProblemReport" FOR EACH ROW WHEN (NEW."text" <> 'Erased')
  EXECUTE FUNCTION refuse_locked('about', 'text');
CREATE TRIGGER "ProblemReport_contact" BEFORE UPDATE ON "ProblemReport" FOR EACH ROW WHEN (NEW."contactEnc" IS NOT NULL)
  EXECUTE FUNCTION refuse_locked('contactEnc');
CREATE TRIGGER "RateChange_decided" BEFORE UPDATE ON "RateChange" FOR EACH ROW WHEN (OLD."status" <> 'DRAFT') EXECUTE FUNCTION refuse_change();
CREATE TRIGGER "RateChange_kept" BEFORE DELETE ON "RateChange" FOR EACH ROW EXECUTE FUNCTION refuse_change();

-- A job's share cannot change without an approved rate change.
CREATE FUNCTION check_job_share() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "RateChange" WHERE "key" = 'JOB_SHARE' AND "subjectId" = NEW."id" AND "newBp" = NEW."referralShareBp" AND "status" = 'APPROVED') THEN
    RAISE EXCEPTION 'A job share changes only through an approved rate change';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Requirement_share" BEFORE UPDATE OF "referralShareBp" ON "Requirement" FOR EACH ROW WHEN (NEW."referralShareBp" IS DISTINCT FROM OLD."referralShareBp") EXECUTE FUNCTION check_job_share();
