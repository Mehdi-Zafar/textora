CREATE TABLE "DocumentVersionUpload" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    CONSTRAINT "DocumentVersionUpload_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "DocumentVersionUpload_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "DocumentVersionUpload_documentId_idx" ON "DocumentVersionUpload"("documentId");
