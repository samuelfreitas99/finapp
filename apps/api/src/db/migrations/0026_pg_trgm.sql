CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "transactions_description_trgm_idx" ON "transactions" USING gin (lower("description") gin_trgm_ops) WHERE ("deleted_at" is null and "category_id" is not null);
