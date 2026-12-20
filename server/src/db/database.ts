import { Pool, PoolConfig } from "pg";
import { drizzle, NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";
import { logger } from "../common/logger.js";
import { RetryOptions, withRetry } from "../mpesa/utils.js";

/**
 * PostgreSQL defaults tuned for cloud-managed pooled databases (e.g. Neon).
 *
 * - keepAlive detects silently dropped TCP sockets after restarts/failovers.
 * - query_timeout is enforced client-side by `pg` (works even behind PgBouncer).
 * - statement_timeout / lock_timeout / idle_in_transaction_session_timeout are
 *   enforced server-side on direct Postgres connections (Neon's transaction
 *   pooler ignores startup timeout parameters, so query_timeout is the hard bound).
 */
export const DEFAULT_POOL_OPTIONS: Omit<PoolConfig, "connectionString"> = {
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    statement_timeout: 10_000,
    lock_timeout: 5_000,
    idle_in_transaction_session_timeout: 15_000,
    query_timeout: 12_000,
    application_name: "mpesa-server",
};

/**
 * PostgreSQL SQLSTATE codes that are safe to retry on idempotent operations:
 * - 08xxx: connection exceptions
 * - 57P01/02/03: admin/crash shutdown, database starting up
 * - 53300: too many connections
 * - 40001/40P01: serialization failure / deadlock detected
 */
const TRANSIENT_SQLSTATES = new Set([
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
]);

/** Node/OS network error codes indicating a transient connectivity failure. */
const TRANSIENT_NETWORK_CODES = new Set([
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EPIPE",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "EAI_AGAIN",
]);

const TRANSIENT_MESSAGE_PATTERNS = [
    /connection terminated unexpectedly/i,
    /connection terminated due to connection timeout/i,
    /query read timeout/i,
    /client has encountered a connection error/i,
    /timeout exceeded when trying to connect/i,
    /server closed the connection unexpectedly/i,
];

interface ErrorLike {
    code?: unknown;
    message?: unknown;
    cause?: unknown;
}

/**
 * Extracts a safe SQLSTATE / errno code from an error or its Drizzle `.cause` chain.
 */
export const getDbErrorCode = (error: unknown): string | undefined => {
    const visited = new Set<unknown>();
    let current: unknown = error;

    while (current && typeof current === "object" && !visited.has(current)) {
        visited.add(current);
        const code = (current as ErrorLike).code;
        if (typeof code === "string" && code.length > 0) {
            return code;
        }
        current = (current as ErrorLike).cause;
    }

    return undefined;
};

/**
 * Returns true if the error (or any wrapped `.cause`, e.g. DrizzleQueryError)
 * represents a transient DB connection, failover, timeout, or lock conflict.
 */
export const isTransientDbError = (error: unknown): boolean => {
    const visited = new Set<unknown>();
    let current: unknown = error;

    while (current && typeof current === "object" && !visited.has(current)) {
        visited.add(current);
        const candidate = current as ErrorLike;

        if (typeof candidate.code === "string") {
            if (
                TRANSIENT_SQLSTATES.has(candidate.code) ||
                TRANSIENT_NETWORK_CODES.has(candidate.code)
            ) {
                return true;
            }
        }

        if (typeof candidate.message === "string") {
            if (TRANSIENT_MESSAGE_PATTERNS.some((re) => re.test(candidate.message as string))) {
                return true;
            }
        }

        current = candidate.cause;
    }

    return false;
};

/**
 * Executes an idempotent DB operation with bounded exponential backoff for
 * transient connection/failover/deadlock errors.
 */
export const withDbRetry = <T>(
    fn: () => Promise<T>,
    operation: string,
    options: Partial<RetryOptions> = {}
): Promise<T> =>
    withRetry(fn, {
        maxAttempts: 3,
        baseDelayMs: 150,
        maxDelayMs: 1_000,
        shouldRetry: isTransientDbError,
        onRetry: (attempt, error, delayMs) => {
            logger.warn(
                {
                    operation,
                    attempt,
                    delayMs,
                    code: getDbErrorCode(error),
                    err: error instanceof Error ? error.message : String(error),
                },
                "Transient Postgres error — retrying operation"
            );
        },
        ...options,
    });

/**
 * Creates a pooled `pg` client with resilience timeouts and an attached
 * `error` listener so idle socket drops never crash the Node process.
 */
export const createPool = (
    connectionString: string,
    overrides: Omit<PoolConfig, "connectionString"> = {}
): Pool => {
    const pool = new Pool({
        ...DEFAULT_POOL_OPTIONS,
        ...overrides,
        connectionString,
    });

    // Required by node-postgres: idle client errors emit on the pool, and an
    // unhandled 'error' event terminates the process.
    pool.on("error", (err) => {
        logger.error(
            {
                code: getDbErrorCode(err),
                err: err.message,
            },
            "Postgres pool idle client error"
        );
    });

    return pool;
};

export type Database = NodePgDatabase<typeof schema>;

export const createDb = (pool: Pool): Database =>
    drizzle(pool, { schema });
