# M-Pesa Service

Production-ready Safaricom Daraja 3.0 integration for Node.js + TypeScript.

Supports **Paybill** and **Till (Buy Goods)** merchants out of the box, with persistence via PostgreSQL (Neon), structured logging, retries, rate limiting, and graceful shutdown.

---

## Table of Contents

- [Features](#features)
- [Architecture](#architecture)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Merchant Types (Paybill vs Till)](#merchant-types-paybill-vs-till)
- [API Endpoints](#api-endpoints)
- [Request Examples](#request-examples)
- [Callback Handling](#callback-handling)
- [Database](#database)
- [Error Handling](#error-handling)
- [Observability](#observability)
- [Production Checklist](#production-checklist)
- [Scripts](#scripts)
- [License](#license)

---

## Features

- **Daraja API coverage**: STK Push, STK Query, C2B, B2C, B2B, Transaction Status, Account Balance, Reversal, Dynamic QR, M-Pesa Ratiba, Pull Transactions, Bill Manager
- **Paybill + Till support**: `MPESA_MERCHANT_TYPE` drives `TransactionType`, `CommandID`, and `AccountReference`/`BillRefNumber` behavior
- **Strict validation**: Zod schemas at the HTTP boundary; config validated at boot
- **Persistence**: PostgreSQL (Neon-compatible) via `pg` with pooled connections
- **Callback integrity**: amount verification, idempotency via unique receipt, row-level locking
- **Reliability**: retries with exponential backoff + jitter on transient Daraja errors (5xx / 429)
- **Observability**: pino structured logs, request IDs, optional Prometheus/OTel hooks
- **Security**: helmet headers, secret redaction, rate limiting, unsigned-callback defenses
- **Operational readiness**: `/health`, `/ready`, graceful shutdown, `FOR UPDATE` locking on callbacks

---

## Architecture

```
┌─────────────┐     ┌──────────────┐     ┌───────────┐     ┌────────────┐
│   Routes    │────▶│  Controller  │────▶│  Service  │────▶│   Daraja   │
│ (Express)   │     │ (validation) │     │  (axios)  │     │    API     │
└─────────────┘     └──────┬───────┘     └─────┬─────┘     └────────────┘
                           │                   │
                           │                   ▼
                           │            ┌──────────────┐
                           └───────────▶│  Repository  │────▶ PostgreSQL
                                        │ (interface)  │      (Neon)
                                        └──────────────┘
```

```
src/
├── app.ts                        # Express app factory
├── server.ts                     # Entry point and graceful shutdown
├── config/
│   └── env.ts                    # Environment and startup validation
├── common/
│   ├── logger.ts                 # Shared pino logger
│   ├── errors.ts                 # Shared error hierarchy
│   └── middleware/
│       └── errorHandler.ts       # Final Express error handler
├── db/
│   ├── database.ts               # PostgreSQL pool factory
│   └── drizzle/
│       ├── 0000_numerous_marauders.sql
│       └── meta/
└── mpesa/
    ├── types.ts                  # Interfaces, config, DTOs
    ├── utils.ts                  # Phone, timestamp, password, retry
    ├── schema.ts                 # Zod validation schemas
    ├── repository.interface.ts   # IMpesaRepository contract
    ├── repository.ts             # PostgreSQL implementation
    ├── service.ts                # Daraja HTTP calls
    ├── controller.ts             # HTTP request handlers
    └── routes.ts                 # Express router
```

Each layer has one responsibility:

| Layer | Does | Does NOT |
|---|---|---|
| **Routes** | Wire paths, apply rate limiting | Contain logic |
| **Controller** | Parse/validate, format responses, catch errors | Call Daraja directly |
| **Service** | All Daraja HTTP calls, token caching, retries | Know about `req`/`res` |
| **Repository** | All SQL, row mapping, transactions | Know about Daraja |
| **Schema** | Field shape + types + phone normalization | Business logic |
| **Utils** | Pure functions (phone, timestamp, password, retry) | I/O |

---

## Requirements

- Node.js **≥ 20**
- PostgreSQL (Neon, Supabase, RDS, or self-hosted)
- Safaricom Daraja account (sandbox or production)
- HTTPS callback URL (production must be HTTPS)

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# Edit .env with your Daraja + DB credentials

# 3. Run the migration
npm run db:generate
npm run migrate

# 4. Start in dev mode
npm run dev

# 5. Check health
curl http://localhost:3000/ready
```

For production:

```bash
npm run build
npm start
```

---

## Configuration

All configuration comes from environment variables. The service validates required fields at boot — missing values throw `CONFIG_ERROR` immediately.

### Required (all APIs)

| Variable | Example | Description |
|---|---|---|
| `MPESA_CONSUMER_KEY` | `abc123...` | Daraja app Consumer Key |
| `MPESA_CONSUMER_SECRET` | `def456...` | Daraja app Consumer Secret |
| `MPESA_SHORTCODE` | `174379` | Daraja shortcode used for STK Push authentication |
| `MPESA_PASSKEY` | `bfb279f9...` | Lipa Na M-Pesa Online passkey |
| `APP_BASE_URL` | `https://app.example.com/api/m-payments` | Public API base URL; STK Push callback URL is generated as `${APP_BASE_URL}/callback` |
| `MPESA_ENV` | `sandbox` \| `production` | Controls base URL |
| `MPESA_MERCHANT_TYPE` | `PAYBILL` \| `TILL` | Drives request shape (see below) |
| `DATABASE_URL` | `postgres://user:pass@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=verify-full` | PostgreSQL connection string |

### Optional / Scenario-specific

| Variable | Required for | Description |
|---|---|---|
| `MPESA_INITIATOR_NAME` | B2C, B2B, Status, Balance, Reversal | Bulk Disbursement initiator |
| `MPESA_SECURITY_CREDENTIAL` | B2C, B2B, Status, Balance, Reversal | RSA-encrypted initiator password |
| `MPESA_BILL_MANAGER_APP_KEY` | Bill Manager invoices/cancellations/settings | `app_key` returned by Bill Manager opt-in |
| `MPESA_NOMINATED_NUMBER` | Pull Transactions registration | Safaricom MSISDN in Kenyan phone format |
| `MPESA_TILL_NUMBER` | `MPESA_MERCHANT_TYPE=TILL` | Till receiving number used as STK Push `PartyB` |
| `MPESA_PAYBILL_NUMBER` | `MPESA_MERCHANT_TYPE=PAYBILL` | Paybill receiving number used as STK Push `PartyB` |
| `PORT` | Always (default `3000`) | HTTP listen port |
| `LOG_LEVEL` | Always (default `info`) | `trace` \| `debug` \| `info` \| `warn` \| `error` \| `fatal` |

> **Note**: B2C/B2B/Status/Balance/Reversal **require a Bulk Disbursement account**. A standard Paybill or Till cannot call them. The service throws `CONFIG_ERROR` with an explanatory message if these credentials are missing when such endpoints are called.
>
> For production B2C, use the consumer key and secret for the production Daraja app
> that has B2C access enabled. A `401.002.01` response with “no apiproduct match
> found” indicates the app credentials do not have access to that API product;
> confirm B2C provisioning and that `MPESA_ENV` matches the credentials.

---

## Merchant Types (Paybill vs Till)

The `MPESA_MERCHANT_TYPE` env var controls how requests are shaped:

| Behavior | `PAYBILL` | `TILL` |
|---|---|---|
| STK Push `TransactionType` | `CustomerPayBillOnline` | `CustomerBuyGoodsOnline` |
| STK Push `AccountReference` | **Required** (e.g. `INV-001`) | **Must be empty** |
| STK Push `PartyB` | `MPESA_PAYBILL_NUMBER` | `MPESA_TILL_NUMBER` |
| C2B `CommandID` | `CustomerPayBillOnline` | `CustomerBuyGoodsOnline` |
| C2B `BillRefNumber` | **Required** | **Must be omitted** |
| Production approval type | Paybill shortcode | Till/Store number |

Set once at deploy time:

```bash
MPESA_MERCHANT_TYPE=PAYBILL   # or TILL
```

The service branches on this internally — callers always send the same request shape (except `accountReference` is optional in the input schema).

---

## API Endpoints

Base path: `/api/m-payments`

### STK Push (Lipa Na M-Pesa Online)

| Method | Path | Description |
|---|---|---|
| POST | `/stkpush` | Initiate payment prompt on customer's phone |
| POST | `/stkquery` | Query status of a previously-initiated STK Push |

### C2B

| Method | Path | Description |
|---|---|---|
| POST | `/c2b/register` | Register validation + confirmation URLs |
| POST | `/c2b/simulate` | Sandbox-only: simulate an inbound payment |

### B2C / B2B

| Method | Path | Description |
|---|---|---|
| POST | `/b2c/payment` | Payout to customer MSISDN (Bulk Disbursement required) |
| POST | `/b2c/batch` | Queue up to 50 sequential B2C payouts (Bulk Disbursement required) |
| GET | `/b2c/batch/:batchId` | Check batch processing and per-recipient results |
| POST | `/b2b/payment` | Payout to another business shortcode (Bulk Disbursement required) |

### Utilities

| Method | Path | Description |
|---|---|---|
| POST | `/transactionstatus` | Async transaction status lookup |
| POST | `/accountbalance` | Async account balance lookup |
| POST | `/reversal` | Reverse a completed transaction |
| POST | `/qrcode/generate` | Generate a scannable payment QR |

### M-Pesa Ratiba

| Method | Path | Description |
|---|---|---|
| POST | `/ratiba/standing-orders` | Create a standing order; completion arrives asynchronously |
| POST | `/ratiba/callback` | Receive standing-order processing results |

The service selects the Paybill or Till transaction type from
`MPESA_MERCHANT_TYPE` and generates `CustomStoId` when omitted. `startDate` and
`endDate` use `YYYYMMDD`; frequency values are `"1"` (one-off), `"2"` (daily),
`"3"` (weekly), `"4"` (bi-weekly), `"5"` (monthly), `"6"` (bi-monthly),
`"7"` (quarterly), `"8"` (half-yearly), and `"9"` (yearly).

### Pull Transactions

| Method | Path | Description |
|---|---|---|
| POST | `/pulltransactions/register` | One-time registration of the configured Paybill/Till |
| POST | `/pulltransactions/query` | Retrieve C2B transactions for a date range and offset |
| POST | `/pulltransactions/callback` | Receive registration callbacks |

Pull Transactions only returns C2B records and Safaricom makes them available
for a recent 48-hour period. Query requests require `startDate` and `endDate`
timestamps; `offset` defaults to `0`.

### Bill Manager

| Method | Path | Description |
|---|---|---|
| POST | `/billmanager/optin` | Onboard the configured shortcode and obtain `app_key` |
| POST | `/billmanager/invoices` | Create and send a single e-invoice |
| POST | `/billmanager/invoices/bulk` | Send up to 1000 e-invoices |
| POST | `/billmanager/invoices/cancel` | Cancel a single unpaid invoice |
| POST | `/billmanager/invoices/cancel-bulk` | Cancel multiple unpaid invoices |
| POST | `/billmanager/reconciliation` | Acknowledge a Bill Manager payment callback |
| POST | `/billmanager/optin/update` | Update Bill Manager organization settings |

The opt-in response includes an `app_key`. Set it as
`MPESA_BILL_MANAGER_APP_KEY` before calling invoice, reconciliation,
cancellation, or opt-in update endpoints. The service supplies the shortcode
and callback URL from configuration; callers should not send them.

### Callback

| Method | Path | Description |
|---|---|---|
| POST | `/callback` | STK Push callback receiver — always returns HTTP 200 |
| POST | `/billmanager/callback` | Receive Bill Manager payment notifications |
| POST | `/ratiba/callback` | M-Pesa Ratiba standing-order result callback |
| POST | `/pulltransactions/callback` | Pull Transactions registration callback |
| POST | `/c2b/confirmation` | C2B confirmation callback receiver — logs payload and returns HTTP 200 |
| POST | `/c2b/validation` | C2B validation callback receiver — accepts the transaction |
| POST | `/transactionstatus/result` | Transaction Status result callback receiver |
| POST | `/transactionstatus/timeout` | Transaction Status timeout callback receiver |
| POST | `/accountbalance/result` | Account Balance result callback receiver |
| POST | `/accountbalance/timeout` | Account Balance timeout callback receiver |
| POST | `/reversal/result` | Reversal result callback receiver |
| POST | `/reversal/timeout` | Reversal timeout callback receiver |

### API Test Checklist

Check an item after manually testing that endpoint.

- [x] `POST /api/m-payments/stkpush`
- [x] `POST /api/m-payments/stkquery`
- [x] `POST /api/m-payments/c2b/register`
- [x] `POST /api/m-payments/c2b/simulate`
- [x]`POST /api/m-payments/c2b/confirmation`
- [x]`POST /api/m-payments/c2b/validation`
- [ ] `POST /api/m-payments/b2c/payment` // Lacks the product access
- [ ] `POST /api/m-payments/b2b/payment`// Lacks the product access
- [x]`POST /api/m-payments/transactionstatus`
- [x] `POST /api/m-payments/accountbalance`
- [x] `POST /api/m-payments/reversal`
- [x] `POST /api/m-payments/qrcode/generate`
- [ ] `POST /api/m-payments/ratiba/standing-orders` // Lacks the product access
- [x] `POST /api/m-payments/pulltransactions/register` 
- [ ] `POST /api/m-payments/pulltransactions/query` // Lacks the product access
- [ ] `POST /api/m-payments/billmanager/optin` // Lacks the product access
- [ ] `POST /api/m-payments/billmanager/invoices` // Lacks the product access
- [ ] `POST /api/m-payments/billmanager/invoices/bulk` // Lacks the product access
- [ ] `POST /api/m-payments/billmanager/invoices/cancel` // Lacks the product access
- [ ] `POST /api/m-payments/billmanager/invoices/cancel-bulk` // Lacks the product access
- [ ] `POST /api/m-payments/billmanager/reconciliation` // Lacks the product access
- [ ] `POST /api/m-payments/billmanager/optin/update` // Lacks the product access
- [x] `GET /health`
- [x] `GET /ready`

Transaction Status `resultUrl` and `timeoutUrl` default to the public
`/api/m-payments/transactionstatus/result` and `/api/m-payments/transactionstatus/timeout`
endpoints generated from `APP_BASE_URL`. You can override either URL in the
request body. `identifierType` defaults to `"4"`; set it to `"2"` for Till
merchants. `remarks` defaults to `"Status query"`, so a request may contain
only `transactionId`.

For Account Balance callback logging, pass the public absolute URLs for
`/api/m-payments/accountbalance/result` and `/api/m-payments/accountbalance/timeout`
as `resultUrl` and `timeoutUrl`. The Account Balance API logs its request body,
the outbound Daraja request (excluding `SecurityCredential`), and Daraja's
immediate response. The callback routes log the full callback bodies.
When both callback URLs are omitted, they are generated from `APP_BASE_URL`;
in production, this base URL must use HTTPS. The request may then be `{}` and
defaults to `identifierType: "4"` and `remarks: "Balance check"`. Set
`identifierType` to `"2"` for Till merchants.

### Health (root paths, not under `/api/m-payments`)

| Method | Path | Description |
|---|---|---|
| GET | `/health` | Liveness — does not touch dependencies |
| GET | `/ready` | Readiness — includes DB reachability + merchantType |

---

## Request Examples

### STK Push — Paybill (`POST /api/m-payments/stkpush`)

```json
{
  "phone": "0712345678",
  "amount": 100,
  "accountReference": "INV-001",
  "transactionDesc": "Payment"
}
```

### STK Push — Till (`POST /api/m-payments/stkpush`)

```json
{
  "phone": "0712345678",
  "amount": 100
}
```

> `accountReference` is optional and defaults to an empty string; it is ignored for Till merchants.

### STK Query (`POST /api/m-payments/stkquery`)

```json
{
  "checkoutRequestId": "ws_CO_13012021093521236557"
}
```

### C2B Simulate — Till (`POST /api/m-payments/c2b/simulate`)

```json
{
  "shortCode": "600996",
  "commandId": "CustomerBuyGoodsOnline",
  "amount": 1,
  "msisdn": "254708374149",
  "billRefNumber": "null"
}
```

> For Till merchants, `billRefNumber` is omitted from the request sent to Safaricom.

### C2B Simulate — Paybill (`POST /api/m-payments/c2b/simulate`)

```json
{
  "shortCode": "600996",
  "commandId": "CustomerPayBillOnline",
  "amount": 1,
  "msisdn": "254708374149",
  "billRefNumber": "INV-001"
}
```

> Paybill simulation requires `billRefNumber`. The service chooses the C2B command based on `MPESA_MERCHANT_TYPE`.

### C2B Register URLs (`POST /api/m-payments/c2b/register`)

Callback URLs are generated from `APP_BASE_URL`; do not include them in the request:

```json
{
  "ShortCode": "600989",
  "ResponseType": "Completed"
}
```

The service registers `${APP_BASE_URL}/c2b/confirmation` and
`${APP_BASE_URL}/c2b/validation` with Daraja.

### Transaction Status (`POST /api/m-payments/transactionstatus`)

```json
{
  "transactionId": "ULJK16Q2AM",
  "identifierType": "4",
  "remarks": "Status query",
  "resultUrl": "https://app.example.com/api/m-payments/transactionstatus/result",
  "timeoutUrl": "https://app.example.com/api/m-payments/transactionstatus/timeout"
}
```

> `resultUrl` and `timeoutUrl` are optional when `APP_BASE_URL` is configured. `identifierType` defaults to `"4"`; set it to `"2"` for Till merchants. `remarks` defaults to `"Status query"`.

### Account Balance (`POST /api/m-payments/accountbalance`)

```json
{
  "identifierType": "4",
  "remarks": "Balance check",
  "resultUrl": "https://app.example.com/api/m-payments/accountbalance/result",
  "timeoutUrl": "https://app.example.com/api/m-payments/accountbalance/timeout"
}
```

> `resultUrl` and `timeoutUrl` can be omitted when `APP_BASE_URL` is configured. `identifierType` defaults to `"4"`; set it to `"2"` for Till merchants. `remarks` defaults to `"Balance check"`.

### Reversal (`POST /api/m-payments/reversal`)

```json
{
  "transactionId": "ULJK16Q2AM",
  "amount": 1,
  "remarks": "Customer refund"
}
```

> `remarks` is optional and defaults to `"Reversal"`.

### B2C

```bash
curl -X POST http://localhost:3000/api/m-payments/b2c/payment \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "254712345678",
    "amount": 5000,
    "commandId": "SalaryPayment",
    "remarks": "Monthly salary",
    "occasion": "December Salary"
  }'
```

> `resultUrl` and `timeoutUrl` are generated from `APP_BASE_URL`:
> `${APP_BASE_URL}/b2c/result` and `${APP_BASE_URL}/b2c/timeout`.
> They do not belong in the request body.

### B2C Batch

Submit a batch with a caller-generated UUID. The endpoint returns `202 Accepted`
and processes up to 50 payments sequentially. It continues when an individual
payment fails and persists each result. Reusing the same `batchId` with the same
payment list returns the existing batch instead of paying again; using that ID
with a different list returns `409 BATCH_ID_CONFLICT`.

```bash
curl -X POST http://localhost:3000/api/m-payments/b2c/batch \
  -H "Content-Type: application/json" \
  -d '{
    "batchId": "c0a8012e-7b6d-4c16-91a6-120c042a8734",
    "payments": [
      {
        "phone": "254712345678",
        "amount": 5000,
        "commandId": "SalaryPayment",
        "remarks": "Monthly salary",
        "occasion": "December Salary"
      },
      {
        "phone": "254701234567",
        "amount": 4200,
        "commandId": "SalaryPayment",
        "remarks": "Monthly salary",
        "occasion": "December Salary"
      }
    ]
  }'
```

Poll `GET /api/m-payments/b2c/batch/{batchId}` for status. `processed` counts
attempted recipients; each result uses its zero-based `index` to correspond to
the submitted `payments` array. `accepted` means Daraja accepted the request for
processing, not that the payout completed. `unknown` indicates an ambiguous
transport/server failure and must be reconciled before resubmitting to avoid
duplicate payments. B2C requests are not automatically retried after transient
errors because Daraja may have accepted the payout even if the response was
lost. Queued batches resume after a server restart; batches interrupted while
processing are not automatically replayed and may require reconciliation.

### Dynamic QR (`POST /api/m-payments/qrcode/generate`)

```json
{
  "merchantName": "MY SHOP",
  "refNo": "INV-2024-001",
  "amount": 500,
  "trxCode": "PB",
  "cpi": "174379",
  "size": "300"
}
```

> `trxCode` can be `"BG"`, `"WA"`, `"PB"`, `"SM"`, or `"SB"`; use `"PB"` for Paybill. `size` is optional and defaults to `"300"`.

### Ratiba Standing Order (`POST /api/m-payments/ratiba/standing-orders`)

```json
{
  "standingOrderName": "Monthly subscription",
  "phone": "0712345678",
  "amount": 500,
  "startDate": "20270101",
  "endDate": "20271201",
  "frequency": "5",
  "accountReference": "SUB-001",
  "transactionDesc": "Subscription"
}
```

`accountReference` is required for Paybill and omitted for Till. The API
responds asynchronously; final status is delivered to the generated Ratiba
callback URL.

### Pull Transactions (`POST /api/m-payments/pulltransactions/query`)

```json
{
  "startDate": "2026-12-18 10:00:00",
  "endDate": "2026-12-18 12:00:00",
  "offset": 0
}
```

Register the shortcode once first with
`POST /api/m-payments/pulltransactions/register`. Set
`MPESA_NOMINATED_NUMBER` in the server environment; the API request body is
empty:

```json
{}
```

The service builds the Safaricom registration body from `MPESA_SHORTCODE`,
`MPESA_NOMINATED_NUMBER`, and the configured callback URL.

### Bill Manager Invoice (`POST /api/m-payments/billmanager/invoices`)

```json
{
  "externalReference": "INV-2026-001",
  "billedFullName": "Jane Doe",
  "billedPhoneNumber": "0712345678",
  "billedPeriod": "December 2026",
  "invoiceName": "Monthly subscription",
  "dueDate": "2026-12-31",
  "accountReference": "SUB-001",
  "amount": 1500,
  "invoiceItems": [
    { "itemName": "Subscription", "amount": 1500 }
  ]
}
```

### Bill Manager opt-in (`POST /api/m-payments/billmanager/optin`)

```json
{
  "email": "billing@example.com",
  "officialContact": "0712345678",
  "sendReminders": "1"
}
```

`logo` is optional. The shortcode and callback URL are supplied from server
configuration. Save the returned `app_key` as `MPESA_BILL_MANAGER_APP_KEY`
before calling the other Bill Manager APIs.

### Bill Manager bulk invoices (`POST /api/m-payments/billmanager/invoices/bulk`)

The `invoices` array accepts the same invoice fields as the single-invoice
endpoint. It can contain up to 1000 invoices.

```json
{
  "invoices": [
    {
      "externalReference": "INV-2026-001",
      "billedFullName": "Jane Doe",
      "billedPhoneNumber": "0712345678",
      "billedPeriod": "December 2026",
      "invoiceName": "Monthly subscription",
      "dueDate": "2026-12-31",
      "accountReference": "SUB-001",
      "amount": 1500
    },
    {
      "externalReference": "INV-2026-002",
      "billedFullName": "John Smith",
      "billedPhoneNumber": "0722345678",
      "billedPeriod": "December 2026",
      "invoiceName": "Monthly subscription",
      "dueDate": "2026-12-31",
      "accountReference": "SUB-002",
      "amount": 1800
    }
  ]
}
```

### Cancel a Bill Manager invoice

`POST /api/m-payments/billmanager/invoices/cancel`:

```json
{
  "externalReference": "INV-2026-001"
}
```

`POST /api/m-payments/billmanager/invoices/cancel-bulk`:

```json
{
  "invoices": [
    { "externalReference": "INV-2026-001" },
    { "externalReference": "INV-2026-002" }
  ]
}
```

Only unpaid invoices can be cancelled.

### Update Bill Manager opt-in (`POST /api/m-payments/billmanager/optin/update`)

```json
{
  "email": "billing@example.com",
  "officialContact": "0712345678",
  "sendReminders": "0"
}
```

### Bill Manager payment callback (`POST /api/m-payments/billmanager/callback`)

Safaricom posts payment notifications to the configured callback URL. Example:

```json
{
  "transactionId": "RJB53MYR1N",
  "paidAmount": "1500",
  "msisdn": "254710119383",
  "dateCreated": "2026-12-19",
  "accountReference": "SUB-001",
  "shortCode": "600996"
}
```

After matching the notification to your invoice, acknowledge the payment using
`POST /api/m-payments/billmanager/reconciliation`:

```json
{
  "paymentDate": "2026-12-19",
  "paidAmount": 1500,
  "accountReference": "SUB-001",
  "transactionId": "RJB53MYR1N",
  "phoneNumber": "0712345678",
  "fullName": "Jane Doe",
  "invoiceName": "Monthly subscription",
  "externalReference": "INV-2026-001"
}
```

### Response Format

Success:

```json
{
  "success": true,
  "data": { ... },
  "message": "Optional human-readable message"
}
```

Error:

```json
{
  "success": false,
  "error": "VALIDATION_ERROR",
  "message": "Validation failed",
  "details": {
    "phone": ["Invalid Kenyan phone number"],
    "amount": ["Number must be greater than 0"]
  }
}
```

---

## Callback Handling

The callback route (`POST /api/m-payments/callback`) receives STK Push results from Safaricom.

### Key guarantees

| Guarantee | How it's enforced |
|---|---|
| **Always returns 200** | Even on validation failure, unknown checkout ID, amount mismatch, or DB error — otherwise Safaricom retries and can flood the endpoint |
| **Idempotent** | `mpesa_transactions.receipt_number` is UNIQUE; `ON CONFLICT DO NOTHING` prevents duplicate rows on callback retries |
| **Concurrency-safe** | `SELECT ... FOR UPDATE` on `mpesa_stk_requests` serializes concurrent callbacks for the same checkout ID |
| **Amount verified** | Callback `Amount` is compared against the persisted `stk_request.amount` before recording — defends against spoofed callbacks |
| **Unknown checkout IDs logged** | Callback for an unknown `CheckoutRequestID` is logged but still returns 200 |

### What gets recorded

On `ResultCode === 0` (success):

- `mpesa_stk_requests.status = 'success'`
- `mpesa_stk_requests.receipt_number = MpesaReceiptNumber`
- New row in `mpesa_transactions` with `receipt_number`, `amount`, `phone`, `account_reference`

On any non-zero `ResultCode`:

- `mpesa_stk_requests.status = 'failed'`
- `mpesa_stk_requests.result_code` and `result_desc` populated
- No transaction row created

### Reconciliation

If a callback is lost or delayed, call `POST /api/m-payments/stkquery` with the `CheckoutRequestID` — the service reconciles the persisted status based on Daraja's response.

---

## Database

### Schema

Three tables:

- **`mpesa_stk_requests`** — one row per STK Push initiation (pending → success/failed)
- **`mpesa_transactions`** — one row per successful payment (receipt as unique key)
- **`mpesa_api_operations`** — request and outcome history for every Daraja operation and inbound callback

See [`src/db/drizzle/`](src/db/drizzle) for the generated Drizzle migrations and schema metadata.
Operation history includes API payloads and may contain customer or payment information; restrict database access and apply an appropriate retention policy.

### Running migrations

```bash
npm run migrate
```

### Neon-specific notes

- Use the **pooled** connection string (hostname ends in `-pooler`)
- `sslmode=verify-full` is used in `DATABASE_URL` for full TLS certificate and hostname verification with Neon (avoiding the `pg` / `pg-connection-string` deprecation warning for `sslmode=require`)
- Idle connection errors are logged but do not crash the process (Neon scales compute to zero after idle)
- Pool defaults: `max: 10`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 10000`

### Swapping databases

The repository implements `IMpesaRepository` ([`repository.interface.ts`](src/mpesa/repository.interface.ts)). Provide any other class that satisfies the interface — the service and controller depend only on the interface, not the implementation.

---

## Error Handling

All errors extend `MpesaError`, which carries:

- `statusCode` — HTTP response status
- `errorCode` — machine-readable code (e.g. `VALIDATION_ERROR`, `DARAJA_API_ERROR`, `CONFIG_ERROR`)
- `retryable` — whether the retry layer should retry

### Error types

| Class | When thrown | HTTP status | Retryable |
|---|---|---|---|
| `ValidationError` | Zod validation fails | 400 | No |
| `DarajaApiError` | Daraja returns an error | Daraja's status | 5xx / 429 only |
| `AuthError` | OAuth token request fails | 401 | Yes |
| `ConfigError` | Missing/invalid config at boot | 500 | No |
| `RepositoryError` | DB operation fails | 500 | No |

### Retry behavior

`withRetry` retries up to 3 times with exponential backoff (250ms → 500ms → 1000ms, capped at 2s) plus jitter, only for errors with `retryable === true`.

`responseCode !== "0"` from STK Push is **not** retryable — it's an application-level rejection (e.g. wrong shortcode, insufficient funds), not a transient fault.

---

## Observability

### Logging

Structured JSON logs via pino. Secrets (`consumerKey`, `consumerSecret`, `passkey`, `securityCredential`, `authorization`) are redacted automatically.

Every request gets a `requestId` (from `X-Request-Id` header or generated) propagated to log lines.

```json
{
  "level": 30,
  "time": 1701234567890,
  "service": "mpesa",
  "reqId": "abc-123",
  "msg": "STK Push initiated",
  "operation": "stkPush",
  "durationMs": 412,
  "success": true
}
```

### Hooks

Pass `MpesaHooks` to `MpesaService` constructor to wire into Prometheus/OpenTelemetry:

```typescript
const service = new MpesaService(config, repository, {
  onRequest: (event) => {
    // event.operation, event.durationMs, event.success, event.errorCode, event.requestId
    metrics.histogram(event.operation, event.durationMs, event.success);
  },
  onCallback: (event) => {
    // event.checkoutRequestId, event.resultCode, event.amount, event.requestId
    metrics.counter("mpesa.callback", event.resultCode === 0 ? "success" : "failed");
  },
});
```

### Health checks

- **`GET /health`** — returns `200 {"status":"ok"}` immediately. Does not touch DB.
- **`GET /ready`** — returns `200` if DB is reachable, `503` otherwise. Reports `merchantType` for operational visibility.

---

## Production Checklist

Before going live:

- [ ] **Safaricom Go Live** — complete Go Live on `developer.safaricom.co.ke` (choose Paybill or Till shortcode, select Lipa Na M-Pesa Production + C2B v2)
- [ ] **Production credentials** — Consumer Key/Secret + Passkey (emailed after Go Live)
- [ ] **HTTPS callback URL** — enforce via nginx/ALB; `APP_BASE_URL` must use HTTPS and must not contain `mpesa`, `Safaricom`, `exe`, `cmd`, `sql`, or `query` (Safaricom rejects URLs containing these)
- [ ] **Callback IP allowlist** — Safaricom publishes callback IP ranges; whitelist them at your firewall
- [ ] **C2B URL registration** — one-time operation in Daraja Portal → Self Services → URL Management. Cannot be changed without deleting first.
- [ ] **Database backups** — Neon point-in-time recovery; verify restore procedure
- [ ] **Secrets manager** — use AWS Secrets Manager / Vault / Doppler instead of plain env vars for `securityCredential`
- [ ] **Metrics export** — connect `MpesaHooks` to Prometheus/OTel
- [ ] **Log aggregation** — ship JSON logs to CloudWatch/Datadog/Loki
- [ ] **Alerting** — alert on: `callback` non-200 (should never happen), high error rate on `stkpush`, DB pool errors
- [ ] **Rate limit tuning** — adjust limits in `routes.ts` for your traffic profile
- [ ] **Test credentials rotation** — document and practice rotating Consumer Secret and Initiator password

### Common pitfalls

- **"ResponseCode 0" ≠ paid** — STK Push success only means the prompt was queued. Actual payment comes via callback or `stkQuery`.
- **Till AccountReference must be empty** — sending a non-empty value to a Till endpoint causes Daraja to reject.
- **Callback signatures are absent** — Daraja callbacks are unsigned. Verify amount against your persisted request before releasing goods/services.
- **C2B register URL restrictions in sandbox** — ConfirmationURL and ValidationURL must not contain `mpesa`.

---

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start in dev mode (tsx watch, auto-reload) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run compiled `dist/server.js` |
| `npm run migrate` | Apply generated Drizzle migrations |
| `npm run db:generate` | Generate migrations from the Drizzle schema |
| `npm run db:push` | Push the Drizzle schema directly to PostgreSQL |
| `npm run typecheck` | Run `tsc --noEmit` without emitting |

---

## License

MIT

---

## Support

- **Daraja docs**: https://developer.safaricom.co.ke/docs
- **Daraja portal**: https://developer.safaricom.co.ke
- **M-Pesa Portal (orgs)**: https://org.ke.m-pesa.com

