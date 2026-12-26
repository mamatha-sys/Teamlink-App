-- CreateEnum
CREATE TYPE "EndingKind" AS ENUM ('NO_CAUSE', 'CAUSE', 'PARTNER_LEFT', 'DEATH');

-- AlterEnum
ALTER TYPE "PartnerStatus" ADD VALUE 'ENDED';

-- AlterTable
ALTER TABLE "Partner" ADD COLUMN     "nomineeName" TEXT,
ADD COLUMN     "nomineeOn" DATE,
ADD COLUMN     "nomineePhone" TEXT,
ADD COLUMN     "nomineeRelation" TEXT;

-- AlterTable
ALTER TABLE "PartnerBankAccount" ADD COLUMN     "enteredById" TEXT,
ADD COLUMN     "forNominee" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Application" ADD COLUMN     "capLevel" INTEGER;

-- AlterTable
ALTER TABLE "OwnershipClaim" ADD COLUMN     "endedOn" DATE,
ADD COLUMN     "tailUntil" DATE;

-- CreateTable
CREATE TABLE "PartnerEnding" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "kind" "EndingKind" NOT NULL,
    "reason" TEXT NOT NULL,
    "endedOn" DATE,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'DRAFT',
    "requestedById" TEXT NOT NULL,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerEnding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PartnerEnding_partnerId_idx" ON "PartnerEnding"("partnerId");

-- AddForeignKey
ALTER TABLE "PartnerEnding" ADD CONSTRAINT "PartnerEnding_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One ending per partner, decided by a second person.
CREATE UNIQUE INDEX "PartnerEnding_one" ON "PartnerEnding" ("partnerId") WHERE "status" <> 'REJECTED';
ALTER TABLE "PartnerEnding" ADD CONSTRAINT "PartnerEnding_two_people" CHECK ("decidedById" IS NULL OR "decidedById" <> "requestedById");
ALTER TABLE "PartnerEnding" ADD CONSTRAINT "PartnerEnding_approved" CHECK ("status" <> 'APPROVED' OR ("decidedById" IS NOT NULL AND "endedOn" IS NOT NULL));
CREATE TRIGGER "PartnerEnding_locked" BEFORE UPDATE ON "PartnerEnding" FOR EACH ROW EXECUTE FUNCTION refuse_locked('partnerId', 'kind', 'reason', 'requestedById', 'createdAt');
-- Whoever types a nominee's account does not approve it.
ALTER TABLE "PartnerBankAccount" ADD CONSTRAINT "PartnerBankAccount_entered_by" CHECK ("enteredById" IS NULL OR "verifiedById" IS NULL OR "enteredById" <> "verifiedById");
