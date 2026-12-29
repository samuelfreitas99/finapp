ALTER TABLE "accounts" ADD COLUMN "parent_account_id" uuid;--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "track_account_balance" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_account_id_accounts_id_fk" FOREIGN KEY ("parent_account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_parent_idx" ON "accounts" USING btree ("parent_account_id");--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_not_self_check" CHECK ("accounts"."parent_account_id" is null or "accounts"."parent_account_id" <> "accounts"."id");--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_track_balance_account_check" CHECK (not "goals"."track_account_balance" or "goals"."account_id" is not null);