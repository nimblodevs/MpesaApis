import { describe, expect, it } from "vitest";
import { b2cBatchSchema } from "../src/mpesa/schema.js";

const payment = {
    phone: "0712345678",
    amount: 100,
    commandId: "SalaryPayment" as const,
    remarks: "Monthly salary",
};

describe("b2cBatchSchema", () => {
    it("validates a UUID batch and normalizes each recipient phone", () => {
        expect(
            b2cBatchSchema.parse({
                batchId: "c0a8012e-7b6d-4c16-91a6-120c042a8734",
                payments: [payment],
            })
        ).toEqual({
            batchId: "c0a8012e-7b6d-4c16-91a6-120c042a8734",
            payments: [{ ...payment, phone: "254712345678" }],
        });
    });

    it("rejects batches over the 50-recipient limit", () => {
        expect(
            b2cBatchSchema.safeParse({
                batchId: "c0a8012e-7b6d-4c16-91a6-120c042a8734",
                payments: Array.from({ length: 51 }, () => payment),
            }).success
        ).toBe(false);
    });
});
