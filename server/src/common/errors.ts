/**
 * Base error class for everything the M-Pesa module throws.
 * Carries HTTP status, machine-readable errorCode, optional details,
 * and a `retryable` flag used by the service's retry layer.
 */
export class MpesaError extends Error {
  public readonly statusCode: number;
  public readonly errorCode: string;
  public readonly details?: unknown;
  public readonly retryable: boolean;

  constructor(
    message: string,
    statusCode = 500,
    errorCode = "MPESA_ERROR",
    details?: unknown,
    retryable = false
  ) {
    super(message);
    this.name = "MpesaError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.details = details;
    this.retryable = retryable;
    // Required for `instanceof` when targeting ES5; safe on modern targets.
    Object.setPrototypeOf(this, MpesaError.prototype);
  }
}

/** Thrown when Zod validation fails in the controller. Maps to HTTP 400. */
export class ValidationError extends MpesaError {
  constructor(details: unknown) {
    super("Validation failed", 400, "VALIDATION_ERROR", details, false);
    this.name = "ValidationError";
    Object.setPrototypeOf(this, ValidationError.prototype);
  }
}

/**
 * Thrown when Daraja returns an error response.
 * retryable is true for 5xx and 429; false for other 4xx.
 */
export class DarajaApiError extends MpesaError {
  constructor(
    message: string,
    statusCode: number,
    errorCode?: string,
    details?: unknown
  ) {
    const retryable = statusCode >= 500 || statusCode === 429;
    super(message, statusCode, errorCode ?? "DARAJA_API_ERROR", details, retryable);
    this.name = "DarajaApiError";
    Object.setPrototypeOf(this, DarajaApiError.prototype);
  }
}

/** Thrown when OAuth token generation fails. */
export class AuthError extends MpesaError {
  constructor(
    message = "Failed to obtain access token",
    retryable = true
  ) {
    super(message, 401, "AUTH_ERROR", undefined, retryable);
    this.name = "AuthError";
    Object.setPrototypeOf(this, AuthError.prototype);
  }
}

/** Thrown for missing/invalid config at boot. Never retryable. */
export class ConfigError extends MpesaError {
  constructor(message: string) {
    super(message, 500, "CONFIG_ERROR", undefined, false);
    this.name = "ConfigError";
    Object.setPrototypeOf(this, ConfigError.prototype);
  }
}

/** Thrown when DB operations fail in the repository layer. */
export class RepositoryError extends MpesaError {
  constructor(message: string, details?: unknown, retryable = false) {
    super(message, 500, "REPOSITORY_ERROR", details, retryable);
    this.name = "RepositoryError";
    Object.setPrototypeOf(this, RepositoryError.prototype);
  }
}