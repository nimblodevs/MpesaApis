CREATE TABLE "mpesa_stk_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"checkout_request_id" text NOT NULL,
	"merchant_request_id" text NOT NULL,
	"phone" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"account_reference" text DEFAULT '' NOT NULL,
	"transaction_desc" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"result_code" integer,
	"result_desc" text,
	"receipt_number" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mpesa_stk_requests_checkout_request_id_unique" UNIQUE("checkout_request_id")
);
--> statement-breakpoint
CREATE TABLE "mpesa_transactions" (
	"id" text PRIMARY KEY NOT NULL,
	"checkout_request_id" text NOT NULL,
	"merchant_request_id" text NOT NULL,
	"receipt_number" text NOT NULL,
	"phone" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"account_reference" text DEFAULT '' NOT NULL,
	"transaction_date" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mpesa_transactions_receipt_number_unique" UNIQUE("receipt_number")
);
--> statement-breakpoint
CREATE INDEX "idx_stk_requests_status" ON "mpesa_stk_requests" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_stk_requests_created_at" ON "mpesa_stk_requests" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_transactions_created_at" ON "mpesa_transactions" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_transactions_checkout_id" ON "mpesa_transactions" USING btree ("checkout_request_id");