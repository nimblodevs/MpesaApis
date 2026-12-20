import { describe, expect, it } from "vitest";
import {
    accountBalanceSchema,
    createAccountBalanceSchema,
} from "../src/mpesa/schema.js";

describe("accountBalanceSchema", () => {
    it("defaults the identifier type and remarks", () => {
        expect(
            accountBalanceSchema.parse({
                resultUrl: "https://example.com/result",
                timeoutUrl: "https://example.com/timeout",
            })
        ).toEqual({
            identifierType: "4",
            remarks: "Balance check",
            resultUrl: "https://example.com/result",
            timeoutUrl: "https://example.com/timeout",
        });
    });

    it("accepts the Till identifier type", () => {
        expect(
            accountBalanceSchema.parse({
                identifierType: "2",
                resultUrl: "https://example.com/result",
                timeoutUrl: "https://example.com/timeout",
            }).identifierType
        ).toBe("2");
    });

    it("defaults the identifier type to Till for Till merchants", () => {
        expect(
            createAccountBalanceSchema("2").parse({
                resultUrl: "https://example.com/result",
                timeoutUrl: "https://example.com/timeout",
            }).identifierType
        ).toBe("2");
    });
});
