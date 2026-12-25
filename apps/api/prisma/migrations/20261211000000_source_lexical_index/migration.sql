ALTER TABLE "SourceDocument" ADD COLUMN "indexProfile" VARCHAR(64);
ALTER TABLE "SourcePassage" ADD COLUMN "terms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "SourcePassage_terms_idx" ON "SourcePassage" USING GIN ("terms");
