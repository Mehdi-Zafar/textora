CREATE TABLE "AnalysisReference" (
    "jobId" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    CONSTRAINT "AnalysisReference_pkey" PRIMARY KEY ("jobId", "versionId"),
    CONSTRAINT "AnalysisReference_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AnalysisJob"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AnalysisReference_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "DocumentVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "AnalysisReference_versionId_idx" ON "AnalysisReference"("versionId");
CREATE INDEX "AnalysisJob_ownerId_createdAt_id_idx" ON "AnalysisJob"("ownerId", "createdAt", "id");
