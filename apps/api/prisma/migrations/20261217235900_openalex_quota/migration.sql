CREATE TABLE "DiscoveryQuota" (
  "provider" TEXT PRIMARY KEY,
  "spent" INTEGER NOT NULL CHECK ("spent" >= 0),
  "windowEnd" TIMESTAMPTZ(3) NOT NULL,
  "nextAt" TIMESTAMPTZ(3) NOT NULL
);
