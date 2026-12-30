-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationEvent" ADD VALUE 'PICKUP_COMPLETED' BEFORE 'COMPLAINT_REGISTERED';
ALTER TYPE "WhatsAppMessageType" ADD VALUE 'PICKUP_SCHEDULED';
ALTER TYPE "WhatsAppMessageType" ADD VALUE 'PICKUP_COMPLETED';
ALTER TYPE "WhatsAppMessageType" ADD VALUE 'OUT_FOR_DELIVERY';

-- AlterTable
ALTER TABLE "whatsapp_logs" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "dedupeKey" TEXT,
ADD COLUMN     "deliveredAt" TIMESTAMP(3),
ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "lockedAt" TIMESTAMP(3),
ADD COLUMN     "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "readAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "whatsapp_sessions" ADD COLUMN     "desiredState" TEXT NOT NULL DEFAULT 'STOPPED',
ADD COLUMN     "lastDisconnectReason" TEXT,
ADD COLUMN     "leaseOwner" TEXT,
ADD COLUMN     "leaseUntil" TIMESTAMP(3),
ADD COLUMN     "linked" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "provider" SET DEFAULT 'baileys';

-- CreateTable
CREATE TABLE "whatsapp_payloads" (
    "logId" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL DEFAULT 'application/pdf',
    "data" BYTEA NOT NULL,

    CONSTRAINT "whatsapp_payloads_pkey" PRIMARY KEY ("logId")
);

-- CreateTable
CREATE TABLE "whatsapp_credentials" (
    "sessionName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_credentials_pkey" PRIMARY KEY ("sessionName","name")
);

-- CreateTable
CREATE TABLE "whatsapp_session_events" (
    "id" TEXT NOT NULL,
    "sessionName" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_session_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "whatsapp_session_events_sessionName_createdAt_idx" ON "whatsapp_session_events"("sessionName", "createdAt");

-- CreateIndex
CREATE INDEX "whatsapp_logs_sessionId_status_nextAttemptAt_idx" ON "whatsapp_logs"("sessionId", "status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_logs_firmId_dedupeKey_key" ON "whatsapp_logs"("firmId", "dedupeKey");

-- AddForeignKey
ALTER TABLE "whatsapp_payloads" ADD CONSTRAINT "whatsapp_payloads_logId_fkey" FOREIGN KEY ("logId") REFERENCES "whatsapp_logs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "whatsapp_credentials" ADD CONSTRAINT "whatsapp_credentials_sessionName_fkey" FOREIGN KEY ("sessionName") REFERENCES "whatsapp_sessions"("sessionName") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "whatsapp_session_events" ADD CONSTRAINT "whatsapp_session_events_sessionName_fkey" FOREIGN KEY ("sessionName") REFERENCES "whatsapp_sessions"("sessionName") ON DELETE CASCADE ON UPDATE RESTRICT;

-- One new, unlinked session per firm, named after the firm's immutable id.
-- The previous rows (provider 'openwa') and the login files they refer to are
-- left exactly as they are: see docs/WHATSAPP_GATEWAY.md for moving a login over.
INSERT INTO "whatsapp_sessions" ("id", "firmId", "provider", "sessionName", "displayName", "createdAt", "updatedAt")
SELECT 'was_' || md5('baileys:' || f."id"), f."id", 'baileys', 'firm_' || f."id", f."name", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "firms" f
ON CONFLICT DO NOTHING;
