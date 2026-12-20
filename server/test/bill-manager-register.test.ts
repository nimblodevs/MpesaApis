import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { MpesaService } from "../src/mpesa/service.js";
import type { MpesaConfig } from "../src/mpesa/types.js";
import {
    billManagerInvoiceSchema,
    billManagerOptInSchema,
} from "../src/mpesa/schema.js";
import type { IMpesaRepository } from "../src/mpesa/repository.interface.js";
import type { MpesaRepository } from "../src/mpesa/repository.js";

const config: MpesaConfig = {
    consumerKey: "consumer-key",
    consumerSecret: "consumer-secret",
    shortCode: "600996",
    merchantNumber: "600996",
    identifierType: "4",
    passkey: "passkey",
    initiatorName: "",
    securityCredential: "",
    billManagerAppKey: "bill-manager-app-key",
    publicApiBaseUrl: "https://mydomain.com/api/m-payments",
    environment: "sandbox",
    merchantType: "PAYBILL",
};

const invoice = {
    externalReference: "INV-2026-001",
    billedFullName: "Jane Doe",
    billedPhoneNumber: "0712345678",
    billedPeriod: "December 2026",
    invoiceName: "Monthly Subscription",
    dueDate: "2026-12-31",
    accountReference: "SUB-001",
    amount: 1500,
    invoiceItems: [{ itemName: "Subscription", amount: 1500 }],
};

describe("Bill Manager", () => {
    it("onboards using configured shortcode and callback URL", async () => {
        const service = new MpesaService(config, {
            recordApiOperation: vi.fn().mockResolvedValue(undefined),
        } as unknown as IMpesaRepository);
        const post = vi.fn().mockResolvedValue({
            data: { app_key: "returned-app-key", rescode: "200" },
            status: 200,
        });
        const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);

        Object.assign(service, {
            client: { post },
            tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
        });

        await service.billManagerOptIn(
            billManagerOptInSchema.parse({
                email: "billing@example.com",
                officialContact: "0712345678",
                sendReminders: "1",
            })
        );

        expect(post).toHaveBeenCalledWith(
            "https://sandbox.safaricom.co.ke/v1/billmanager-invoice/optin",
            {
                shortcode: "600996",
                email: "billing@example.com",
                officialContact: "0712345678",
                sendReminders: "1",
                callbackurl: "https://mydomain.com/api/m-payments/billmanager/callback",
            },
            { headers: { Authorization: "Bearer access-token" } }
        );
        expect(consoleLog).toHaveBeenCalledWith(
            "[MpesaService] billManagerOptIn request to Safaricom",
            {
                url: "https://sandbox.safaricom.co.ke/v1/billmanager-invoice/optin",
                body: {
                    shortcode: "600996",
                    email: "billing@example.com",
                    officialContact: "0712345678",
                    sendReminders: "1",
                    callbackurl:
                        "https://mydomain.com/api/m-payments/billmanager/callback",
                },
            }
        );
        consoleLog.mockRestore();
    });

    it("sends a single invoice with app_key and documented field names", async () => {
        const service = new MpesaService(config, {
            recordApiOperation: vi.fn().mockResolvedValue(undefined),
        } as unknown as IMpesaRepository);
        const post = vi.fn().mockResolvedValue({
            data: { resmsg: "Success", rescode: "200" },
            status: 200,
        });

        Object.assign(service, {
            client: { post },
            tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
        });

        await service.billManagerCreateInvoice(billManagerInvoiceSchema.parse(invoice));

        expect(post).toHaveBeenCalledWith(
            "https://sandbox.safaricom.co.ke/v1/billmanager-invoice/single-invoicing",
            {
                externalReference: "INV-2026-001",
                billedFullName: "Jane Doe",
                billedPhoneNumber: "0712345678",
                billedPeriod: "December 2026",
                invoiceName: "Monthly Subscription",
                dueDate: "2026-12-31",
                accountReference: "SUB-001",
                amount: "1500",
                invoiceItems: [{ itemName: "Subscription", amount: "1500" }],
            },
            {
                headers: {
                    Authorization: "Bearer access-token",
                    app_key: "bill-manager-app-key",
                },
            }
        );
    });

    it("rejects caller-supplied shortcode and callback URL for opt-in", () => {
        const parsed = billManagerOptInSchema.safeParse({
            email: "billing@example.com",
            officialContact: "0712345678",
            sendReminders: "1",
            shortcode: "600996",
            callbackurl: "https://caller.example/callback",
        });

        expect(parsed.success).toBe(false);
    });

    it("sends a payment reconciliation acknowledgment to Bill Manager", async () => {
        const service = new MpesaService(config, {
            recordApiOperation: vi.fn().mockResolvedValue(undefined),
        } as unknown as IMpesaRepository);
        const post = vi.fn().mockResolvedValue({
            data: { resmsg: "Success", rescode: "200" },
            status: 200,
        });

        Object.assign(service, {
            client: { post },
            tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
        });

        await service.billManagerReconcile({
            paymentDate: "2026-12-19",
            paidAmount: 1500,
            accountReference: "SUB-001",
            transactionId: "ABC123",
            phoneNumber: "0712345678",
            fullName: "Jane Doe",
            invoiceName: "Monthly Subscription",
            externalReference: "INV-2026-001",
        });

        expect(post).toHaveBeenCalledWith(
            "https://sandbox.safaricom.co.ke/v1/billmanager-invoice/reconciliation",
            {
                paymentDate: "2026-12-19",
                paidAmount: "1500",
                accountReference: "SUB-001",
                transactionId: "ABC123",
                phoneNumber: "0712345678",
                fullName: "Jane Doe",
                invoiceName: "Monthly Subscription",
                externalReference: "INV-2026-001",
            },
            {
                headers: {
                    Authorization: "Bearer access-token",
                    app_key: "bill-manager-app-key",
                },
            }
        );
    });

    it("accepts Bill Manager reconciliation callbacks", async () => {
        const recordApiOperation = vi.fn().mockResolvedValue(undefined);
        const { app } = buildApp(config, {
            recordApiOperation,
        } as unknown as MpesaRepository);

        const payload = {
            transactionId: "ABC123",
            paidAmount: "1500",
            accountReference: "SUB-001",
        };
        const response = await request(app)
            .post("/api/m-payments/billmanager/callback")
            .send(payload);

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ resmsg: "Success", rescode: "200" });
        expect(recordApiOperation).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: "billManagerCallback",
                requestPayload: payload,
                success: true,
            })
        );
    });
});
