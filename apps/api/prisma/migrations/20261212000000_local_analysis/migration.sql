CREATE TYPE "AnalysisJobState" AS ENUM ('QUEUED', 'PREPARING', 'COMPARING', 'SCORING', 'COMPLETE', 'PARTIAL', 'FAILED', 'CANCELED');

CREATE TABLE "AnalysisJob" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "sourceIds" UUID[] NOT NULL,
    "settings" JSONB NOT NULL,
    "state" "AnalysisJobState" NOT NULL DEFAULT 'QUEUED',
    "generation" INTEGER NOT NULL DEFAULT 0,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "processedSources" INTEGER NOT NULL DEFAULT 0,
    "reason" VARCHAR(48),
    "leaseUntil" TIMESTAMPTZ(3),
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "AnalysisJob_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AnalysisJob_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AnalysisJob_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "DocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "SimilarityReport" (
    "jobId" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SimilarityReport_pkey" PRIMARY KEY ("jobId"),
    CONSTRAINT "SimilarityReport_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AnalysisJob"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "AnalysisJob_ownerId_state_idx" ON "AnalysisJob"("ownerId", "state");
CREATE INDEX "AnalysisJob_state_availableAt_createdAt_idx" ON "AnalysisJob"("state", "availableAt", "createdAt");
CREATE INDEX "AnalysisJob_state_leaseUntil_idx" ON "AnalysisJob"("state", "leaseUntil");
CREATE INDEX "AnalysisJob_versionId_idx" ON "AnalysisJob"("versionId");
