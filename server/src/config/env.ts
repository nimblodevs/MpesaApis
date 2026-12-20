import "dotenv/config";
import { ConfigError } from "../common/errors.js";
import type { MerchantType, MpesaConfig } from "../mpesa/types.js";

const required = (name: string): string => {
    const value = process.env[name]?.trim();
    if (!value) throw new ConfigError(`${name} is required`);
    return value;
};

const loadPublicApiBaseUrl = (
    environment: "sandbox" | "production"
): string => {
    const rawBaseUrl = required("APP_BASE_URL");

    let parsed: URL;
    try {
        parsed = new URL(rawBaseUrl);
    } catch (error) {
        throw new ConfigError(`APP_BASE_URL must be a valid URL: ${String(error)}`);
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new ConfigError("APP_BASE_URL must use HTTP or HTTPS");
    }
    if (environment === "production" && parsed.protocol !== "https:") {
        throw new ConfigError("APP_BASE_URL must use HTTPS in production");
    }

    return rawBaseUrl.replace(/\/+$/, "");
};

export const loadConfig = (): MpesaConfig => {
    const merchantType = (process.env.MPESA_MERCHANT_TYPE ?? "PAYBILL").trim();
    if (merchantType !== "PAYBILL" && merchantType !== "TILL") {
        throw new ConfigError(
            `MPESA_MERCHANT_TYPE must be PAYBILL or TILL, got: ${merchantType}`
        );
    }

    const environment = (process.env.MPESA_ENV ?? "sandbox").trim();
    if (environment !== "sandbox" && environment !== "production") {
        throw new ConfigError(
            `MPESA_ENV must be sandbox or production, got: ${environment}`
        );
    }

    const publicApiBaseUrl = loadPublicApiBaseUrl(environment);
    const merchantNumber =
        merchantType === "TILL"
            ? required("MPESA_TILL_NUMBER")
            : required("MPESA_PAYBILL_NUMBER");

    return {
        consumerKey: required("MPESA_CONSUMER_KEY"),
        consumerSecret: required("MPESA_CONSUMER_SECRET"),
        shortCode: required("MPESA_SHORTCODE"),
        merchantNumber,
        identifierType: merchantType === "TILL" ? "2" : "4",
        passkey: required("MPESA_PASSKEY"),
        initiatorName: process.env.MPESA_INITIATOR_NAME?.trim() ?? "",
        securityCredential: process.env.MPESA_SECURITY_CREDENTIAL?.trim() ?? "",
        billManagerAppKey: process.env.MPESA_BILL_MANAGER_APP_KEY?.trim() || undefined,
        pullTransactionsNominatedNumber:
            process.env.MPESA_NOMINATED_NUMBER?.trim() || undefined,
        publicApiBaseUrl,
        environment,
        merchantType: merchantType as MerchantType,
    };
};

export type NodeEnv = "development" | "test" | "production";

const VALID_NODE_ENVS = new Set<NodeEnv>(["development", "test", "production"]);

export const loadNodeEnv = (): NodeEnv => {
    const raw = (process.env.NODE_ENV ?? "development").trim();
    if (!VALID_NODE_ENVS.has(raw as NodeEnv)) {
        throw new ConfigError(
            `NODE_ENV must be development, test, or production, got: ${raw}`
        );
    }
    return raw as NodeEnv;
};

export const loadDatabaseUrl = (): string => required("DATABASE_URL");

export const loadPort = (): number => {
    const rawPort = process.env.PORT ?? "3000";
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new ConfigError(`PORT must be an integer from 1 to 65535, got: ${rawPort}`);
    }
    return port;
};
