ALTER TABLE "categories" DROP CONSTRAINT "categories_system_key_check";--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_system_key_check" CHECK ("categories"."system_key" is null or "categories"."system_key" in ('invoice_payment', 'adjustment', 'transfer', 'loan', 'reimbursement', 'third_party'));--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "reimburses_transaction_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "linked_transaction_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_reimburses_transaction_id_transactions_id_fk" FOREIGN KEY ("reimburses_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_linked_transaction_id_transactions_id_fk" FOREIGN KEY ("linked_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transactions_reimburses_idx" ON "transactions" USING btree ("reimburses_transaction_id");--> statement-breakpoint
CREATE INDEX "transactions_linked_idx" ON "transactions" USING btree ("linked_transaction_id");--> statement-breakpoint
INSERT INTO "categories" ("id", "space_id", "name", "kind", "icon", "color", "is_system", "system_key", "created_by")
SELECT gen_random_uuid(), s."id", 'Reembolso (abate despesa)', 'income', 'undo-2', '#475569', true, 'reimbursement', s."created_by"
FROM "spaces" s
WHERE s."deleted_at" IS NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "categories" ("id", "space_id", "name", "kind", "icon", "color", "is_system", "system_key", "created_by")
SELECT gen_random_uuid(), s."id", 'Terceiros (em trânsito)', 'expense', 'users', '#475569', true, 'third_party', s."created_by"
FROM "spaces" s
WHERE s."deleted_at" IS NULL
ON CONFLICT DO NOTHING;
