-- CreateEnum
CREATE TYPE "SmsPurpose" AS ENUM ('REGISTER', 'CONSENT_LINK', 'CONSENT', 'PASSWORD', 'BANK');

-- AlterTable
ALTER TABLE "Partner" ADD COLUMN     "phoneVerifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SmsMessage" (
    "id" TEXT NOT NULL,
    "purpose" "SmsPurpose" NOT NULL,
    "phoneKey" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "partnerId" TEXT,
    "codeHash" TEXT,
    "tries" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "ip" TEXT,
    "deviceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SmsMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SmsMessage_phoneKey_purpose_createdAt_idx" ON "SmsMessage"("phoneKey", "purpose", "createdAt");

-- CreateIndex
CREATE INDEX "SmsMessage_createdAt_idx" ON "SmsMessage"("createdAt");

