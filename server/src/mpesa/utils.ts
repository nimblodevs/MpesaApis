// ---------- Phone ----------

/**
 * Kenyan mobile number regex — accepts:
 *   0712345678
 *   712345678
 *   254712345678
 *   +254712345678
 */
const PHONE_REGEX = /^(?:\+?254|0)?(7\d{8}|1\d{8})$/;

/** Returns true if the value matches a valid Kenyan mobile number. */
export const isValidKenyanPhone = (value: string): boolean =>
    PHONE_REGEX.test(value);

/**
 * Normalizes a Kenyan phone number to Daraja's required format: 254XXXXXXXXX.
 * Strips non-digits first, then prefixes with 254 if needed.
 */
export const normalizePhone = (value: string): string => {
    const digits = value.replace(/\D/g, "");
    if (digits.startsWith("0")) return "254" + digits.slice(1);
    if (digits.startsWith("254")) return digits;
    return "254" + digits;
};

// ---------- Timestamp ----------

/**
 * Formats a Date in Daraja's required timestamp format: YYYYMMDDHHmmss.
 * Uses LOCAL time — Daraja does not accept UTC offset suffix.
 */
export const getTimestamp = (date: Date = new Date()): string => {
    const p = (n: number) => String(n).padStart(2, "0");
    return (
        date.getFullYear().toString() +
        p(date.getMonth() + 1) +
        p(date.getDate()) +
        p(date.getHours()) +
        p(date.getMinutes()) +
        p(date.getSeconds())
    );
};

// ---------- Password ----------

/**
 * STK Push / Query password: Base64(shortCode + passkey + timestamp).
 * Order matters — this is the most common source of "wrong password" errors.
 */
export const generatePassword = (
    shortCode: string,
    passkey: string,
    timestamp: string
): string => Buffer.from(`${shortCode}${passkey}${timestamp}`).toString("base64");

// ---------- Retry with exponential backoff + jitter ----------

/** Retry configuration for `withRetry`. */
export interface RetryOptions {
    maxAttempts: number;
    baseDelayMs: number;
    maxDelayMs: number;
    shouldRetry: (error: unknown) => boolean;
    onRetry?: (attempt: number, error: unknown, delayMs: number) => void;
}

const DEFAULT_RETRY: RetryOptions = {
    maxAttempts: 3,
    baseDelayMs: 200,
    maxDelayMs: 2000,
    shouldRetry: () => false,
};

/**
 * Runs `fn` up to `maxAttempts` times, backing off exponentially between
 * attempts if `shouldRetry(err)` returns true. Jitter (±100ms) prevents
 * thundering-herd behavior when many requests retry after an outage.
 */
export const withRetry = async <T>(
    fn: () => Promise<T>,
    options: Partial<RetryOptions> = {}
): Promise<T> => {
    const opts = { ...DEFAULT_RETRY, ...options };
    let lastError: unknown;

    for (let attempt = 1; attempt <= opts.maxAttempts; attempt++) {
        try {
            return await fn();
        } catch (error) {
            lastError = error;
            const isLast = attempt === opts.maxAttempts;
            // Bail out on last attempt or non-retryable error
            if (isLast || !opts.shouldRetry(error)) {
                throw error;
            }
            // Exponential backoff: baseDelay * 2^(attempt-1), capped at maxDelay
            const delay = Math.min(
                opts.baseDelayMs * Math.pow(2, attempt - 1) + Math.random() * 100,
                opts.maxDelayMs
            );
            opts.onRetry?.(attempt, error, Math.round(delay));
            await new Promise((r) => setTimeout(r, delay));
        }
    }

    throw lastError;
};