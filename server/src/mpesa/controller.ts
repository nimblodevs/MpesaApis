import { createHash, randomUUID } from "crypto";
import { Request, Response } from "express";
import { z } from "zod";
import { MpesaService } from "./service.js";
import { IMpesaRepository } from "./repository.interface.js";
import { ValidationError, MpesaError, ConfigError } from "../common/errors.js";
import { logger } from "../common/logger.js";
import type { MerchantIdentifierType } from "./types.js";
import {
    stkPushSchema,
    stkQuerySchema,
    c2bRegisterSchema,
    c2bSimulateSchema,
    b2cSchema,
    b2cBatchSchema,
    b2cBatchIdSchema,
    b2bSchema,
    reversalSchema,
    dynamicQrSchema,
    ratibaCreateSchema,
    pullTransactionsRegisterSchema,
    pullTransactionsQuerySchema,
    billManagerOptInSchema,
    billManagerInvoiceSchema,
    billManagerBulkInvoiceSchema,
    billManagerCancelSchema,
    billManagerBulkCancelSchema,
    billManagerReconciliationSchema,
    callbackSchema,
    createAccountBalanceSchema,
    createTransactionStatusSchema,
} from "./schema.js";
import { log } from "console";

/**
 * HTTP boundary — parses/validates requests, invokes the service,
 * maps errors to HTTP responses. No Daraja logic here.
 */
export class MpesaController {
    constructor(
        private readonly service: MpesaService,
        private readonly repository: IMpesaRepository,
        private readonly publicApiBaseUrl?: string,
        private readonly identifierType: MerchantIdentifierType = "4"
    ) { }

    /** Runs a Zod schema; throws ValidationError on failure. */
    private readonly parseOrThrow = <Schema extends z.ZodTypeAny>(
        schema: Schema,
        body: unknown
    ): z.infer<Schema> => {
        const parsed = schema.safeParse(body);
        if (!parsed.success) {
            throw new ValidationError(parsed.error.flatten().fieldErrors);
        }
        return parsed.data;
    };

    private readonly persistCallback = async (
        operation: string,
        payload: unknown,
        success = true,
        errorCode?: string
    ): Promise<void> => {
        try {
            await this.repository.recordApiOperation({
                id: randomUUID(),
                operation,
                requestPayload: payload,
                responsePayload: { acknowledged: true },
                success,
                errorCode,
            });
        } catch (error) {
            logger.error(
                { event: "callback_persistence_failed", operation, err: error },
                "Failed to persist callback"
            );
        }
    };

    /**
     * Maps any thrown error to an HTTP response.
     * MpesaError subclasses carry their own statusCode + errorCode.
     */
    private readonly handleError = (res: Response, error: unknown): void => {
        console.log("[MpesaController] request failed", {
            errorCode: error instanceof MpesaError ? error.errorCode : "UNKNOWN",
            message: error instanceof Error ? error.message : String(error),
        });
        if (error instanceof MpesaError) {
            const payload: Record<string, unknown> = {
                success: false,
                error: error.errorCode,
                message: error.message,
            };
            // Never leak raw internal/DB error metadata on 5xx responses.
            if (error.statusCode < 500 && error.details !== undefined) {
                payload.details = error.details;
            }
            res.status(error.statusCode).json(payload);
            return;
        }
        logger.error({ err: error }, "Unhandled controller error");
        res.status(500).json({
            success: false,
            error: "INTERNAL_ERROR",
            message: "Internal server error",
        });
    };

    private readonly b2cBatchResponse = (batch: {
        batchId: string;
        status: string;
        total: number;
        processed: number;
        results: unknown[];
        createdAt: string;
        updatedAt: string;
    }) => ({
        batchId: batch.batchId,
        status: batch.status,
        total: batch.total,
        processed: batch.processed,
        results: batch.results,
        createdAt: batch.createdAt,
        updatedAt: batch.updatedAt,
    });

    private readonly scheduleB2cBatch = (
        batchId: string,
        payments: Parameters<MpesaService["processB2cBatch"]>[1]
    ): void => {
        setImmediate(() => {
            void this.service.processB2cBatch(batchId, payments).catch((error) => {
                logger.error({ batchId, err: error }, "Failed to start B2C batch");
            });
        });
    };

