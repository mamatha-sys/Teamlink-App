-- CreateTable
CREATE TABLE "MonthlyCheck" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "part" TEXT NOT NULL,
    "note" TEXT,
    "seenTo" TIMESTAMP(3) NOT NULL,
    "checkedById" TEXT NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MonthlyCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MonthlyCheckLine" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "payoutLineId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MonthlyCheckLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyCheck_month_part_key" ON "MonthlyCheck"("month", "part");

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyCheckLine_payoutLineId_key" ON "MonthlyCheckLine"("payoutLineId");

-- CreateIndex
CREATE UNIQUE INDEX "MonthlyCheckLine_month_slot_key" ON "MonthlyCheckLine"("month", "slot");

-- AddForeignKey
ALTER TABLE "MonthlyCheckLine" ADD CONSTRAINT "MonthlyCheckLine_payoutLineId_fkey" FOREIGN KEY ("payoutLineId") REFERENCES "PayoutLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- At most five random payments a month, and the choice cannot be changed.
ALTER TABLE "MonthlyCheckLine" ADD CONSTRAINT "MonthlyCheckLine_five" CHECK ("slot" BETWEEN 1 AND 5);
CREATE TRIGGER "MonthlyCheckLine_add_only" BEFORE UPDATE OR DELETE ON "MonthlyCheckLine" FOR EACH ROW EXECUTE FUNCTION refuse_change();
