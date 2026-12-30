ALTER TABLE "index_values" ADD COLUMN "space_id" uuid REFERENCES "spaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "index_values" DROP CONSTRAINT IF EXISTS "index_values_index_month_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "index_values_global_uq" ON "index_values" ("index", "month") WHERE "space_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "index_values_space_uq" ON "index_values" ("space_id", "index", "month") WHERE "space_id" IS NOT NULL;
