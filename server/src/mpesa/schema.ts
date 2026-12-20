import { z } from "zod";
import type { MerchantIdentifierType } from "./types.js";
import { isValidKenyanPhone, normalizePhone } from "./utils.js";

/**
 * Reusable phone field: validates Kenyan mobile number, then normalizes
 * to 254XXXXXXXXX before the value reaches the service layer.
 */
const phoneSchema = z
    .string()
    .refine(isValidKenyanPhone, "Invalid Kenyan phone number")
    .transform(normalizePhone);
const billManagerPhoneSchema = z
    .string()
    .refine(isValidKenyanPhone, "Invalid Kenyan phone number");

// ---------- STK Push ----------
/**
 * accountReference is optional here:
 * - TILL merchants ignore it (service sends empty string)
 * - PAYBILL merchants must supply it (service enforces and throws if missing)
 */
export const stkPushSchema = z.object({
    phone: phoneSchema, // Customer MSISDN to receive the STK prompt.
    amount: z.number().int().min(1).max(250000),
    accountReference: z.string().min(1).max(12).optional().default(""), // Account reference for the transaction.
    transactionDesc: z.string().min(1).max(13).optional().default("Payment"), // Transaction description for the STK prompt.
});

/** STK Query — just the CheckoutRequestID returned by stkPush. */
export const stkQuerySchema = z.object({
    checkoutRequestId: z.string().min(1), // CheckoutRequestID from the original STK Push request.
});

// ---------- C2B ----------
/** Registers the validation/confirmation URLs for C2B on the shortcode. */
export const c2bRegisterSchema = z.strictObject({
    ShortCode: z.string().min(5).max(10), // Shortcode to register the URLs for.
    ResponseType: z.enum(["Completed", "Cancelled"]).default("Completed"), // Response type for the transaction.
});

/**
 * Sandbox simulation — commandId is accepted from the caller but overwritten
 * by the service based on merchantType. billRefNumber is required for Paybill
 * and forbidden for Till.
 */
export const c2bSimulateSchema = z.object({
    shortCode: z.string().min(5).max(10), //
    commandId: z.enum(["CustomerPayBillOnline", "CustomerBuyGoodsOnline"]), // Command ID for the transaction.
    amount: z.number().int().min(1),
    msisdn: phoneSchema, // Customer MSISDN to simulate the payment from.
    billRefNumber: z.string().min(1).optional(), // Required for Paybill, forbidden for Till.
});

// ---------- B2C ----------
/** Payout to customer MSISDN — requires Bulk Disbursement account in prod. */
export const b2cSchema = z.object({
    phone: phoneSchema, // Customer MSISDN to receive the payout.
    amount: z.number().int().min(1),
    commandId: z.enum(["SalaryPayment", "BusinessPayment", "PromotionPayment"]), // Command ID for the transaction.
    remarks: z.string().min(1).max(100), // Remarks for the transaction.
    occasion: z.string().max(100).optional(), // Occasion for the transaction.
});

export const b2cBatchPayloadSchema = z.object({
    payments: z.array(b2cSchema).min(1).max(50),
});
export const b2cBatchSchema = b2cBatchPayloadSchema.extend({
    batchId: z.string().uuid(),
});
export const b2cBatchIdSchema = z.string().uuid();

// ---------- B2B ----------
/** Payout to another business shortcode. */
export const b2bSchema = z.object({
    receiverShortcode: z.string().min(5).max(10), // Shortcode of the receiving business.
    amount: z.number().int().min(1),
    commandId: z.enum(["BusinessPayBill", "BusinessBuyGoods"]), // Command ID for the transaction.
    accountReference: z.string().min(1).max(12), // Account reference for the transaction.
    remarks: z.string().min(1).max(100),
    resultUrl: z.string().url(),
    timeoutUrl: z.string().url(),
});

// ---------- Transaction Status ----------
/** Async status query — Daraja POSTs the result to resultUrl. */
export const createTransactionStatusSchema = (identifierType: MerchantIdentifierType) =>
    z.object({
        transactionId: z.string().min(1), // TransactionID from the original transaction.
        identifierType: z.enum(["1", "2", "4"]).default("4"), // 1=MSISDN, 2=Till, 4=Paybill
        remarks: z.string().max(100).optional().default("Status query"),
        resultUrl: z.string().url().optional(),
        timeoutUrl: z.string().url().optional(),
    });
