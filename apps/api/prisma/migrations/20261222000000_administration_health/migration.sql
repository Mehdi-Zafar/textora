ALTER TABLE "User" ADD COLUMN "isAdmin" BOOLEAN NOT NULL DEFAULT false;

CREATE TYPE "AdminRoleAction" AS ENUM ('GRANTED', 'REVOKED');

CREATE TABLE "AdminRoleEvent" (
    "id" SERIAL NOT NULL,
    "action" "AdminRoleAction" NOT NULL,
    "subjectId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AdminRoleEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AdminRoleEvent_subjectId_fkey" FOREIGN KEY ("subjectId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "AdminRoleEvent_createdAt_id_idx" ON "AdminRoleEvent"("createdAt", "id");
CREATE INDEX "AdminRoleEvent_subjectId_idx" ON "AdminRoleEvent"("subjectId");

CREATE TABLE "WorkerHeartbeat" (
    "service" VARCHAR(24) NOT NULL,
    "observedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "redisReady" BOOLEAN NOT NULL,
    "dispatched" BOOLEAN NOT NULL,
    CONSTRAINT "WorkerHeartbeat_pkey" PRIMARY KEY ("service")
);

CREATE TABLE "ProviderObservation" (
    "provider" VARCHAR(24) NOT NULL,
    "status" VARCHAR(24) NOT NULL,
    "observedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderObservation_pkey" PRIMARY KEY ("provider"),
    CONSTRAINT "ProviderObservation_provider_check" CHECK ("provider" IN ('crossref', 'openalex', 'europe-pmc', 'searxng')),
    CONSTRAINT "ProviderObservation_status_check" CHECK ("status" IN ('complete', 'partial', 'unresolved', 'limited', 'unavailable', 'timed-out'))
);
