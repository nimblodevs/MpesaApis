import { createRequire } from "node:module";
import pino, { LoggerOptions } from "pino";

const require = createRequire(import.meta.url);

const shouldUsePretty = (): boolean => {
    if (process.env.LOG_PRETTY === "true") return true;
    if (process.env.LOG_PRETTY === "false") return false;
    return process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test";
};

const canResolvePretty = (): boolean => {
    try {
        require.resolve("pino-pretty");
        return true;
    } catch {
        return false;
    }
};

const buildTransport = (): LoggerOptions["transport"] => {
    if (!shouldUsePretty() || !canResolvePretty()) return undefined;
    return {
        target: "pino-pretty",
        options: {
            colorize: true,
            translateTime: "SYS:HH:MM:ss.l",
            ignore: "pid,hostname,service,req,res,responseTime",
            singleLine: true,
        },
    };
};

/**
 * Shared pino logger.
 * - Pretty, single-line colorized output in dev (override with LOG_PRETTY=true|false)
 * - Structured JSON in production and tests (safe if pino-pretty is not installed)
 * - Level configurable via LOG_LEVEL
 * - Secrets redacted so they never leak into logs
 */
export const logger = pino({
    level: process.env.LOG_LEVEL ?? "info",
    base: { service: "mpesa" },
    redact: {
        paths: [
            "consumerKey",
            "consumerSecret",
            "passkey",
            "securityCredential",
            "authorization",
            "cookie",
            "password",
            "token",
            "accessToken",
            "DATABASE_URL",
            "req.headers.authorization",
            "req.headers.cookie",
            "*.password",
            "*.token",
            "*.accessToken",
        ],
        censor: "[REDACTED]",
    },
    transport: buildTransport(),
});

export type Logger = typeof logger;