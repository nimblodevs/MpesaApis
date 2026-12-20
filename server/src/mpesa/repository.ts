import { Pool, QueryConfig } from "pg";
import { randomUUID } from "crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import {
    StkRequestRecord,
    StkRequestStatus,
    TransactionRecord,
    StkCallbackPayload,
    B2cBatchRecord,
    B2cBatchResult,
    B2cBatchStatus,
} from "./types.js";
import { IMpesaRepository } from "./repository.interface.js";
import { RepositoryError } from "../common/errors.js";
import { logger } from "../common/logger.js";
import {
    createDb,
    createPool,
    Database,
    getDbErrorCode,
    isTransientDbError,
    withDbRetry,
} from "../db/database.js";
import {
    mpesaApiOperations,
    mpesaB2cBatches,
    mpesaStkRequests,
    mpesaTransactions,
} from "../db/schema.js";

const HEALTH_CHECK_QUERY: QueryConfig & { query_timeout: number } = {
    text: "SELECT 1",
    query_timeout: 5_000,
};

export class MpesaRepository implements IMpesaRepository {
    private readonly pool: Pool;
    private readonly db: Database;

    constructor(connectionString: string = process.env.DATABASE_URL!) {
        if (!connectionString) {
            throw new RepositoryError("DATABASE_URL is required for MpesaRepository");
        }

        // createPool attaches the pool-level error handler for idle disconnects.
        this.pool = createPool(connectionString);
        this.db = createDb(this.pool);
    }

    /**
     * Converts any DB error into a sanitized RepositoryError while logging
     * the full diagnostic context server-side.
     */
    private readonly toRepositoryError = (
        operation: string,
        message: string,
        error: unknown
    ): RepositoryError => {
        console.log("[MpesaRepository] operation failed", {
            operation,
            message,
            error: error instanceof Error ? error.message : String(error),
        });
        if (error instanceof RepositoryError) return error;
        const retryable = isTransientDbError(error);
        logger.error(
            {
                operation,
                code: getDbErrorCode(error),
                retryable,
                err: error,
            },
            message
        );
        return new RepositoryError(message, undefined, retryable);
    };

    readonly healthCheck = async (): Promise<boolean> => {
        console.log("[MpesaRepository] healthCheck started");
        try {
            // Single-shot with a short timeout so /ready fails fast during outages.
            await this.pool.query(HEALTH_CHECK_QUERY);
            return true;
        } catch (error) {
            logger.error(
                {
                    code: getDbErrorCode(error),
                    err: error instanceof Error ? error.message : String(error),
                },
                "Postgres health check failed"
            );
            return false;
        }
    };

    readonly close = async (): Promise<void> => {
        console.log("[MpesaRepository] close started");
        await this.pool.end();
    };

    readonly recordApiOperation = async (input: {
        id: string;
        operation: string;
        requestPayload: unknown;
        responsePayload?: unknown;
        success: boolean;
        errorCode?: string;
        errorMessage?: string;
    }): Promise<void> => {
        try {
            await withDbRetry(async () => {
                await this.db.insert(mpesaApiOperations).values({
                    id: input.id,
                    operation: input.operation,
                    requestPayload: input.requestPayload,
                    responsePayload: input.responsePayload ?? null,
                    success: input.success,
                    errorCode: input.errorCode,
                    errorMessage: input.errorMessage,
                });
            }, "recordApiOperation");
        } catch (error) {
            throw this.toRepositoryError(
                "recordApiOperation",
                "Failed to record M-Pesa API operation",
                error
            );
        }
    };

    readonly createStkRequest = async (
        input: Omit<StkRequestRecord, "id" | "status" | "createdAt" | "updatedAt">
    ): Promise<StkRequestRecord> => {
        console.log("[MpesaRepository] createStkRequest started", {
            checkoutRequestId: input.checkoutRequestId,
        });
        try {
            return await withDbRetry(async () => {
                const now = new Date();
                const [row] = await this.db
                    .insert(mpesaStkRequests)
                    .values({
                        id: randomUUID(),
                        checkoutRequestId: input.checkoutRequestId,
                        merchantRequestId: input.merchantRequestId,
                        phone: input.phone,
                        amount: input.amount,
                        accountReference: input.accountReference,
                        transactionDesc: input.transactionDesc,
                        status: "pending",
                        createdAt: now,
                        updatedAt: now,
                    })
                    .onConflictDoUpdate({
                        target: mpesaStkRequests.checkoutRequestId,
                        set: {
                            merchantRequestId: input.merchantRequestId,
                            phone: input.phone,
                            amount: input.amount,
                            accountReference: input.accountReference,
                            transactionDesc: input.transactionDesc,
                            updatedAt: now,
                        },
                    })
                    .returning();

                return this.mapStkRequest(row);
            }, "createStkRequest");
        } catch (error) {
            throw this.toRepositoryError(
                "createStkRequest",
                "Failed to create STK request",
                error
            );
        }
    };

