import express from "express";
import dotenv from "dotenv";
import mongoose from "mongoose";
import connectDB from "./config/database.js";
import userRoute from "./routes/userRoute.js";
import messageRoute from "./routes/messageRoute.js";
import reelRoute from "./routes/reelRoute.js";
import statusRoute from "./routes/statusRoute.js";
import groupRoute from "./routes/groupRoute.js";
import cookieParser from "cookie-parser";
import cors from "cors";
import { app, server } from "./socket/socket.js";
import { corsOptions } from "./config/cors.js";
import { securityHeaders } from "./middleware/securityHeaders.js";
import { apiGeneralLimiter } from "./middleware/rateLimiter.js";
import { logger, requestLogger } from "./utils/logger.js";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, ".env") }); 

const PORT = process.env.PORT || 5000;
// Render & Vercel TLS load balancer topology: trust immediate proxy hop cleanly
app.disable("x-powered-by");
app.set("trust proxy", 1);

// HTTP Security & Request Pipeline
app.use(securityHeaders);
app.use(express.urlencoded({ extended: true, limit: "50mb" }));
app.use(express.json({ limit: "50mb" }));
app.use(cookieParser());
app.use(cors(corsOptions));
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  if (!/\bgzip\b/i.test(acceptEncoding) || req.method === "HEAD") {
    return next();
  }
  const origJson = res.json.bind(res);
  res.json = (body) => {
    if (res.headersSent || res.getHeader("Content-Encoding")) {
      return origJson(body);
    }
    try {
      const jsonStr = JSON.stringify(body);
      if (!jsonStr || Buffer.byteLength(jsonStr, "utf8") < 1024) {
        return origJson(body);
      }
      const compressed = zlib.gzipSync(Buffer.from(jsonStr, "utf8"), { level: 6 });
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Content-Length", String(compressed.length));
      return res.end(compressed);
    } catch {
      return origJson(body);
    }
  };
  return next();
});
app.use(requestLogger);
app.use("/api/v1", apiGeneralLimiter);

// routes
app.get("/", (req, res) => {
  res.status(200).json({
    message: "Real-Time Chat App Backend is alive and running!",
    status: "healthy",
  });
});

const healthCheckHandler = (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  return res.status(dbReady ? 200 : 503).json({
    status: dbReady ? "healthy" : "degraded",
    database: dbReady ? "connected" : "disconnected",
    uptimeSeconds: Math.floor(process.uptime()),
  });
};
app.get("/api/health", healthCheckHandler);
app.get("/api/v1/health", healthCheckHandler);

app.use("/api/v1/user", userRoute);
app.use("/api/v1/message", messageRoute);
app.use("/api/v1/reel", reelRoute);
app.use("/api/v1/status", statusRoute);
app.use("/api/v1/group", groupRoute);

// Unknown route 404 handler
app.use((req, res) => {
  return res.status(404).json({
    message: "Route not found",
    success: false,
  });
});

// Centralized safe error handler (never exposes stack traces, DB URIs, or secrets)
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  if (err?.name === "CorsNotAllowedError") {
    return res.status(403).json({
      message: "CORS policy: Origin not allowed",
      success: false,
    });
  }

  if (err?.type === "entity.too.large" || err?.name === "PayloadTooLargeError" || err?.statusCode === 413) {
    return res.status(413).json({
      message: "Request payload too large",
      success: false,
    });
  }

  if (err instanceof SyntaxError && err?.status === 400 && "body" in err) {
    return res.status(400).json({
      message: "Malformed JSON request body",
      success: false,
    });
  }

  if (err?.name === "ValidationError" || err?.name === "CastError") {
    return res.status(400).json({
      message: "Invalid input data or identifier",
      success: false,
    });
  }

  if (err?.code === 11000) {
    return res.status(409).json({
      message: "Duplicate resource conflict",
      success: false,
    });
  }

  const status = err?.statusCode && Number.isInteger(err.statusCode) ? err.statusCode : 500;
  if (status >= 500) {
    logger.error("unhandled_server_error", {
      requestId: req?.requestId,
      path: req?.originalUrl?.split("?")[0],
      errorName: err?.name,
      errorMessage: err?.message,
    });
  }

  return res.status(status).json({
    message: status < 500 ? err.message : "Internal server error",
    success: false,
  });
});

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  server.listen(PORT, async () => {
    await connectDB();
    console.log(`🚀 Server is running on port ${PORT}`);
  });
}

export { app, server };

