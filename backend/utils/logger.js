import crypto from "crypto";

const SENSITIVE_KEYS = new Set([
  "password",
  "confirmpassword",
  "token",
  "accesstoken",
  "refreshtoken",
  "authorization",
  "cookie",
  "jwt_secret_key",
  "mongo_uri",
  "secret",
  "credential",
]);

export const redactSensitive = (value, depth = 0) => {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.length > 500 ? `${value.slice(0, 500)}...[truncated]` : value;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => redactSensitive(item, depth + 1));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEYS.has(String(k).toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactSensitive(v, depth + 1);
      }
    }
    return out;
  }
  return value;
};

const emitLog = (level, event, meta = {}) => {
  if (process.env.NODE_ENV === "test" && process.env.ENABLE_TEST_LOGS !== "1") {
    return;
  }
  const entry = {
    ts: new Date().toISOString(),
    level,
    event,
    ...redactSensitive(meta),
  };
  const line = JSON.stringify(entry);
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

export const logger = {
  info: (event, meta) => emitLog("info", event, meta),
  warn: (event, meta) => emitLog("warn", event, meta),
  error: (event, meta) => emitLog("error", event, meta),
};

export const requestLogger = (req, res, next) => {
  const requestId = req.headers["x-request-id"] || crypto.randomUUID();
  req.requestId = String(requestId);
  res.setHeader("X-Request-Id", req.requestId);

  const startedAt = Date.now();
  res.on("finish", () => {
    const durationMs = Date.now() - startedAt;
    const status = res.statusCode;
    const level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
    emitLog(level, "http_request", {
      requestId: req.requestId,
      method: req.method,
      path: req.originalUrl?.split("?")[0] || req.path,
      status,
      durationMs,
      userId: req.id ? String(req.id) : undefined,
    });
  });

  next();
};
