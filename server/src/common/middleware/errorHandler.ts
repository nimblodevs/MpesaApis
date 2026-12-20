import { ErrorRequestHandler } from "express";
import { logger } from "../logger.js";

export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    logger.error({ err }, "Unhandled error");
    res.status(500).json({
        success: false,
        error: "INTERNAL_ERROR",
        message: "Internal server error",
    });
};
