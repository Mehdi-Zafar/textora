CREATE TABLE "ReferenceVerification" (
    "jobId" UUID NOT NULL,
    "referenceIndex" INTEGER NOT NULL CHECK ("referenceIndex" BETWEEN 0 AND 1999),
    "result" JSONB NOT NULL,

    CONSTRAINT "ReferenceVerification_pkey" PRIMARY KEY ("jobId", "referenceIndex"),
    CONSTRAINT "ReferenceVerification_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "SimilarityReport"("jobId") ON DELETE CASCADE ON UPDATE CASCADE
);
