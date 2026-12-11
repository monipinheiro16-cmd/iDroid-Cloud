-- CreateTable
CREATE TABLE "StoreAppVersion" (
    "id" TEXT NOT NULL,
    "appId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "packagePath" TEXT NOT NULL,
    "packageSha" TEXT NOT NULL,
    "size" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoreAppVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoreAppVersion_appId_createdAt_idx" ON "StoreAppVersion"("appId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StoreAppVersion_appId_version_key" ON "StoreAppVersion"("appId", "version");

-- CreateIndex
CREATE INDEX "Backup_userId_createdAt_idx" ON "Backup"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "CloudFile_userId_deletedAt_idx" ON "CloudFile"("userId", "deletedAt");

-- CreateIndex
CREATE INDEX "Device_userId_active_lastSeenAt_idx" ON "Device"("userId", "active", "lastSeenAt");

-- CreateIndex
CREATE INDEX "DeviceActivity_deviceId_createdAt_idx" ON "DeviceActivity"("deviceId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "PushSubscription_userId_createdAt_idx" ON "PushSubscription"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Session_userId_revokedAt_idx" ON "Session"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "StoreApp_published_updatedAt_idx" ON "StoreApp"("published", "updatedAt");

-- CreateIndex
CREATE INDEX "SyncChange_itemId_createdAt_idx" ON "SyncChange"("itemId", "createdAt");

-- CreateIndex
CREATE INDEX "SyncItem_userId_deletedAt_updatedAt_idx" ON "SyncItem"("userId", "deletedAt", "updatedAt");

-- CreateIndex
CREATE INDEX "Token_userId_type_expiresAt_idx" ON "Token"("userId", "type", "expiresAt");

-- AddForeignKey
ALTER TABLE "StoreAppVersion" ADD CONSTRAINT "StoreAppVersion_appId_fkey" FOREIGN KEY ("appId") REFERENCES "StoreApp"("id") ON DELETE CASCADE ON UPDATE CASCADE;
