ALTER TABLE "User"
    ADD COLUMN "displayName" VARCHAR(80),
    ADD COLUMN "recoveryHash" CHAR(64),
    ADD COLUMN "deletionStartedAt" TIMESTAMPTZ(3),
    ADD COLUMN "analysisNotifications" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "notificationsSince" TIMESTAMPTZ(3),
    ADD COLUMN "notificationsReadAt" TIMESTAMPTZ(3);
