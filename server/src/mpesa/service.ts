import { randomUUID } from "crypto";
import axios, { AxiosInstance } from "axios";
import {
    MpesaConfig,
    MerchantType,
    TokenCache,
    StkPushRequest,
    StkPushResponse,
    StkQueryResponse,
    C2bRegisterRequest,
    C2bSimulateRequest,
    B2cRequest,
    B2bRequest,
    TransactionStatusRequest,
    AccountBalanceRequest,
    ReversalRequest,
    DynamicQrRequest,
    RatibaCreateRequest,
    PullTransactionsQueryRequest,
    BillManagerOptInRequest,
    BillManagerInvoiceRequest,
    BillManagerBulkInvoiceRequest,
    BillManagerCancelRequest,
    BillManagerBulkCancelRequest,
    BillManagerReconciliationRequest,
    MpesaHooks,
    B2cBatchResult,
} from "./types.js";
import {
    AuthError,
    DarajaApiError,
    ConfigError,
    MpesaError,
} from "../common/errors.js";
import {
    getTimestamp,
    generatePassword,
    isValidKenyanPhone,
    normalizePhone,
    withRetry,
} from "./utils.js";
import { IMpesaRepository } from "./repository.interface.js";
import { logger } from "../common/logger.js";
import { b2cBatchPayloadSchema } from "./schema.js";

const SANDBOX_BASE = "https://sandbox.safaricom.co.ke";
const PRODUCTION_BASE = "https://api.safaricom.co.ke";

/**
 * Core service — owns all communication with Daraja.
 * No Express types here; can be unit-tested or reused in a CLI/worker.
 */
export class MpesaService {
    private readonly client: AxiosInstance;
    /** Cached OAuth token + expiry so we don't request a new token per call. */
    private readonly tokenCache: TokenCache = { token: null, expiry: 0 };
    /** Base URL — https://sandbox... or https://api... depending on environment. */
    private readonly baseUrl: string;

    constructor(
        private readonly config: MpesaConfig,
        private readonly repository: IMpesaRepository,
        private readonly hooks: MpesaHooks = {}
    ) {
        // Fail fast at boot — misconfiguration should never surface at first request.
        if (!config.consumerKey) throw new ConfigError("MPESA_CONSUMER_KEY is required");
        if (!config.consumerSecret) throw new ConfigError("MPESA_CONSUMER_SECRET is required");
        if (!config.shortCode) throw new ConfigError("MPESA_SHORTCODE is required");
        if (!config.merchantNumber) {
            throw new ConfigError("MPESA_TILL_NUMBER or MPESA_PAYBILL_NUMBER is required");
        }
        if (!config.passkey) throw new ConfigError("MPESA_PASSKEY is required");
        if (!config.publicApiBaseUrl) throw new ConfigError("APP_BASE_URL is required");
        if (!config.merchantType) {
            throw new ConfigError("MPESA_MERCHANT_TYPE is required (PAYBILL or TILL)");
        }

        this.baseUrl = config.environment === "sandbox" ? SANDBOX_BASE : PRODUCTION_BASE;
        this.client = axios.create({
            timeout: 30000,                         // 30s hard timeout per request
            validateStatus: (status) => status < 400,
        });
    }

    // ---------- Merchant-type helpers ----------

    /** True when configured as a Till (Buy Goods) merchant. */
    private readonly isTill = (): boolean => this.config.merchantType === "TILL";

    private readonly assertSecureCallbackUrl = (): void => {
        if (new URL(this.config.publicApiBaseUrl).protocol !== "https:") {
            throw new ConfigError(
                "APP_BASE_URL must use HTTPS for this API's callback URL"
            );
        }
    };

    /** STK Push TransactionType — Buy Goods for Till, Paybill for Paybill. */
    private readonly getStkTransactionType = (): string =>
        this.isTill() ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline";

    /** C2B CommandID — same distinction as STK Push. */
    private readonly getC2bCommandId = (): string =>
        this.isTill() ? "CustomerBuyGoodsOnline" : "CustomerPayBillOnline";

    // ---------- Initiator guard (B2C/B2B/Status/Balance/Reversal) ----------

