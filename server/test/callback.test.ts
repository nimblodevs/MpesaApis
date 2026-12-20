import { describe, expect, it } from "vitest";
import { callbackSchema } from "../src/mpesa/schema.js";

describe("callbackSchema", () => {
    it("accepts metadata items without a Value", () => {
        const payload = {
            Body: {
                stkCallback: {
                    MerchantRequestID: "merchant-request-id",
                    CheckoutRequestID: "checkout-request-id",
                    ResultCode: 0,
                    ResultDesc: "The service request is processed successfully.",
                    CallbackMetadata: {
                        Item: [
                            { Name: "Amount", Value: 1 },
                            { Name: "MpesaReceiptNumber", Value: "ULJK16PZC6" },
                            { Name: "Balance" },
                            { Name: "TransactionDate", Value: 20261219102705 },
                            { Name: "PhoneNumber", Value: 254701373925 },
                        ],
                    },
                },
            },
        };

        const parsed = callbackSchema.safeParse(payload);

        expect(parsed.success).toBe(true);
    });
});
