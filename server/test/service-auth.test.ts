import { afterEach, describe, expect, it, vi } from "vitest";
import { MpesaService } from "../src/mpesa/service.js";
import type { MpesaConfig } from "../src/mpesa/types.js";
import { logger } from "../src/common/logger.js";
import type { IMpesaRepository } from "../src/mpesa/repository.interface.js";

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
    environment: "production",
    merchantType: "PAYBILL",
};

afterEach(() => {
    vi.restoreAllMocks();
});

describe("OAuth error logging", () => {
    it("does not log Axios request headers and does not retry rejected credentials", async () => {
        const credential = "Basic credential-sentinel";
        const axiosError = Object.assign(new Error("Unauthorized"), {
            isAxiosError: true,
            code: "ERR_BAD_REQUEST",
            config: { headers: { Authorization: credential } },
            response: {
                status: 401,
                data: { errorMessage: "Invalid client credentials" },
            },
        });
        const get = vi.fn().mockRejectedValue(axiosError);
        const repository: IMpesaRepository = {
            recordApiOperation: vi.fn().mockResolvedValue(undefined),
        } as unknown as IMpesaRepository;
        const service = new MpesaService(config, repository);
        const loggerError = vi.spyOn(logger, "error").mockImplementation(() => undefined);
        const consoleLog = vi.spyOn(console, "log").mockImplementation(() => undefined);

        Object.assign(service, {
            client: { get },
        });

        await expect(
            service.billManagerOptIn({
                email: "billing@example.com",
                officialContact: "0712345678",
                sendReminders: "1",
            })
        ).rejects.toThrow("Invalid client credentials");

        expect(get).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(loggerError.mock.calls)).not.toContain(credential);
        expect(JSON.stringify(consoleLog.mock.calls)).not.toContain(credential);
    });
});
