import { describe, expect, it, vi } from "vitest";
import {
    createPool,
    DEFAULT_POOL_OPTIONS,
    getDbErrorCode,
    isTransientDbError,
    withDbRetry,
} from "../src/db/database.js";
import { RepositoryError } from "../src/common/errors.js";

describe("database resilience helpers", () => {
    describe("getDbErrorCode", () => {
        it("reads code directly from an error object", () => {
            expect(getDbErrorCode({ code: "57P01" })).toBe("57P01");
        });

        it("reads code from nested Drizzle-style cause chains", () => {
            const wrapped = new Error("Failed query");
            (wrapped as Error & { cause: unknown }).cause = Object.assign(
                new Error("connection reset"),
                { code: "ECONNRESET" }
            );
            expect(getDbErrorCode(wrapped)).toBe("ECONNRESET");
        });

        it("handles circular cause references safely", () => {
            const err: Record<string, unknown> = { message: "loop" };
            err.cause = err;
            expect(getDbErrorCode(err)).toBeUndefined();
        });
    });

    describe("isTransientDbError", () => {
        it.each([
            "08000",
            "08001",
            "08003",
            "08004",
            "08006",
            "57P01",
            "57P02",
            "57P03",
            "53300",
            "40001",
            "40P01",
            "ECONNRESET",
            "ECONNREFUSED",
            "ETIMEDOUT",
            "EPIPE",
        ])("treats code %s as transient", (code) => {
            expect(isTransientDbError({ code })).toBe(true);
        });

        it.each([
            "Connection terminated unexpectedly",
            "Connection terminated due to connection timeout",
            "Query read timeout",
            "timeout exceeded when trying to connect",
        ])("treats message '%s' as transient", (message) => {
            expect(isTransientDbError(new Error(message))).toBe(true);
        });

        it("detects transient errors wrapped in a cause chain", () => {
            const wrapped = new Error("Failed query: SELECT 1");
            (wrapped as Error & { cause: unknown }).cause = { code: "08006" };
            expect(isTransientDbError(wrapped)).toBe(true);
        });

        it.each(["23505", "22P02", "42P01", "23503"])(
            "treats non-transient SQLSTATE %s as permanent",
            (code) => {
                expect(isTransientDbError({ code })).toBe(false);
            }
        );

        it("handles circular cause references without infinite loops", () => {
            const err: Record<string, unknown> = { message: "permanent failure" };
            err.cause = err;
            expect(isTransientDbError(err)).toBe(false);
        });
    });

    describe("withDbRetry", () => {
        it("retries transient errors and returns the eventual result", async () => {
            let calls = 0;
            const result = await withDbRetry(
                async () => {
                    calls += 1;
                    if (calls < 3) {
                        throw Object.assign(new Error("admin shutdown"), { code: "57P01" });
                    }
                    return "ok";
                },
                "testOp",
                { baseDelayMs: 1, maxDelayMs: 5 }
            );

            expect(result).toBe("ok");
            expect(calls).toBe(3);
        });

        it("does not retry permanent errors", async () => {
            const fn = vi.fn(async () => {
                throw Object.assign(new Error("duplicate key"), { code: "23505" });
            });

            await expect(
                withDbRetry(fn, "testOp", { baseDelayMs: 1, maxDelayMs: 5 })
            ).rejects.toThrow("duplicate key");
            expect(fn).toHaveBeenCalledTimes(1);
        });

        it("rethrows after exhausting maxAttempts", async () => {
            const fn = vi.fn(async () => {
                throw Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
            });

            await expect(
                withDbRetry(fn, "testOp", {
                    maxAttempts: 2,
                    baseDelayMs: 1,
                    maxDelayMs: 5,
                })
            ).rejects.toThrow("connection reset");
            expect(fn).toHaveBeenCalledTimes(2);
        });
    });

    describe("createPool", () => {
        it("attaches an error handler so idle client errors do not throw", async () => {
            const pool = createPool("postgresql://user:pass@localhost:5432/testdb");
            try {
                expect(pool.listenerCount("error")).toBeGreaterThanOrEqual(1);
                expect(() =>
                    pool.emit("error", Object.assign(new Error("terminated"), { code: "57P01" }))
                ).not.toThrow();
            } finally {
                await pool.end();
            }
        });

        it("exposes bounded timeout defaults", () => {
            expect(DEFAULT_POOL_OPTIONS.keepAlive).toBe(true);
            expect(DEFAULT_POOL_OPTIONS.connectionTimeoutMillis).toBeGreaterThan(0);
            expect(DEFAULT_POOL_OPTIONS.query_timeout).toBeGreaterThan(0);
            expect(DEFAULT_POOL_OPTIONS.statement_timeout).toBeGreaterThan(0);
        });
    });

    describe("RepositoryError", () => {
        it("carries retryable metadata without forcing details", () => {
            const err = new RepositoryError("db down", undefined, true);
            expect(err.errorCode).toBe("REPOSITORY_ERROR");
            expect(err.statusCode).toBe(500);
            expect(err.retryable).toBe(true);
            expect(err.details).toBeUndefined();
        });
    });
});
