import { describe, expect, it } from "vitest";
import {
    createTransactionStatusSchema,
    transactionStatusSchema,
} from "../src/mpesa/schema.js";

describe("transactionStatusSchema", () => {
    it("defaults identifierType and remarks when only transactionId is supplied", () => {
        expect(transactionStatusSchema.parse({ transactionId: "ULJK16Q2AM" })).toEqual({
            transactionId: "ULJK16Q2AM",
            identifierType: "4",
            remarks: "Status query",
        });
    });

    it("uses the configured Till identifier type", () => {
        expect(
            createTransactionStatusSchema("2").parse({
                transactionId: "ULJK16Q2AM",
            }).identifierType
        ).toBe("2");
    });

    it("uses the configured Paybill identifier type", () => {
        expect(
            createTransactionStatusSchema("4").parse({
                transactionId: "ULJK16Q2AM",
            }).identifierType
        ).toBe("4");
    });
});
