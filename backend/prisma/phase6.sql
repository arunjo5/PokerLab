-- Phase 6. Existing replays and observations remain available without a backfill.
BEGIN;
-- DropForeignKey
ALTER TABLE "TrainingMistake" DROP CONSTRAINT "TrainingMistake_searchId_fkey";

-- AlterTable
ALTER TABLE "Observation" ADD COLUMN     "memberships" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "ImportSession" (
    "userId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "playedAt" TIMESTAMP(3),
    "importedAt" TIMESTAMP(3) NOT NULL,
    "expected" INTEGER NOT NULL,
    "complete" BOOLEAN NOT NULL,
    "upload" TIMESTAMP(3) NOT NULL,
    "received" INTEGER NOT NULL,

    CONSTRAINT "ImportSession_pkey" PRIMARY KEY ("userId","id")
);

-- CreateTable
CREATE TABLE "SessionHand" (
    "userId" TEXT NOT NULL,
    "handId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "playedAt" TIMESTAMP(3),
    "data" BYTEA NOT NULL,

    CONSTRAINT "SessionHand_pkey" PRIMARY KEY ("userId","handId")
);

-- CreateIndex
CREATE INDEX "SessionHand_userId_sessionId_handId_idx" ON "SessionHand"("userId", "sessionId", "handId");

-- AddForeignKey
ALTER TABLE "TrainingMistake" ADD CONSTRAINT "TrainingMistake_searchId_fkey" FOREIGN KEY ("searchId") REFERENCES "Search"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportSession" ADD CONSTRAINT "ImportSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionHand" ADD CONSTRAINT "SessionHand_userId_sessionId_fkey" FOREIGN KEY ("userId", "sessionId") REFERENCES "ImportSession"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CreateTable
CREATE TABLE "SessionUploadPart" (
    "userId" TEXT NOT NULL,
    "uploadId" TEXT NOT NULL,
    "offset" INTEGER NOT NULL,
    "count" INTEGER NOT NULL,
    "signature" TEXT NOT NULL,
    "digest" TEXT NOT NULL,
    "payload" BYTEA,
    "publishedId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SessionUploadPart_pkey" PRIMARY KEY ("userId","uploadId","offset")
);

-- CreateIndex
CREATE INDEX "SessionUploadPart_expiresAt_idx" ON "SessionUploadPart"("expiresAt");

-- AddForeignKey
ALTER TABLE "SessionUploadPart" ADD CONSTRAINT "SessionUploadPart_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