    readonly findStkRequestByCheckoutId = async (
        checkoutRequestId: string
    ): Promise<StkRequestRecord | null> => {
        console.log("[MpesaRepository] findStkRequestByCheckoutId started", {
            checkoutRequestId,
        });
        try {
            return await withDbRetry(async () => {
                const [row] = await this.db
                    .select()
                    .from(mpesaStkRequests)
                    .where(eq(mpesaStkRequests.checkoutRequestId, checkoutRequestId))
                    .limit(1);
                return row ? this.mapStkRequest(row) : null;
            }, "findStkRequestByCheckoutId");
        } catch (error) {
            throw this.toRepositoryError(
                "findStkRequestByCheckoutId",
                "Failed to find STK request",
                error
            );
        }
    };

    readonly updateStkRequestStatus = async (
        checkoutRequestId: string,
        status: StkRequestStatus,
        details: {
            resultCode?: number;
            resultDesc?: string;
            receiptNumber?: string;
        } = {}
    ): Promise<StkRequestRecord | null> => {
        console.log("[MpesaRepository] updateStkRequestStatus started", {
            checkoutRequestId,
            status,
        });
        try {
            return await withDbRetry(async () => {
                const [row] = await this.db
                    .update(mpesaStkRequests)
                    .set({
                        status,
                        resultCode: details.resultCode,
                        resultDesc: details.resultDesc,
                        receiptNumber: details.receiptNumber,
                        updatedAt: new Date(),
                    })
                    .where(eq(mpesaStkRequests.checkoutRequestId, checkoutRequestId))
                    .returning();
                return row ? this.mapStkRequest(row) : null;
            }, "updateStkRequestStatus");
        } catch (error) {
            throw this.toRepositoryError(
                "updateStkRequestStatus",
                "Failed to update STK request",
                error
            );
        }
    };

    readonly createTransaction = async (
        input: Omit<TransactionRecord, "id" | "createdAt">
    ): Promise<TransactionRecord> => {
        console.log("[MpesaRepository] createTransaction started", {
            receiptNumber: input.receiptNumber,
        });
        try {
            return await withDbRetry(async () => {
                const [row] = await this.db
                    .insert(mpesaTransactions)
                    .values({
                        id: randomUUID(),
                        checkoutRequestId: input.checkoutRequestId,
                        merchantRequestId: input.merchantRequestId,
                        receiptNumber: input.receiptNumber,
                        phone: input.phone,
                        amount: input.amount,
                        accountReference: input.accountReference,
                        transactionDate: input.transactionDate,
                        createdAt: new Date(),
                    })
                    .onConflictDoNothing({
                        target: mpesaTransactions.receiptNumber,
                    })
                    .returning();

                if (row) return this.mapTransaction(row);

                const [existing] = await this.db
                    .select()
                    .from(mpesaTransactions)
                    .where(eq(mpesaTransactions.receiptNumber, input.receiptNumber))
                    .limit(1);
                if (existing) return this.mapTransaction(existing);
                throw new RepositoryError(
                    `Failed to create transaction ${input.receiptNumber}`
                );
            }, "createTransaction");
        } catch (error) {
            throw this.toRepositoryError(
                "createTransaction",
                "Failed to create transaction",
                error
            );
        }
    };

    readonly findTransactionByReceipt = async (
        receiptNumber: string
    ): Promise<TransactionRecord | null> => {
        console.log("[MpesaRepository] findTransactionByReceipt started", {
            receiptNumber,
        });
        try {
            return await withDbRetry(async () => {
                const [row] = await this.db
                    .select()
                    .from(mpesaTransactions)
                    .where(eq(mpesaTransactions.receiptNumber, receiptNumber))
                    .limit(1);
                return row ? this.mapTransaction(row) : null;
            }, "findTransactionByReceipt");
        } catch (error) {
            throw this.toRepositoryError(
                "findTransactionByReceipt",
                "Failed to find transaction",
                error
            );
        }
    };

