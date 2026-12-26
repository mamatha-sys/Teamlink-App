-- CreateEnum
CREATE TYPE "NameCheckKind" AS ENUM ('PAN', 'BANK');

-- CreateEnum
CREATE TYPE "NameResult" AS ENUM ('SAME', 'CLOSE', 'DIFFERENT', 'INVALID', 'FAILED');

-- CreateTable
CREATE TABLE "NameCheck" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "kind" "NameCheckKind" NOT NULL,
    "subjectId" TEXT NOT NULL,
    "result" "NameResult" NOT NULL,
    "name" TEXT,
    "typed" BOOLEAN NOT NULL DEFAULT false,
    "reference" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NameCheck_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NameCheck_partnerId_idx" ON "NameCheck"("partnerId");

-- CreateIndex
CREATE INDEX "NameCheck_subjectId_idx" ON "NameCheck"("subjectId");

