CREATE TABLE "mpesa_api_operations" (
	"id" text PRIMARY KEY NOT NULL,
	"operation" text NOT NULL,
	"request_payload" jsonb,
	"response_payload" jsonb,
	"success" boolean NOT NULL,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_api_operations_operation_created_at" ON "mpesa_api_operations" USING btree ("operation","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_api_operations_created_at" ON "mpesa_api_operations" USING btree ("created_at" DESC NULLS LAST);