export const transactionStatusSchema = createTransactionStatusSchema("4");

// ---------- Account Balance ----------
/** Async balance query — Daraja POSTs to resultUrl. */
export const createAccountBalanceSchema = (identifierType: MerchantIdentifierType) =>
    z.object({
        identifierType: z.enum(["1", "2", "4"]).default("4"), // 1=MSISDN, 2=Till, 4=Paybill
        remarks: z.string().max(100).optional().default("Balance check"),
        resultUrl: z.string().url(),
        timeoutUrl: z.string().url(),
    });
export const accountBalanceSchema = createAccountBalanceSchema("4");

// ---------- Reversal ----------
/** Reverse a completed transaction. */
export const reversalSchema = z.strictObject({
    transactionId: z.string().min(1), // TransactionID from the original transaction.
    amount: z.number().int().min(1), // Amount to reverse.
    remarks: z.string().max(100).optional().default("Reversal"),
});

// ---------- Dynamic QR ----------
/** Generate a scannable payment QR. TrxCode controls transaction semantics. */
export const dynamicQrSchema = z.object({
    merchantName: z.string().min(1).max(100), // Merchant name to display on the QR. Name of the Company/M-Pesa Merchant Name.
    refNo: z.string().min(1).max(50), // Reference number for the transaction, e.g., invoice number or order ID.
    amount: z.number().int().min(1),
    trxCode: z.enum(["BG", "WA", "PB", "SM", "SB"]), //BG: Pay Merchant (Buy Goods). WA: Withdraw Cash at Agent Till. PB: Paybill or Business number. SM: Send Money (Mobile number).
    cpi: z.string().regex(/^\d{5,12}$/, "CPI must be 5-12 digits"), //Credit Party Identifier. Can be a Mobile Number, Business Number, Agent Till, Paybill or Business number, or Merchant Buy Goods.
    size: z.string().regex(/^\d{1,12}$/).optional().default("300"),
});

// ---------- M-Pesa Ratiba ----------
const ratibaDateSchema = z.string().regex(/^\d{8}$/, "Date must use YYYYMMDD");

const isValidRatibaDate = (value: string): boolean => {
    const year = Number(value.slice(0, 4));
    const month = Number(value.slice(4, 6));
    const day = Number(value.slice(6, 8));
    const date = new Date(Date.UTC(year, month - 1, day));
    return (
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day
    );
};

export const ratibaCreateSchema = z
    .strictObject({
        standingOrderName: z.string().min(1).max(100),
        phone: phoneSchema,
        amount: z.number().int().min(1),
        startDate: ratibaDateSchema.refine(isValidRatibaDate, "Invalid start date"),
        endDate: ratibaDateSchema.refine(isValidRatibaDate, "Invalid end date"),
        frequency: z.enum(["1", "2", "3", "4", "5", "6", "7", "8", "9"]),
        customStoId: z.string().uuid().optional(),
        accountReference: z.string().max(12).optional(),
        transactionDesc: z.string().min(1).max(13),
    })
    .refine((value) => value.endDate >= value.startDate, {
        message: "endDate must be on or after startDate",
        path: ["endDate"],
    });

// ---------- Pull Transactions ----------
const pullTransactionDateSchema = z.string().refine(
    (value) => !Number.isNaN(Date.parse(value.replace(" ", "T"))),
    "Date must be a valid timestamp"
);

export const pullTransactionsRegisterSchema = z.strictObject({});

export const pullTransactionsQuerySchema = z
    .strictObject({
        startDate: pullTransactionDateSchema,
        endDate: pullTransactionDateSchema,
        offset: z.number().int().min(0).default(0),
    })
    .refine(
        ({ startDate, endDate }) =>
            Date.parse(startDate.replace(" ", "T")) <=
            Date.parse(endDate.replace(" ", "T")),
        {
            message: "endDate must be on or after startDate",
            path: ["endDate"],
        }
    );

