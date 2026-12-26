-- AlterTable
ALTER TABLE "Submission" ADD COLUMN "forwarded" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Application" ADD COLUMN "forwarded" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "creditPartnerId" TEXT,
ADD COLUMN "positionReview" "ApprovalStatus",
ADD COLUMN "positionReviewNote" TEXT,
ADD COLUMN "positionReviewById" TEXT,
ADD COLUMN "positionReviewAt" TIMESTAMP(3);

-- A refusal or approval always says who and why.
ALTER TABLE "Application" ADD CONSTRAINT "Application_position_review" CHECK ("positionReview" IS NULL OR ("positionReviewById" IS NOT NULL AND "positionReviewNote" IS NOT NULL));
