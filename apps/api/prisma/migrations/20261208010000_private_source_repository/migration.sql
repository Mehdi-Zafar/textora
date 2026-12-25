CREATE TYPE "SourceOrigin" AS ENUM ('LOCAL_FILE', 'PASTED_TEXT');

CREATE TABLE "SourceDocument" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "textSha256" CHAR(64) NOT NULL,
    "extractionProfile" VARCHAR(64) NOT NULL,
    "segmentationProfile" VARCHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SourceDocument_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SourceDocument_text_check" CHECK (char_length("text") BETWEEN 1 AND 2000000),
    CONSTRAINT "SourceDocument_hash_check" CHECK ("textSha256" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "SourceDocument_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "SourcePassage" (
    "sourceId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "startUtf16" INTEGER NOT NULL,
    "endUtf16" INTEGER NOT NULL,
    CONSTRAINT "SourcePassage_pkey" PRIMARY KEY ("sourceId", "ordinal"),
    CONSTRAINT "SourcePassage_range_check" CHECK (
        "ordinal" BETWEEN 0 AND 99999 AND "startUtf16" >= 0
        AND "endUtf16" > "startUtf16" AND "endUtf16" <= 2000000
    ),
    CONSTRAINT "SourcePassage_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "SourceDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "SourceProvenance" (
    "id" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "origin" "SourceOrigin" NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "mediaType" VARCHAR(127) NOT NULL,
    "fileSha256" CHAR(64),
    "license" VARCHAR(255),
    "fingerprint" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SourceProvenance_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SourceProvenance_origin_check" CHECK (
        ("origin" = 'LOCAL_FILE' AND "fileSha256" IS NOT NULL AND "fileSha256" ~ '^[a-f0-9]{64}$')
        OR ("origin" = 'PASTED_TEXT' AND "fileSha256" IS NULL AND "mediaType" = 'text/plain')
    ),
    CONSTRAINT "SourceProvenance_fingerprint_check" CHECK ("fingerprint" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "SourceProvenance_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "SourceDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "SourceDocument_owner_content_profiles_key" ON "SourceDocument"("ownerId", "textSha256", "extractionProfile", "segmentationProfile");
CREATE INDEX "SourceDocument_ownerId_createdAt_id_idx" ON "SourceDocument"("ownerId", "createdAt", "id");
CREATE UNIQUE INDEX "SourceProvenance_sourceId_fingerprint_key" ON "SourceProvenance"("sourceId", "fingerprint");
CREATE INDEX "SourceProvenance_sourceId_id_idx" ON "SourceProvenance"("sourceId", "id");
