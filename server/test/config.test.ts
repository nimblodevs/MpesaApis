import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    loadConfig,
    loadNodeEnv,
    loadPort,
} from "../src/config/env.js";

const originalPort = process.env.PORT;
const originalNodeEnv = process.env.NODE_ENV;
const originalAppBaseUrl = process.env.APP_BASE_URL;
const originalConsumerKey = process.env.MPESA_CONSUMER_KEY;
const originalConsumerSecret = process.env.MPESA_CONSUMER_SECRET;
const originalShortCode = process.env.MPESA_SHORTCODE;
const originalPasskey = process.env.MPESA_PASSKEY;
const originalMerchantType = process.env.MPESA_MERCHANT_TYPE;
const originalMerchantEnvironment = process.env.MPESA_ENV;
const originalTillNumber = process.env.MPESA_TILL_NUMBER;
const originalPaybillNumber = process.env.MPESA_PAYBILL_NUMBER;
const originalNominatedNumber = process.env.MPESA_NOMINATED_NUMBER;

afterEach(() => {
    if (originalPort === undefined) delete process.env.PORT;
    else process.env.PORT = originalPort;

    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;

    if (originalAppBaseUrl === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = originalAppBaseUrl;

    if (originalConsumerKey === undefined) delete process.env.MPESA_CONSUMER_KEY;
    else process.env.MPESA_CONSUMER_KEY = originalConsumerKey;

    if (originalConsumerSecret === undefined) delete process.env.MPESA_CONSUMER_SECRET;
    else process.env.MPESA_CONSUMER_SECRET = originalConsumerSecret;

    if (originalShortCode === undefined) delete process.env.MPESA_SHORTCODE;
    else process.env.MPESA_SHORTCODE = originalShortCode;

    if (originalPasskey === undefined) delete process.env.MPESA_PASSKEY;
    else process.env.MPESA_PASSKEY = originalPasskey;

    if (originalMerchantType === undefined) delete process.env.MPESA_MERCHANT_TYPE;
    else process.env.MPESA_MERCHANT_TYPE = originalMerchantType;

    if (originalMerchantEnvironment === undefined) delete process.env.MPESA_ENV;
    else process.env.MPESA_ENV = originalMerchantEnvironment;

    if (originalTillNumber === undefined) delete process.env.MPESA_TILL_NUMBER;
    else process.env.MPESA_TILL_NUMBER = originalTillNumber;

    if (originalPaybillNumber === undefined) delete process.env.MPESA_PAYBILL_NUMBER;
    else process.env.MPESA_PAYBILL_NUMBER = originalPaybillNumber;

    if (originalNominatedNumber === undefined) delete process.env.MPESA_NOMINATED_NUMBER;
    else process.env.MPESA_NOMINATED_NUMBER = originalNominatedNumber;
});

describe("loadPort", () => {
    it("uses port 3000 by default", () => {
        delete process.env.PORT;
        expect(loadPort()).toBe(3000);
    });

    it("rejects an invalid port", () => {
        process.env.PORT = "not-a-port";
        expect(() => loadPort()).toThrow("PORT");
    });
});

describe("loadNodeEnv", () => {
    it("defaults to development when unset", () => {
        delete process.env.NODE_ENV;
        expect(loadNodeEnv()).toBe("development");
    });

    it.each(["development", "test", "production"] as const)(
        "accepts %s",
        (env) => {
            process.env.NODE_ENV = env;
            expect(loadNodeEnv()).toBe(env);
        }
    );

    it("rejects an invalid NODE_ENV", () => {
        process.env.NODE_ENV = "staging";
        expect(() => loadNodeEnv()).toThrow("NODE_ENV");
    });
});

describe("loadConfig", () => {
    beforeEach(() => {
        process.env.MPESA_CONSUMER_KEY = "consumer-key";
        process.env.MPESA_CONSUMER_SECRET = "consumer-secret";
        process.env.MPESA_SHORTCODE = "shortcode";
        process.env.MPESA_PASSKEY = "passkey";
        process.env.MPESA_ENV = "sandbox";
        process.env.APP_BASE_URL = "https://example.com/api/m-payments";
        process.env.MPESA_TILL_NUMBER = "9838231";
        process.env.MPESA_PAYBILL_NUMBER = "7911728";
        process.env.MPESA_NOMINATED_NUMBER = "254708374149";
    });

    it("uses the Till number while preserving the shortcode", () => {
        process.env.MPESA_MERCHANT_TYPE = "TILL";

        const config = loadConfig();

        expect(config.shortCode).toBe("shortcode");
        expect(config.merchantNumber).toBe("9838231");
        expect(config.identifierType).toBe("2");
        expect(config.publicApiBaseUrl).toBe(
            "https://example.com/api/m-payments"
        );
    });

    it("uses the Paybill number while preserving the shortcode", () => {
        process.env.MPESA_MERCHANT_TYPE = "PAYBILL";

        const config = loadConfig();

        expect(config.shortCode).toBe("shortcode");
        expect(config.merchantNumber).toBe("7911728");
        expect(config.identifierType).toBe("4");
    });

    it("loads the Pull Transactions nominated number", () => {
        expect(loadConfig().pullTransactionsNominatedNumber).toBe("254708374149");
    });

    it("requires the selected merchant number", () => {
        process.env.MPESA_MERCHANT_TYPE = "TILL";
        delete process.env.MPESA_TILL_NUMBER;

        expect(() => loadConfig()).toThrow("MPESA_TILL_NUMBER");
    });

    it("requires HTTPS for APP_BASE_URL in production", () => {
        process.env.MPESA_ENV = "production";
        process.env.APP_BASE_URL = "http://example.com/api/m-payments";

        expect(() => loadConfig()).toThrow("APP_BASE_URL must use HTTPS");
    });

    it("normalizes trailing slashes on APP_BASE_URL", () => {
        process.env.APP_BASE_URL = "https://example.com/api/m-payments///";
        expect(loadConfig().publicApiBaseUrl).toBe(
            "https://example.com/api/m-payments"
        );
    });

    it("requires APP_BASE_URL", () => {
        delete process.env.APP_BASE_URL;
        expect(() => loadConfig()).toThrow("APP_BASE_URL is required");
    });
});
