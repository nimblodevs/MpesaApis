import {
    StkRequestRecord,
    StkRequestStatus,
    TransactionRecord,
    StkCallbackPayload,
    B2cBatchRecord,
    B2cBatchResult,
    B2cBatchStatus,
} from "./types.js";

/**
 * Repository contract — implemented by MpesaRepository (Postgres).
 * Swap in any storage backend by providing another class that satisfies
 * this interface; the service and controller depend only on the interface.
 */
export interface IMpesaRepository {
    /** Persists the request and outcome for any M-Pesa API operation. */
    recordApiOperation(input: {
        id: string;
        operation: string;
        requestPayload: unknown;
        responsePayload?: unknown;
        success: boolean;
        errorCode?: string;
        errorMessage?: string;
    }): Promise<void>;

    /** Persists a new STK request in pending state. Upserts on checkout_request_id. */
    createStkRequest(
        input: Omit<StkRequestRecord, "id" | "status" | "createdAt" | "updatedAt">
    ): Promise<StkRequestRecord>;

    /** Looks up an STK request by Daraja's CheckoutRequestID. */
    findStkRequestByCheckoutId(
        checkoutRequestId: string
    ): Promise<StkRequestRecord | null>;

    /** Updates status/result/receipt fields for an STK request. */
    updateStkRequestStatus(
        checkoutRequestId: string,
        status: StkRequestStatus,
        details?: { resultCode?: number; resultDesc?: string; receiptNumber?: string }
    ): Promise<StkRequestRecord | null>;

    /** Inserts a successful transaction. Idempotent on receipt_number. */
    createTransaction(
        input: Omit<TransactionRecord, "id" | "createdAt">
    ): Promise<TransactionRecord>;

    /** Looks up a transaction by M-Pesa receipt number. */
    findTransactionByReceipt(receiptNumber: string): Promise<TransactionRecord | null>;

    /** Returns all transactions ordered by most recent first. */
    listTransactions(): Promise<TransactionRecord[]>;

    /** Creates a batch idempotently; returns the existing record on conflict. */
    createB2cBatch(input: {
        batchId: string;
        requestHash: string;
        requestPayload: unknown;
        total: number;
    }): Promise<{ batch: B2cBatchRecord; created: boolean }>;

    /** Looks up a persisted B2C batch by its caller-provided UUID. */
    findB2cBatch(batchId: string): Promise<B2cBatchRecord | null>;

    /** Lists queued batches that can be safely resumed after a server restart. */
    listQueuedB2cBatches(): Promise<B2cBatchRecord[]>;

    /** Atomically claims a queued batch so duplicate requests cannot run it twice. */
    claimB2cBatch(batchId: string): Promise<boolean>;

    /** Persists progress after each recipient submission. */
    updateB2cBatchProgress(
        batchId: string,
        processed: number,
        results: B2cBatchResult[]
    ): Promise<void>;

    /** Marks a batch terminal after all recipients have been attempted or on interruption. */
    finishB2cBatch(
        batchId: string,
        status: Extract<B2cBatchStatus, "completed" | "interrupted">,
        processed: number,
        results: B2cBatchResult[]
    ): Promise<void>;

    /**
     * Atomically applies a callback to persisted state:
     * - Locks the stk_request row (FOR UPDATE)
     * - Updates status + result fields
     * - On success, inserts a transaction (idempotent via receipt unique)
     */
    recordStkCallback(payload: StkCallbackPayload): Promise<StkRequestRecord | null>;

    /** Returns true if the DB is reachable. Used by /ready endpoint. */
    healthCheck(): Promise<boolean>;

    /** Drains the pool — called during graceful shutdown. */
    close(): Promise<void>;
}