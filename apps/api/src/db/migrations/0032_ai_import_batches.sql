CREATE TABLE "ai_import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"status" text NOT NULL,
	"result_json" jsonb,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "ai_import_batches_status_check" CHECK ("ai_import_batches"."status" in ('pending', 'done', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "ai_import_batches" ADD CONSTRAINT "ai_import_batches_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_import_batches_space_created_idx" ON "ai_import_batches" USING btree ("space_id","created_at");