    readonly listTransactions = async (): Promise<TransactionRecord[]> => {
        console.log("[MpesaRepository] listTransactions started");
        try {
            return await withDbRetry(async () => {
                const rows = await this.db
                    .select()
                    .from(mpesaTransactions)
                    .orderBy(desc(mpesaTransactions.createdAt));
                return rows.map((row) => this.mapTransaction(row));
            }, "listTransactions");
        } catch (error) {
            throw this.toRepositoryError(
                "listTransactions",
                "Failed to list transactions",
                error
            );
        }
    };

    readonly createB2cBatch = async (input: {
        batchId: string;
        requestHash: string;
        requestPayload: unknown;
        total: number;
    }): Promise<{ batch: B2cBatchRecord; created: boolean }> => {
        try {
            return await withDbRetry(async () => {
                const now = new Date();
                const [inserted] = await this.db
                    .insert(mpesaB2cBatches)
                    .values({
                        batchId: input.batchId,
                        requestHash: input.requestHash,
                        requestPayload: input.requestPayload,
                        total: input.total,
                        status: "queued",
                        processed: 0,
                        results: [],
                        createdAt: now,
                        updatedAt: now,
                    })
                    .onConflictDoNothing({
                        target: mpesaB2cBatches.batchId,
                    })
                    .returning();

                if (inserted) {
                    return { batch: this.mapB2cBatch(inserted), created: true };
                }

                const [existing] = await this.db
                    .select()
                    .from(mpesaB2cBatches)
                    .where(eq(mpesaB2cBatches.batchId, input.batchId))
                    .limit(1);
                if (!existing) {
                    throw new RepositoryError(
                        `B2C batch ${input.batchId} was not found after insert conflict`
                    );
                }
                return { batch: this.mapB2cBatch(existing), created: false };
            }, "createB2cBatch");
        } catch (error) {
            throw this.toRepositoryError(
                "createB2cBatch",
                "Failed to create B2C batch",
                error
            );
        }
    };

    readonly findB2cBatch = async (
        batchId: string
    ): Promise<B2cBatchRecord | null> => {
        try {
            return await withDbRetry(async () => {
                const [row] = await this.db
                    .select()
                    .from(mpesaB2cBatches)
                    .where(eq(mpesaB2cBatches.batchId, batchId))
                    .limit(1);
                return row ? this.mapB2cBatch(row) : null;
            }, "findB2cBatch");
        } catch (error) {
            throw this.toRepositoryError(
                "findB2cBatch",
                "Failed to find B2C batch",
                error
            );
        }
    };

    readonly listQueuedB2cBatches = async (): Promise<B2cBatchRecord[]> => {
        try {
            return await withDbRetry(async () => {
                const rows = await this.db
                    .select()
                    .from(mpesaB2cBatches)
                    .where(eq(mpesaB2cBatches.status, "queued"))
                    .orderBy(asc(mpesaB2cBatches.createdAt));
                return rows.map((row) => this.mapB2cBatch(row));
            }, "listQueuedB2cBatches");
        } catch (error) {
            throw this.toRepositoryError(
                "listQueuedB2cBatches",
                "Failed to list queued B2C batches",
                error
            );
        }
    };

    readonly claimB2cBatch = async (batchId: string): Promise<boolean> => {
        try {
            return await withDbRetry(async () => {
                const [row] = await this.db
                    .update(mpesaB2cBatches)
                    .set({ status: "processing", updatedAt: new Date() })
                    .where(
                        and(
                            eq(mpesaB2cBatches.batchId, batchId),
                            eq(mpesaB2cBatches.status, "queued")
                        )
                    )
                    .returning({ batchId: mpesaB2cBatches.batchId });
                return Boolean(row);
            }, "claimB2cBatch");
        } catch (error) {
            throw this.toRepositoryError(
                "claimB2cBatch",
                "Failed to claim B2C batch",
                error
            );
        }
    };

    readonly updateB2cBatchProgress = async (
        batchId: string,
        processed: number,
        results: B2cBatchResult[]
    ): Promise<void> => {
        try {
            await withDbRetry(async () => {
                const [row] = await this.db
                    .update(mpesaB2cBatches)
                    .set({ processed, results, updatedAt: new Date() })
                    .where(
                        and(
                            eq(mpesaB2cBatches.batchId, batchId),
                            eq(mpesaB2cBatches.status, "processing")
                        )
                    )
                    .returning({ batchId: mpesaB2cBatches.batchId });
                if (!row) {
                    throw new RepositoryError(
                        `B2C batch ${batchId} is not processing`
                    );
                }
            }, "updateB2cBatchProgress");
        } catch (error) {
            throw this.toRepositoryError(
                "updateB2cBatchProgress",
                "Failed to update B2C batch progress",
                error
            );
        }
    };

