ALTER TABLE "Client" ADD COLUMN "groupId" TEXT,
  ADD COLUMN "cin" TEXT,
  ADD COLUMN "directors" TEXT[] DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "registeredOn" DATE,
  ADD COLUMN "kycNote" TEXT,
  ADD COLUMN "kycById" TEXT,
  ADD COLUMN "kycAt" TIMESTAMP(3);
CREATE INDEX "Client_groupId_idx" ON "Client"("groupId");
ALTER TABLE "Client" ADD CONSTRAINT "Client_group_head" CHECK ("groupId" <> "id");

ALTER TABLE "ClientAgreement" ADD COLUMN "capSignatory" TEXT;
CREATE TRIGGER "ClientAgreement_disclosure_locked" BEFORE UPDATE ON "ClientAgreement" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('capDisclosure', 'capSignatory');


CREATE TABLE "CapLevelReview" (
  "id" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "level" INTEGER NOT NULL,
  "fromDate" DATE NOT NULL,
  "reason" TEXT NOT NULL,
  "decidedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CapLevelReview_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "CapLevelReview_level" CHECK ("level" BETWEEN 1 AND 3)
);
CREATE INDEX "CapLevelReview_clientId_fromDate_idx" ON "CapLevelReview"("clientId", "fromDate");
