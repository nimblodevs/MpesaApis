import "dotenv/config";
import { buildApp } from "./app.js";
import { loadConfig, loadDatabaseUrl, loadNodeEnv, loadPort } from "./config/env.js";
import { MpesaRepository } from "./mpesa/repository.js";
import { logger } from "./common/logger.js";

/**
 * Entry point — boots the HTTP server, wires graceful shutdown signals,
 * and traps unhandled rejections/exceptions so failures are logged.
 */
const main = async () => {
    const nodeEnv = loadNodeEnv();
    const config = loadConfig();
    const repository = new MpesaRepository(loadDatabaseUrl());
    const { app, service } = buildApp(config, repository);

    const port = loadPort();
    const server = app.listen(port, () => {
        logger.info(
            {
                port,
                nodeEnv,
                mpesaEnv: config.environment,
                url: `http://localhost:${port}`,
                merchantType: config.merchantType,
            },
            "M-Pesa service started"
        );
        // Non-fatal startup probe: keeps /health up and lets /ready report 503
        // instead of crash-looping during transient DB wake-ups or outages.
        void repository.healthCheck().then((dbReady) => {
            if (dbReady) {
                logger.info("Database connection verified on startup");
            } else {
                logger.warn("Database unavailable on startup; /ready will return 503 until connectivity recovers");
            }
        });
        void service.resumeQueuedB2cBatches().catch((error) => {
            logger.error({ err: error }, "Failed to load queued B2C batches");
        });
    });
    let shuttingDown = false;

    /**
     * Graceful shutdown:
     * 1. Stop accepting new HTTP connections
     * 2. Wait for in-flight requests to finish (server.close callback)
     * 3. Drain the DB pool
     * 4. Exit 0
     * If anything takes > 10s, force exit 1.
     */
    const shutdown = async (signal: string) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info({ signal }, "Shutdown signal received");
        server.close(async () => {
            try {
                logger.info("HTTP server closed");
                await repository.close();
                logger.info("DB pool closed");
                process.exit(0);
            } catch (error) {
                logger.fatal({ err: error }, "Failed to close resources");
                process.exit(1);
            }
        });
        // Force-exit timer (unref'd so it doesn't keep the event loop alive)
        setTimeout(() => {
            logger.error("Forced shutdown after timeout");
            process.exit(1);
        }, 10_000).unref();
    };

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("unhandledRejection", (reason) => {
        logger.error({ reason }, "Unhandled rejection");
        process.exit(1);
    });
    process.on("uncaughtException", (err) => {
        logger.fatal({ err }, "Uncaught exception");
        process.exit(1);
    });
};

main().catch((err) => {
    logger.fatal({ err }, "Fatal startup error");
    process.exit(1);
});