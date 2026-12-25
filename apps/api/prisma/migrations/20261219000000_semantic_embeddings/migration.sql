CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE "SourceEmbeddingSet" (
  "sourceId" UUID NOT NULL,
  "profile" VARCHAR(120) NOT NULL,
  "truncated" BOOLEAN NOT NULL,
  CONSTRAINT "SourceEmbeddingSet_pkey" PRIMARY KEY ("sourceId", "profile"),
  CONSTRAINT "SourceEmbeddingSet_sourceId_fkey" FOREIGN KEY ("sourceId")
    REFERENCES "SourceDocument" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "PassageEmbedding" (
  "sourceId" UUID NOT NULL,
  "profile" VARCHAR(120) NOT NULL,
  "ordinal" INTEGER NOT NULL,
  "startUtf16" INTEGER NOT NULL,
  "endUtf16" INTEGER NOT NULL,
  "embedding" VECTOR(384) NOT NULL,
  CONSTRAINT "PassageEmbedding_pkey" PRIMARY KEY ("sourceId", "profile", "ordinal"),
  CONSTRAINT "PassageEmbedding_set_fkey" FOREIGN KEY ("sourceId", "profile")
    REFERENCES "SourceEmbeddingSet" ("sourceId", "profile") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PassageEmbedding_bounds" CHECK (
    "ordinal" BETWEEN 0 AND 31 AND "startUtf16" >= 0
    AND "endUtf16" > "startUtf16" AND "endUtf16" <= 2000000
    AND vector_norm("embedding") BETWEEN 0.999 AND 1.001
  )
);
