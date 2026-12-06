CREATE TABLE "messageTranscription" (
  "messageId" text PRIMARY KEY REFERENCES "message" ("id") ON DELETE CASCADE,
  "objectKey" text NOT NULL UNIQUE,
  "status" text NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'done', 'failed')),
  "leaseId" text,
  "leaseUntil" text,
  "createdAt" text NOT NULL,
  "updatedAt" text NOT NULL
);
CREATE INDEX "messageTranscription_pending" ON "messageTranscription" ("status", "updatedAt");