    readonly finishB2cBatch = async (
        batchId: string,
        status: Extract<B2cBatchStatus, "completed" | "interrupted">,
        processed: number,
        results: B2cBatchResult[]
    ): Promise<void> => {
        try {
            await withDbRetry(async () => {
                const [row] = await this.db
                    .update(mpesaB2cBatches)
                    .set({ status, processed, results, updatedAt: new Date() })
                    .where(
                        and(
                            eq(mpesaB2cBatches.batchId, batchId),
                            eq(mpesaB2cBatches.status, "processing")
                        )
                    )
                    .returning({ batchId: mpesaB2cBatches.batchId });
                if (!row) {
                    throw new RepositoryError(
                        `B2C batch ${batchId} is not processing`
                    );
                }
            }, "finishB2cBatch");
        } catch (error) {
            throw this.toRepositoryError(
                "finishB2cBatch",
                "Failed to finish B2C batch",
                error
            );
        }
    };

    readonly recordStkCallback = async (
        payload: StkCallbackPayload
    ): Promise<StkRequestRecord | null> => {
        console.log("[MpesaRepository] recordStkCallback started", {
            checkoutRequestId: payload.checkoutRequestId,
            resultCode: payload.resultCode,
        });
        try {
            return await withDbRetry(async () => {
                return await this.db.transaction(async (tx) => {
                    const [existing] = await tx
                        .select()
                        .from(mpesaStkRequests)
                        .where(eq(mpesaStkRequests.checkoutRequestId, payload.checkoutRequestId))
                        .for("update")
                        .limit(1);

                    if (!existing) {
                        logger.warn(
                            { checkoutRequestId: payload.checkoutRequestId },
                            "Callback for unknown checkoutRequestId"
                        );
                        return null;
                    }

                    const isSuccess = payload.resultCode === 0;
                    const [updated] = await tx
                        .update(mpesaStkRequests)
                        .set({
                            status: isSuccess ? "success" : "failed",
                            resultCode: payload.resultCode,
                            resultDesc: payload.resultDesc,
                            receiptNumber: payload.receiptNumber,
                            updatedAt: new Date(),
                        })
                        .where(eq(mpesaStkRequests.checkoutRequestId, payload.checkoutRequestId))
                        .returning();

                    if (isSuccess && payload.receiptNumber) {
                        await tx
                            .insert(mpesaTransactions)
                            .values({
                                id: randomUUID(),
                                checkoutRequestId: payload.checkoutRequestId,
                                merchantRequestId: payload.merchantRequestId,
                                receiptNumber: payload.receiptNumber,
                                phone: payload.phoneNumber ?? existing.phone,
                                amount: payload.amount ?? existing.amount,
                                accountReference: existing.accountReference,
                                transactionDate:
                                    payload.transactionDate ?? new Date().toISOString(),
                            })
                            .onConflictDoNothing({
                                target: mpesaTransactions.receiptNumber,
                            });
                    }

                    return updated ? this.mapStkRequest(updated) : null;
                });
            }, "recordStkCallback");
        } catch (error) {
            throw this.toRepositoryError(
                "recordStkCallback",
                "Failed to record STK callback",
                error
            );
        }
    };

    private readonly mapStkRequest = (
        row: typeof mpesaStkRequests.$inferSelect
    ): StkRequestRecord => ({
        id: row.id,
        checkoutRequestId: row.checkoutRequestId,
        merchantRequestId: row.merchantRequestId,
        phone: row.phone,
        amount: row.amount,
        accountReference: row.accountReference,
        transactionDesc: row.transactionDesc,
        status: row.status as StkRequestStatus,
        resultCode: row.resultCode ?? undefined,
        resultDesc: row.resultDesc ?? undefined,
        receiptNumber: row.receiptNumber ?? undefined,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    });

    private readonly mapTransaction = (
        row: typeof mpesaTransactions.$inferSelect
    ): TransactionRecord => ({
        id: row.id,
        checkoutRequestId: row.checkoutRequestId,
        merchantRequestId: row.merchantRequestId,
        receiptNumber: row.receiptNumber,
        phone: row.phone,
        amount: row.amount,
        accountReference: row.accountReference,
        transactionDate: row.transactionDate,
        createdAt: row.createdAt.toISOString(),
    });

    private readonly mapB2cBatch = (
        row: typeof mpesaB2cBatches.$inferSelect
    ): B2cBatchRecord => ({
        batchId: row.batchId,
        requestHash: row.requestHash,
        requestPayload: row.requestPayload,
        status: row.status,
        total: row.total,
        processed: row.processed,
        results: row.results,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    });
}
