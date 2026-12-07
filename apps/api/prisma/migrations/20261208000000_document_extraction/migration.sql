CREATE TABLE "DocumentExtraction" (
    "versionId" UUID NOT NULL,
    "profile" VARCHAR(64) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "result" JSONB NOT NULL,
    CONSTRAINT "DocumentExtraction_pkey" PRIMARY KEY ("versionId"),
    CONSTRAINT "DocumentExtraction_status_check" CHECK ("status" IN ('ready', 'empty', 'encrypted', 'no_text')),
    CONSTRAINT "DocumentExtraction_versionId_fkey"
        FOREIGN KEY ("versionId") REFERENCES "DocumentVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
