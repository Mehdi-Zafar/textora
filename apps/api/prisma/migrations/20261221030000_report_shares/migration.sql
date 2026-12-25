CREATE TABLE "ReportShare" (
    "id" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "summary" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ReportShare_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ReportShare_tokenHash_key" ON "ReportShare"("tokenHash");
CREATE INDEX "ReportShare_jobId_expiresAt_idx" ON "ReportShare"("jobId", "expiresAt");

ALTER TABLE "ReportShare" ADD CONSTRAINT "ReportShare_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "SimilarityReport"("jobId") ON DELETE CASCADE ON UPDATE CASCADE;
