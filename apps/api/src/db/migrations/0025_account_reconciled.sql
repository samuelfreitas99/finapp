ALTER TABLE "accounts" ADD COLUMN "last_reconciled_at" date;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "last_reconciled_balance" bigint;