CREATE TABLE "mpesa_b2c_batches" (
	"batch_id" text PRIMARY KEY NOT NULL,
	"request_hash" text NOT NULL,
	"request_payload" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"total" integer NOT NULL,
	"processed" integer DEFAULT 0 NOT NULL,
	"results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mpesa_b2c_batches_status_check" CHECK ("mpesa_b2c_batches"."status" in ('queued', 'processing', 'completed', 'interrupted')),
	CONSTRAINT "mpesa_b2c_batches_progress_check" CHECK ("mpesa_b2c_batches"."processed" >= 0 and "mpesa_b2c_batches"."processed" <= "mpesa_b2c_batches"."total")
);
--> statement-breakpoint
CREATE INDEX "idx_b2c_batches_status_created_at" ON "mpesa_b2c_batches" USING btree ("status","created_at" DESC NULLS LAST);