CREATE TABLE "AnalysisBatch" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "outcomes" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AnalysisBatch_pkey" PRIMARY KEY ("ownerId", "id"),
    CONSTRAINT "AnalysisBatch_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
