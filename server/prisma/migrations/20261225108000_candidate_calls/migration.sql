-- CreateTable
CREATE TABLE "CandidateCall" (
    "id" TEXT NOT NULL,
    "claimId" TEXT NOT NULL,
    "recruiterId" TEXT NOT NULL,
    "assignedAt" TIMESTAMP(3) NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "result" TEXT,
    "recordedById" TEXT,
    "overrideReason" TEXT,

    CONSTRAINT "CandidateCall_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CandidateCall_recruiterId_idx" ON "CandidateCall"("recruiterId");

-- AddForeignKey
ALTER TABLE "CandidateCall" ADD CONSTRAINT "CandidateCall_claimId_fkey" FOREIGN KEY ("claimId") REFERENCES "OwnershipClaim"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One recruiter holds a call at a time.
CREATE UNIQUE INDEX "CandidateCall_one_open" ON "CandidateCall" ("claimId") WHERE "endedAt" IS NULL;
