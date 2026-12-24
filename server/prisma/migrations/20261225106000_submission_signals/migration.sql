-- CreateTable
CREATE TABLE "ResumePrint" (
    "submissionId" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "sketch" INTEGER[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResumePrint_pkey" PRIMARY KEY ("submissionId")
);

-- CreateIndex
CREATE INDEX "ResumePrint_sha256_idx" ON "ResumePrint"("sha256");

-- CreateIndex
CREATE INDEX "ResumePrint_sketch_idx" ON "ResumePrint" USING GIN ("sketch");

-- AddForeignKey
ALTER TABLE "ResumePrint" ADD CONSTRAINT "ResumePrint_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
