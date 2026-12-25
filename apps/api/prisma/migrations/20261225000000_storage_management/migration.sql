ALTER TABLE "DocumentVersionUpload"
    ADD COLUMN "sizeBytes" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "MaintenanceRun" (
    "id" SERIAL NOT NULL,
    "startedAt" TIMESTAMPTZ(3) NOT NULL,
    "finishedAt" TIMESTAMPTZ(3) NOT NULL,
    "complete" BOOLEAN NOT NULL,
    "result" JSONB NOT NULL,
    CONSTRAINT "MaintenanceRun_pkey" PRIMARY KEY ("id")
);
