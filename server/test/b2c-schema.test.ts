import { describe, expect, it } from "vitest";
import { b2cSchema } from "../src/mpesa/schema.js";

describe("b2cSchema", () => {
    it("accepts a payout request without callback URLs", () => {
        expect(
            b2cSchema.parse({
                phone: "254712345678",
                amount: 5000,
                commandId: "SalaryPayment",
                remarks: "Monthly salary",
                occasion: "December Salary",
                resultUrl: "https://client.example.com/result",
                timeoutUrl: "https://client.example.com/timeout",
            })
        ).toEqual({
            phone: "254712345678",
            amount: 5000,
            commandId: "SalaryPayment",
            remarks: "Monthly salary",
            occasion: "December Salary",
        });
    });
});
