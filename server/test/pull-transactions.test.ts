import { afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { MpesaService } from "../src/mpesa/service.js";
import type { MpesaConfig } from "../src/mpesa/types.js";
import {
    pullTransactionsQuerySchema,
    pullTransactionsRegisterSchema,
} from "../src/mpesa/schema.js";
import type { IMpesaRepository } from "../src/mpesa/repository.interface.js";
import type { MpesaRepository } from "../src/mpesa/repository.js";

const config: MpesaConfig = {
    consumerKey: "consumer-key",
    consumerSecret: "consumer-secret",
    shortCode: "600996",
    merchantNumber: "123456",
    pullTransactionsNominatedNumber: "0712345678",
    identifierType: "2",
    passkey: "passkey",
    initiatorName: "",
    securityCredential: "",
    publicApiBaseUrl: "https://mydomain.com/api/m-payments",
    environment: "sandbox",
    merchantType: "TILL",
};

const createService = (post: ReturnType<typeof vi.fn>): MpesaService => {
    const service = new MpesaService(config, {
        recordApiOperation: vi.fn().mockResolvedValue(undefined),
    } as unknown as IMpesaRepository);

    Object.assign(service, {
        client: { post },
        tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
    });
    return service;
};

afterEach(() => {
    vi.restoreAllMocks();
});

describe("Pull Transactions", () => {
    it("registers the configured shortcode and normalized nominated number", async () => {
        const post = vi.fn().mockResolvedValue({
            data: { ResponseStatus: "1000" },
            status: 200,
        });
        const service = createService(post);
        const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);

        pullTransactionsRegisterSchema.parse({});
        await service.pullTransactionsRegister();

        expect(post).toHaveBeenCalledWith(
            "https://sandbox.safaricom.co.ke/pulltransactions/v1/register",
            {
                ShortCode: "600996",
                RequestType: "Pull",
                NominatedNumber: "254712345678",
                CallBackURL:
                    "https://mydomain.com/api/m-payments/pulltransactions/callback",
            },
            { headers: { Authorization: "Bearer access-token" } }
        );
        expect(consoleLog).toHaveBeenCalledWith(
            "[MpesaService] pullTransactionsRegister request to Safaricom",
            {
                url: "https://sandbox.safaricom.co.ke/pulltransactions/v1/register",
                body: {
                    ShortCode: "600996",
                    RequestType: "Pull",
                    NominatedNumber: "254712345678",
                    CallBackURL:
                        "https://mydomain.com/api/m-payments/pulltransactions/callback",
                },
            }
        );
        expect(consoleLog).toHaveBeenCalledWith(
            "[MpesaService] pullTransactionsRegister response from Safaricom",
            { status: 200, data: { ResponseStatus: "1000" } }
        );
    });

    it("requires an empty request body for registration", () => {
        expect(pullTransactionsRegisterSchema.safeParse({}).success).toBe(true);
        expect(
            pullTransactionsRegisterSchema.safeParse({
                nominatedNumber: "0712345678",
            }).success
        ).toBe(false);
    });

    it("requires MPESA_NOMINATED_NUMBER configuration before registration", async () => {
        const post = vi.fn();
        const service = new MpesaService(
            { ...config, pullTransactionsNominatedNumber: undefined },
            {
                recordApiOperation: vi.fn().mockResolvedValue(undefined),
            } as unknown as IMpesaRepository
        );
        Object.assign(service, {
            client: { post },
            tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
        });

        await expect(service.pullTransactionsRegister()).rejects.toThrow(
            "MPESA_NOMINATED_NUMBER is required"
        );
        expect(post).not.toHaveBeenCalled();
    });

    it("queries transaction periods using the documented offset field", async () => {
        const post = vi.fn().mockResolvedValue({
            data: { ResponseCode: "1000", Response: [[]] },
            status: 200,
        });
        const service = createService(post);
        const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);

        await service.pullTransactionsQuery(
            pullTransactionsQuerySchema.parse({
                startDate: "2026-12-18 10:00:00",
                endDate: "2026-12-18 12:00:00",
                offset: 100,
            })
        );

        expect(post).toHaveBeenCalledWith(
            "https://sandbox.safaricom.co.ke/pulltransactions/v1/query",
            {
                ShortCode: "123456",
                StartDate: "2026-12-18 10:00:00",
                EndDate: "2026-12-18 12:00:00",
                OffSetValue: "100",
            },
            { headers: { Authorization: "Bearer access-token" } }
        );
        expect(consoleLog).toHaveBeenCalledWith(
            "[MpesaService] pullTransactionsQuery request to Safaricom",
            {
                url: "https://sandbox.safaricom.co.ke/pulltransactions/v1/query",
                body: {
                    ShortCode: "123456",
                    StartDate: "2026-12-18 10:00:00",
                    EndDate: "2026-12-18 12:00:00",
                    OffSetValue: "100",
                },
            }
        );
        expect(consoleLog).toHaveBeenCalledWith(
            "[MpesaService] pullTransactionsQuery response from Safaricom",
            {
                status: 200,
                data: { ResponseCode: "1000", Response: [[]] },
            }
        );
    });

    it("rejects a reversed date range and negative offset", () => {
        expect(
            pullTransactionsQuerySchema.safeParse({
                startDate: "2026-12-18 12:00:00",
                endDate: "2026-12-18 10:00:00",
            }).success
        ).toBe(false);
        expect(
            pullTransactionsQuerySchema.safeParse({
                startDate: "2026-12-18 10:00:00",
                endDate: "2026-12-18 12:00:00",
                offset: -1,
            }).success
        ).toBe(false);
    });

    it("accepts and records the Pull Transactions registration callback", async () => {
        const recordApiOperation = vi.fn().mockResolvedValue(undefined);
        const { app } = buildApp(config, {
            recordApiOperation,
        } as unknown as MpesaRepository);
        const payload = { ResponseStatus: "1000", ShortCode: "123456" };

        const response = await request(app)
            .post("/api/m-payments/pulltransactions/callback")
            .send(payload);

        expect(response.status).toBe(200);
        expect(recordApiOperation).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: "pullTransactionsCallback",
                requestPayload: payload,
                success: true,
            })
        );
    });
});
