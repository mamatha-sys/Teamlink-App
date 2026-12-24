-- CreateTable
CREATE TABLE "StaffAlert" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "partnerId" TEXT,
    "evidence" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewNote" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),

    CONSTRAINT "StaffAlert_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StaffAlert_other_person" CHECK ("reviewedById" IS NULL OR "reviewedById" <> "userId")
);

-- CreateTable
CREATE TABLE "JobRun" (
    "name" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "finishedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobRun_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE UNIQUE INDEX "StaffAlert_dedupeKey_key" ON "StaffAlert"("dedupeKey");

-- CreateIndex
CREATE INDEX "StaffAlert_userId_idx" ON "StaffAlert"("userId");
