ALTER TABLE "AnalysisJob" ADD COLUMN "connected" JSONB;

CREATE TABLE "ExternalSourceCache" (
  "url" TEXT PRIMARY KEY,
  "text" TEXT NOT NULL,
  "textSha256" CHAR(64) NOT NULL,
  "contentSha256" CHAR(64) NOT NULL,
  "license" TEXT NOT NULL,
  "extractionProfile" TEXT NOT NULL,
  "retrievedAt" TIMESTAMPTZ(3) NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL
);

CREATE INDEX "ExternalSourceCache_expiresAt_idx" ON "ExternalSourceCache"("expiresAt");
