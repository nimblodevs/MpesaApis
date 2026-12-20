// ---------- Merchant type ----------
/**
 * Determines how Daraja expects requests to be shaped:
 * - PAYBILL: TransactionType = CustomerPayBillOnline, AccountReference required
 * - TILL:    TransactionType = CustomerBuyGoodsOnline, AccountReference must be empty
 */
export type MerchantType = "PAYBILL" | "TILL";
export type MerchantIdentifierType = "2" | "4";

// ---------- Config ----------
/**
 * Runtime configuration for the M-Pesa module.
 * Validated in MpesaService constructor — missing required fields throw ConfigError at boot.
 */
export interface MpesaConfig {
  consumerKey: string;          // Daraja app Consumer Key
  consumerSecret: string;       // Daraja app Consumer Secret
  shortCode: string;            // Daraja shortcode used for STK Push authentication
  merchantNumber: string;       // Selected Till or Paybill receiving number
  identifierType: MerchantIdentifierType; // Merchant type used by status and balance queries
  passkey: string;              // Lipa Na M-Pesa Online passkey (from Daraja portal)
  initiatorName: string;        // Only for B2C/B2B/Status/Balance/Reversal (Bulk Disbursement)
  securityCredential: string;   // RSA-encrypted initiator password (same APIs)
  billManagerAppKey?: string;   // Bill Manager app_key returned by opt-in
  pullTransactionsNominatedNumber?: string; // Safaricom MSISDN registered for Pull Transactions
  publicApiBaseUrl: string;     // Public base URL, ending in /api/m-payments
  environment: "sandbox" | "production"; // Controls base URL
  merchantType: MerchantType;   // PAYBILL or TILL — drives request shape
}

// ---------- Token ----------
/** Cached OAuth token + expiry timestamp (ms since epoch). */
export interface TokenCache {
  token: string | null;
  expiry: number;
}

// ---------- STK Push ----------
/** Input shape after Zod validation — phone is already normalized to 254XXXXXXXXX. */
export interface StkPushRequest {
  phone: string;
  amount: number;
  accountReference: string;   // Empty string for TILL; required for PAYBILL
  transactionDesc: string;
}

/** Raw Daraja response from /mpesa/stkpush/v1/processrequest. */
export interface StkPushResponse {
  MerchantRequestID: string;
  CheckoutRequestID: string;   // Used to correlate callback + stkQuery
  ResponseCode: string;        // "0" = prompt queued, NOT payment confirmed
  ResponseDescription: string;
  CustomerMessage: string;
}

// ---------- STK Query ----------
/** Raw Daraja response from /mpesa/stkpushquery/v1/query. */
export interface StkQueryResponse {
  ResponseCode: string;
  ResponseDescription: string;
  MerchantRequestID: string;
  CheckoutRequestID: string;
  ResultCode: string;          // "0" = success; "1037" = still pending
  ResultDesc: string;
}

// ---------- C2B ----------
/** Input for /mpesa/c2b/v2/registerurl — registers validation + confirmation URLs. */
export interface C2bRegisterRequest {
  ShortCode: string;
  ResponseType: "Completed" | "Cancelled";  // Response to validation callback
}

/** Input for /mpesa/c2b/v2/simulate — sandbox-only test trigger. */
export interface C2bSimulateRequest {
  shortCode: string;
  commandId: "CustomerPayBillOnline" | "CustomerBuyGoodsOnline"; // Overridden by merchantType in service
  amount: number;
  msisdn: string;
  billRefNumber?: string;      // Required for Paybill; omitted entirely for Till
}

// ---------- B2C ----------
/** Input for /mpesa/b2c/v3/paymentrequest — payout to customer MSISDN. */
export interface B2cRequest {
  phone: string;
  amount: number;
  commandId: "SalaryPayment" | "BusinessPayment" | "PromotionPayment";
  remarks: string;
  occasion?: string;
  resultUrl: string;           // Async result POST target
  timeoutUrl: string;          // Async timeout POST target
}

export type B2cBatchStatus = "queued" | "processing" | "completed" | "interrupted";

export interface B2cBatchResult {
  index: number;
  status: "accepted" | "failed" | "unknown";
  response?: unknown;
  errorCode?: string;
  errorMessage?: string;
}

export interface B2cBatchRecord {
  batchId: string;
  requestHash: string;
  requestPayload: unknown;
  status: B2cBatchStatus;
  total: number;
  processed: number;
  results: B2cBatchResult[];
  createdAt: string;
  updatedAt: string;
}

// ---------- B2B ----------
/** Input for /mpesa/b2b/v3/paymentrequest — payout to another business shortcode. */
export interface B2bRequest {
  receiverShortcode: string;
  amount: number;
  commandId: "BusinessPayBill" | "BusinessBuyGoods";
  accountReference: string;    // Required for BusinessPayBill
  remarks: string;
  resultUrl: string;
  timeoutUrl: string;
}

