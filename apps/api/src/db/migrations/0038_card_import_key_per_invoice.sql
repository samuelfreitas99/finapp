DROP INDEX "transactions_card_import_key_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "transactions_card_import_key_uq" ON "transactions" USING btree ("invoice_id","import_key");