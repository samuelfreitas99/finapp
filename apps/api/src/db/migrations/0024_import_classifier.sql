ALTER TABLE "user_settings" ADD COLUMN "self_identifiers" jsonb DEFAULT '{"names":[],"cpfFragments":[]}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "bank_code" text;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "account_hint" text;