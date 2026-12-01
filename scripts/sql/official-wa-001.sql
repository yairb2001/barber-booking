-- Official WhatsApp (Meta Cloud API), 1.12.2026. Additive only: new nullable columns and one new table.
ALTER TABLE "businesses"
  ADD COLUMN IF NOT EXISTS "meta_phone_number_id" TEXT,
  ADD COLUMN IF NOT EXISTS "meta_waba_id" TEXT,
  ADD COLUMN IF NOT EXISTS "meta_access_token" TEXT,
  ADD COLUMN IF NOT EXISTS "meta_display_phone" TEXT,
  ADD COLUMN IF NOT EXISTS "meta_on_biz_app" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "meta_quality_rating" TEXT,
  ADD COLUMN IF NOT EXISTS "meta_messaging_limit" TEXT,
  ADD COLUMN IF NOT EXISTS "meta_connected_at" TIMESTAMP(3);
CREATE UNIQUE INDEX IF NOT EXISTS "businesses_meta_phone_number_id_key" ON "businesses"("meta_phone_number_id");

CREATE TABLE IF NOT EXISTS "whatsapp_templates" (
  "id" TEXT NOT NULL,
  "business_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "language" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "reason" TEXT,
  "meta_id" TEXT,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "whatsapp_templates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_templates_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_templates_business_id_name_language_key" ON "whatsapp_templates"("business_id", "name", "language");
