import { describe, expect, it } from "vitest";
import { reversalSchema } from "../src/mpesa/schema.js";

describe("reversalSchema", () => {
    it("accepts transactionId, amount, and remarks", () => {
        expect(
            reversalSchema.parse({
                transactionId: "ULJK16Q2AM",
                amount: 1,
                remarks: "Customer refund",
            })
        ).toEqual({
            transactionId: "ULJK16Q2AM",
            amount: 1,
            remarks: "Customer refund",
        });
    });

    it("defaults remarks", () => {
        expect(
            reversalSchema.parse({
                transactionId: "ULJK16Q2AM",
                amount: 1,
            }).remarks
        ).toBe("Reversal");
    });

    it("rejects legacy reversal fields", () => {
        expect(
            reversalSchema.safeParse({
                transactionId: "ULJK16Q2AM",
                amount: 1,
                receiverPhone: "254700000000",
            }).success
        ).toBe(false);
    });
});
