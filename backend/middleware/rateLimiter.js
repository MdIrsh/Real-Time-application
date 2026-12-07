const activeStores = new Set();

export const resetAllRateLimiters = () => {
  for (const store of activeStores) {
    store.clear();
  }
};

const getClientIp = (req) => {
  const raw = req.ip || req.socket?.remoteAddress || "unknown";
  return String(raw).replace(/^::ffff:/, "");
};

/**
 * Creates a fixed-window in-memory rate limiter with RateLimit-* and Retry-After headers.
 * Zero external dependencies and automatic expired-entry cleanup (unref timer).
 */
export const createRateLimiter = ({
  name = "api",
  windowMs = 60 * 1000,
  max = 100,
  keyGenerator = (req) => `${name}:${getClientIp(req)}`,
  message = "Too many requests, please try again later.",
  maxStoreSize = 50000,
} = {}) => {
  const hits = new Map();
  activeStores.add(hits);

  const cleanupIntervalMs = Math.max(30 * 1000, Math.min(windowMs, 5 * 60 * 1000));
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (entry.resetAt <= now) {
        hits.delete(key);
      }
    }
  }, cleanupIntervalMs);
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return (req, res, next) => {
    if (req.method === "OPTIONS") {
      return next();
    }

    const now = Date.now();
    let key;
    try {
      key = String(keyGenerator(req) || `${name}:${getClientIp(req)}`);
    } catch {
      key = `${name}:${getClientIp(req)}`;
    }

    if (hits.size > maxStoreSize && !hits.has(key)) {
      for (const [k, entry] of hits.entries()) {
        if (entry.resetAt <= now) hits.delete(k);
        if (hits.size <= maxStoreSize) break;
      }
    }

    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, max - entry.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader("RateLimit-Limit", String(max));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(retryAfterSeconds));

    if (entry.count > max) {
      res.setHeader("Retry-After", String(retryAfterSeconds));
      return res.status(429).json({
        message,
        retryAfterSeconds,
        success: false,
      });
    }

    return next();
  };
};

// Dedicated tiered rate limiters (per-IP for unauthenticated, per-user/IP for authenticated)
export const loginLimiter = createRateLimiter({
  name: "login",
  windowMs: 15 * 60 * 1000,
  max: 15,
  keyGenerator: (req) => {
    const uname =
      typeof req.body?.username === "string"
        ? req.body.username.trim().toLowerCase().slice(0, 64)
        : "";
    return `login:${getClientIp(req)}:${uname || "_anon"}`;
  },
  message: "Too many login attempts. Please wait 15 minutes and try again.",
});

export const signupLimiter = createRateLimiter({
  name: "signup",
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `signup:${getClientIp(req)}`,
  message: "Too many signup attempts from this IP. Please try again later.",
});

export const passwordOrRevokeLimiter = createRateLimiter({
  name: "revoke",
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `revoke:${req.id || getClientIp(req)}`,
  message: "Too many session revocation requests. Please try again shortly.",
});

export const refreshLimiter = createRateLimiter({
  name: "refresh",
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req) => `refresh:${getClientIp(req)}`,
  message: "Too many token refresh requests. Please slow down.",
});

export const logoutLimiter = createRateLimiter({
  name: "logout",
  windowMs: 5 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => `logout:${getClientIp(req)}`,
  message: "Too many logout requests. Please wait a moment.",
});

export const friendRequestLimiter = createRateLimiter({
  name: "friend_req",
  windowMs: 15 * 60 * 1000,
  max: 45,
  keyGenerator: (req) => `friend:${req.id || getClientIp(req)}`,
  message: "Too many friend request actions. Please try again later.",
});

export const messageCreateLimiter = createRateLimiter({
  name: "msg_create",
  windowMs: 60 * 1000,
  max: 90,
  keyGenerator: (req) => `msg:${req.id || getClientIp(req)}`,
  message: "You are sending messages too quickly. Please pause briefly.",
});

export const uploadLimiter = createRateLimiter({
  name: "upload",
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => `upload:${req.id || getClientIp(req)}`,
  message: "Upload limit reached. Please try again in a few minutes.",
});

export const mediaProxyLimiter = createRateLimiter({
  name: "media_proxy",
  windowMs: 60 * 1000,
  max: 60,
  keyGenerator: (req) => `proxy:${req.id || getClientIp(req)}`,
  message: "Too many media stream/search requests. Please try again shortly.",
});

export const apiGeneralLimiter = createRateLimiter({
  name: "api_general",
  windowMs: 60 * 1000,
  max: 240,
  keyGenerator: (req) => `api:${req.id || getClientIp(req)}`,
  message: "Rate limit exceeded. Please try again shortly.",
});