    // ---------- STK Push ----------
    /** POST /api/m-payments/stkpush */
    readonly stkPush = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] stkPush request", req.body);
        try {
            const input = this.parseOrThrow(stkPushSchema, req.body);
            const result = await this.service.stkPush(input);
            res.json({
                success: true,
                message: "STK Push initiated. Customer will receive prompt.",
                data: {
                    checkoutRequestId: result.CheckoutRequestID,
                    merchantRequestId: result.MerchantRequestID,
                    responseCode: result.ResponseCode,
                    customerMessage: result.CustomerMessage,
                },
            });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/stkquery */
    readonly stkQuery = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] stkQuery request", req.body);
        try {
            const input = this.parseOrThrow(stkQuerySchema, req.body);
            const result = await this.service.stkQuery(input.checkoutRequestId);
            res.json({
                success: true,
                data: {
                    resultCode: result.ResultCode,
                    resultDesc: result.ResultDesc,
                    checkoutRequestId: result.CheckoutRequestID,
                },
            });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    // ---------- C2B ----------
    /** POST /api/m-payments/c2b/register */
    readonly c2bRegister = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] c2bRegister request", req.body);
        try {
            const input = this.parseOrThrow(c2bRegisterSchema, req.body);
            const result = await this.service.c2bRegister(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/c2b/simulate */
    readonly c2bSimulate = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] c2bSimulate request", req.body);
        try {
            const input = this.parseOrThrow(c2bSimulateSchema, req.body);
            const result = await this.service.c2bSimulate(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/c2b/confirmation */
    readonly c2bConfirmationCallback = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] C2B Callback Payload", req.body);
        await this.persistCallback("c2bConfirmationCallback", req.body);
        res.sendStatus(200);
    };

    /** POST /api/m-payments/c2b/validation */
    readonly c2bValidationCallback = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] C2B Validation Payload", req.body);
        await this.persistCallback("c2bValidationCallback", req.body);
        res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    };

    // ---------- B2C ----------
    /** POST /api/m-payments/b2c/payment */
    readonly b2cPayment = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] b2cPayment request", req.body);
        try {
            const input = this.parseOrThrow(b2cSchema, req.body);
            if (!this.publicApiBaseUrl) {
                throw new ConfigError(
                    "APP_BASE_URL is required for B2C callback URLs"
                );
            }
            const result = await this.service.b2cPayment({
                ...input,
                resultUrl: `${this.publicApiBaseUrl}/b2c/result`,
                timeoutUrl: `${this.publicApiBaseUrl}/b2c/timeout`,
            });
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/b2c/batch */
    readonly b2cBatchPayment = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        const batchId =
            req.body !== null &&
            typeof req.body === "object" &&
            !Array.isArray(req.body) &&
            typeof req.body.batchId === "string"
                ? req.body.batchId
                : undefined;
        console.log("[MpesaController] b2cBatchPayment request", {
            batchId,
            paymentCount: Array.isArray(req.body?.payments)
                ? req.body.payments.length
                : undefined,
        });
        try {
            const input = this.parseOrThrow(b2cBatchSchema, req.body);
            const requestHash = createHash("sha256")
                .update(JSON.stringify(input.payments))
                .digest("hex");
            const { batch, created } = await this.repository.createB2cBatch({
                batchId: input.batchId,
                requestHash,
                requestPayload: { payments: input.payments },
                total: input.payments.length,
            });

            if (batch.requestHash !== requestHash) {
                throw new MpesaError(
                    "batchId has already been used with a different payments payload",
                    409,
                    "BATCH_ID_CONFLICT"
                );
            }

            if (batch.status === "queued" && (created || batch.processed === 0)) {
                this.scheduleB2cBatch(batch.batchId, input.payments);
            }

            const responseStatus =
                batch.status === "queued" || batch.status === "processing"
                    ? 202
                    : 200;
            res.status(responseStatus).json({
                success: true,
                data: this.b2cBatchResponse(batch),
            });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** GET /api/m-payments/b2c/batch/:batchId */
    readonly b2cBatchStatus = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        try {
            const batchId = this.parseOrThrow(b2cBatchIdSchema, req.params.batchId);
            const batch = await this.repository.findB2cBatch(batchId);
            if (!batch) {
                throw new MpesaError("B2C batch was not found", 404, "BATCH_NOT_FOUND");
            }
            res.json({
                success: true,
                data: this.b2cBatchResponse(batch),
            });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/b2c/result */
    readonly b2cResultCallback = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] B2C result callback", req.body);
        res.sendStatus(200);
    };

    /** POST /api/m-payments/b2c/timeout */
    readonly b2cTimeoutCallback = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] B2C timeout callback", req.body);
        res.sendStatus(200);
    };

    // ---------- B2B ----------
    /** POST /api/m-payments/b2b/payment */
    readonly b2bPayment = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] b2bPayment request", req.body);
        try {
            const input = this.parseOrThrow(b2bSchema, req.body);
            const result = await this.service.b2bPayment(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    // ---------- Transaction Status ----------
    /** POST /api/m-payments/transactionstatus */
    readonly transactionStatus = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] transactionStatus request", req.body);
        try {
            const body: Record<string, unknown> =
                req.body !== null &&
                    typeof req.body === "object" &&
                    !Array.isArray(req.body)
                    ? req.body
                    : {};

            if (
                (!("resultUrl" in body) || body.resultUrl == null ||
                    !("timeoutUrl" in body) || body.timeoutUrl == null) &&
                !this.publicApiBaseUrl
            ) {
                throw new ConfigError(
                    "APP_BASE_URL is required when Transaction Status callback URLs are omitted"
                );
            }

            const input = this.parseOrThrow(
                createTransactionStatusSchema(this.identifierType),
                body
            );
            const result = await this.service.transactionStatus({
                ...input,
                resultUrl:
                    input.resultUrl ??
                    `${this.publicApiBaseUrl}/transactionstatus/result`,
                timeoutUrl:
                    input.timeoutUrl ??
                    `${this.publicApiBaseUrl}/transactionstatus/timeout`,
            });
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/transactionstatus/result */
    readonly transactionStatusResultCallback = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] transactionStatus result callback", req.body);
        const { ResultParameters, ReferenceData } = req.body?.Result ?? {};
        console.log(
            "[MpesaController] transactionStatus ResultParameters",
            JSON.stringify(ResultParameters ?? null, null, 2)
        );
        console.log(
            "[MpesaController] transactionStatus ReferenceData",
            JSON.stringify(ReferenceData ?? null, null, 2)
        );
        await this.persistCallback("transactionStatusResultCallback", req.body);
        res.sendStatus(200);
    };

    /** POST /api/m-payments/transactionstatus/timeout */
    readonly transactionStatusTimeoutCallback = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] transactionStatus timeout callback", req.body);
        await this.persistCallback("transactionStatusTimeoutCallback", req.body);
        res.sendStatus(200);
    };

    // ---------- Account Balance ----------
    /** POST /api/m-payments/accountbalance */
    readonly accountBalance = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] accountBalance request body", req.body);
        try {
            const body: Record<string, unknown> =
                req.body !== null &&
                    typeof req.body === "object" &&
                    !Array.isArray(req.body)
                    ? req.body
                    : {};

            if (
                (!("resultUrl" in body) || body.resultUrl == null ||
                    !("timeoutUrl" in body) || body.timeoutUrl == null) &&
                !this.publicApiBaseUrl
            ) {
                throw new ConfigError(
                    "APP_BASE_URL is required when Account Balance callback URLs are omitted"
                );
            }

            const input = this.parseOrThrow(
                createAccountBalanceSchema(this.identifierType),
                {
                    ...body,
                    resultUrl:
                        body.resultUrl ??
                        `${this.publicApiBaseUrl}/accountbalance/result`,
                    timeoutUrl:
                        body.timeoutUrl ??
                        `${this.publicApiBaseUrl}/accountbalance/timeout`,
                }
            );
            const result = await this.service.accountBalance(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/accountbalance/result */
    readonly accountBalanceResultCallback = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] accountBalance result callback", req.body);
        const { ResultParameters, ReferenceData } = req.body?.Result ?? {};
        console.log(
            "[MpesaController] accountBalance ResultParameters",
            JSON.stringify(ResultParameters ?? null, null, 2)
        );
        console.log(
            "[MpesaController] accountBalance ReferenceData",
            JSON.stringify(ReferenceData ?? null, null, 2)
        );

        await this.persistCallback("accountBalanceResultCallback", req.body);
        res.sendStatus(200);
    };

    /** POST /api/m-payments/accountbalance/timeout */
    readonly accountBalanceTimeoutCallback = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] accountBalance timeout callback", req.body);
        await this.persistCallback("accountBalanceTimeoutCallback", req.body);
        res.sendStatus(200);
    };

    // ---------- Reversal ----------
    /** POST /api/m-payments/reversal */
    readonly reversal = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] reversal request", req.body);
        try {
            const input = this.parseOrThrow(reversalSchema, req.body);
            const result = await this.service.reversal(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/reversal/result */
    readonly reversalResultCallback = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] reversal result callback", req.body);
        const { ResultParameters, ReferenceData } = req.body?.Result ?? {};
        console.log(
            "[MpesaController] reversal ResultParameters",
            JSON.stringify(ResultParameters ?? null, null, 2)
        );
        console.log(
            "[MpesaController] reversal ReferenceData",
            JSON.stringify(ReferenceData ?? null, null, 2)
        );
        await this.persistCallback("reversalResultCallback", req.body);
        res.sendStatus(200);
    };

    /** POST /api/m-payments/reversal/timeout */
    readonly reversalTimeoutCallback = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] reversal timeout callback", req.body);
        await this.persistCallback("reversalTimeoutCallback", req.body);
        res.sendStatus(200);
    };

    // ---------- Dynamic QR ----------
    /** POST /api/m-payments/qrcode/generate */
    readonly dynamicQr = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] dynamicQr request", req.body);
        try {
            const input = this.parseOrThrow(dynamicQrSchema, req.body);
            const result = await this.service.dynamicQr(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    // ---------- M-Pesa Ratiba ----------
    /** POST /api/m-payments/ratiba/standing-orders */
    readonly ratibaCreate = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] ratibaCreate request", req.body);
        try {
            const input = this.parseOrThrow(ratibaCreateSchema, req.body);
            const result = await this.service.ratibaCreate(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/ratiba/callback */
    readonly ratibaCallback = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] Ratiba callback", req.body);
        await this.persistCallback("ratibaCallback", req.body);
        res.sendStatus(200);
    };

    // ---------- Pull Transactions ----------
    /** POST /api/m-payments/pulltransactions/register */
    readonly pullTransactionsRegister = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] pullTransactionsRegister request", req.body);
        try {
            this.parseOrThrow(pullTransactionsRegisterSchema, req.body);
            const result = await this.service.pullTransactionsRegister();
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/pulltransactions/query */
    readonly pullTransactionsQuery = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] pullTransactionsQuery request", req.body);
        try {
            const input = this.parseOrThrow(pullTransactionsQuerySchema, req.body);
            const result = await this.service.pullTransactionsQuery(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/pulltransactions/callback */
    readonly pullTransactionsCallback = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] Pull Transactions callback", req.body);
        await this.persistCallback("pullTransactionsCallback", req.body);
        res.sendStatus(200);
    };

    // ---------- Bill Manager ----------
    /** POST /api/m-payments/billmanager/optin */
    readonly billManagerOptIn = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] billManagerOptIn request", req.body);
        try {
            const input = this.parseOrThrow(billManagerOptInSchema, req.body);
            const result = await this.service.billManagerOptIn(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/billmanager/invoices */
    readonly billManagerCreateInvoice = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] billManagerCreateInvoice request", req.body);
        try {
            const input = this.parseOrThrow(billManagerInvoiceSchema, req.body);
            const result = await this.service.billManagerCreateInvoice(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/billmanager/invoices/bulk */
    readonly billManagerCreateBulkInvoices = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] billManagerCreateBulkInvoices request");
        try {
            const input = this.parseOrThrow(billManagerBulkInvoiceSchema, req.body);
            const result = await this.service.billManagerCreateBulkInvoices(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/billmanager/invoices/cancel */
    readonly billManagerCancelInvoice = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] billManagerCancelInvoice request", req.body);
        try {
            const input = this.parseOrThrow(billManagerCancelSchema, req.body);
            const result = await this.service.billManagerCancelInvoice(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/billmanager/invoices/cancel-bulk */
    readonly billManagerCancelBulkInvoices = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] billManagerCancelBulkInvoices request");
        try {
            const input = this.parseOrThrow(billManagerBulkCancelSchema, req.body);
            const result = await this.service.billManagerCancelBulkInvoices(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/billmanager/reconciliation */
    readonly billManagerReconcile = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] billManagerReconcile request", req.body);
        try {
            const input = this.parseOrThrow(billManagerReconciliationSchema, req.body);
            const result = await this.service.billManagerReconcile(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/billmanager/optin/update */
    readonly billManagerUpdateOptIn = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] billManagerUpdateOptIn request", req.body);
        try {
            const input = this.parseOrThrow(billManagerOptInSchema, req.body);
            const result = await this.service.billManagerUpdateOptIn(input);
            res.json({ success: true, data: result });
        } catch (error) {
            this.handleError(res, error);
        }
    };

    /** POST /api/m-payments/billmanager/callback */
    readonly billManagerCallback = async (
        req: Request,
        res: Response
    ): Promise<void> => {
        console.log("[MpesaController] billManager callback", req.body);
        await this.persistCallback("billManagerCallback", req.body);
        res.json({ resmsg: "Success", rescode: "200" });
    };

    // ---------- Callback ----------
    /**
     * POST /api/m-payments/callback — Safaricom's STK Push callback target.
     *
     * ALWAYS returns HTTP 200, even on validation errors or persistence
     * failures — non-200 triggers Safaricom retries and can flood the endpoint.
     *
     * Security: callbacks are unsigned, so we verify the amount from the
     * callback against the persisted stk_request.amount before recording.
     */
    readonly callback = async (req: Request, res: Response): Promise<void> => {
        console.log("[MpesaController] callback request", req.body);
        logger.info(
            {
                callbackMetadata:
                    req.body?.Body?.stkCallback?.CallbackMetadata ?? null,
            },
            "STK callback metadata"
        );

        const parsed = callbackSchema.safeParse(req.body);
        if (!parsed.success) {
            await this.persistCallback(
                "stkCallback",
                req.body,
                false,
                "INVALID_CALLBACK"
            );
            logger.warn(
                { errors: parsed.error.flatten(), body: req.body },
                "Invalid callback payload"
            );
            await this.persistCallback(
                "stkCallback",
                req.body,
                false,
                "CALLBACK_AMOUNT_MISMATCH"
            );
            res.json({ ResultCode: 0, ResultDesc: "Success" });
            return;
        }

        const {
            ResultCode,
            ResultDesc,
            CheckoutRequestID,
            MerchantRequestID,
            CallbackMetadata,
        } = parsed.data.Body.stkCallback;

        // Flatten the CallbackMetadata.Item[] into a plain object
        const meta: Record<string, string | number> = {};
        for (const item of CallbackMetadata?.Item ?? []) {
            if (item.Value !== undefined) meta[item.Name] = item.Value;
        }

        try {
            const existing = await this.repository.findStkRequestByCheckoutId(
                CheckoutRequestID
            );

            if (!existing) {
                logger.warn(
                    { checkoutRequestId: CheckoutRequestID },
                    "Callback for unknown checkoutRequestId"
                );
            } else if (
                ResultCode === 0 &&
                typeof meta.Amount === "number" &&
                meta.Amount !== existing.amount
            ) {
                // Defense against spoofed callbacks — refuse to record a mismatched amount
                logger.error(
                    {
                        checkoutRequestId: CheckoutRequestID,
                        expectedAmount: existing.amount,
                        receivedAmount: meta.Amount,
                    },
                    "Callback amount mismatch — refusing to record"
                );
                res.json({ ResultCode: 0, ResultDesc: "Success" });
                return;
            }

            await this.repository.recordStkCallback({
                checkoutRequestId: CheckoutRequestID,
                merchantRequestId: MerchantRequestID,
                resultCode: ResultCode,
                resultDesc: ResultDesc,
                amount: typeof meta.Amount === "number" ? meta.Amount : undefined,
                receiptNumber: meta.MpesaReceiptNumber as string | undefined,
                phoneNumber: meta.PhoneNumber as string | undefined,
                transactionDate: meta.TransactionDate as string | undefined,
            });
            await this.persistCallback("stkCallback", req.body);
        } catch (error) {
            // Persistence failures must not cause non-200 (Safaricom retries).
            // Emit a structured reconciliation record so missed callbacks can be replayed.
            logger.error(
                {
                    event: "callback_persistence_failed",
                    err: error,
                    retryable: error instanceof MpesaError ? error.retryable : false,
                    checkoutRequestId: CheckoutRequestID,
                    merchantRequestId: MerchantRequestID,
                    resultCode: ResultCode,
                    amount: typeof meta.Amount === "number" ? meta.Amount : undefined,
                    receiptNumber: meta.MpesaReceiptNumber as string | undefined,
                },
                "Failed to persist callback — manual reconciliation required"
            );
            await this.persistCallback(
                "stkCallback",
                req.body,
                false,
                "CALLBACK_PERSISTENCE_FAILED"
            );
        }

        // Acknowledge receipt — anything else triggers retries
        res.json({ ResultCode: 0, ResultDesc: "Success" });
    };
}