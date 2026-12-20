import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import type { MpesaConfig } from "../src/mpesa/types.js";
import type { MpesaRepository } from "../src/mpesa/repository.js";

const config: MpesaConfig = {
    consumerKey: "consumer-key",
    consumerSecret: "consumer-secret",
    shortCode: "600996",
    merchantNumber: "600996",
    identifierType: "4",
    passkey: "passkey",
    initiatorName: "initiator",
    securityCredential: "credential",
    publicApiBaseUrl: "https://mydomain.com/api/m-payments",
    environment: "sandbox",
    merchantType: "PAYBILL",
};

const batchId = "c0a8012e-7b6d-4c16-91a6-120c042a8734";
const body = {
    batchId,
    payments: [
        {
            phone: "0712345678",
            amount: 100,
            commandId: "SalaryPayment",
            remarks: "Monthly salary",
        },
    ],
};

describe("B2C batch routes", () => {
    it("accepts a batch asynchronously and queues normalized payment data", async () => {
        const createB2cBatch = vi.fn().mockImplementation(async (input) => ({
            created: true,
            batch: {
                batchId: input.batchId,
                requestHash: input.requestHash,
                requestPayload: input.requestPayload,
                status: "queued",
                total: input.total,
                processed: 0,
                results: [],
                createdAt: "2026-12-19T00:00:00.000Z",
                updatedAt: "2026-12-19T00:00:00.000Z",
            },
        }));
        const repository = {
            recordApiOperation: vi.fn(),
            createB2cBatch,
        } as unknown as MpesaRepository;
        const { app, service } = buildApp(config, repository);
        const processB2cBatch = vi.fn().mockResolvedValue(undefined);
        Object.assign(service, { processB2cBatch });

        const response = await request(app)
            .post("/api/m-payments/b2c/batch")
            .send(body);

        expect(response.status).toBe(202);
        expect(response.body.data).toMatchObject({
            batchId,
            status: "queued",
            total: 1,
            processed: 0,
        });
        expect(createB2cBatch).toHaveBeenCalledWith(
            expect.objectContaining({
                batchId,
                total: 1,
                requestPayload: {
                    payments: [
                        {
                            phone: "254712345678",
                            amount: 100,
                            commandId: "SalaryPayment",
                            remarks: "Monthly salary",
                        },
                    ],
                },
            })
        );

        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(processB2cBatch).toHaveBeenCalledWith(
            batchId,
            expect.arrayContaining([
                expect.objectContaining({ phone: "254712345678" }),
            ])
        );
    });

    it("rejects reuse of a batchId with a different payload", async () => {
        const repository = {
            recordApiOperation: vi.fn(),
            createB2cBatch: vi.fn().mockResolvedValue({
                created: false,
                batch: {
                    batchId,
                    requestHash: "different-payload-hash",
                    requestPayload: { payments: [] },
                    status: "queued",
                    total: 1,
                    processed: 0,
                    results: [],
                    createdAt: "2026-12-19T00:00:00.000Z",
                    updatedAt: "2026-12-19T00:00:00.000Z",
                },
            }),
        } as unknown as MpesaRepository;
        const { app } = buildApp(config, repository);

        const response = await request(app)
            .post("/api/m-payments/b2c/batch")
            .send(body);

        expect(response.status).toBe(409);
        expect(response.body.error).toBe("BATCH_ID_CONFLICT");
    });
});
