-- AlterTable
ALTER TABLE "User" ADD COLUMN     "tempPasswordUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "DetailView" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "requirementId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DetailView_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DetailView_partnerId_day_idx" ON "DetailView"("partnerId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "DetailView_partnerId_requirementId_day_key" ON "DetailView"("partnerId", "requirementId", "day");

