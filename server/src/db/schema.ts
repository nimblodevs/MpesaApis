import {
    boolean,
    check,
    index,
    integer,
    jsonb,
    numeric,
    pgTable,
    text,
    timestamp,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { B2cBatchResult } from "../mpesa/types.js";

export const mpesaStkRequests = pgTable(
    "mpesa_stk_requests",
    {
        id: text("id").primaryKey(),
        checkoutRequestId: text("checkout_request_id").notNull().unique(),
        merchantRequestId: text("merchant_request_id").notNull(),
        phone: text("phone").notNull(),
        amount: numeric("amount", { precision: 12, scale: 2, mode: "number" }).notNull(),
        accountReference: text("account_reference").notNull().default(""),
        transactionDesc: text("transaction_desc").notNull(),
        status: text("status", { enum: ["pending", "success", "failed"] })
            .notNull()
            .default("pending"),
        resultCode: integer("result_code"),
        resultDesc: text("result_desc"),
        receiptNumber: text("receipt_number"),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
        updatedAt: timestamp("updated_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
    },
    (table) => [
        index("idx_stk_requests_status").on(table.status),
        index("idx_stk_requests_created_at").on(table.createdAt.desc()),
        check(
            "mpesa_stk_requests_status_check",
            sql`${table.status} in ('pending', 'success', 'failed')`
        ),
    ]
);

export const mpesaTransactions = pgTable(
    "mpesa_transactions",
    {
        id: text("id").primaryKey(),
        checkoutRequestId: text("checkout_request_id").notNull(),
        merchantRequestId: text("merchant_request_id").notNull(),
        receiptNumber: text("receipt_number").notNull().unique(),
        phone: text("phone").notNull(),
        amount: numeric("amount", { precision: 12, scale: 2, mode: "number" }).notNull(),
        accountReference: text("account_reference").notNull().default(""),
        transactionDate: text("transaction_date").notNull(),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
    },
    (table) => [
        index("idx_transactions_created_at").on(table.createdAt.desc()),
        index("idx_transactions_checkout_id").on(table.checkoutRequestId),
    ]
);

export const mpesaApiOperations = pgTable(
    "mpesa_api_operations",
    {
        id: text("id").primaryKey(),
        operation: text("operation").notNull(),
        requestPayload: jsonb("request_payload"),
        responsePayload: jsonb("response_payload"),
        success: boolean("success").notNull(),
        errorCode: text("error_code"),
        errorMessage: text("error_message"),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
    },
    (table) => [
        index("idx_api_operations_operation_created_at").on(
            table.operation,
            table.createdAt.desc()
        ),
        index("idx_api_operations_created_at").on(table.createdAt.desc()),
    ]
);

export const mpesaB2cBatches = pgTable(
    "mpesa_b2c_batches",
    {
        batchId: text("batch_id").primaryKey(),
        requestHash: text("request_hash").notNull(),
        requestPayload: jsonb("request_payload").notNull(),
        status: text("status", {
            enum: ["queued", "processing", "completed", "interrupted"],
        })
            .notNull()
            .default("queued"),
        total: integer("total").notNull(),
        processed: integer("processed").notNull().default(0),
        results: jsonb("results").$type<B2cBatchResult[]>().notNull().default([]),
        createdAt: timestamp("created_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
        updatedAt: timestamp("updated_at", { withTimezone: true })
            .notNull()
            .defaultNow(),
    },
    (table) => [
        index("idx_b2c_batches_status_created_at").on(
            table.status,
            table.createdAt.desc()
        ),
        check(
            "mpesa_b2c_batches_status_check",
            sql`${table.status} in ('queued', 'processing', 'completed', 'interrupted')`
        ),
        check(
            "mpesa_b2c_batches_progress_check",
            sql`${table.processed} >= 0 and ${table.processed} <= ${table.total}`
        ),
    ]
);
