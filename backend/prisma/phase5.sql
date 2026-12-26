-- Apply once to a Phase 4 database before deploying the matching API.
BEGIN;
-- AlterTable
ALTER TABLE "Search" ADD COLUMN     "playedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "TrainingSession" ADD COLUMN     "free" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "PlayerDirectory" (
    "userId" TEXT NOT NULL,
    "profiles" JSONB NOT NULL,

    CONSTRAINT "PlayerDirectory_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "Observation" (
    "userId" TEXT NOT NULL,
    "handKey" BYTEA NOT NULL,
    "sessionId" TEXT NOT NULL,
    "playedAt" TIMESTAMP(3),
    "format" TEXT NOT NULL,
    "unit" TEXT,
    "slots" INTEGER[],
    "counters" BYTEA NOT NULL,

    CONSTRAINT "Observation_pkey" PRIMARY KEY ("userId","handKey")
);

-- CreateTable
CREATE TABLE "TrainingMonth" (
    "userId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "mode" TEXT NOT NULL,
    "sessions" INTEGER NOT NULL,
    "count" INTEGER NOT NULL,
    "graded" INTEGER NOT NULL,
    "correct" INTEGER NOT NULL,
    "ms" BIGINT NOT NULL,
    "solved" INTEGER NOT NULL,
    "evLoss" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "TrainingMonth_pkey" PRIMARY KEY ("userId","month","mode")
);

-- CreateIndex
CREATE INDEX "Observation_userId_sessionId_idx" ON "Observation"("userId", "sessionId");

-- CreateIndex
CREATE INDEX "Search_userId_playedAt_createdAt_id_idx" ON "Search"("userId", "playedAt", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "PlayerDirectory" ADD CONSTRAINT "PlayerDirectory_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Observation" ADD CONSTRAINT "Observation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TrainingMonth" ADD CONSTRAINT "TrainingMonth_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

COMMIT;
