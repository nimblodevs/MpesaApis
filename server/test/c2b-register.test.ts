import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { buildApp } from "../src/app.js";
import { MpesaService } from "../src/mpesa/service.js";
import type { MpesaConfig } from "../src/mpesa/types.js";
import { c2bRegisterSchema } from "../src/mpesa/schema.js";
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

describe("C2B URL registration", () => {
    it("builds callback URLs from the configured public API base URL", async () => {
        const recordApiOperation = vi.fn().mockResolvedValue(undefined);
        const service = new MpesaService(config, {
            recordApiOperation,
        } as unknown as IMpesaRepository);
        const post = vi.fn().mockResolvedValue({
            data: { ResponseDescription: "Success" },
            status: 200,
        });

        Object.assign(service, {
            client: { post },
            tokenCache: { token: "access-token", expiry: Date.now() + 60_000 },
        });

        await service.c2bRegister(c2bRegisterSchema.parse({ ShortCode: "600996" }));

        expect(post).toHaveBeenCalledWith(
            "https://sandbox.safaricom.co.ke/mpesa/c2b/v2/registerurl",
            {
                ShortCode: "600996",
                ResponseType: "Completed",
                ConfirmationURL: "https://mydomain.com/api/m-payments/c2b/confirmation",
                ValidationURL: "https://mydomain.com/api/m-payments/c2b/validation",
            },
            { headers: { Authorization: "Bearer access-token" } }
        );
        expect(recordApiOperation).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: "c2bRegister",
                requestPayload: expect.objectContaining({ ShortCode: "600996" }),
                responsePayload: { ResponseDescription: "Success" },
                success: true,
            })
        );
    });

    it("rejects callback URLs in the client request body", () => {
        const parsed = c2bRegisterSchema.safeParse({
            ShortCode: "600996",
            ResponseType: "Completed",
            ConfirmationURL: "https://caller.example/confirmation",
            ValidationURL: "https://caller.example/validation",
        });

        expect(parsed.success).toBe(false);
    });

    it("serves the generated validation callback URL with an acceptance response", async () => {
        const recordApiOperation = vi.fn().mockResolvedValue(undefined);
        const { app } = buildApp(config, {
            recordApiOperation,
        } as unknown as MpesaRepository);

        const response = await request(app)
            .post("/api/m-payments/c2b/validation")
            .send({ TransID: "ABC123" });

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ResultCode: 0, ResultDesc: "Accepted" });
        expect(recordApiOperation).toHaveBeenCalledWith(
            expect.objectContaining({
                operation: "c2bValidationCallback",
                requestPayload: { TransID: "ABC123" },
                success: true,
            })
        );
    });
});