// ---------- Bill Manager ----------
const invoiceSchema = z.strictObject({
    externalReference: z.string().min(1),
    billedFullName: z.string().min(1),
    billedPhoneNumber: billManagerPhoneSchema,
    billedPeriod: z.string().min(1),
    invoiceName: z.string().min(1),
    dueDate: z.string().min(1),
    accountReference: z.string().min(1),
    amount: z.number().int().min(1),
    invoiceItems: z
        .array(
            z.strictObject({
                itemName: z.string().min(1),
                amount: z.number().int().min(1),
            })
        )
        .optional(),
});

export const billManagerOptInSchema = z.strictObject({
    email: z.string().email(),
    officialContact: billManagerPhoneSchema,
    sendReminders: z.enum(["0", "1"]).default("0"),
    logo: z.string().optional(),
});

export const billManagerInvoiceSchema = invoiceSchema;

export const billManagerBulkInvoiceSchema = z.strictObject({
    invoices: z.array(invoiceSchema).min(1).max(1000),
});

export const billManagerCancelSchema = z.strictObject({
    externalReference: z.string().min(1),
});

export const billManagerBulkCancelSchema = z.strictObject({
    invoices: z.array(billManagerCancelSchema).min(1).max(1000),
});

export const billManagerReconciliationSchema = z.strictObject({
    paymentDate: z.string().min(1),
    paidAmount: z.number().positive(),
    accountReference: z.string().min(1),
    transactionId: z.string().min(1),
    phoneNumber: billManagerPhoneSchema,
    fullName: z.string().min(1),
    invoiceName: z.string().min(1),
    externalReference: z.string().min(1),
});

// ---------- Callback ----------
/**
 * Matches the shape Safaricom POSTs to callbackUrl.
 * Note: callbacks are UNSIGNED — never trust them as proof of payment
 * without cross-checking against a stkQuery or the stored order amount.
 */
export const callbackSchema = z.object({
    Body: z.object({
        stkCallback: z.object({
            MerchantRequestID: z.string(),
            CheckoutRequestID: z.string(),
            ResultCode: z.number(),
            ResultDesc: z.string(),
            CallbackMetadata: z
                .object({
                    Item: z.array(
                        z.object({
                            Name: z.string(),
                            Value: z.union([z.string(), z.number()]).optional(),
                        })
                    ),
                })
                .optional(),
        }),
    }),
});

// Inferred input types — consumed by controllers after safeParse.
export type StkPushInput = z.infer<typeof stkPushSchema>;
export type StkQueryInput = z.infer<typeof stkQuerySchema>;
export type C2bRegisterInput = z.infer<typeof c2bRegisterSchema>;
export type C2bSimulateInput = z.infer<typeof c2bSimulateSchema>;
export type B2cInput = z.infer<typeof b2cSchema>;
export type B2bInput = z.infer<typeof b2bSchema>;
export type TransactionStatusInput = z.infer<typeof transactionStatusSchema>;
export type AccountBalanceInput = z.infer<typeof accountBalanceSchema>;
export type ReversalInput = z.infer<typeof reversalSchema>;
export type DynamicQrInput = z.infer<typeof dynamicQrSchema>;
export type RatibaCreateInput = z.infer<typeof ratibaCreateSchema>;
export type PullTransactionsRegisterInput = z.infer<typeof pullTransactionsRegisterSchema>;
export type PullTransactionsQueryInput = z.infer<typeof pullTransactionsQuerySchema>;
export type BillManagerOptInInput = z.infer<typeof billManagerOptInSchema>;
export type BillManagerInvoiceInput = z.infer<typeof billManagerInvoiceSchema>;
export type BillManagerBulkInvoiceInput = z.infer<typeof billManagerBulkInvoiceSchema>;
export type BillManagerCancelInput = z.infer<typeof billManagerCancelSchema>;
export type BillManagerBulkCancelInput = z.infer<typeof billManagerBulkCancelSchema>;
export type BillManagerReconciliationInput = z.infer<
    typeof billManagerReconciliationSchema
>;