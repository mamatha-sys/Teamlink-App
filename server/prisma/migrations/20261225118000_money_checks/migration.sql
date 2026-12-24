-- CreateEnum
CREATE TYPE "CreditKind" AS ENUM ('CREDIT_NOTE', 'REFUND', 'SET_OFF', 'WRITE_OFF');

-- AlterTable
ALTER TABLE "Partner" ADD COLUMN     "familyId" TEXT;

-- AlterTable
ALTER TABLE "CreditNote" ADD COLUMN     "kind" "CreditKind" NOT NULL DEFAULT 'CREDIT_NOTE';

-- CreateTable
CREATE TABLE "PayoutAudit" (
    "id" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "ok" BOOLEAN,
    "note" TEXT,
    "checkedById" TEXT,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayoutAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankDebit" (
    "id" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "debitedOn" DATE NOT NULL,
    "last4" TEXT NOT NULL,
    "payoutId" TEXT,
    "explanation" TEXT,
    "explainedById" TEXT,
    "explainedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankDebit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TdsChallan" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "paidOn" DATE NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TdsChallan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LimitWaiver" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LimitWaiver_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayoutAudit_payoutId_key" ON "PayoutAudit"("payoutId");

-- CreateIndex
CREATE UNIQUE INDEX "BankDebit_reference_key" ON "BankDebit"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "BankDebit_payoutId_key" ON "BankDebit"("payoutId");

-- CreateIndex
CREATE UNIQUE INDEX "TdsChallan_number_key" ON "TdsChallan"("number");

-- CreateIndex
CREATE INDEX "TdsChallan_month_idx" ON "TdsChallan"("month");

-- CreateIndex
CREATE UNIQUE INDEX "LimitWaiver_partnerId_month_key" ON "LimitWaiver"("partnerId", "month");

-- AddForeignKey
ALTER TABLE "PayoutAudit" ADD CONSTRAINT "PayoutAudit_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "Payout"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LimitWaiver" ADD CONSTRAINT "LimitWaiver_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "Partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Nobody checks or explains their own work, and a decision always says why.
ALTER TABLE "BankDebit" ADD CONSTRAINT "BankDebit_two_people" CHECK ("explainedById" IS NULL OR ("explainedById" <> "createdById" AND "explanation" IS NOT NULL));
ALTER TABLE "BankDebit" ADD CONSTRAINT "BankDebit_money" CHECK ("amount" > 0);
ALTER TABLE "PayoutAudit" ADD CONSTRAINT "PayoutAudit_checked" CHECK ("ok" IS NULL OR ("checkedById" IS NOT NULL AND "note" IS NOT NULL));
ALTER TABLE "TdsChallan" ADD CONSTRAINT "TdsChallan_money" CHECK ("amount" > 0);
CREATE TRIGGER "BankDebit_locked" BEFORE UPDATE ON "BankDebit" FOR EACH ROW
  EXECUTE FUNCTION refuse_locked('reference', 'amount', 'debitedOn', 'last4', 'createdById', 'createdAt');
CREATE TRIGGER "TdsChallan_add_only" BEFORE UPDATE OR DELETE ON "TdsChallan" FOR EACH ROW EXECUTE FUNCTION refuse_change();
