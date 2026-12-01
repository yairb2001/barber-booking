-- Platform-wide secrets the owner pastes in the app (official WhatsApp app secret), 1.12.2026. Additive only.
CREATE TABLE IF NOT EXISTS "platform_secrets" (
  "key" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "platform_secrets_pkey" PRIMARY KEY ("key")
);
