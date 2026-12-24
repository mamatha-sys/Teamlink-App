-- CreateEnum
CREATE TYPE "CheckKind" AS ENUM ('PHOTO_ID', 'COUNCIL', 'EXPERIENCE', 'DEGREE');

-- CreateEnum
CREATE TYPE "CheckResult" AS ENUM ('PASSED', 'FAILED', 'NOT_NEEDED');

-- CreateTable
CREATE TABLE "ScreeningForm" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "spokeOn" DATE NOT NULL,
    "work" TEXT NOT NULL,
    "skills" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "concerns" TEXT NOT NULL,
    "currentCtc" INTEGER,
    "expectedCtc" INTEGER NOT NULL,
    "noticeDays" INTEGER NOT NULL,
    "similarityBp" INTEGER NOT NULL,
    "similarTo" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScreeningForm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TierScore" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "scores" JSONB NOT NULL,
    "total" INTEGER NOT NULL,
    "tier" "FrTier" NOT NULL,
    "result" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "decidedById" TEXT NOT NULL,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TierScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CandidateCheck" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "kind" "CheckKind" NOT NULL,
    "result" "CheckResult" NOT NULL,
    "how" TEXT,
    "reference" TEXT,
    "note" TEXT NOT NULL,
    "checkedById" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CandidateCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ScreeningForm_applicationId_partnerId_key" ON "ScreeningForm"("applicationId", "partnerId");

-- CreateIndex
CREATE UNIQUE INDEX "TierScore_applicationId_partnerId_key" ON "TierScore"("applicationId", "partnerId");

-- CreateIndex
CREATE UNIQUE INDEX "CandidateCheck_applicationId_kind_key" ON "CandidateCheck"("applicationId", "kind");

-- AddForeignKey
ALTER TABLE "ScreeningForm" ADD CONSTRAINT "ScreeningForm_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TierScore" ADD CONSTRAINT "TierScore_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateCheck" ADD CONSTRAINT "CandidateCheck_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A check that was made says how.
ALTER TABLE "TierScore" ADD CONSTRAINT "TierScore_total" CHECK ("total" BETWEEN 0 AND 10);
ALTER TABLE "CandidateCheck" ADD CONSTRAINT "CandidateCheck_how" CHECK ("result" = 'NOT_NEEDED' OR "how" IS NOT NULL);
-- What the form was judged on stays as it was when it was sent.
CREATE TRIGGER "ScreeningForm_locked" BEFORE UPDATE ON "ScreeningForm" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('applicationId', 'partnerId', 'similarityBp', 'createdAt');
