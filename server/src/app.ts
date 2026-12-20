import express from "express";
import { randomUUID } from "crypto";
import helmet from "helmet";
import { pinoHttp } from "pino-http";
import { MpesaConfig } from "./mpesa/types.js";
import { MpesaRepository } from "./mpesa/repository.js";
import { MpesaService } from "./mpesa/service.js";
import { MpesaController } from "./mpesa/controller.js";
import { createMpesaRouter } from "./mpesa/routes.js";
import { logger } from "./common/logger.js";
import { errorHandler } from "./common/middleware/errorHandler.js";

/**
 * Assembles the Express application — middleware, health endpoints,
 * M-Pesa router, and the final error handler.
 */
export const buildApp = (config: MpesaConfig, repository: MpesaRepository) => {
    const app = express();

    // Trust a single reverse-proxy hop (e.g. ngrok, nginx, ALB) so req.ip and
    // express-rate-limit read X-Forwarded-For safely without allowing spoofing.
    app.set("trust proxy", 1);

    // Security headers (X-Frame-Options, X-Content-Type-Options, etc.)
    app.use(helmet());

    // Structured request logging with request-id propagation and minimal payload
    app.use(
        pinoHttp({
            logger,
            genReqId: (req) =>
                (req.headers["x-request-id"] as string) || randomUUID(),
            customLogLevel: (_req, res, err) => {
                if (err || res.statusCode >= 500) return "error";
                if (res.statusCode >= 400) return "warn";
                return "info";
            },
            customSuccessMessage: (req, res, responseTime) =>
                `${req.method} ${req.url} ${res.statusCode} (${responseTime}ms)`,
            customErrorMessage: (req, res, err) =>
                `${req.method} ${req.url} ${res.statusCode} - ${err.message}`,
            serializers: {
                req: (req) => ({
                    id: req.id,
                    method: req.method,
                    url: req.url,
                }),
                res: (res) => ({
                    statusCode: res.statusCode,
                }),
            },
        })
    );

    // Capture the raw callback body for audit / signature verification later.
    // Must be registered BEFORE the general express.json() so it applies first.
    app.use(
        "/api/m-payments/callback",
        express.json({
            verify: (req: any, _res, buf) => {
                req.rawBody = buf.toString("utf8");
            },
        })
    );

    // General JSON body parser for all other routes
    app.use(express.json());

    // Liveness — do not call dependencies
    app.get("/health", (_req, res) => res.json({ status: "ok" }));

    // Readiness — includes DB reachability + reports merchantType for ops
    app.get("/ready", async (_req, res) => {
        const dbHealthy = await repository.healthCheck();
        res.status(dbHealthy ? 200 : 503).json({
            status: dbHealthy ? "ready" : "not_ready",
            database: dbHealthy,
            merchantType: config.merchantType,
        });
    });

    // Wire M-Pesa service + controller + router
    const service = new MpesaService(config, repository);
    const controller = new MpesaController(
        service,
        repository,
        config.publicApiBaseUrl,
        config.identifierType
    );
    app.use("/api/m-payments", createMpesaRouter(controller));

    // Final error handler — anything that escaped controller's try/catch
    app.use(errorHandler);

    return { app, service, controller };
};