    /**
     * These APIs require an InitiatorName + RSA-encrypted SecurityCredential
     * tied to a Bulk Disbursement account. A plain Paybill or Till cannot call them.
     */
    private readonly assertInitiatorConfigured = (): void => {
        if (!this.config.initiatorName || !this.config.securityCredential) {
            throw new ConfigError(
                "MPESA_INITIATOR_NAME and MPESA_SECURITY_CREDENTIAL are required for this API. " +
                "B2C, B2B, Transaction Status, Account Balance, and Reversal require a " +
                "Bulk Disbursement account — a standard Paybill or Till cannot call them."
            );
        }
    };

    // ---------- Auth ----------

    /**
     * Returns a valid OAuth token, requesting a new one if the cached token
     * is missing or within 5 minutes of expiry (token TTL is ~1 hour).
     */
    private readonly getAccessToken = async (): Promise<string> => {
        if (this.tokenCache.token && Date.now() < this.tokenCache.expiry) {
            return this.tokenCache.token;
        }

        const auth = Buffer.from(
            `${this.config.consumerKey}:${this.config.consumerSecret}`
        ).toString("base64");

        try {
            const { data, status } = await this.client.get(
                `${this.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
                { headers: { Authorization: `Basic ${auth}` } }
            );
            console.log("[MpesaService] getAccessToken response", { status, hasToken: Boolean(data?.access_token), expiresIn: data?.expires_in, errorCode: data?.errorCode, errorMessage: data?.errorMessage });
            this.tokenCache.token = data.access_token;
            // Refresh 5 min before actual expiry to avoid racing a 401
            this.tokenCache.expiry = Date.now() + (data.expires_in - 300) * 1000;
            console.log("[MpesaService] getAccessToken success", {
                expiry: this.tokenCache.expiry,
            });

            return data.access_token;


        } catch (error) {
            const axiosError = axios.isAxiosError(error) ? error : undefined;
            const responseMessage = axiosError?.response?.data?.errorMessage;
            const message =
                typeof responseMessage === "string" && responseMessage
                    ? responseMessage
                    : error instanceof Error
                        ? error.message
                        : "Token request failed";
            const retryable = axiosError
                ? !axiosError.response ||
                axiosError.response.status >= 500 ||
                axiosError.response.status === 429
                : false;

            logger.error(
                {
                    status: axiosError?.response?.status,
                    code: axiosError?.code,
                    message,
                },
                "Token request failed"
            );
            throw new AuthError(message, retryable);
        }
    };

    /** Convenience helper to build the Authorization header. */
    private readonly authHeaders = async (): Promise<Record<string, string>> => ({
        Authorization: `Bearer ${await this.getAccessToken()}`,
    });

    /**
     * Translates Axios / unknown errors into MpesaError subclasses so the
     * controller has one error shape to handle.
     */
    private readonly handleError = (error: unknown): never => {
        if (error instanceof MpesaError) {
            console.log("[MpesaService] MpesaError", {
                errorCode: error.errorCode,
                statusCode: error.statusCode,
                message: error.message,
            });
            throw error;
        }

        if (axios.isAxiosError(error)) {
            const status = error.response?.status ?? 500;
            const responseMessage = error.response?.data?.errorMessage;
            const message =
                typeof responseMessage === "string" && responseMessage
                    ? responseMessage
                    : error.message || "Daraja request failed";
            const code = error.response?.data?.errorCode;
            logger.error({ status, code, message }, "Daraja API request failed");
            throw new DarajaApiError(message, status, code, error.response?.data);
        }

        console.log(
            "[MpesaService] Unknown error",
            error instanceof Error ? error.message : "Unknown error"
        );
        throw new DarajaApiError(
            error instanceof Error ? error.message : "Unknown error",
            500
        );
    };

    /**
     * Wraps an operation with:
     * - retry (via withRetry) for transient failures
     * - timing + success/error metrics reported via hooks.onRequest
     */
    private readonly executeWithRetry = async <T>(
        operation: string,
        requestPayload: unknown,
        fn: () => Promise<T>,
        maxAttempts = 3
    ): Promise<T> => {
        const start = Date.now();
        const requestId = randomUUID();
        console.log(`[MpesaService] ${operation} started`, { requestId });
        try {
            const result = await withRetry(fn, {
                maxAttempts,
                baseDelayMs: 250,
                maxDelayMs: 2000,
                shouldRetry: (err) => err instanceof MpesaError && err.retryable,
            });
            const durationMs = Date.now() - start;
            await this.repository.recordApiOperation({
                id: requestId,
                operation,
                requestPayload,
                responsePayload: result,
                success: true,
            });
            console.log(`[MpesaService] ${operation} succeeded`, { requestId, durationMs });
            this.hooks.onRequest?.({
                operation,
                durationMs,
                success: true,
                requestId,
            });
            return result;
        } catch (error) {
            const durationMs = Date.now() - start;
            const errorCode = error instanceof MpesaError ? error.errorCode : "UNKNOWN";
            const errorMessage = error instanceof Error ? error.message : String(error);
            console.log(`[MpesaService] ${operation} failed`, {
                requestId,
                durationMs,
                errorCode,
                message: errorMessage,
            });
            await this.repository.recordApiOperation({
                id: requestId,
                operation,
                requestPayload,
                success: false,
                errorCode,
                errorMessage,
            });
            this.hooks.onRequest?.({
                operation,
                durationMs,
                success: false,
                errorCode,
                requestId,
            });
            throw error;
        }
    };

    // ---------- STK Push (Paybill + Till) ----------

    /**
     * Initiates an STK Push prompt on the customer's phone.
     * - TILL: sends TransactionType=CustomerBuyGoodsOnline and empty AccountReference
     * - PAYBILL: sends TransactionType=CustomerPayBillOnline and requires AccountReference
     * Persists the pending request so callback/stkQuery can correlate back to it.
     *
     * IMPORTANT: ResponseCode "0" only means the prompt was queued — NOT that
     * the customer has paid. Confirmation arrives via callback or stkQuery.
     */
    readonly stkPush = async (input: StkPushRequest): Promise<StkPushResponse> =>
        this.executeWithRetry("stkPush", input, async () => {
            const timestamp = getTimestamp();
            const transactionType = this.getStkTransactionType();

            // Till: AccountReference must be empty (Daraja rejects otherwise).
            // Paybill: AccountReference is required (e.g. "INV-001").
            const accountReference = this.isTill() ? "" : input.accountReference;

            if (!this.isTill() && !accountReference) {
                throw new DarajaApiError(
                    "accountReference is required for PAYBILL merchants",
                    400,
                    "MISSING_ACCOUNT_REFERENCE"
                );
            }

            try {
                const payload = {
                    BusinessShortCode: this.config.shortCode,
                    Password: generatePassword(
                        this.config.shortCode,
                        this.config.passkey,
                        timestamp
                    ),
                    Timestamp: timestamp,
                    TransactionType: transactionType,
                    Amount: input.amount,
                    PartyA: input.phone,        // Customer MSISDN (254XXXXXXXXX)
                    PartyB: this.config.merchantNumber, // Receiving Till/Paybill number
                    PhoneNumber: input.phone,   // Number receiving the prompt
                    CallBackURL: `${this.config.publicApiBaseUrl}/callback`, // The public API base includes the mounted route; append the STK callback path.
                    AccountReference: accountReference,
                    TransactionDesc: input.transactionDesc,
                };
                const { Password: _redacted, ...safePayload } = payload;
                console.log("[MpesaService] stkPush request", {
                    url: `${this.baseUrl}/mpesa/stkpush/v1/processrequest`,
                    payload: safePayload,
                });

                const { data, status } = await this.client.post(
                    `${this.baseUrl}/mpesa/stkpush/v1/processrequest`,
                    payload,
                    { headers: await this.authHeaders() }
                );
                console.log("[MpesaService] stkPush response", { status, data });

                // ResponseCode "0" = queued. Anything else is a rejection.
                if (data.ResponseCode !== "0") {
                    throw new DarajaApiError(
                        data.ResponseDescription || "STK Push rejected",
                        400,
                        data.ResponseCode
                    );
                }

                // Persist before returning — callback may arrive before this resolves
                await this.repository.createStkRequest({
                    checkoutRequestId: data.CheckoutRequestID,
                    merchantRequestId: data.MerchantRequestID,
                    phone: input.phone,
                    amount: input.amount,
                    accountReference,
                    transactionDesc: input.transactionDesc,
                });

                return data as StkPushResponse;
            } catch (error) {
                return this.handleError(error);
            }
        });

    /**
     * Queries the state of a previously-initiated STK Push.
     * Also reconciles persisted status so a lost callback can be recovered.
     */
    readonly stkQuery = async (
        checkoutRequestId: string
    ): Promise<StkQueryResponse> =>
        this.executeWithRetry("stkQuery", { checkoutRequestId }, async () => {
            const timestamp = getTimestamp();
            try {
                const { data, status } = await this.client.post(
                    `${this.baseUrl}/mpesa/stkpushquery/v1/query`,
                    {
                        BusinessShortCode: this.config.shortCode,
                        Password: generatePassword(
                            this.config.shortCode,
                            this.config.passkey,
                            timestamp
                        ),
                        Timestamp: timestamp,
                        CheckoutRequestID: checkoutRequestId,
                    },
                    { headers: await this.authHeaders() }
                );
                console.log("[MpesaService] stkQuery response from Safaricom", {
                    status,
                    data,
                });

                // Reconcile DB state — don't mark 1037 (pending) as failed
                if (data.ResultCode === "0") {
                    await this.repository.updateStkRequestStatus(checkoutRequestId, "success", {
                        resultCode: Number(data.ResultCode),
                        resultDesc: data.ResultDesc,
                    });
                } else if (data.ResultCode && data.ResultCode !== "1037") {
                    await this.repository.updateStkRequestStatus(checkoutRequestId, "failed", {
                        resultCode: Number(data.ResultCode),
                        resultDesc: data.ResultDesc,
                    });
                }

                return data as StkQueryResponse;
            } catch (error) {
                return this.handleError(error);
            }
        });

    // ---------- C2B ----------

    /** Registers validation/confirmation URLs for C2B on the shortcode. */
    readonly c2bRegister = async (input: C2bRegisterRequest): Promise<any> =>
        this.executeWithRetry("c2bRegister", input, async () => {
            try {
                const url = `${this.baseUrl}/mpesa/c2b/v2/registerurl`;
                const requestBody = {
                    ShortCode: input.ShortCode,
                    ResponseType: input.ResponseType,
                    ConfirmationURL: `${this.config.publicApiBaseUrl}/c2b/confirmation`,
                    ValidationURL: `${this.config.publicApiBaseUrl}/c2b/validation`,
                };
                console.log("[MpesaService] C2B Register Request", {
                    url,
                    body: requestBody,
                });

                const { data, status } = await this.client.post(
                    url,
                    requestBody,
                    { headers: await this.authHeaders() }
                );
                console.log("[MpesaService] C2B Register URLs Response", { status, data });
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    /**
     * Sandbox simulation — CommandID and BillRefNumber are shaped by merchantType:
     * - PAYBILL: sends CommandID=CustomerPayBillOnline + BillRefNumber
     * - TILL:    sends CommandID=CustomerBuyGoodsOnline and omits BillRefNumber
     */
    readonly c2bSimulate = async (input: C2bSimulateRequest): Promise<any> =>
        this.executeWithRetry("c2bSimulate", input, async () => {
            const commandId = this.getC2bCommandId();

            const body: Record<string, unknown> = {
                ShortCode: input.shortCode,
                CommandID: commandId,
                Amount: input.amount,
                Msisdn: input.msisdn,
            };

            // Paybill requires BillRefNumber; Till must not send it at all
            if (commandId === "CustomerPayBillOnline") {
                if (!input.billRefNumber) {
                    throw new DarajaApiError(
                        "billRefNumber is required for Paybill C2B simulation",
                        400,
                        "MISSING_BILL_REF"
                    );
                }
                body.BillRefNumber = input.billRefNumber;
            }

            try {
                const { data, status } = await this.client.post(
                    `${this.baseUrl}/mpesa/c2b/v2/simulate`,
                    body,
                    { headers: await this.authHeaders() }
                );
                console.log("[MpesaService] C2B Simulate Response Body", { status, data });
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    // ---------- B2C (requires Bulk Disbursement account) ----------

    /** Payout to customer MSISDN. */
    // Do not retry: a transport failure can occur after Daraja has accepted payment.
    readonly b2cPayment = async (input: B2cRequest): Promise<any> =>
        this.executeWithRetry("b2cPayment", input, async () => {
            this.assertInitiatorConfigured();
            try {
                const url = `${this.baseUrl}/mpesa/b2c/v3/paymentrequest`;
                const payload = {
                    OriginatorName: this.config.initiatorName,
                    SecurityCredential: this.config.securityCredential,
                    CommandID: input.commandId,
                    Amount: input.amount,
                    PartyA: this.config.shortCode,
                    PartyB: input.phone,
                    Remarks: input.remarks,
                    Occasion: input.occasion,
                    QueueTimeOutURL: input.timeoutUrl,
                    ResultURL: input.resultUrl,
                };
                const { SecurityCredential: _securityCredential, ...safePayload } =
                    payload;
                console.log("[MpesaService] b2cPayment request to Safaricom", {
                    url,
                    ...safePayload,
                });
                const { data } = await this.client.post(
                    url,
                    payload,
                    { headers: await this.authHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        }, 1);

    readonly processB2cBatch = async (
        batchId: string,
        payments: Omit<B2cRequest, "resultUrl" | "timeoutUrl">[]
    ): Promise<void> => {
        let claimed = false;
        let processed = 0;
        const results: B2cBatchResult[] = [];

        try {
            claimed = await this.repository.claimB2cBatch(batchId);
            if (!claimed) return;

            for (const [index, payment] of payments.entries()) {
                try {
                    const response = await this.b2cPayment({
                        ...payment,
                        resultUrl: `${this.config.publicApiBaseUrl}/b2c/result`,
                        timeoutUrl: `${this.config.publicApiBaseUrl}/b2c/timeout`,
                    });
                    results.push({ index, status: "accepted", response });
                } catch (error) {
                    const isDefinitiveClientError =
                        error instanceof MpesaError &&
                        error.statusCode >= 400 &&
                        error.statusCode < 500;
                    results.push({
                        index,
                        status: isDefinitiveClientError ? "failed" : "unknown",
                        errorCode:
                            error instanceof MpesaError ? error.errorCode : "UNKNOWN",
                        errorMessage:
                            error instanceof Error ? error.message : String(error),
                    });
                }

                processed = index + 1;
                await this.repository.updateB2cBatchProgress(
                    batchId,
                    processed,
                    results
                );
            }

            await this.repository.finishB2cBatch(
                batchId,
                "completed",
                processed,
                results
            );
        } catch (error) {
            logger.error(
                { batchId, processed, err: error },
                "B2C batch processing interrupted"
            );

            if (claimed) {
                try {
                    await this.repository.finishB2cBatch(
                        batchId,
                        "interrupted",
                        processed,
                        results
                    );
                } catch (persistError) {
                    logger.error(
                        { batchId, err: persistError },
                        "Failed to persist interrupted B2C batch state"
                    );
                }
            }
        }
    };

    readonly resumeQueuedB2cBatches = async (): Promise<void> => {
        const batches = await this.repository.listQueuedB2cBatches();
        for (const batch of batches) {
            const parsed = b2cBatchPayloadSchema.safeParse(batch.requestPayload);
            if (!parsed.success) {
                logger.error(
                    { batchId: batch.batchId, errors: parsed.error.flatten() },
                    "Cannot resume B2C batch with invalid stored payload"
                );
                continue;
            }

            setImmediate(() => {
                void this.processB2cBatch(batch.batchId, parsed.data.payments).catch(
                    (error) => {
                        logger.error(
                            { batchId: batch.batchId, err: error },
                            "Failed to resume queued B2C batch"
                        );
                    }
                );
            });
        }
    };

    // ---------- B2B ----------

    /** Payout to another business shortcode. */
    readonly b2bPayment = async (input: B2bRequest): Promise<any> =>
        this.executeWithRetry("b2bPayment", input, async () => {
            this.assertInitiatorConfigured();
            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/mpesa/b2b/v3/paymentrequest`,
                    {
                        Initiator: this.config.initiatorName,
                        SecurityCredential: this.config.securityCredential,
                        CommandID: input.commandId,
                        Amount: input.amount,
                        PartyA: this.config.shortCode,
                        PartyB: input.receiverShortcode,
                        AccountReference: input.accountReference,
                        Remarks: input.remarks,
                        QueueTimeOutURL: input.timeoutUrl,
                        ResultURL: input.resultUrl,
                    },
                    { headers: await this.authHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    // ---------- Transaction Status ----------

    /** Async status query; Daraja POSTs the result to resultUrl. */
    readonly transactionStatus = async (
        input: TransactionStatusRequest
    ): Promise<any> =>
        this.executeWithRetry("transactionStatus", input, async () => {
            this.assertInitiatorConfigured();
            try {
                const payload = {
                    Initiator: this.config.initiatorName,
                    SecurityCredential: this.config.securityCredential,
                    CommandID: "TransactionStatusQuery",
                    TransactionID: input.transactionId,
                    PartyA: this.config.shortCode,
                    IdentifierType: input.identifierType,
                    ResultURL: input.resultUrl,
                    QueueTimeOutURL: input.timeoutUrl,
                    Remarks: input.remarks,
                    Occasion: "",
                };
                const { SecurityCredential: _securityCredential, ...safePayload } =
                    payload;
                console.log(
                    "[MpesaService] transactionStatus request to Safaricom",
                    safePayload
                );

                const { data, status } = await this.client.post(
                    `${this.baseUrl}/mpesa/transactionstatus/v1/query`,
                    payload,
                    { headers: await this.authHeaders() }
                );
                console.log(
                    "[MpesaService] transactionStatus response from Safaricom",
                    { status, data }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    // ---------- Account Balance ----------

    /** Async balance query; Daraja POSTs the result to resultUrl. */
    readonly accountBalance = async (input: AccountBalanceRequest): Promise<any> =>
        this.executeWithRetry("accountBalance", input, async () => {
            this.assertInitiatorConfigured();
            try {
                const payload = {
                    Initiator: this.config.initiatorName,
                    SecurityCredential: this.config.securityCredential,
                    CommandID: "AccountBalance",
                    PartyA: this.config.shortCode,
                    IdentifierType: input.identifierType,
                    ResultURL: input.resultUrl,
                    QueueTimeOutURL: input.timeoutUrl,
                    Remarks: input.remarks,
                    Occasion: "",
                };
                const { SecurityCredential: _securityCredential, ...safePayload } = payload;
                console.log("[MpesaService] accountBalance request to Safaricom", safePayload);

                const { data, status } = await this.client.post(
                    `${this.baseUrl}/mpesa/accountbalance/v1/query`,
                    payload,
                    { headers: await this.authHeaders() }
                );
                console.log("[MpesaService] accountBalance response from Safaricom", {
                    status,
                    data,
                });
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    // ---------- Reversal ----------

    /**
     * Reverses a completed transaction.
     * RecieverIdentifierType "11" means ReceiverParty is an MSISDN.
     * (Note: Daraja spells this field "RecieverIdentifierType" with the typo.)
     */
    readonly reversal = async (input: ReversalRequest): Promise<any> =>
        this.executeWithRetry("reversal", input, async () => {
            this.assertInitiatorConfigured();
            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/mpesa/reversal/v1/request`,
                    {
                        Initiator: this.config.initiatorName,
                        SecurityCredential: this.config.securityCredential,
                        CommandID: "TransactionReversal",
                        TransactionID: input.transactionId,
                        Amount: input.amount,
                        ReceiverParty: this.config.shortCode,
                        RecieverIdentifierType: "11",
                        ResultURL: `${this.config.publicApiBaseUrl}/reversal/result`,
                        QueueTimeOutURL: `${this.config.publicApiBaseUrl}/reversal/timeout`,
                        Remarks: input.remarks || "Reversal",
                        Occasion: "",
                    },
                    { headers: await this.authHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    // ---------- Dynamic QR ----------

    /** Generates a scannable payment QR. TrxCode determines transaction semantics. */
    readonly dynamicQr = async (input: DynamicQrRequest): Promise<any> =>
        this.executeWithRetry("dynamicQr", input, async () => {
            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/mpesa/qrcode/v1/generate`,
                    {
                        MerchantName: input.merchantName,
                        RefNo: input.refNo,
                        Amount: input.amount,
                        TrxCode: input.trxCode,
                        CPI: input.cpi,
                        Size: input.size,
                    },
                    { headers: await this.authHeaders() }
                );
                console.log("[MpesaService] Safaricom QR response body", data);
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    // ---------- M-Pesa Ratiba ----------

    /** Creates a standing order; the final result arrives through its callback. */
    readonly ratibaCreate = async (input: RatibaCreateRequest): Promise<any> => {
        const customStoId = input.customStoId ?? randomUUID();
        const request = { ...input, customStoId };

        return this.executeWithRetry("ratibaCreate", request, async () => {
            this.assertSecureCallbackUrl();
            if (!this.isTill() && !input.accountReference) {
                throw new DarajaApiError(
                    "accountReference is required for PAYBILL Ratiba orders",
                    400,
                    "MISSING_ACCOUNT_REFERENCE"
                );
            }

            const payload: Record<string, string> = {
                StandingOrderName: input.standingOrderName,
                ReceiverPartyIdentifierType: this.config.identifierType,
                TransactionType: this.isTill()
                    ? "Standing Order Pay Merchant External Third Party"
                    : "Standing Order Pay Bill External Third Party",
                BusinessShortCode: this.config.merchantNumber,
                PartyA: input.phone,
                Amount: String(input.amount),
                StartDate: input.startDate,
                EndDate: input.endDate,
                Frequency: input.frequency,
                CustomStoId: customStoId,
                TransactionDesc: input.transactionDesc,
                CallBackURL: `${this.config.publicApiBaseUrl}/ratiba/callback`,
            };
            if (!this.isTill()) {
                payload.AccountReference = input.accountReference ?? "";
            }

            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/standingorder/v1/createStandingOrderExternal`,
                    payload,
                    { headers: await this.authHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });
    };

    // ---------- Pull Transactions ----------

    /** One-time registration of the configured Paybill/Till for transaction pulls. */
    readonly pullTransactionsRegister = async (): Promise<any> =>
        this.executeWithRetry("pullTransactionsRegister", {}, async () => {
            this.assertSecureCallbackUrl();
            const nominatedNumber = this.config.pullTransactionsNominatedNumber;
            if (!nominatedNumber) {
                throw new ConfigError(
                    "MPESA_NOMINATED_NUMBER is required to register Pull Transactions"
                );
            }
            if (!isValidKenyanPhone(nominatedNumber)) {
                throw new ConfigError(
                    "MPESA_NOMINATED_NUMBER must be a valid Kenyan mobile number"
                );
            }

            try {
                const url = `${this.baseUrl}/pulltransactions/v1/register`;
                const payload = {
                    ShortCode: this.config.shortCode,
                    RequestType: "Pull",
                    NominatedNumber: normalizePhone(nominatedNumber),
                    CallBackURL: `${this.config.publicApiBaseUrl}/pulltransactions/callback`,
                };
                const headers = await this.authHeaders();
                console.log("[MpesaService] pullTransactionsRegister request to Safaricom", {
                    url,
                    body: payload,
                });

                const { data, status } = await this.client.post(url, payload, { headers });
                console.log(
                    "[MpesaService] pullTransactionsRegister response from Safaricom",
                    { status, data }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    /** Retrieves C2B transactions for the requested period and offset. */
    readonly pullTransactionsQuery = async (
        input: PullTransactionsQueryRequest
    ): Promise<any> =>
        this.executeWithRetry("pullTransactionsQuery", input, async () => {
            try {
                const url = `${this.baseUrl}/pulltransactions/v1/query`;
                const payload = {
                    ShortCode: this.config.shortCode,
                    StartDate: input.startDate,
                    EndDate: input.endDate,
                    OffSetValue: String(input.offset),
                };
                const headers = await this.authHeaders();
                console.log("[MpesaService] pullTransactionsQuery request to Safaricom", {
                    url,
                    body: payload,
                });

                const { data, status } = await this.client.post(url, payload, { headers });
                console.log(
                    "[MpesaService] pullTransactionsQuery response from Safaricom",
                    { status, data }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    // ---------- Bill Manager ----------

    private readonly billManagerHeaders = async (): Promise<Record<string, string>> => {
        if (!this.config.billManagerAppKey) {
            throw new ConfigError(
                "MPESA_BILL_MANAGER_APP_KEY is required for Bill Manager invoice APIs. " +
                "Obtain the app_key from the Bill Manager opt-in response."
            );
        }
        return {
            ...(await this.authHeaders()),
            app_key: this.config.billManagerAppKey,
        };
    };

    private readonly billManagerInvoicePayload = (
        invoice: BillManagerInvoiceRequest
    ): Record<string, unknown> => ({
        externalReference: invoice.externalReference,
        billedFullName: invoice.billedFullName,
        billedPhoneNumber: invoice.billedPhoneNumber,
        billedPeriod: invoice.billedPeriod,
        invoiceName: invoice.invoiceName,
        dueDate: invoice.dueDate,
        accountReference: invoice.accountReference,
        amount: String(invoice.amount),
        ...(invoice.invoiceItems
            ? {
                invoiceItems: invoice.invoiceItems.map((item) => ({
                    itemName: item.itemName,
                    amount: String(item.amount),
                })),
            }
            : {}),
    });

    /** Registers the merchant for Bill Manager and returns the generated app_key. */
    readonly billManagerOptIn = async (
        input: BillManagerOptInRequest
    ): Promise<any> =>
        this.executeWithRetry("billManagerOptIn", input, async () => {
            const payload: Record<string, unknown> = {
                shortcode: this.config.shortCode,
                email: input.email,
                officialContact: input.officialContact,
                sendReminders: input.sendReminders,
                callbackurl: `${this.config.publicApiBaseUrl}/billmanager/callback`,
            };
            if (input.logo) payload.logo = input.logo;

            try {
                const url = `${this.baseUrl}/v1/billmanager-invoice/optin`;
                const headers = await this.authHeaders();
                console.log("[MpesaService] billManagerOptIn request to Safaricom", {
                    url,
                    body: payload,
                });
                const { data } = await this.client.post(
                    url,
                    payload,
                    { headers }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    /** Creates and sends a single Bill Manager e-invoice. */
    readonly billManagerCreateInvoice = async (
        input: BillManagerInvoiceRequest
    ): Promise<any> =>
        this.executeWithRetry("billManagerCreateInvoice", input, async () => {
            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/v1/billmanager-invoice/single-invoicing`,
                    this.billManagerInvoicePayload(input),
                    { headers: await this.billManagerHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    /** Sends a batch of up to 1000 Bill Manager e-invoices. */
    readonly billManagerCreateBulkInvoices = async (
        input: BillManagerBulkInvoiceRequest
    ): Promise<any> =>
        this.executeWithRetry("billManagerCreateBulkInvoices", input, async () => {
            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/v1/billmanager-invoice/bulk-invoicing`,
                    {
                        bulk: input.invoices.map((invoice) =>
                            this.billManagerInvoicePayload(invoice)
                        ),
                    },
                    { headers: await this.billManagerHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    /** Cancels a single unpaid Bill Manager invoice. */
    readonly billManagerCancelInvoice = async (
        input: BillManagerCancelRequest
    ): Promise<any> =>
        this.executeWithRetry("billManagerCancelInvoice", input, async () => {
            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/v1/billmanager-invoice/cancel-single-invoice`,
                    input,
                    { headers: await this.billManagerHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    /** Cancels multiple unpaid Bill Manager invoices. */
    readonly billManagerCancelBulkInvoices = async (
        input: BillManagerBulkCancelRequest
    ): Promise<any> =>
        this.executeWithRetry("billManagerCancelBulkInvoices", input, async () => {
            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/v1/billmanager-invoice/cancel-bulk-invoices`,
                    input.invoices,
                    { headers: await this.billManagerHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    /** Sends the merchant's payment reconciliation acknowledgment to Bill Manager. */
    readonly billManagerReconcile = async (
        input: BillManagerReconciliationRequest
    ): Promise<any> =>
        this.executeWithRetry("billManagerReconcile", input, async () => {
            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/v1/billmanager-invoice/reconciliation`,
                    {
                        ...input,
                        paidAmount: String(input.paidAmount),
                    },
                    { headers: await this.billManagerHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });

    /** Updates organization-level Bill Manager opt-in settings. */
    readonly billManagerUpdateOptIn = async (
        input: BillManagerOptInRequest
    ): Promise<any> =>
        this.executeWithRetry("billManagerUpdateOptIn", input, async () => {
            const payload: Record<string, unknown> = {
                shortcode: this.config.merchantNumber,
                email: input.email,
                officialContact: input.officialContact,
                sendReminders: Number(input.sendReminders),
                callbackurl: `${this.config.publicApiBaseUrl}/billmanager/callback`,
            };
            if (input.logo) payload.logo = input.logo;

            try {
                const { data } = await this.client.post(
                    `${this.baseUrl}/v1/billmanager-invoice/change-optin-details`,
                    payload,
                    { headers: await this.billManagerHeaders() }
                );
                return data;
            } catch (error) {
                this.handleError(error);
            }
        });
}