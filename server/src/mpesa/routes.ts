import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { MpesaController } from "./controller.js";

/**
 * Builds the Express router that wires each M-Pesa endpoint to its
 * controller handler, with rate limiting applied per endpoint class.
 */
export const createMpesaRouter = (controller: MpesaController): Router => {
    const router = Router();

    // Tighter limit for caller-initiated APIs (stkpush, b2c, reversal, etc.)
    const apiLimiter = rateLimit({
        windowMs: 60 * 1000,
        max: 60,
        standardHeaders: true,
        legacyHeaders: false,
        message: { success: false, error: "RATE_LIMITED", message: "Too many requests" },
    });

    // Generous limit for Safaricom callbacks — and always 200 on rate limit
    // (Safaricom retries on non-200, so we acknowledge even when throttling)
    const callbackLimiter = rateLimit({
        windowMs: 60 * 1000,
        max: 600,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (_req, res) => res.json({ ResultCode: 0, ResultDesc: "Success" }),
    });

    // STK Push
    router.post("/stkpush", apiLimiter, controller.stkPush);
    router.post("/stkquery", apiLimiter, controller.stkQuery);

    // C2B
    router.post("/c2b/register", apiLimiter, controller.c2bRegister);
    router.post("/c2b/simulate", apiLimiter, controller.c2bSimulate);
    router.post("/c2b/confirmation", callbackLimiter, controller.c2bConfirmationCallback);
    router.post("/c2b/validation", callbackLimiter, controller.c2bValidationCallback);

    // B2C + B2B
    router.post("/b2c/payment", apiLimiter, controller.b2cPayment);
    router.post("/b2c/batch", apiLimiter, controller.b2cBatchPayment);
    router.get("/b2c/batch/:batchId", apiLimiter, controller.b2cBatchStatus);
    router.post("/b2b/payment", apiLimiter, controller.b2bPayment);
    router.post("/b2c/result", callbackLimiter, controller.b2cResultCallback);
    router.post("/b2c/timeout", callbackLimiter, controller.b2cTimeoutCallback);

    // Transaction Status + Account Balance + Reversal
    router.post("/transactionstatus", apiLimiter, controller.transactionStatus);
    router.post("/accountbalance", apiLimiter, controller.accountBalance);
    router.post("/reversal", apiLimiter, controller.reversal);

    // Dynamic QR
    router.post("/qrcode/generate", apiLimiter, controller.dynamicQr);

    // M-Pesa Ratiba
    router.post("/ratiba/standing-orders", apiLimiter, controller.ratibaCreate);
    router.post("/ratiba/callback", callbackLimiter, controller.ratibaCallback);

    // Pull Transactions
    router.post(
        "/pulltransactions/register",
        apiLimiter,
        controller.pullTransactionsRegister
    );
    router.post(
        "/pulltransactions/query",
        apiLimiter,
        controller.pullTransactionsQuery
    );
    router.post(
        "/pulltransactions/callback",
        callbackLimiter,
        controller.pullTransactionsCallback
    );

    // Bill Manager
    router.post("/billmanager/optin", apiLimiter, controller.billManagerOptIn);
    router.post(
        "/billmanager/invoices",
        apiLimiter,
        controller.billManagerCreateInvoice
    );
    router.post(
        "/billmanager/invoices/bulk",
        apiLimiter,
        controller.billManagerCreateBulkInvoices
    );
    router.post(
        "/billmanager/invoices/cancel",
        apiLimiter,
        controller.billManagerCancelInvoice
    );
    router.post(
        "/billmanager/invoices/cancel-bulk",
        apiLimiter,
        controller.billManagerCancelBulkInvoices
    );
    router.post(
        "/billmanager/reconciliation",
        apiLimiter,
        controller.billManagerReconcile
    );
    router.post(
        "/billmanager/optin/update",
        apiLimiter,
        controller.billManagerUpdateOptIn
    );
    router.post("/billmanager/callback", callbackLimiter, controller.billManagerCallback);

    // STK Push callback (Safaricom → us)
    router.post("/callback", callbackLimiter, controller.callback);
    router.post(
        "/transactionstatus/result",
        callbackLimiter,
        controller.transactionStatusResultCallback
    );
    router.post(
        "/transactionstatus/timeout",
        callbackLimiter,
        controller.transactionStatusTimeoutCallback
    );
    router.post(
        "/accountbalance/result",
        callbackLimiter,
        controller.accountBalanceResultCallback
    );
    router.post(
        "/accountbalance/timeout",
        callbackLimiter,
        controller.accountBalanceTimeoutCallback
    );
    router.post("/reversal/result", callbackLimiter, controller.reversalResultCallback);
    router.post("/reversal/timeout", callbackLimiter, controller.reversalTimeoutCallback);

    return router;
};