// ---------- Transaction Status ----------
/** Input for /mpesa/transactionstatus/v1/query — async status lookup. */
export interface TransactionStatusRequest {
  transactionId: string;
  identifierType: "1" | "2" | "4";  // 1=MSISDN, 2=Till, 4=Paybill
  remarks: string;
  resultUrl: string;
  timeoutUrl: string;
}

// ---------- Account Balance ----------
/** Input for /mpesa/accountbalance/v1/query — async balance lookup. */
export interface AccountBalanceRequest {
  identifierType: "1" | "2" | "4";
  remarks: string;
  resultUrl: string;
  timeoutUrl: string;
}

// ---------- Reversal ----------
/** Input for /mpesa/reversal/v1/request — reverse a completed transaction. */
export interface ReversalRequest {
  transactionId: string;       // Original M-Pesa receipt number
  amount: number;
  remarks: string;
}

// ---------- Dynamic QR ----------
/** Input for /mpesa/qrcode/v1/generate — generate a scannable payment QR. */
export interface DynamicQrRequest {
  merchantName: string;
  refNo: string;               // Invoice/reference embedded in QR
  amount: number;
  trxCode: "BG" | "WA" | "PB" | "SM" | "SB";  // Transaction type code
  cpi: string;                 // Credit Party Identifier (shortcode)
  size: string;                // QR pixel size, e.g. "300"
}

// ---------- M-Pesa Ratiba ----------
export type RatibaFrequency = "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";

/** Input to create an external M-Pesa Ratiba standing order. */
export interface RatibaCreateRequest {
  standingOrderName: string;
  phone: string;
  amount: number;
  startDate: string;
  endDate: string;
  frequency: RatibaFrequency;
  customStoId?: string;
  accountReference?: string;
  transactionDesc: string;
}

// ---------- Pull Transactions ----------
/** Queries C2B transactions within the API's recent transaction window. */
export interface PullTransactionsQueryRequest {
  startDate: string;
  endDate: string;
  offset: number;
}

// ---------- Bill Manager ----------
export interface BillManagerInvoiceItem {
  itemName: string;
  amount: number;
}

/** Single or bulk e-invoice payload accepted by Bill Manager. */
export interface BillManagerInvoiceRequest {
  externalReference: string;
  billedFullName: string;
  billedPhoneNumber: string;
  billedPeriod: string;
  invoiceName: string;
  dueDate: string;
  accountReference: string;
  amount: number;
  invoiceItems?: BillManagerInvoiceItem[];
}

/** Bill Manager organization onboarding and opt-in settings. */
export interface BillManagerOptInRequest {
  email: string;
  officialContact: string;
  sendReminders: "0" | "1";
  logo?: string;
}

export interface BillManagerBulkInvoiceRequest {
  invoices: BillManagerInvoiceRequest[];
}

export interface BillManagerCancelRequest {
  externalReference: string;
}

export interface BillManagerBulkCancelRequest {
  invoices: BillManagerCancelRequest[];
}

export interface BillManagerReconciliationRequest {
  paymentDate: string;
  paidAmount: number;
  accountReference: string;
  transactionId: string;
  phoneNumber: string;
  fullName: string;
  invoiceName: string;
  externalReference: string;
}

// ---------- Persistence ----------
/** Lifecycle of an STK Push request as persisted in DB. */
export type StkRequestStatus = "pending" | "success" | "failed";

/** DB row for mpesa_stk_requests. */
export interface StkRequestRecord {
  id: string;
  checkoutRequestId: string;
  merchantRequestId: string;
  phone: string;
  amount: number;
  accountReference: string;    // Empty string for Till
  transactionDesc: string;
  status: StkRequestStatus;
  resultCode?: number;
  resultDesc?: string;
  receiptNumber?: string;      // M-Pesa receipt (only on success)
  createdAt: string;
  updatedAt: string;
}

/** DB row for mpesa_transactions (only success records). */
export interface TransactionRecord {
  id: string;
  checkoutRequestId: string;
  merchantRequestId: string;
  receiptNumber: string;       // Unique — enforces idempotency
  phone: string;
  amount: number;
  accountReference: string;
  transactionDate: string;
  createdAt: string;
}

/** Normalized STK callback payload passed from controller to repository. */
export interface StkCallbackPayload {
  checkoutRequestId: string;
  merchantRequestId: string;
  resultCode: number;
  resultDesc: string;
  amount?: number;
  receiptNumber?: string;
  phoneNumber?: string;
  transactionDate?: string;
}

// ---------- Observability hooks ----------
/** Optional hooks for wiring to Prometheus/OpenTelemetry/etc. */
export interface MpesaHooks {
  /** Called after every service operation (success or failure). */
  onRequest?: (event: {
    operation: string;
    durationMs: number;
    success: boolean;
    errorCode?: string;
    requestId: string;
  }) => void;
  /** Called after a callback has been persisted. */
  onCallback?: (event: {
    checkoutRequestId: string;
    resultCode: number;
    amount?: number;
    requestId: string;
  }) => void;
}