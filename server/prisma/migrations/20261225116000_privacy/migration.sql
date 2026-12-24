-- CreateEnum
CREATE TYPE "PrivacyRequestKind" AS ENUM ('SEE', 'CORRECT', 'ERASE', 'WITHDRAW');

-- CreateEnum
CREATE TYPE "PrivacyRequestStatus" AS ENUM ('OPEN', 'DONE', 'REFUSED');

-- CreateEnum
CREATE TYPE "AcceptanceKind" AS ENUM ('PARTNER_TERMS', 'CANDIDATE_CONSENT');

-- AlterTable
ALTER TABLE "Partner" ADD COLUMN     "erasedAt" TIMESTAMP(3),
ADD COLUMN     "keepUntil" DATE;

-- AlterTable
ALTER TABLE "Candidate" ADD COLUMN     "erasedAt" TIMESTAMP(3),
ADD COLUMN     "keepUntil" DATE;

-- CreateTable
CREATE TABLE "PrivacyRequest" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "kind" "PrivacyRequestKind" NOT NULL,
    "name" TEXT,
    "phone" TEXT,
    "phoneKey" TEXT,
    "email" TEXT,
    "emailKey" TEXT,
    "message" TEXT,
    "status" "PrivacyRequestStatus" NOT NULL DEFAULT 'OPEN',
    "dueOn" DATE NOT NULL,
    "identityCheckedById" TEXT,
    "identityCheckedAt" TIMESTAMP(3),
    "identityNote" TEXT,
    "actedById" TEXT,
    "actedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3),
    "closeNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrivacyRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LegalText" (
    "hash" TEXT NOT NULL,
    "kind" "AcceptanceKind" NOT NULL,
    "version" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalText_pkey" PRIMARY KEY ("hash")
);

-- CreateTable
CREATE TABLE "Acceptance" (
    "id" TEXT NOT NULL,
    "kind" "AcceptanceKind" NOT NULL,
    "partnerId" TEXT,
    "submissionId" TEXT,
    "consentId" TEXT,
    "textHash" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "lang" TEXT NOT NULL,
    "confirmed" BOOLEAN NOT NULL,
    "ip" TEXT,
    "deviceId" TEXT,
    "userAgent" TEXT,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Acceptance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PrivacyRequest_code_key" ON "PrivacyRequest"("code");

-- CreateIndex
CREATE INDEX "PrivacyRequest_status_dueOn_idx" ON "PrivacyRequest"("status", "dueOn");

-- CreateIndex
CREATE INDEX "Acceptance_partnerId_idx" ON "Acceptance"("partnerId");

-- CreateIndex
CREATE INDEX "Acceptance_submissionId_idx" ON "Acceptance"("submissionId");


-- Whoever checked the identity does not also erase.
ALTER TABLE "PrivacyRequest" ADD CONSTRAINT "PrivacyRequest_two_people" CHECK ("kind" <> 'ERASE' OR "actedById" IS NULL OR "actedById" <> "identityCheckedById");
ALTER TABLE "PrivacyRequest" ADD CONSTRAINT "PrivacyRequest_checked" CHECK ("actedAt" IS NULL OR "identityCheckedAt" IS NOT NULL);

-- Add-only, except that an erasure may empty the named columns. Everything else, and DELETE, stays refused.
CREATE FUNCTION refuse_change_but_emptying() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  col text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% is add-only', TG_TABLE_NAME;
  END IF;
  FOR col IN SELECT jsonb_object_keys(to_jsonb(NEW)) LOOP
    IF to_jsonb(NEW) -> col IS DISTINCT FROM to_jsonb(OLD) -> col AND NOT (col = ANY (TG_ARGV) AND to_jsonb(NEW) -> col = 'null'::jsonb) THEN
      RAISE EXCEPTION '% is add-only', TG_TABLE_NAME;
    END IF;
  END LOOP;
  RETURN NEW;
END $$;
DROP TRIGGER "StageEvent_add_only" ON "StageEvent";
CREATE TRIGGER "StageEvent_add_only" BEFORE UPDATE OR DELETE ON "StageEvent" FOR EACH ROW EXECUTE FUNCTION refuse_change_but_emptying('note');
CREATE TRIGGER "Acceptance_add_only" BEFORE UPDATE OR DELETE ON "Acceptance" FOR EACH ROW EXECUTE FUNCTION refuse_change_but_emptying('ip', 'deviceId', 'userAgent');
CREATE TRIGGER "LegalText_add_only" BEFORE UPDATE OR DELETE ON "LegalText" FOR EACH ROW EXECUTE FUNCTION refuse_change();
