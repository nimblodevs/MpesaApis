import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { MpesaService } from "../src/mpesa/service.js";
import type { MpesaConfig } from "../src/mpesa/types.js";
import { ratibaCreateSchema } from "../src/mpesa/schema.js";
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
    publicApiBaseUrl: "https://mydomain.com/api/m-payments",
    environment: "sandbox",
    merchantType: "PAYBILL",
};

const standingOrder = {
    standingOrderName: "Monthly subscription",
    phone: "0712345678",
    amount: 500,
    startDate: "20270101",
    endDate: "20271201",
    frequency: "5" as const,
    customStoId: "bae4ef32-3fb1-4998-988b-0063884a3d80",
    accountReference: "SUB-001",
    transactionDesc: "Subscription",
};

describe("M-Pesa Ratiba", () => {
    it("builds the documented standing-order request and callback URL", async () => {
        const service = new MpesaService(config, {
            recordApiOperation: vi.fn().mockResolvedValue(undefined),
        } as unknown as IMpesaRepository);
        const post = vi.fn().mockResolvedValue({
            data: { ResponseHeader: { responseCode: "200" } },
            status: 200,
        });

        Object.assign(service, {
            client: { post },
            tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
        });

        await service.ratibaCreate(ratibaCreateSchema.parse(standingOrder));

        expect(post).toHaveBeenCalledWith(
            "https://sandbox.safaricom.co.ke/standingorder/v1/createStandingOrderExternal",
            {
                StandingOrderName: "Monthly subscription",
                ReceiverPartyIdentifierType: "4",
                TransactionType: "Standing Order Pay Bill External Third Party",
                BusinessShortCode: "600996",
                PartyA: "254712345678",
                Amount: "500",
                StartDate: "20270101",
                EndDate: "20271201",
                Frequency: "5",
                CustomStoId: standingOrder.customStoId,
                TransactionDesc: "Subscription",
                CallBackURL: "https://mydomain.com/api/m-payments/ratiba/callback",
                AccountReference: "SUB-001",
            },
            { headers: { Authorization: "Bearer access-token" } }
        );
    });

    it("omits Paybill-only account reference for a Till order", async () => {
        const tillConfig = {
            ...config,
            merchantNumber: "123456",
            identifierType: "2" as const,
            merchantType: "TILL" as const,
        };
        const service = new MpesaService(tillConfig, {
            recordApiOperation: vi.fn().mockResolvedValue(undefined),
        } as unknown as IMpesaRepository);
        const post = vi.fn().mockResolvedValue({ data: {}, status: 200 });

        Object.assign(service, {
            client: { post },
            tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
        });

        await service.ratibaCreate(
            ratibaCreateSchema.parse({
                ...standingOrder,
                accountReference: undefined,
            })
        );

        expect(post.mock.calls[0][1]).toMatchObject({
            ReceiverPartyIdentifierType: "2",
            TransactionType: "Standing Order Pay Merchant External Third Party",
            BusinessShortCode: "123456",
        });
        expect(post.mock.calls[0][1]).not.toHaveProperty("AccountReference");
    });

    it("rejects invalid date order and frequency values", () => {
        expect(
            ratibaCreateSchema.safeParse({
                ...standingOrder,
                startDate: "20270230",
            }).success
        ).toBe(false);
        expect(
            ratibaCreateSchema.safeParse({
                ...standingOrder,
                endDate: "20261231",
            }).success
        ).toBe(false);
        expect(
            ratibaCreateSchema.safeParse({
                ...standingOrder,
                frequency: "10",
            }).success
        ).toBe(false);
    });

    it("requires HTTPS for the asynchronous result callback", async () => {
        const service = new MpesaService(
            { ...config, publicApiBaseUrl: "http://mydomain.com/api/m-payments" },
            {
                recordApiOperation: vi.fn().mockResolvedValue(undefined),
            } as unknown as IMpesaRepository
        );
        const post = vi.fn();

        Object.assign(service, {
            client: { post },
            tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
        });

        await expect(
            service.ratibaCreate(ratibaCreateSchema.parse(standingOrder))
        ).rejects.toThrow("APP_BASE_URL must use HTTPS");
        expect(post).not.toHaveBeenCalled();
    });

    it("accepts and records the asynchronous Ratiba result callback", async () => {
        const recordApiOperation = vi.fn().mockResolvedValue(undefined);
        const { app } = buildApp(config, {
            recordApiOperation,
        } as unknown as MpesaRepository);
        const payload = {
            ResponseHeader: { responseCode: "0" },
            ResponseBody: { responseData: [] },
        };

        const response = await request(app)
            .post("/api/m-payments/ratiba/callback")
            .send(payload);

        expect(response.status).toBe(200);
        expect(recordApiOperation).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: "ratibaCallback",
                requestPayload: payload,
                success: true,
            })
        );
    });
});
